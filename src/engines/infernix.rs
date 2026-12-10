//! infernix's `infernix-serve`: a C++/CUDA single-GPU server with an
//! OpenAI-compatible API (KI-Gilde's infernix-dgx-spark).
//!
//! What it answers, from its `src/serve/http_server.cpp`: `GET /health` is
//! public and says `{"status":"ok"}` (200) or `{"status":"unavailable"}`
//! (503). Every other route, `/metrics` and `/v1/models` included, takes the
//! key the server was started with, if any, as a bearer token, and answers a
//! request without it 401 `{"error":{"code":"invalid_api_key",...}}`. `/metrics` is
//! Prometheus text: the `infernix_*` families, each with HELP and TYPE, then
//! eight untyped, label-less `vllm:` lines for vLLM-shaped scrapers, which
//! this adapter drops as it parses (`parse_infernix`) — every quantity they
//! carry has a native series. The same route answers a JSON view with
//! `?format=json` (`src/serve/metrics_json.cpp`), read only for the model's
//! architecture, which the KV figure depends on (`kv_cache_percent`). There
//! is no `/version`, `/stats`, `/slots` or `/props`.

use super::common::{
    spec_acceptance_rate, spec_live_acceptance_rate, spec_mean_acceptance_length,
    warmup_skip_from_env, CounterRate, EngineHttp,
};
use super::histogram::{goodput_pct, mean_ms, percentiles_ms, wire_buckets};
use super::model_info::ModelResolver;
use super::prometheus::{parse_prometheus_text, ParsedMetrics};
use super::retention::RetentionScope;
use super::warmup::{Warmup, WarmupTracker};
use super::{
    EngineAdapter, EngineMetrics, EngineStatus, EngineType, MetricGroup, MetricsError,
    ModelResolution, E2E_SLO_MS, TTFT_SLO_MS,
};
use async_trait::async_trait;
use serde_json::Value;
use std::collections::BTreeSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use tokio::sync::Mutex;

/// The port `infernix-serve` listens on without `--port`.
pub const DEFAULT_PORT: u16 = 8080;

/// The request counter warmup progress is measured on: infernix observes
/// time to first token once per request, when its first token commits
/// (`Metrics::first_token`), as vLLM and SGLang do.
const WARMUP_TRIGGER_KEY: &str = "infernix_time_to_first_token_seconds_count";

/// The gauge every infernix scrape carries, labelled with the served model,
/// the speculative backend and the KV format.
const MODEL_INFO: &str = "infernix_model_info";

/// The time-to-first-token histogram: preparation through the first
/// committed token.
const TTFT: &str = "infernix_time_to_first_token_seconds";
/// The end-to-end histogram: a request's duration through settlement.
const E2E: &str = "infernix_request_duration_seconds";

/// Decode tokens committed: every token after a request's first, accepted
/// speculative tokens included.
const DECODE_TOKENS: &str = "infernix_decode_tokens_total";
/// The wall time of the decode rounds that ran `batch="N"` requests
/// together, one counter per batch size N.
const DECODE_BATCH_SECONDS: &str = "infernix_decode_batch_seconds_total";
/// Request-seconds of decode, `decode_request_seconds` of the batch counters
/// — not a series infernix exposes, but folded into the scrape's counters
/// under this name (colon-separated, as Prometheus names a recording rule's
/// output) so that it is retained and the restart check applies to it.
const DECODE_REQUEST_SECONDS: &str = "infernix:decode_request_seconds_total";

/// The gauge that changes when the server restarts or swaps its model: the
/// time it attached its engine, after warmup.
const START_TIME: &str = "infernix_server_start_time_seconds";

/// The JSON view of `/metrics` (`select_metrics_format`), which names the
/// loaded model's architecture.
const METRICS_JSON: &str = "/metrics?format=json";

/// How long after a failed architecture lookup the adapter asks again.
const ARCHITECTURE_LOOKUP_RETRY: Duration = Duration::from_secs(60);

/// What the adapter has learned of the loaded model's architecture, and when
/// it last asked.
#[derive(Debug, Default)]
struct ArchitectureLookup {
    /// `engine.architecture` of the JSON view; `None` until it said.
    architecture: Option<String>,
    /// The `infernix_server_start_time_seconds` of the scrape it was asked
    /// for: another start is another server, maybe another model.
    start_time: Option<f64>,
    /// When the last lookup failed — no answer, not 2xx, no architecture.
    failed_at: Option<Instant>,
}

pub struct InfernixAdapter {
    /// The endpoint, and the bearer token of a launch with `--api-key`, which
    /// gates every route but `/health`.
    http: EngineHttp,
    /// Model identity: `/v1/models`, the command-line `--model-id`, and HF
    /// enrichment — shared with vLLM and SGLang.
    model: ModelResolver,
    gen_rate: Mutex<CounterRate>,
    prompt_rate: Mutex<CounterRate>,
    /// The `(accepted, draft)` token counters of the last scrape, for the
    /// live acceptance rate.
    prev_spec: Mutex<Option<(f64, f64)>>,
    warmup: WarmupTracker,
    /// The loaded model's architecture, which says what the used-pages gauge
    /// counts (`kv_cache_percent`).
    architecture: Mutex<ArchitectureLookup>,
    /// Latched by each answered scrape: true when `/metrics` refused the
    /// dashboard's key (401/403), false when it answered with metrics. Any
    /// other answer, and a server that could not be reached, leaves it alone.
    metrics_refused: AtomicBool,
}

impl InfernixAdapter {
    pub fn new(
        client: reqwest::Client,
        endpoint: String,
        served_model: Option<String>,
        api_key: Option<String>,
    ) -> Self {
        Self {
            http: EngineHttp::new(client, endpoint, api_key),
            model: ModelResolver::new(served_model),
            gen_rate: Mutex::default(),
            prompt_rate: Mutex::default(),
            prev_spec: Mutex::default(),
            warmup: WarmupTracker::new(warmup_skip_from_env(), WARMUP_TRIGGER_KEY),
            architecture: Mutex::default(),
            metrics_refused: AtomicBool::new(false),
        }
    }

    /// The adapter for a launch that loaded HF repo `hf_repo`: a model path
    /// into the HF hub cache. Never the `.infernix` artifact's file name,
    /// which names no repo.
    pub fn with_hf_repo(mut self, hf_repo: Option<String>) -> Self {
        self.model.hf_repo = hf_repo;
        self
    }

    /// The architecture of the model the server started at `start_time`
    /// loaded, `None` while it is unknown. Asked of the JSON view once per
    /// server start — it is a page of per-request records, too much to fetch
    /// every poll — and again a minute after a failed attempt, as SGLang's
    /// `/server_info` lookup is. A scrape without a start time keys nothing:
    /// no lookup, no architecture.
    async fn architecture(&self, start_time: Option<f64>) -> Option<String> {
        let started = start_time?;
        let mut lookup = self.architecture.lock().await;
        if lookup.start_time != start_time {
            *lookup = ArchitectureLookup {
                start_time,
                ..ArchitectureLookup::default()
            };
        }
        if lookup.architecture.is_some() {
            return lookup.architecture.clone();
        }
        if lookup
            .failed_at
            .is_some_and(|at| at.elapsed() < ARCHITECTURE_LOOKUP_RETRY)
        {
            return None;
        }
        lookup.architecture = match self.http.get(METRICS_JSON).send().await {
            Ok(response) if response.status().is_success() => response
                .text()
                .await
                .ok()
                .and_then(|body| architecture_of(&body, started)),
            _ => None,
        };
        lookup.failed_at = lookup.architecture.is_none().then(Instant::now);
        lookup.architecture.clone()
    }

    /// Record what an answered scrape says about the dashboard's key.
    fn latch(&self, status: u16) {
        let Some(refused) = refusal_signal(status) else {
            return;
        };
        let was = self.metrics_refused.swap(refused, Ordering::Relaxed);
        if refused && !was {
            tracing::warn!(
                endpoint = %self.http.endpoint(),
                "/metrics refused the dashboard's API key — \
                 configure a provider API key to read its metrics",
            );
        }
    }
}

/// What one answered `/metrics` request says about the dashboard's key:
/// 2xx accepted it (`Some(false)`), 401/403 refused it (`Some(true)`), and
/// any other answer says nothing (`None`). infernix serves `/metrics`
/// whatever it was launched with, so there is no "metrics off".
fn refusal_signal(status: u16) -> Option<bool> {
    match status {
        200..=299 => Some(false),
        401 | 403 => Some(true),
        _ => None,
    }
}

/// A scrape parsed with the shared parser, or `None` when it carries no
/// `infernix_` series — a proxy's or another engine's, not infernix's. The
/// appended `vllm:` lines are dropped here, before anything sees them: the
/// shared parser files them under `vllm_` names, the untyped `*_total` ones
/// as counters, and retention would accumulate those and take a dip
/// in one for a restart. The decode request-seconds are folded in as a
/// counter of their own (`DECODE_REQUEST_SECONDS`).
fn parse_infernix(body: &str) -> Option<ParsedMetrics> {
    let mut parsed = parse_prometheus_text(body)?;
    let native = |name: &String| !name.starts_with("vllm_");
    parsed.counters.retain(|name, _| native(name));
    parsed.counter_series.retain(|name, _| native(name));
    parsed.gauges.retain(|name, _| native(name));
    parsed.histograms.retain(|name, _| native(name));
    let infernix = parsed
        .counters
        .keys()
        .chain(parsed.gauges.keys())
        .chain(parsed.histograms.keys())
        .any(|name| name.starts_with("infernix_"));
    if let Some(seconds) = decode_request_seconds(&parsed) {
        parsed
            .counters
            .insert(DECODE_REQUEST_SECONDS.to_string(), seconds);
    }
    infernix.then_some(parsed)
}

/// Request-seconds of decode: Σ N × the wall time of the decode rounds that
/// ran N requests together. A round of N requests advances each of them, so
/// it adds its wall time to the decode time of N requests. That `batch` is
/// the number of requests in the round shows in the counters themselves:
/// Σ N × `decode_batch_rounds_total{batch="N"}` is `decode_row_rounds_total`,
/// the sum of the batch sizes. `None` when the counter is absent, or a
/// `batch` label is no batch size. The `decode_batch_max_seconds` series of
/// the same label are gauges — one round each, not a running total — and
/// never enter.
fn decode_request_seconds(parsed: &ParsedMetrics) -> Option<f64> {
    let mut terms = parsed
        .counter_by_label(DECODE_BATCH_SECONDS, "batch")?
        .into_iter()
        .map(|(batch, seconds)| {
            let n = batch.parse::<u32>().ok().filter(|&n| n > 0)?;
            Some((n, seconds))
        })
        .collect::<Option<Vec<_>>>()?;
    // Sum in batch-size order: the series come out of a `HashMap`, whose
    // order differs per instance, and float addition is order-dependent. An
    // unsorted sum can differ by an ulp between two identical scrapes, and
    // the warm-up tracker reads any decrease as an engine restart.
    terms.sort_unstable_by_key(|&(n, _)| n);
    Some(
        terms
            .iter()
            .map(|&(n, seconds)| f64::from(n) * seconds)
            .sum(),
    )
}

/// How far the JSON view's `live.start_time` may sit from the scrape's
/// `infernix_server_start_time_seconds` and still be the same server start:
/// both print one float, so only formatting precision separates them.
const START_TIME_TOLERANCE: f64 = 1e-3;

/// The `engine.architecture` the JSON view of `/metrics` names
/// (`metrics_json.cpp`, from `models/registry.cpp`'s `architecture_name`),
/// `None` when the body is not that view, names none, or is the view of a
/// server started at another time than `start_time` (the scrape's): a
/// restart between the two requests would pair a scrape with another
/// model's architecture.
fn architecture_of(body: &str, start_time: f64) -> Option<String> {
    let view = serde_json::from_str::<Value>(body).ok()?;
    let viewed = view.get("live")?.get("start_time")?.as_f64()?;
    if (viewed - start_time).abs() >= START_TIME_TOLERANCE {
        return None;
    }
    view.get("engine")?
        .get("architecture")?
        .as_str()
        .filter(|architecture| !architecture.is_empty())
        .map(String::from)
}

/// Whether a `/health` body is infernix's: a JSON object with a `status`.
fn health_has_status(body: &str) -> bool {
    serde_json::from_str::<Value>(body)
        .ok()
        .is_some_and(|v| v.get("status").is_some_and(Value::is_string))
}

/// Whether a refusal body is infernix's own: `error.code` is
/// `invalid_api_key` (`http_server.cpp`'s pre-routing handler). llama-server
/// answers `"code": 401`, vLLM `{"error": "Unauthorized"}`.
pub(crate) fn is_infernix_refusal(body: &str) -> bool {
    serde_json::from_str::<Value>(body).ok().is_some_and(|v| {
        v.get("error")
            .and_then(|e| e.get("code"))
            .and_then(Value::as_str)
            == Some("invalid_api_key")
    })
}

/// Whether the server behind `http` is an infernix-serve. Its `/health` is
/// public and answers a JSON `status`; so does llama-server's, which is why
/// detection decides infernix by the command line first. `/metrics` then has
/// to agree: answering, it carries `infernix_model_info`; refusing the
/// dashboard's key, it refuses the way infernix does. Anything else — a 404,
/// llama-server's 501 without `--metrics`, another engine's series — is not
/// infernix.
pub(crate) async fn identify(http: &EngineHttp) -> bool {
    let Ok(health) = http.get("/health").send().await else {
        return false;
    };
    if !health.status().is_success() || !health_has_status(&health.text().await.unwrap_or_default())
    {
        return false;
    }
    let Ok(metrics) = http.get("/metrics").send().await else {
        return false;
    };
    let status = metrics.status().as_u16();
    let body = metrics.text().await.unwrap_or_default();
    match status {
        200..=299 => body.lines().any(|line| {
            line.strip_prefix(MODEL_INFO)
                .is_some_and(|rest| rest.starts_with(['{', ' ']))
        }),
        401 | 403 => is_infernix_refusal(&body),
        _ => false,
    }
}

/// The speculative backend `infernix_model_info` names (`none`, `mtp`,
/// `dflash`, …), `None` when the scrape has no such label.
fn speculative_backend(raw: &ParsedMetrics) -> Option<&str> {
    raw.gauges
        .get(MODEL_INFO)?
        .iter()
        .find_map(|g| g.labels.get("speculative_backend"))
        .map(String::as_str)
}

/// Whether the server speculates: its model info names a backend, or it
/// has drafted tokens all the same (n-gram drafting runs without a model
/// drafter). infernix emits its `spec_decode_*` counters whether or not it
/// speculates, so a zero is "not speculating" unless the backend says
/// otherwise — the "not using speculative decoding" the panel says when the
/// fields are empty.
fn speculating(raw: &ParsedMetrics) -> bool {
    let drafted = raw
        .counters
        .get("infernix_spec_decode_draft_tokens_total")
        .is_some_and(|&d| d > 0.0);
    drafted || speculative_backend(raw).is_some_and(|b| b != "none")
}

/// What `infernix_device_kv_used_pages` counts, which each architecture's
/// program decides.
#[derive(Clone, Copy, Debug, PartialEq)]
enum UsedPages {
    /// Every allocated Main KV page, the prefix cache's evictable blocks
    /// among them: qwen4_exp's `pool_->allocated_pages()`
    /// (`qwen4_exp/program/program_impl.h`), qwen3_5's allocated plus
    /// reserved pages (`qwen3_5/program/storage/sequence.cpp`).
    WithEvictable,
    /// The pages requests hold: inkling2's `request_pages()`, allocated less
    /// scratch and less the evictable and transfer-held blocks
    /// (`inkling2/program/program.cpp`).
    WithoutEvictable,
}

/// What the used-pages gauge counts on the architecture `/metrics`' JSON
/// view names (`models/registry.cpp`), `None` for one this adapter does not
/// know.
fn used_pages_of(architecture: &str) -> Option<UsedPages> {
    match architecture {
        "Qwen4ExpForCausalLM" | "Qwen3_5ForCausalLM" | "Qwen3_5MoeForCausalLM" => {
            Some(UsedPages::WithEvictable)
        }
        "Inkling2LoopForCausalLM" => Some(UsedPages::WithoutEvictable),
        _ => None,
    }
}

/// KV cache use as a percentage: the Main KV pages that eviction cannot free
/// right now, over the pool's capacity.
///
/// Where the used-pages gauge counts the prefix cache's evictable blocks
/// (qwen4_exp, qwen3_5), they are taken off: it reads 100% on an idle server
/// that has served enough, because the prefix cache keeps its pages after
/// their request settles. A prefix-cache block is one Main KV page (its
/// "Device page lease", `qwen4_exp/program/prefix/prefix_cache.h`; one
/// reference on a committed full Main page,
/// `qwen3_5/program/prefix/hybrid_cache.h`), and an evictable one is a page
/// the pool counts as allocated that eviction hands back: admission itself
/// sizes its room as free pages plus evictable blocks
/// (`prefix_program.cpp`). inkling2's gauge has them off already, so it is
/// read as it is. Either way the figure is vLLM's `kv_cache_usage_perc`.
///
/// `None` — fail closed — while the architecture is unknown (not yet asked,
/// the lookup failed, or one this adapter does not know): the same gauges
/// mean different things, and the wrong reading is off by the whole prefix
/// cache. `None` too unless the gauges the reading needs are there and the
/// capacity is not zero.
fn kv_cache_percent(parsed: &ParsedMetrics, architecture: Option<&str>) -> Option<f64> {
    let used_pages = used_pages_of(architecture?)?;
    let used = parsed.gauge_sum("infernix_device_kv_used_pages")?;
    let capacity = parsed
        .gauge_sum("infernix_device_kv_capacity_pages")
        .filter(|&c| c > 0.0)?;
    let held = match used_pages {
        UsedPages::WithEvictable => {
            used - parsed.gauge_sum("infernix_prefix_cache_evictable_blocks")?
        }
        UsedPages::WithoutEvictable => used,
    };
    Some((held.max(0.0) / capacity * 100.0).min(100.0))
}

/// The groups an infernix server reports, each filled from a native series
/// that measures that quantity (ADR-0004):
/// - `Throughput`: the prompt and generation token counters;
/// - `ActiveRequests`: requests running and waiting for admission;
/// - `RequestTotal`: the time-to-first-token count, as on vLLM;
/// - `Preemptions`: the preemption counter, and the paused requests — each
///   preempted for resource pressure and parked until it recovers, vLLM's
///   "swapped" (`engine_core.h`: a request enters `paused_` only through a
///   pause that `pause_resident` starts, which counts the preemption);
/// - `QueueTime`, `TtftMean`, `TtftPercentiles`, `TtftTail`, `E2eMean`,
///   `E2ePercentiles`: the request-queue, time-to-first-token and
///   request-duration histograms;
/// - `KvCache`: the Main KV pages eviction cannot free, read per
///   architecture (`kv_cache_percent`);
/// - `PrefixCache`: prompt tokens served from the prefix cache over prompt
///   tokens, as vLLM counts hits and queries in tokens;
/// - `SpeculativeDecoding`: the draft, accepted and per-request round
///   counters;
/// - `TpotMean`: the decode counters. Each decode round of N requests adds
///   its wall time to the decode time of all N, so the request-seconds of
///   decode are Σ N × `decode_batch_seconds_total{batch="N"}`
///   (`decode_request_seconds`); the decode tokens over them are the mean
///   per-request decode speed, and their inverse the time per output token.
///   One caveat: a decode round's wall time leaves out the time a prefill
///   holds decode up, which vLLM's per-request TPOT includes — under the same
///   load infernix's figure can read a little faster than vLLM's would.
///   The averaging differs too: infernix's `tpot_ms` and `per_request_tps`
///   are token-weighted pooled values (total request-seconds over total
///   decode tokens), where vLLM's are the mean of per-request TPOT.
///
/// Left out: `BatchSize` (infernix's decode rows per round is not vLLM's
/// tokens per engine step), the inter-token latency (no series), and
/// `TpotPercentiles` — the decode counters are totals, with no distribution
/// over requests to take percentiles of.
fn infernix_groups() -> BTreeSet<MetricGroup> {
    BTreeSet::from([
        MetricGroup::Throughput,
        MetricGroup::ActiveRequests,
        MetricGroup::RequestTotal,
        MetricGroup::Preemptions,
        MetricGroup::QueueTime,
        MetricGroup::KvCache,
        MetricGroup::PrefixCache,
        MetricGroup::SpeculativeDecoding,
        MetricGroup::TtftMean,
        MetricGroup::TtftPercentiles,
        MetricGroup::TtftTail,
        MetricGroup::E2eMean,
        MetricGroup::E2ePercentiles,
        MetricGroup::TpotMean,
    ])
}

#[async_trait]
impl EngineAdapter for InfernixAdapter {
    fn engine_type(&self) -> EngineType {
        EngineType::Infernix
    }

    fn endpoint(&self) -> &str {
        self.http.endpoint()
    }

    fn metric_groups(&self) -> BTreeSet<MetricGroup> {
        infernix_groups()
    }

    fn metrics_error(&self) -> Option<MetricsError> {
        self.metrics_refused
            .load(Ordering::Relaxed)
            .then_some(MetricsError::AuthRequired)
    }

    /// `/health` is public: 200 is running; 503 is an engine that stopped
    /// serving (failed, or shutting down). There is no loading state to
    /// report: infernix binds its port before it loads the model
    /// (`apps/serve/main.cpp`) but serves only once the model is loaded and
    /// warmed, so while it loads a connection completes and the request
    /// hangs until the 2-second timeout — answered by nothing at all.
    async fn health_check(&self) -> EngineStatus {
        self.http.health("/health").await
    }

    async fn get_model_info(&self) -> ModelResolution {
        self.model.resolve(&self.http).await
    }

    async fn get_metrics(&self, retained: &RetentionScope) -> Option<EngineMetrics> {
        let response = self.http.get("/metrics").send().await.ok()?;
        let status = response.status();
        self.latch(status.as_u16());
        if !status.is_success() {
            return None;
        }
        let raw = parse_infernix(&response.text().await.ok()?)?;

        let warmup_out = retained.observe(&raw, &self.warmup);
        if warmup_out.just_transitioned {
            self.gen_rate.lock().await.reset();
            self.prompt_rate.lock().await.reset();
            *self.prev_spec.lock().await = None;
            tracing::info!(
                endpoint = %self.http.endpoint(),
                "warmup complete — steady-state metrics now reported"
            );
        }
        let parsed = &warmup_out.adjusted;

        let live = |name: &str| raw.counters.get(name).copied();
        let now = Instant::now();
        let tokens_per_sec = self
            .gen_rate
            .lock()
            .await
            .observe(live("infernix_generation_tokens_total"), now);
        let prompt_tokens_per_sec = self
            .prompt_rate
            .lock()
            .await
            .observe(live("infernix_prompt_tokens_total"), now);
        let (avg_tokens_per_sec, avg_prompt_tokens_per_sec) =
            retained.mean_rates(tokens_per_sec, prompt_tokens_per_sec);
        // After the rates: a lookup stalling toward the HTTP timeout must not
        // move their timestamps.
        let architecture = self.architecture(raw.gauge_sum(START_TIME)).await;
        let spec_live = {
            let mut prev = self.prev_spec.lock().await;
            let now = speculating(&raw)
                .then(|| {
                    spec_counter(&raw, "accepted_tokens").zip(spec_counter(&raw, "draft_tokens"))
                })
                .flatten();
            let live = spec_live_acceptance_rate(*prev, now);
            *prev = now;
            live
        };

        Some(engine_metrics(
            parsed,
            &raw,
            RateInputs {
                tokens_per_sec,
                avg_tokens_per_sec,
                prompt_tokens_per_sec,
                avg_prompt_tokens_per_sec,
                spec_acceptance_rate_live: spec_live,
            },
            architecture.as_deref(),
            warmup_out.warmup,
        ))
    }
}

#[derive(Debug, Default, Clone, Copy)]
struct RateInputs {
    tokens_per_sec: Option<f64>,
    avg_tokens_per_sec: Option<f64>,
    prompt_tokens_per_sec: Option<f64>,
    avg_prompt_tokens_per_sec: Option<f64>,
    spec_acceptance_rate_live: Option<f64>,
}

fn spec_counter(scrape: &ParsedMetrics, name: &str) -> Option<f64> {
    scrape
        .counters
        .get(&format!("infernix_spec_decode_{name}_total"))
        .copied()
}

/// Map one parsed infernix scrape onto the engine snapshot. `parsed` is the
/// scrape with the counters and histograms the model has retained in place
/// of the engine's own, `raw` the same scrape as read, which says whether
/// the server speculates now.
/// `architecture` is the loaded model's, which the KV figure needs.
/// `warmup` blanks the per-poll rates, and the figures read off what the
/// model retained, as on vLLM.
fn engine_metrics(
    parsed: &ParsedMetrics,
    raw: &ParsedMetrics,
    rates: RateInputs,
    architecture: Option<&str>,
    warmup: Warmup,
) -> EngineMetrics {
    let counter = |name: &str| parsed.counters.get(name).copied();
    let total = |name: &str| counter(name).map(|v| v.max(0.0) as u64);
    let gauge = |name: &str| parsed.gauge_sum(name).map(|v| v.max(0.0) as u64);

    let prompt_tokens = counter("infernix_prompt_tokens_total");
    let ttft_sum = counter(&format!("{TTFT}_sum"));

    // Prefix cache: prompt tokens supplied by cached checkpoints over all
    // prompt tokens — the two counters infernix's own vllm:prefix_cache_hits
    // and _queries lines are made of, and the token ratio vLLM reports.
    let prefix_cache_hit_rate = match (
        counter("infernix_prompt_tokens_cached_total"),
        prompt_tokens,
    ) {
        (Some(h), Some(q)) if q > 0.0 => Some(h / q * 100.0),
        _ => None,
    };

    // Per-request prefill throughput: prompt tokens per second of time to
    // first token, as vLLM derives it — and, as there, an approximation:
    // infernix counts a request's prompt tokens when it binds
    // (`engine_core.h`), a request that never reaches a first token
    // included, while the TTFT sum covers only those that did.
    let per_request_prompt_tps = match (prompt_tokens, ttft_sum) {
        (Some(p), Some(t)) if t > 0.0 => Some(p / t),
        _ => None,
    };

    // Speculative decoding, from the retained counters as vLLM reads its
    // own. `spec_decode_rounds_total` is vLLM's `num_drafts`: each request
    // adds one per verification round it drafted for (the per-lane
    // `speculative.rounds` the engine sums row by row), not one per batch.
    let spec = speculating(raw);
    let spec_draft = spec_counter(parsed, "draft_tokens").filter(|_| spec);
    let spec_accepted = spec_counter(parsed, "accepted_tokens").filter(|_| spec);
    let spec_drafts = spec_counter(parsed, "rounds").filter(|_| spec);

    // Per-request decode speed and its inverse, the time per output token:
    // decode tokens over the request-seconds of decode, both retained as
    // vLLM's TPOT histogram is.
    let (per_request_tps, tpot_ms) = match (counter(DECODE_TOKENS), counter(DECODE_REQUEST_SECONDS))
    {
        (Some(tokens), Some(seconds)) if tokens > 0.0 && seconds > 0.0 => {
            (Some(tokens / seconds), Some(seconds / tokens * 1000.0))
        }
        _ => (None, None),
    };

    let warming_up = warmup.warming_up();
    let blank = warmup.blanks_retained();
    let unless_warming = |value: Option<f64>| if blank { None } else { value };
    EngineMetrics {
        tokens_per_sec: rates.tokens_per_sec.filter(|_| !warming_up),
        avg_tokens_per_sec: unless_warming(rates.avg_tokens_per_sec),
        per_request_tps: unless_warming(per_request_tps),
        ttft_ms: unless_warming(mean_ms(ttft_sum, counter(&format!("{TTFT}_count")))),
        active_requests: gauge("infernix_requests_running"),
        queued_requests: gauge("infernix_requests_waiting"),
        kv_cache_percent: kv_cache_percent(parsed, architecture),
        kv_cache_is_estimated: false,
        // The retained count, as vLLM reports it: every request reaching its
        // first token observes TTFT once.
        total_requests: total(&format!("{TTFT}_count")),
        e2e_latency_ms: unless_warming(mean_ms(
            counter(&format!("{E2E}_sum")),
            counter(&format!("{E2E}_count")),
        )),
        prompt_tokens_per_sec: rates.prompt_tokens_per_sec.filter(|_| !warming_up),
        avg_prompt_tokens_per_sec: unless_warming(rates.avg_prompt_tokens_per_sec),
        per_request_prompt_tps: unless_warming(per_request_prompt_tps),
        swapped_requests: gauge("infernix_requests_paused"),
        prefix_cache_hit_rate,
        queue_time_ms: unless_warming(mean_ms(
            counter("infernix_request_queue_seconds_sum"),
            counter("infernix_request_queue_seconds_count"),
        )),
        inter_token_latency_ms: None,
        preemptions_total: total("infernix_preemptions_total"),
        total_prompt_tokens: prompt_tokens.map(|v| v as u64),
        total_generation_tokens: counter("infernix_generation_tokens_total").map(|v| v as u64),
        prefix_cache_queries_total: prompt_tokens.map(|v| v as u64),
        avg_batch_size: None,
        ttft_percentiles: unless_warming_with(blank, percentiles_ms(parsed, TTFT)),
        itl_percentiles: None,
        e2e_percentiles: unless_warming_with(blank, percentiles_ms(parsed, E2E)),
        ttft_goodput_pct: unless_warming(goodput_pct(parsed, TTFT, TTFT_SLO_MS)),
        itl_goodput_pct: None,
        e2e_goodput_pct: unless_warming(goodput_pct(parsed, E2E, E2E_SLO_MS)),
        ttft_buckets: unless_warming_with(blank, wire_buckets(parsed, TTFT)),
        itl_buckets: None,
        e2e_buckets: unless_warming_with(blank, wire_buckets(parsed, E2E)),
        tpot_ms: unless_warming(tpot_ms),
        tpot_percentiles: None,
        tpot_goodput_pct: None,
        tpot_buckets: None,
        spec_decode_draft_tokens_total: spec_draft.map(|v| v.max(0.0) as u64),
        spec_decode_accepted_tokens_total: spec_accepted.map(|v| v.max(0.0) as u64),
        spec_decode_drafts_total: spec_drafts.map(|v| v.max(0.0) as u64),
        spec_decode_acceptance_rate: spec_acceptance_rate(spec_accepted, spec_draft),
        spec_decode_acceptance_rate_live: rates.spec_acceptance_rate_live.filter(|_| !warming_up),
        spec_decode_mean_acceptance_length: spec_mean_acceptance_length(spec_accepted, spec_drafts),
        request_slots: None,
        experts_total: None,
        experts_on_gpu: None,
        expert_gpu_cache_mib: None,
        expert_host_ram_mib: None,
        warming_up,
    }
}

fn unless_warming_with<T>(blank: bool, value: Option<T>) -> Option<T> {
    if blank {
        None
    } else {
        value
    }
}

#[cfg(test)]
mod tests {
    use super::super::test_server::TestServer;
    use super::*;

    /// A scrape of a real infernix-serve (the KI-Gilde fork's HEAD at
    /// capture time, d8ce29b) on a DGX Spark, captured 2026-12-05 serving
    /// qwen4-35b-a3b with MTP and an int8 KV cache, idle after 963 requests.
    /// Verbatim, the appended `vllm:` lines included.
    const REAL: &str = include_str!("fixtures/infernix_metrics.txt");
    /// Its `/v1/models`.
    const MODELS: &str = include_str!("fixtures/infernix_v1_models.json");
    /// Its `/health`.
    const HEALTH: &str = include_str!("fixtures/infernix_health.json");
    /// The 401 a request without its API key gets.
    const NO_KEY: &str = include_str!("fixtures/infernix_no_key_401.json");
    /// The JSON view of `/metrics` (`?format=json`) of the same server, a
    /// later capture.
    const JSON_VIEW: &str = include_str!("fixtures/infernix_metrics.json");
    /// The architecture of the captured server's model.
    const QWEN4_EXP: &str = "Qwen4ExpForCausalLM";

    fn parsed_real() -> ParsedMetrics {
        parse_infernix(REAL).expect("fixture parses")
    }

    fn adapter(url: &str, api_key: Option<&str>) -> InfernixAdapter {
        InfernixAdapter::new(
            reqwest::Client::new(),
            url.into(),
            None,
            api_key.map(String::from),
        )
    }

    fn assert_close(got: Option<f64>, want: f64) {
        let got = got.expect("a value");
        assert!((got - want).abs() < 1e-9, "got {got}, want {want}");
    }

    /// The scrape parses whole: the untyped `vllm:` lines after the last
    /// histogram neither break it nor bleed into that histogram, every
    /// series the adapter reads arrives under its own name, and the `vllm:`
    /// lines are gone.
    #[test]
    fn the_real_scrape_parses_with_its_vllm_lines_appended() {
        let parsed = parsed_real();
        assert_eq!(
            parsed.counters.get("infernix_request_queue_seconds_count"),
            Some(&963.0)
        );
        let queue = &parsed.histograms["infernix_request_queue_seconds"];
        assert_eq!(queue.last(), Some(&(f64::INFINITY, 963.0)));
        for histogram in [TTFT, E2E] {
            assert_eq!(parsed.histograms[histogram].len(), 21, "{histogram}");
        }
        assert_eq!(parsed.gauge_sum("infernix_requests_running"), Some(0.0));
        assert_eq!(
            parsed.counters.get("infernix_spec_decode_rounds_total"),
            Some(&56_560.0)
        );
        assert_eq!(speculative_backend(&parsed), Some("mtp"));
        // The vllm: lines are dropped, the untyped *_total ones the shared
        // parser files as counters included.
        assert!(REAL.contains("vllm:spec_decode_num_drafts_total 56560"));
        assert!(parsed
            .counters
            .keys()
            .chain(parsed.gauges.keys())
            .chain(parsed.histograms.keys())
            .all(|name| !name.starts_with("vllm")));
    }

    /// A scrape that grows by one request per poll, with a compat `vllm:`
    /// draft counter beside it.
    fn scrape_with_compat_line(requests: u64, compat_drafts: u64) -> String {
        format!(
            "# TYPE infernix_time_to_first_token_seconds_count counter\n\
             infernix_time_to_first_token_seconds_count {requests}\n\
             # TYPE infernix_generation_tokens_total counter\n\
             infernix_generation_tokens_total {tokens}\n\
             vllm:spec_decode_num_drafts_total {compat_drafts}\n",
            tokens = requests * 100,
        )
    }

    /// The compat lines reach nothing, retention included: a dip in
    /// `vllm:spec_decode_num_drafts_total` alone, every infernix counter
    /// rising, is no restart.
    #[test]
    fn a_dip_in_a_vllm_compat_counter_is_no_restart() {
        let tracker = WarmupTracker::new(1, WARMUP_TRIGGER_KEY);
        let retained = RetentionScope::detached();
        let mut warming = Vec::new();
        for (requests, compat_drafts) in [(5, 100), (6, 110), (7, 120), (8, 50)] {
            let scrape =
                parse_infernix(&scrape_with_compat_line(requests, compat_drafts)).expect("parses");
            warming.push(retained.observe(&scrape, &tracker).warmup.warming_up());
        }
        assert_eq!(warming, [true, false, false, false]);
        assert!(!retained.engine_restarted());
    }

    /// The real scrape maps onto the fields of the groups infernix reports,
    /// each from its native series — the same figures its vllm: lines
    /// carry where both exist.
    #[test]
    fn the_real_fixture_maps_onto_the_fields_infernix_reports() {
        let parsed = parsed_real();
        let m = engine_metrics(
            &parsed,
            &parsed,
            RateInputs::default(),
            Some(QWEN4_EXP),
            Warmup::Over,
        );

        assert_eq!(m.active_requests, Some(0));
        assert_eq!(m.queued_requests, Some(0));
        assert_eq!(m.swapped_requests, Some(0));
        assert_eq!(m.preemptions_total, Some(0));
        assert_eq!(m.total_requests, Some(963));
        assert_close(m.ttft_ms, 18_208.582_332_760_005 / 963.0 * 1000.0);
        assert_close(m.e2e_latency_ms, 20_967.083_120_515_996 / 963.0 * 1000.0);
        assert_close(m.queue_time_ms, 3_865.416_402_345_999_4 / 963.0 * 1000.0);
        assert_close(
            m.per_request_prompt_tps,
            31_067_424.0 / 18_208.582_332_760_005,
        );
        assert_close(m.prefix_cache_hit_rate, 15_260_593.0 / 31_067_424.0 * 100.0);
        assert_eq!(m.prefix_cache_queries_total, Some(31_067_424));
        assert_eq!(m.total_prompt_tokens, Some(31_067_424));
        assert_eq!(m.total_generation_tokens, Some(132_912));
        // Idle: the raw pages read 100%; eviction cannot free 1118 of them,
        // 6.8%.
        assert_close(m.kv_cache_percent, (16_392.0 - 15_274.0) / 16_392.0 * 100.0);
        assert!((m.kv_cache_percent.unwrap() - 6.8).abs() < 0.05);
        assert!(!m.kv_cache_is_estimated);

        assert_eq!(m.spec_decode_draft_tokens_total, Some(147_088));
        assert_eq!(m.spec_decode_accepted_tokens_total, Some(74_904));
        assert_eq!(m.spec_decode_drafts_total, Some(56_560));
        assert_close(m.spec_decode_acceptance_rate, 74_904.0 / 147_088.0 * 100.0);
        assert_close(m.spec_decode_mean_acceptance_length, 74_904.0 / 56_560.0);

        let ttft = m.ttft_percentiles.expect("ttft percentiles");
        let (p50, p99) = (ttft.p50_ms.unwrap(), ttft.p99_ms.unwrap());
        assert!(p50 > 0.0 && p50 <= p99, "p50 {p50}, p99 {p99}");
        assert!(m.e2e_percentiles.is_some());
        assert!(m.ttft_goodput_pct.is_some() && m.e2e_goodput_pct.is_some());
        assert_eq!(m.ttft_buckets.expect("ttft buckets").len(), 21);
        assert_eq!(m.e2e_buckets.expect("e2e buckets").len(), 21);

        // Decode: 131949 tokens over Σ N × seconds of batch N, 2393.44
        // request-seconds — 55.1 tokens/s per request, 18.1 ms per token.
        assert_close(
            m.per_request_tps,
            131_949.0 / FIXTURE_DECODE_REQUEST_SECONDS,
        );
        assert_close(
            m.tpot_ms,
            FIXTURE_DECODE_REQUEST_SECONDS / 131_949.0 * 1000.0,
        );
        assert!((m.per_request_tps.unwrap() - 55.13).abs() < 0.01);
        assert!((m.tpot_ms.unwrap() - 18.139).abs() < 0.001);

        // No series measures these.
        assert_eq!(m.inter_token_latency_ms, None);
        assert!(m.itl_percentiles.is_none());
        assert!(m.tpot_percentiles.is_none());
        assert_eq!(m.avg_batch_size, None);
    }

    /// The fixture's `infernix_decode_batch_seconds_total`, each batch size's
    /// seconds times the batch size, summed by hand.
    const FIXTURE_DECODE_REQUEST_SECONDS: f64 = 176.890_757_657
        + 2.0 * 144.440_167_705
        + 3.0 * 10.968_257_872
        + 4.0 * 14.491_710_597
        + 5.0 * 126.452_405_891
        + 6.0 * 6.253_865_486
        + 7.0 * 11.437_101_172
        + 8.0 * 135.869_263_111;

    /// The request-seconds weigh each batch size's counter by its size —
    /// Σ N × seconds, 2393.44 on the fixture — and leave the gauge of the
    /// longest round per batch size out.
    #[test]
    fn decode_request_seconds_weigh_each_batch_by_its_size() {
        let parsed = parsed_real();
        let seconds = decode_request_seconds(&parsed).expect("decode counters");
        assert!(
            (seconds - FIXTURE_DECODE_REQUEST_SECONDS).abs() < 1e-6,
            "{seconds}"
        );
        assert!((seconds - 2_393.44).abs() < 0.01, "{seconds}");
        assert_eq!(
            parsed.counters.get(DECODE_REQUEST_SECONDS).copied(),
            Some(seconds)
        );
        // The batch label is the number of requests per round: Σ N × rounds
        // is the row rounds.
        let rounds = parsed
            .counter_by_label("infernix_decode_batch_rounds_total", "batch")
            .expect("rounds");
        let rows: f64 = rounds
            .iter()
            .map(|(n, r)| n.parse::<f64>().unwrap() * r)
            .sum();
        assert_eq!(
            parsed.counters.get("infernix_decode_row_rounds_total"),
            Some(&rows)
        );
        // The max-seconds gauges never count.
        assert!(parsed
            .gauges
            .contains_key("infernix_decode_batch_max_seconds"));
        assert_eq!(
            parsed.counter_by_label("infernix_decode_batch_max_seconds", "batch"),
            None
        );
    }

    /// A scrape of the decode counters alone, with the max-seconds gauge of
    /// the same label beside them.
    fn decode_scrape(tokens: u64, batch_seconds: &[(&str, f64)]) -> String {
        let mut body = format!(
            "# TYPE infernix_decode_tokens_total counter\n\
             infernix_decode_tokens_total {tokens}\n\
             # TYPE infernix_decode_batch_seconds_total counter\n"
        );
        for (batch, seconds) in batch_seconds {
            body.push_str(&format!(
                "infernix_decode_batch_seconds_total{{batch=\"{batch}\"}} {seconds}\n"
            ));
        }
        body.push_str("# TYPE infernix_decode_batch_max_seconds gauge\n");
        for (batch, _) in batch_seconds {
            body.push_str(&format!(
                "infernix_decode_batch_max_seconds{{batch=\"{batch}\"}} 1000\n"
            ));
        }
        body
    }

    fn decode_metrics(body: &str) -> EngineMetrics {
        let parsed = parse_infernix(body).expect("infernix scrape");
        engine_metrics(&parsed, &parsed, RateInputs::default(), None, Warmup::Over)
    }

    /// One request decoding alone for 2 s and two together for 1 s are 4
    /// request-seconds; 200 tokens over them are 50 tokens/s, 20 ms each.
    /// The 1000-second max gauges change nothing.
    #[test]
    fn per_request_decode_speed_is_tokens_over_request_seconds() {
        let m = decode_metrics(&decode_scrape(200, &[("1", 2.0), ("2", 1.0)]));
        assert_close(m.per_request_tps, 50.0);
        assert_close(m.tpot_ms, 20.0);
    }

    /// Nothing decoded yet — no tokens, or no decode time — is no speed,
    /// not zero or infinity; neither is a batch label that is no size.
    #[test]
    fn per_request_decode_speed_needs_tokens_and_time() {
        for body in [
            decode_scrape(0, &[("1", 2.0)]),
            decode_scrape(200, &[("1", 0.0), ("2", 0.0)]),
            decode_scrape(200, &[]),
            decode_scrape(200, &[("1", 2.0), ("many", 1.0)]),
            decode_scrape(200, &[("0", 2.0)]),
        ] {
            let m = decode_metrics(&body);
            assert_eq!(m.per_request_tps, None, "{body}");
            assert_eq!(m.tpot_ms, None, "{body}");
        }
    }

    #[test]
    fn per_request_decode_speed_counts_what_the_model_retained() {
        let tracker = WarmupTracker::new(0, WARMUP_TRIGGER_KEY);
        let retained = RetentionScope::detached();
        let before = parse_infernix(&decode_scrape(1_000, &[("1", 100.0)])).unwrap();
        assert!(retained.observe(&before, &tracker).just_transitioned);
        // Since then: 100 tokens, 1 s alone and 1 s in pairs, 3
        // request-seconds.
        let after = parse_infernix(&decode_scrape(1_100, &[("1", 101.0), ("2", 1.0)])).unwrap();
        let out = retained.observe(&after, &tracker);
        let m = engine_metrics(
            &out.adjusted,
            &after,
            RateInputs::default(),
            None,
            Warmup::Over,
        );
        assert_close(m.per_request_tps, 100.0 / 3.0);
        assert_close(m.tpot_ms, 30.0);
    }

    /// An idle engine scraped again and again: every parse of the same body
    /// yields the same derived counter, bit for bit, so no scrape
    /// reads a decrease as a restart. (The series come out of a
    /// `HashMap`; summed in iteration order the total moved by an ulp.)
    #[test]
    fn idle_scrapes_never_read_as_a_restart() {
        let tracker = WarmupTracker::new(0, WARMUP_TRIGGER_KEY);
        let retained = RetentionScope::detached();
        let mut bits = BTreeSet::new();
        for i in 0..200 {
            let scrape = parse_infernix(REAL).unwrap();
            bits.insert(scrape.counters[DECODE_REQUEST_SECONDS].to_bits());
            let out = retained.observe(&scrape, &tracker);
            assert!(
                i == 0 || !(out.warmup.warming_up() || out.just_transitioned),
                "scrape {i} read as a restart"
            );
        }
        assert_eq!(bits.len(), 1, "the derived counter varied between parses");
    }

    /// Every field the mapping fills belongs to a group infernix declares:
    /// holding the metrics to the declaration (`reported_only`) blanks
    /// nothing.
    #[test]
    fn the_mapping_fills_only_the_groups_infernix_declares() {
        let parsed = parsed_real();
        let rates = RateInputs {
            tokens_per_sec: Some(1.0),
            avg_tokens_per_sec: Some(1.0),
            prompt_tokens_per_sec: Some(1.0),
            avg_prompt_tokens_per_sec: Some(1.0),
            spec_acceptance_rate_live: Some(50.0),
        };
        let metrics = || engine_metrics(&parsed, &parsed, rates, Some(QWEN4_EXP), Warmup::Over);
        let filled = serde_json::to_value(metrics()).unwrap();
        let kept = serde_json::to_value(metrics().reported_only(&infernix_groups())).unwrap();
        assert_eq!(filled, kept);
    }

    /// `Infernix` on the wire, `infernix` in logs.
    #[test]
    fn the_engine_type_is_named_infernix() {
        assert_eq!(
            serde_json::to_value(EngineType::Infernix).unwrap(),
            "Infernix"
        );
        assert_eq!(EngineType::Infernix.to_string(), "infernix");
        assert_eq!(
            adapter("http://localhost:8080", None).engine_type(),
            EngineType::Infernix
        );
    }

    #[test]
    fn infernix_reports_every_group_but_batch_size_itl_and_tpot_percentiles() {
        let mut expected = MetricGroup::all();
        for group in [
            MetricGroup::BatchSize,
            MetricGroup::ItlMean,
            MetricGroup::ItlPercentiles,
            MetricGroup::TpotPercentiles,
            MetricGroup::RequestSlots,
            MetricGroup::ExpertPlacement,
        ] {
            expected.remove(&group);
        }
        assert_eq!(
            adapter("http://localhost:8080", None).metric_groups(),
            expected
        );
    }

    #[test]
    fn warmup_blanks_the_delta_figures_only() {
        let parsed = parsed_real();
        let rates = RateInputs {
            tokens_per_sec: Some(10.0),
            spec_acceptance_rate_live: Some(50.0),
            ..RateInputs::default()
        };
        let m = engine_metrics(&parsed, &parsed, rates, Some(QWEN4_EXP), Warmup::First);
        assert!(m.warming_up);
        assert_eq!(m.tokens_per_sec, None);
        assert_eq!(m.ttft_ms, None);
        assert_eq!(m.e2e_latency_ms, None);
        assert_eq!(m.queue_time_ms, None);
        assert_eq!(m.tpot_ms, None);
        assert_eq!(m.per_request_tps, None);
        assert!(m.ttft_percentiles.is_none() && m.ttft_buckets.is_none());
        assert_eq!(m.spec_decode_acceptance_rate_live, None);
        assert_eq!(m.total_requests, Some(963));
        assert_eq!(m.active_requests, Some(0));
        assert!(m.kv_cache_percent.is_some());
        assert!(m.prefix_cache_hit_rate.is_some());
        assert_eq!(m.spec_decode_drafts_total, Some(56_560));

        let again = engine_metrics(&parsed, &parsed, rates, Some(QWEN4_EXP), Warmup::Again);
        assert!(again.warming_up);
        assert_eq!(again.tokens_per_sec, None);
        assert_eq!(again.spec_decode_acceptance_rate_live, None);
        assert!(again.ttft_ms.is_some() && again.tpot_ms.is_some());
        assert!(again.ttft_percentiles.is_some() && again.ttft_buckets.is_some());
    }

    fn kv_scrape(used: u64, evictable: Option<u64>, capacity: u64) -> ParsedMetrics {
        let evictable = evictable
            .map(|e| format!("# TYPE infernix_prefix_cache_evictable_blocks gauge\ninfernix_prefix_cache_evictable_blocks {e}\n"))
            .unwrap_or_default();
        parse_infernix(&format!(
            "# TYPE infernix_device_kv_used_pages gauge\ninfernix_device_kv_used_pages {used}\n\
             # TYPE infernix_device_kv_capacity_pages gauge\ninfernix_device_kv_capacity_pages {capacity}\n\
             {evictable}"
        ))
        .expect("parses")
    }

    /// Where the used pages count the prefix cache's evictable blocks
    /// (qwen4_exp, qwen3_5 dense and MoE), the KV figure leaves them out,
    /// never reads below zero, and is not reported without the evictable
    /// count it needs — the raw pages alone read full on an idle server.
    #[test]
    fn kv_cache_leaves_out_evictable_blocks_where_used_pages_count_them() {
        for architecture in [QWEN4_EXP, "Qwen3_5ForCausalLM", "Qwen3_5MoeForCausalLM"] {
            let kv = |used, evictable, capacity| {
                kv_cache_percent(&kv_scrape(used, evictable, capacity), Some(architecture))
            };
            assert_close(kv(800, Some(300), 1000), 50.0);
            assert_close(kv(1000, Some(1000), 1000), 0.0);
            assert_close(kv(10, Some(20), 1000), 0.0);
            assert_eq!(kv(1000, None, 1000), None, "{architecture}");
            assert_eq!(kv(0, Some(0), 0), None, "{architecture}");
        }
    }

    /// inkling2's used pages already leave the evictable blocks out: they
    /// are read as they are, and subtracting again would count the prefix
    /// cache twice.
    #[test]
    fn kv_cache_reads_inkling2_used_pages_as_they_are() {
        let kv = |used, evictable, capacity| {
            kv_cache_percent(
                &kv_scrape(used, evictable, capacity),
                Some("Inkling2LoopForCausalLM"),
            )
        };
        assert_close(kv(800, Some(300), 1000), 80.0);
        assert_close(kv(800, None, 1000), 80.0);
        assert_close(kv(1200, Some(0), 1000), 100.0);
        assert_eq!(kv(0, Some(0), 0), None);
    }

    /// Without a known architecture there is no KV figure: not yet asked, a
    /// failed lookup, or an architecture this adapter does not know.
    #[test]
    fn kv_cache_fails_closed_without_a_known_architecture() {
        let scrape = kv_scrape(800, Some(300), 1000);
        assert_eq!(kv_cache_percent(&scrape, None), None);
        assert_eq!(kv_cache_percent(&scrape, Some("LlamaForCausalLM")), None);
        assert_eq!(kv_cache_percent(&scrape, Some("")), None);
        let real = parsed_real();
        let m = engine_metrics(&real, &real, RateInputs::default(), None, Warmup::Over);
        assert_eq!(m.kv_cache_percent, None);
    }

    /// The captured JSON view names the architecture; a body that is not
    /// that view names none.
    #[test]
    fn the_json_view_names_the_architecture() {
        const START: f64 = 1796467332.9477553;
        assert_eq!(
            architecture_of(JSON_VIEW, START).as_deref(),
            Some(QWEN4_EXP)
        );
        assert_eq!(architecture_of(REAL, START), None);
        assert_eq!(architecture_of(NO_KEY, START), None);
        assert_eq!(architecture_of(&json_view_started("", 1.0), 1.0), None);
        // Another server start's view is not this scrape's.
        assert_eq!(architecture_of(JSON_VIEW, START + 1.0), None);
        assert_eq!(
            architecture_of(JSON_VIEW, START + 1e-4).as_deref(),
            Some(QWEN4_EXP)
        );
        assert_eq!(
            architecture_of(
                r#"{"engine":{"architecture":"Qwen4ExpForCausalLM"}}"#,
                START
            ),
            None,
            "a view without live.start_time cannot be matched"
        );
    }

    fn spec_scrape(backend: &str, draft: u64) -> ParsedMetrics {
        parse_infernix(&format!(
            "# TYPE infernix_model_info gauge\n\
             infernix_model_info{{model_name=\"m\",speculative_backend=\"{backend}\",kv=\"int8\"}} 1\n\
             # TYPE infernix_spec_decode_rounds_total counter\ninfernix_spec_decode_rounds_total {rounds}\n\
             # TYPE infernix_spec_decode_draft_tokens_total counter\ninfernix_spec_decode_draft_tokens_total {draft}\n\
             # TYPE infernix_spec_decode_accepted_tokens_total counter\ninfernix_spec_decode_accepted_tokens_total {accepted}\n",
            rounds = draft / 2,
            accepted = draft / 4,
        ))
        .expect("parses")
    }

    /// infernix emits its spec counters at zero without a drafter. A
    /// backend of `none` with nothing drafted is a server that does not
    /// speculate — the fields stay empty and the panel says so — while a
    /// configured backend reads zero until it drafts, and drafted tokens
    /// (n-gram drafting) speak for themselves.
    #[test]
    fn zero_spec_counters_without_a_backend_mean_no_speculation() {
        let off = spec_scrape("none", 0);
        let m = engine_metrics(&off, &off, RateInputs::default(), None, Warmup::Over);
        assert_eq!(m.spec_decode_draft_tokens_total, None);
        assert_eq!(m.spec_decode_drafts_total, None);
        assert_eq!(m.spec_decode_acceptance_rate, None);

        let idle = spec_scrape("mtp", 0);
        let m = engine_metrics(&idle, &idle, RateInputs::default(), None, Warmup::Over);
        assert_eq!(m.spec_decode_draft_tokens_total, Some(0));
        assert_eq!(m.spec_decode_drafts_total, Some(0));
        assert_eq!(m.spec_decode_acceptance_rate, None);

        let ngram = spec_scrape("none", 40);
        let m = engine_metrics(&ngram, &ngram, RateInputs::default(), None, Warmup::Over);
        assert_eq!(m.spec_decode_draft_tokens_total, Some(40));
        assert_eq!(m.spec_decode_drafts_total, Some(20));
        assert_close(m.spec_decode_acceptance_rate, 25.0);
    }

    #[test]
    fn a_scrape_without_infernix_series_is_not_infernix() {
        assert!(parse_infernix(
            "# TYPE vllm:num_requests_running gauge\nvllm:num_requests_running 1\n"
        )
        .is_none());
        assert!(parse_infernix("").is_none());
    }

    #[test]
    fn only_a_refusal_or_an_answer_moves_the_latch() {
        assert_eq!(refusal_signal(200), Some(false));
        assert_eq!(refusal_signal(401), Some(true));
        assert_eq!(refusal_signal(403), Some(true));
        assert_eq!(refusal_signal(404), None);
        assert_eq!(refusal_signal(503), None);
    }

    /// A refused key is `metrics_error: AuthRequired` — never metrics off,
    /// which infernix has no flag for — until `/metrics` answers again; an
    /// answer that is neither leaves it as it was. Every request carries
    /// the configured key.
    #[tokio::test]
    async fn a_refused_key_is_auth_required_until_metrics_answer() {
        let retained = RetentionScope::detached();
        use std::sync::atomic::AtomicU16;
        use std::sync::Arc;

        let status = Arc::new(AtomicU16::new(401));
        let answer = status.clone();
        let server =
            TestServer::start(
                move |r| match (r.path.as_str(), answer.load(Ordering::SeqCst)) {
                    ("/metrics", 200) => (200, REAL.to_string()),
                    ("/metrics", 401) => (401, NO_KEY.to_string()),
                    ("/metrics", code) => (code, String::new()),
                    _ => (404, String::new()),
                },
            )
            .await;
        let adapter = adapter(&server.url, Some("wrong"));
        assert_eq!(adapter.metrics_error(), None);

        assert!(adapter.get_metrics(&retained).await.is_none());
        assert_eq!(adapter.metrics_error(), Some(MetricsError::AuthRequired));
        assert!(!adapter.metrics_off());
        assert_eq!(adapter.metrics_launch_flag(), None);

        status.store(503, Ordering::SeqCst);
        assert!(adapter.get_metrics(&retained).await.is_none());
        assert_eq!(adapter.metrics_error(), Some(MetricsError::AuthRequired));

        status.store(200, Ordering::SeqCst);
        assert!(adapter.get_metrics(&retained).await.is_some());
        assert_eq!(adapter.metrics_error(), None);

        assert!(server
            .requests()
            .iter()
            .all(|r| r.authorization.as_deref() == Some("Bearer wrong")));
    }

    #[tokio::test]
    async fn health_is_running_on_200_and_an_error_on_503() {
        let server = TestServer::start(|r| match r.path.as_str() {
            "/health" => (200, HEALTH.to_string()),
            _ => (404, String::new()),
        })
        .await;
        assert_eq!(
            adapter(&server.url, None).health_check().await,
            EngineStatus::Running
        );

        let server = TestServer::start(|_| (503, r#"{"status":"unavailable"}"#.to_string())).await;
        assert_eq!(
            adapter(&server.url, None).health_check().await,
            EngineStatus::Error("HTTP 503 Service Unavailable".into())
        );
    }

    /// The model is the id `/v1/models` lists. Its provider comes only from
    /// a hub-cache path the launch loaded, never from the served name.
    #[tokio::test]
    async fn the_model_is_v1_models_id_and_its_org_only_a_hub_repo() {
        let server = TestServer::start(|r| match r.path.as_str() {
            "/v1/models" => (200, MODELS.to_string()),
            _ => (404, String::new()),
        })
        .await;
        let model = adapter(&server.url, None).get_model_info().await;
        assert_eq!(model.metadata_error, None);
        let model = model.model.expect("a model");
        assert_eq!(model.name, "qwen4-35b-a3b");
        assert_eq!(model.hf_org, None);

        let hub = adapter(&server.url, None).with_hf_repo(Some(
            "/hub/models--Qwen--Qwen4-35B-A3B/snapshots/abc/model.infernix".into(),
        ));
        let model = hub.get_model_info().await.model.expect("a model");
        assert_eq!(model.name, "qwen4-35b-a3b");
        assert_eq!(model.hf_org.as_deref(), Some("Qwen"));
    }

    /// `/v1/models` is behind the key too: refused, the command-line
    /// `--model-id` stands in, with `AuthRequired` beside it.
    #[tokio::test]
    async fn a_refused_models_route_falls_back_to_the_model_id() {
        let server = TestServer::start(|_| (401, NO_KEY.to_string())).await;
        let adapter = InfernixAdapter::new(
            reqwest::Client::new(),
            server.url.clone(),
            Some("qwen4-35b-a3b".into()),
            None,
        );
        let model = adapter.get_model_info().await;
        assert_eq!(
            model.metadata_error,
            Some(super::super::ModelMetadataError::AuthRequired)
        );
        assert_eq!(model.model.expect("the fallback").name, "qwen4-35b-a3b");
    }

    /// A scrape that grows by one request and `tokens` generated tokens per
    /// poll.
    fn growing_scrape(requests: u64, tokens: u64) -> String {
        format!(
            "# TYPE infernix_time_to_first_token_seconds histogram\n\
             infernix_time_to_first_token_seconds_bucket{{le=\"0.5\"}} {requests}\n\
             infernix_time_to_first_token_seconds_bucket{{le=\"+Inf\"}} {requests}\n\
             infernix_time_to_first_token_seconds_sum {sum}\n\
             infernix_time_to_first_token_seconds_count {requests}\n\
             # TYPE infernix_generation_tokens_total counter\n\
             infernix_generation_tokens_total {tokens}\n\
             # TYPE infernix_requests_running gauge\n\
             infernix_requests_running 1\n",
            sum = requests as f64 * 0.1,
        )
    }

    #[tokio::test]
    async fn warmup_ends_on_infernix_requests_and_restarts_with_the_server() {
        let retained = RetentionScope::detached();
        use std::sync::atomic::AtomicUsize;

        const SCRAPES: [(u64, u64); 6] = [
            (5, 1_000),
            (6, 1_100),
            (7, 1_350),
            (0, 0),
            (1, 50),
            (3, 250),
        ];
        let polls = AtomicUsize::new(0);
        let server = TestServer::start(move |r| {
            if r.path != "/metrics" {
                return (404, String::new());
            }
            let (requests, tokens) = SCRAPES[polls.fetch_add(1, Ordering::SeqCst)];
            (200, growing_scrape(requests, tokens))
        })
        .await;
        let mut adapter = adapter(&server.url, None);
        adapter.warmup = WarmupTracker::new(1, WARMUP_TRIGGER_KEY);

        let first = adapter.get_metrics(&retained).await.expect("metrics");
        assert!(first.warming_up);
        assert_eq!(first.total_requests, Some(0));
        assert_eq!(first.total_generation_tokens, Some(0));

        let second = adapter.get_metrics(&retained).await.expect("metrics");
        assert!(!second.warming_up, "warmup ends after one request");
        assert_eq!(second.total_generation_tokens, Some(0));

        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        let third = adapter.get_metrics(&retained).await.expect("metrics");
        assert!(!third.warming_up);
        assert_eq!(third.total_requests, Some(1));
        assert_eq!(third.total_generation_tokens, Some(1_350 - 1_100));
        assert!(third.tokens_per_sec.is_some_and(|tps| tps > 0.0));
        assert!(third.ttft_ms.is_some_and(|ms| ms > 0.0));

        let restarted = adapter.get_metrics(&retained).await.expect("metrics");
        assert!(restarted.warming_up, "a restart warms up again");
        assert_eq!(restarted.total_requests, Some(1));
        assert_eq!(restarted.total_generation_tokens, Some(250));
        assert_eq!(restarted.tokens_per_sec, None);

        // The new server's warmup request is past, and its next two count.
        let warmed = adapter.get_metrics(&retained).await.expect("metrics");
        assert!(!warmed.warming_up);
        let adding = adapter.get_metrics(&retained).await.expect("metrics");
        assert_eq!(adding.total_requests, Some(3));
        assert_eq!(adding.total_generation_tokens, Some(250 + 200));
    }

    /// A scrape with the KV gauges, used 800 of 1000 pages with 300
    /// evictable, from the server started at `start`.
    fn started_scrape(start: f64) -> String {
        format!(
            "# TYPE {START_TIME} gauge\n{START_TIME} {start}\n\
             # TYPE infernix_device_kv_used_pages gauge\ninfernix_device_kv_used_pages 800\n\
             # TYPE infernix_device_kv_capacity_pages gauge\ninfernix_device_kv_capacity_pages 1000\n\
             # TYPE infernix_prefix_cache_evictable_blocks gauge\n\
             infernix_prefix_cache_evictable_blocks 300\n"
        )
    }

    /// The JSON view of a server started at `start` whose model is
    /// `architecture`.
    fn json_view_started(architecture: &str, start: f64) -> String {
        format!(
            r#"{{"schema":"infernix.telemetry/1","engine":{{"name":"infernix","architecture":"{architecture}"}},"live":{{"start_time":{start}}}}}"#
        )
    }

    /// A server whose scrape and JSON view the test changes as it goes: the
    /// start time, the architecture, and the JSON view's status.
    struct Moving {
        start: std::sync::Mutex<f64>,
        /// The start time the JSON view reports; follows `start` unless a
        /// test pins it (a restart between the two requests).
        json_start: std::sync::Mutex<Option<f64>>,
        architecture: std::sync::Mutex<&'static str>,
        json_status: std::sync::atomic::AtomicU16,
    }

    async fn moving_server(
        architecture: &'static str,
        json_status: u16,
    ) -> (TestServer, std::sync::Arc<Moving>) {
        let state = std::sync::Arc::new(Moving {
            start: std::sync::Mutex::new(1.0),
            json_start: std::sync::Mutex::new(None),
            architecture: std::sync::Mutex::new(architecture),
            json_status: std::sync::atomic::AtomicU16::new(json_status),
        });
        let answer = state.clone();
        let server = TestServer::start(move |r| match r.path.as_str() {
            "/metrics" => (200, started_scrape(*answer.start.lock().unwrap())),
            METRICS_JSON => match answer.json_status.load(Ordering::SeqCst) {
                200 => (
                    200,
                    json_view_started(
                        &answer.architecture.lock().unwrap(),
                        answer
                            .json_start
                            .lock()
                            .unwrap()
                            .unwrap_or(*answer.start.lock().unwrap()),
                    ),
                ),
                401 => (401, NO_KEY.to_string()),
                status => (status, String::new()),
            },
            _ => (404, String::new()),
        })
        .await;
        (server, state)
    }

    fn json_requests(server: &TestServer) -> usize {
        server
            .requests()
            .iter()
            .filter(|r| r.path == METRICS_JSON)
            .count()
    }

    async fn kv(adapter: &InfernixAdapter) -> Option<f64> {
        let retained = RetentionScope::detached();
        adapter
            .get_metrics(&retained)
            .await
            .expect("metrics")
            .kv_cache_percent
    }

    /// The architecture is asked of the JSON view once per server start,
    /// with the endpoint's key: polls of the same server reuse it, and a new
    /// start time — a restart, maybe another model — asks again.
    #[tokio::test]
    async fn the_architecture_is_read_once_per_server_start() {
        let (server, state) = moving_server(QWEN4_EXP, 200).await;
        let adapter = adapter(&server.url, Some("k"));

        assert_close(kv(&adapter).await, 50.0);
        assert_close(kv(&adapter).await, 50.0);
        assert_eq!(json_requests(&server), 1);

        *state.start.lock().unwrap() = 2.0;
        *state.architecture.lock().unwrap() = "Inkling2LoopForCausalLM";
        assert_close(kv(&adapter).await, 80.0);
        assert_close(kv(&adapter).await, 80.0);
        assert_eq!(json_requests(&server), 2);

        // An architecture this adapter does not know is an answer too: no
        // KV figure, and no lookup every poll.
        *state.start.lock().unwrap() = 3.0;
        *state.architecture.lock().unwrap() = "LlamaForCausalLM";
        assert_eq!(kv(&adapter).await, None);
        assert_eq!(kv(&adapter).await, None);
        assert_eq!(json_requests(&server), 3);

        assert!(server
            .requests()
            .iter()
            .all(|r| r.authorization.as_deref() == Some("Bearer k")));
    }

    /// A failed lookup leaves the KV figure blank and is not repeated every
    /// poll: it is asked again a minute later, or at once for a new server
    /// start.
    #[tokio::test]
    async fn a_failed_architecture_lookup_blanks_kv_and_backs_off() {
        let (server, state) = moving_server(QWEN4_EXP, 401).await;
        let adapter = adapter(&server.url, None);

        assert_eq!(kv(&adapter).await, None);
        assert_eq!(kv(&adapter).await, None);
        assert_eq!(json_requests(&server), 1);

        // A new start asks at once.
        state.json_status.store(200, Ordering::SeqCst);
        *state.start.lock().unwrap() = 2.0;
        assert_close(kv(&adapter).await, 50.0);
        assert_eq!(json_requests(&server), 2);

        // A server whose view is not there (404, an older release) is asked
        // again once the retry interval has passed.
        state.json_status.store(404, Ordering::SeqCst);
        *state.start.lock().unwrap() = 3.0;
        assert_eq!(kv(&adapter).await, None);
        assert_eq!(kv(&adapter).await, None);
        assert_eq!(json_requests(&server), 3);
        state.json_status.store(200, Ordering::SeqCst);
        adapter.architecture.lock().await.failed_at =
            Some(Instant::now() - ARCHITECTURE_LOOKUP_RETRY);
        assert_close(kv(&adapter).await, 50.0);
        assert_eq!(json_requests(&server), 4);
    }

    /// A JSON view of another server start than the scrape's — a restart
    /// between the two requests — is a failed lookup: no architecture is
    /// kept for that start time, and the lookup is retried.
    #[tokio::test]
    async fn a_json_view_of_another_start_is_not_used() {
        let (server, state) = moving_server(QWEN4_EXP, 200).await;
        let adapter = adapter(&server.url, None);

        *state.json_start.lock().unwrap() = Some(99.0);
        assert_eq!(kv(&adapter).await, None);
        assert_eq!(kv(&adapter).await, None);
        assert_eq!(json_requests(&server), 1, "backs off like any failure");

        // Retried once the interval has passed, and used once it matches.
        *state.json_start.lock().unwrap() = None;
        adapter.architecture.lock().await.failed_at =
            Some(Instant::now() - ARCHITECTURE_LOOKUP_RETRY);
        assert_close(kv(&adapter).await, 50.0);
        assert_close(kv(&adapter).await, 50.0);
        assert_eq!(json_requests(&server), 2);
    }

    /// A scrape without a start time cannot key the lookup: no request for
    /// the JSON view and no KV figure.
    #[tokio::test]
    async fn a_scrape_without_a_start_time_does_no_lookup() {
        let server = TestServer::start(|r| match r.path.as_str() {
            "/metrics" => (
                200,
                started_scrape(1.0).replace(START_TIME, "infernix_other_gauge"),
            ),
            METRICS_JSON => (200, json_view_started(QWEN4_EXP, 1.0)),
            _ => (404, String::new()),
        })
        .await;
        let adapter = adapter(&server.url, None);
        assert_eq!(kv(&adapter).await, None);
        assert_eq!(kv(&adapter).await, None);
        assert_eq!(json_requests(&server), 0);
    }

    /// The captured server end to end: its scrape and its JSON view read
    /// 6.8% idle.
    #[tokio::test]
    async fn the_captured_server_reads_its_idle_kv() {
        let server = TestServer::start(|r| match r.path.as_str() {
            "/metrics" => (200, REAL.to_string()),
            METRICS_JSON => (200, JSON_VIEW.to_string()),
            _ => (404, String::new()),
        })
        .await;
        let kv = kv(&adapter(&server.url, None)).await.expect("a KV figure");
        assert!((kv - 6.8).abs() < 0.05, "{kv}");
    }

    /// The probe: `/health` with a JSON `status`, and a `/metrics` that is
    /// infernix's — carrying `infernix_model_info`, or refusing the key the
    /// way infernix does. llama-server's `/health` reads the same, so its
    /// `/metrics` (another engine's series, 501 without `--metrics`, or its
    /// own refusal) must not pass.
    #[tokio::test]
    async fn identify_needs_infernix_metrics_or_its_refusal() {
        const LLAMACPP_METRICS: &str = include_str!("fixtures/llamacpp_metrics.txt");
        const LLAMACPP_401: &str = include_str!("fixtures/llamacpp_metrics_no_key_401.json");
        let cases: [(&str, u16, &str, bool); 6] = [
            ("infernix", 200, REAL, true),
            ("infernix, keyed", 401, NO_KEY, true),
            ("llama-server", 200, LLAMACPP_METRICS, false),
            ("llama-server, keyed", 401, LLAMACPP_401, false),
            ("llama-server without --metrics", 501, "", false),
            ("no /metrics", 404, "", false),
        ];
        for (name, status, body, expected) in cases {
            let server = TestServer::start(move |r| match r.path.as_str() {
                "/health" => (200, HEALTH.to_string()),
                "/metrics" => (status, body.to_string()),
                _ => (404, String::new()),
            })
            .await;
            let http = EngineHttp::new(reqwest::Client::new(), server.url.clone(), None);
            assert_eq!(identify(&http).await, expected, "{name}");
        }

        // vLLM's /health answers 200 with an empty body.
        let server = TestServer::start(|r| match r.path.as_str() {
            "/metrics" => (200, REAL.to_string()),
            _ => (200, String::new()),
        })
        .await;
        let http = EngineHttp::new(reqwest::Client::new(), server.url.clone(), None);
        assert!(!identify(&http).await);
    }
}
