//! TensorFold's server, `tensorfold-native serve` (github.com/ashhart/TensorFold).
//!
//! What v1.4.2 answers, every reply naming its server `Server: TensorFold`:
//! `GET /health` is a 200 that names the model, its lanes, memory and
//! version, or only `{"status": "ok"}` once a key is configured; a 503
//! `{"status": "unavailable"}` while the engine is parked, reloading or
//! switching models; `/v1/models` lists the model, `owned_by: "tensorfold"`;
//! `/v1/metrics` is Prometheus text under a `tensorfold:` prefix, mounted on
//! every launch. With `--api-key`, `--api-key-file` or `TENSORFOLD_API_KEY`
//! every route but `/health` needs a bearer key (`--metrics-open` frees the
//! metrics route), and a refused scrape is the dashboard missing the key,
//! never metrics off.
//!
//! Each poll reads `/v1/metrics` and nothing else. The request and token
//! counters (`generation_tokens_total`, `prompt_tokens_total`) move when a
//! request finishes; the scheduler's `scheduler_tokens_total{mode}` counts
//! each token as it is decoded or prefilled, so the live rates are read off
//! it (`WorkRates`). Only an engine on the shared lane host publishes the
//! scheduler's counters: a family round planner, Flash Next's host among
//! them, does not, and its rates are read off the finished requests, over
//! the seconds they decoded and prefilled (`FinishedRates`). A key-gated
//! launch and an open one read the same: the live block of the open
//! `/health` is not used.
//!
//! **Idle unload.** An engine started with `--idle-unload` parks its model
//! when idle and reloads it on the next request; the dashboard's polling
//! does not keep it loaded. Parked, `/health` is a 503, `engine_parked` reads
//! 1, and the scrape drops the engine's own families — the scheduler, the
//! requests running and waiting, the KV cache, the prompt cache — while the
//! finish-time counters carry on across the reload. A parked engine reads as
//! running and idle: rates and requests 0, the families it dropped at their
//! last values, no restart. One family comes back from zero instead, the
//! prompt cache's misses, which are counted per load: each scrape drops it,
//! since falling at the reload it would read as a restart.

use super::common::{
    spec_acceptance_rate, spec_live_acceptance_rate, warmup_skip_from_env, EngineHttp,
};
use super::finished_rates::{Finished, FinishedRates};
use super::histogram::{goodput_pct, mean_ms, percentiles_ms, wire_buckets};
use super::model_info::ModelResolver;
use super::prometheus::{parse_prometheus_text, ParsedMetrics};
use super::retention::RetentionScope;
use super::warmup::{Warmup, WarmupTracker};
use super::{
    EngineAdapter, EngineMetrics, EngineStatus, EngineType, MetricGroup, MetricsError,
    ModelResolution, E2E_SLO_MS, TPOT_SLO_MS, TTFT_SLO_MS,
};
use async_trait::async_trait;
use std::collections::{BTreeSet, HashMap};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;
use tokio::sync::Mutex;

/// The port `tensorfold serve` listens on without `--port`.
pub const DEFAULT_PORT: u16 = 8080;

const METRICS_PATH: &str = "/v1/metrics";

/// One observation per request that reached its first token: the request
/// total, and the counter warmup progress is measured on.
const REQUESTS: &str = "tensorfold_time_to_first_token_seconds_count";
/// Prompt tokens of finished requests, those read from a kept prompt state
/// included.
const PROMPT_TOKENS: &str = "tensorfold_prompt_tokens_total";
const GENERATION_TOKENS: &str = "tensorfold_generation_tokens_total";
/// Prompt tokens served from a kept prompt state, published only by an
/// engine that keeps them (`--prompt-cache-gib`).
const CACHED_TOKENS: &str = "tensorfold_prompt_tokens_cached_total";
/// Tokens as the scheduler works them, by `mode`: `decode` (each generated
/// token after a request's first), `prefill_compute` and `prefill_cache`.
const SCHEDULER_TOKENS: &str = "tensorfold_scheduler_tokens_total";
const RUNNING: &str = "tensorfold_requests_running";
const WAITING: &str = "tensorfold_requests_waiting";
/// Each KV pool's occupancy, a fraction; mirrored per stream under vLLM's
/// name.
const KV_USAGE: &str = "tensorfold_kv_cache_usage_ratio";
const KV_USAGE_MIRROR: &str = "tensorfold_kv_cache_usage_perc";
/// The requests the engine runs side by side, its `--parallel`.
const LANES: &str = "tensorfold_lanes";
/// MTP drafts, with the vLLM-named mirrors as fallbacks.
const DRAFTED: [&str; 2] = [
    "tensorfold_mtp_drafted_total",
    "tensorfold_spec_decode_num_draft_tokens_total",
];
const ACCEPTED: [&str; 2] = [
    "tensorfold_mtp_accepted_total",
    "tensorfold_spec_decode_num_accepted_tokens_total",
];
/// Published where the engine counts preemptions.
const PREEMPTIONS: &str = "tensorfold_preemptions_total";
/// The seconds the finished requests spent prefilling their prompts.
const PREFILL_SECONDS: &str = "tensorfold_request_prefill_seconds_sum";
/// The seconds each finished request spent decoding: with the prefill's,
/// the time it was in service, the queue left out.
const DECODE: &str = "tensorfold_request_decode_seconds";
const TTFT: &str = "tensorfold_time_to_first_token_seconds";
const E2E: &str = "tensorfold_request_latency_seconds";
const TPOT: &str = "tensorfold_request_time_per_output_token_seconds";
/// Published only with `TENSORFOLD_PHASE_METRICS=1`.
const QUEUE: &str = "tensorfold_request_queue_seconds";
/// The prompt cache's misses by reason, which the engine counts per model
/// load: dropped while parked, then back from zero at the first miss after
/// the reload. Below its last value, it would read as a restart.
const PROMPT_CACHE_MISSES: &str = "tensorfold_prompt_cache_miss_total";

/// What every TensorFold engine reports. Never `BatchSize`: tokens per decode
/// round is draft acceptance, not a batch size. Never `ItlMean` or
/// `ItlPercentiles`: there is no inter-token histogram but time per output
/// token, TPOT's. `Throughput`, `QueueTime`, `PrefixCache` and
/// `Preemptions` join once a scrape shows their families (`Seen`).
fn tensorfold_groups(seen: Seen) -> BTreeSet<MetricGroup> {
    let mut groups = BTreeSet::from([
        MetricGroup::ActiveRequests,
        MetricGroup::RequestTotal,
        MetricGroup::KvCache,
        MetricGroup::SpeculativeDecoding,
        MetricGroup::TtftMean,
        MetricGroup::TtftPercentiles,
        MetricGroup::TtftTail,
        MetricGroup::E2eMean,
        MetricGroup::E2ePercentiles,
        MetricGroup::TpotMean,
        MetricGroup::TpotPercentiles,
        MetricGroup::RequestSlots,
    ]);
    for (shown, group) in [
        (seen.throughput, MetricGroup::Throughput),
        (seen.queue, MetricGroup::QueueTime),
        (seen.prefix_cache, MetricGroup::PrefixCache),
        (seen.preemptions, MetricGroup::Preemptions),
    ] {
        if shown {
            groups.insert(group);
        }
    }
    groups
}

/// The optional families the engine's scrapes have shown, each counter a
/// scrape leaves out read as it last stood (`TensorFoldAdapter::read`): a
/// source of token rates, the scheduler's or the finished requests'
/// (`Rates`), and the families of the launch (`TENSORFOLD_PHASE_METRICS`,
/// `--prompt-cache-gib`).
#[derive(Debug, Default, Clone, Copy, PartialEq)]
struct Seen {
    throughput: bool,
    queue: bool,
    prefix_cache: bool,
    preemptions: bool,
}

impl Seen {
    fn of(raw: &ParsedMetrics) -> Self {
        Self {
            throughput: raw.counters.contains_key(SCHEDULER_TOKENS) || finished(raw).is_some(),
            queue: raw.histograms.contains_key(QUEUE)
                || raw.counters.contains_key(&format!("{QUEUE}_count")),
            prefix_cache: raw.counters.contains_key(CACHED_TOKENS),
            preemptions: raw.counters.contains_key(PREEMPTIONS),
        }
    }
}

/// Whether the scrape is of a loaded engine: `requests_running` is the
/// engine's own family, dropped while it is parked and while it unloads.
fn loaded(raw: &ParsedMetrics) -> bool {
    raw.gauges.contains_key(RUNNING)
}

/// The finished requests' counters, which every launch publishes, parked
/// too: `None` for a scrape without them.
fn finished(raw: &ParsedMetrics) -> Option<Finished> {
    let counter = |name: &str| raw.counters.get(name).copied();
    Some(Finished {
        generation: counter(GENERATION_TOKENS)?,
        prompt: counter(PROMPT_TOKENS).unwrap_or(0.0),
        service_seconds: counter(&format!("{DECODE}_sum")).unwrap_or(0.0)
            + counter(PREFILL_SECONDS).unwrap_or(0.0),
        requests: counter(&format!("{DECODE}_count"))?,
    })
}

/// The scheduler's token counters: decoded, and prompt tokens prefilled or
/// read from a kept prompt state. `None` without the scheduler's family,
/// which only a shared-lane engine publishes.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Scheduled {
    decode: f64,
    prompt: f64,
}

impl Scheduled {
    fn of(raw: &ParsedMetrics) -> Option<Self> {
        let modes = raw.counter_by_label(SCHEDULER_TOKENS, "mode")?;
        let mode = |name: &str| modes.get(name).copied().unwrap_or(0.0);
        Some(Self {
            decode: modes.get("decode").copied()?,
            prompt: mode("prefill_compute") + mode("prefill_cache"),
        })
    }
}

/// One loaded poll as the rates see it.
#[derive(Debug, Clone, Copy)]
struct Poll {
    at: Instant,
    work: Scheduled,
    running: f64,
}

/// What one poll's rates are: the live generation and prompt rates, and
/// what the poll adds to the model's means, each rate with the seconds it
/// held, `(seconds, rate)`.
#[derive(Debug, Default, Clone, PartialEq)]
struct TokenRates {
    generation: Option<f64>,
    prompt: Option<f64>,
    generation_means: Vec<(f64, f64)>,
    prompt_mean: Option<(f64, f64)>,
}

/// The token rates off the scheduler's counters, poll to poll.
///
/// The live rate is the tokens decoded since the last poll over the seconds
/// since. The mean is the tokens over the seconds requests were decoding:
/// a poll with requests running at both ends ran all its seconds; one that
/// saw requests start or end ran only part, as long as its tokens took at
/// the pace of the last poll whose requests ran throughout at one count
/// (`steady`). The poll that saw requests start waits for that pace: a
/// request's first second is no measure of its speed.
#[derive(Debug, Default)]
struct WorkRates {
    last: Option<Poll>,
    steady: Option<f64>,
    /// The tokens and seconds of a poll that saw requests start, until a
    /// pace says how long they took.
    opening: Option<(f64, f64)>,
}

impl WorkRates {
    fn observe(&mut self, raw: &ParsedMetrics, now: Instant) -> TokenRates {
        if !loaded(raw) {
            // Parked: nothing runs, and the counters carry on where they
            // stood once the model is back.
            if let Some(last) = &mut self.last {
                last.at = now;
            }
            return TokenRates {
                generation: Some(0.0),
                prompt: Some(0.0),
                generation_means: self.opening.take().into_iter().map(mean).collect(),
                prompt_mean: None,
            };
        }
        let Some(work) = Scheduled::of(raw) else {
            *self = Self::default();
            return TokenRates::default();
        };
        let running = raw.gauge_sum(RUNNING).unwrap_or(0.0);
        let Some(last) = self.last.replace(Poll {
            at: now,
            work,
            running,
        }) else {
            return TokenRates::default();
        };
        let seconds = now.duration_since(last.at).as_secs_f64();
        let decoded = work.decode - last.work.decode;
        let prompted = work.prompt - last.work.prompt;
        if seconds <= 0.0 {
            return TokenRates::default();
        }

        let mut served = Vec::new();
        if decoded > 0.0 {
            let paced = |steady: Option<f64>, tokens: f64, seconds: f64| {
                steady.map_or(seconds, |rate| seconds.min(tokens / rate))
            };
            match (last.running > 0.0, running > 0.0) {
                (true, true) => {
                    if last.running == running {
                        self.steady = Some(decoded / seconds);
                    }
                    if let Some((tokens, held)) = self.opening.take() {
                        served.push((tokens, paced(self.steady, tokens, held)));
                    }
                    served.push((decoded, seconds));
                }
                (false, true) => served.extend(self.opening.replace((decoded, seconds))),
                (true, false) => {
                    served.extend(self.opening.take());
                    served.push((decoded, paced(self.steady, decoded, seconds)));
                }
                (false, false) => {
                    served.extend(self.opening.take());
                    served.push((decoded, seconds));
                }
            }
        }
        TokenRates {
            generation: Some(decoded / seconds),
            prompt: Some(prompted / seconds),
            generation_means: served.into_iter().map(mean).collect(),
            prompt_mean: Some((seconds, prompted / seconds)),
        }
    }
}

/// Tokens and the seconds they took, as a rate and the seconds it held.
fn mean((tokens, seconds): (f64, f64)) -> (f64, f64) {
    (seconds, tokens / seconds)
}

/// A launch's token rates: off the scheduler's counters where its scrapes
/// have shown them (`WorkRates`), else off the finished requests'
/// (`FinishedRates`), which count a request's tokens as it finishes, over
/// the seconds it was in service.
#[derive(Debug, Default)]
struct Rates {
    work: WorkRates,
    finished: FinishedRates,
}

impl Rates {
    /// `raw` carries the counters a parked engine's scrape leaves out, as
    /// they last stood.
    fn observe(&mut self, raw: &ParsedMetrics, now: Instant) -> TokenRates {
        if raw.counters.contains_key(SCHEDULER_TOKENS) {
            return self.work.observe(raw, now);
        }
        let Some(finished) = finished(raw) else {
            return TokenRates::default();
        };
        // The request gauges are live, and a parked engine runs nothing.
        let busy = [RUNNING, WAITING]
            .iter()
            .any(|gauge| raw.gauge_sum(gauge).is_some_and(|n| n > 0.0));
        let rates = self.finished.observe(finished, Some(busy), now);
        let held = |rate: Option<f64>| rate.map(|rate| (rates.serving_seconds, rate));
        TokenRates {
            generation: rates.generation,
            prompt: rates.prompt,
            generation_means: held(rates.mean_generation).into_iter().collect(),
            prompt_mean: held(rates.mean_prompt),
        }
    }
}

/// The inputs of one snapshot that are not read off the scrape.
#[derive(Debug, Default, Clone, Copy)]
struct RateInputs {
    tokens_per_sec: Option<f64>,
    avg_tokens_per_sec: Option<f64>,
    prompt_tokens_per_sec: Option<f64>,
    avg_prompt_tokens_per_sec: Option<f64>,
    spec_acceptance_rate_live: Option<f64>,
}

fn first_counter(parsed: &ParsedMetrics, names: [&str; 2]) -> Option<f64> {
    names
        .iter()
        .find_map(|name| parsed.counters.get(*name).copied())
}

/// The `(accepted, drafted)` MTP counters, for the live acceptance rate.
fn spec_counters(parsed: &ParsedMetrics) -> Option<(f64, f64)> {
    Some((
        first_counter(parsed, ACCEPTED)?,
        first_counter(parsed, DRAFTED)?,
    ))
}

/// Map one scrape onto the engine snapshot. `parsed` carries the counters
/// and histograms the model has retained in place of the engine's own;
/// `warmup` blanks the per-poll rates, and the retained figures while the
/// model has retained nothing yet.
fn engine_metrics(parsed: &ParsedMetrics, rates: RateInputs, warmup: Warmup) -> EngineMetrics {
    let counter = |name: &str| parsed.counters.get(name).copied();
    let count = |value: f64| value.max(0.0) as u64;
    let histogram_mean = |name: &str| {
        mean_ms(
            counter(&format!("{name}_sum")),
            counter(&format!("{name}_count")),
        )
    };
    // Parked, the engine runs nothing and holds no KV cache, from the first
    // poll on.
    let idle = (!loaded(parsed)).then_some(0.0);

    let prompt_tokens = counter(PROMPT_TOKENS);
    let cached_tokens = counter(CACHED_TOKENS);
    let prefix_cache_hit_rate = match (cached_tokens, prompt_tokens) {
        (Some(cached), Some(prompt)) if prompt > 0.0 => Some(cached / prompt * 100.0),
        _ => None,
    };
    // The prompt tokens actually prefilled over the seconds spent on them:
    // a prompt read from a kept state was not prefilled.
    let per_request_prompt_tps = match (prompt_tokens, counter(PREFILL_SECONDS)) {
        (Some(prompt), Some(seconds)) if seconds > 0.0 => {
            Some((prompt - cached_tokens.unwrap_or(0.0)).max(0.0) / seconds)
        }
        _ => None,
    };
    let tpot_ms = histogram_mean(TPOT);
    let per_request_tps = tpot_ms.filter(|ms| *ms > 0.0).map(|ms| 1000.0 / ms);

    let spec_draft = first_counter(parsed, DRAFTED);
    let spec_accepted = first_counter(parsed, ACCEPTED);

    let warming_up = warmup.warming_up();
    let blank = warmup.blanks_retained();
    let live = |rate: Option<f64>| rate.filter(|_| !warming_up);
    let retained = |value: Option<f64>| value.filter(|_| !blank);
    EngineMetrics {
        tokens_per_sec: live(rates.tokens_per_sec.or(idle)),
        avg_tokens_per_sec: retained(rates.avg_tokens_per_sec),
        prompt_tokens_per_sec: live(rates.prompt_tokens_per_sec.or(idle)),
        avg_prompt_tokens_per_sec: retained(rates.avg_prompt_tokens_per_sec),
        total_prompt_tokens: prompt_tokens.map(count),
        total_generation_tokens: counter(GENERATION_TOKENS).map(count),
        active_requests: parsed.gauge_sum(RUNNING).or(idle).map(count),
        queued_requests: parsed.gauge_sum(WAITING).or(idle).map(count),
        kv_cache_percent: parsed
            .gauge_mean(KV_USAGE)
            .or_else(|| parsed.gauge_mean(KV_USAGE_MIRROR))
            .or(idle)
            .map(|usage| usage * 100.0),
        request_slots: parsed.gauge_sum(LANES).filter(|n| *n > 0.0).map(count),
        total_requests: counter(REQUESTS).map(count),
        preemptions_total: counter(PREEMPTIONS).map(count),
        queue_time_ms: retained(histogram_mean(QUEUE)),
        prefix_cache_hit_rate,
        prefix_cache_queries_total: prompt_tokens.filter(|_| cached_tokens.is_some()).map(count),
        spec_decode_draft_tokens_total: spec_draft.map(count),
        spec_decode_accepted_tokens_total: spec_accepted.map(count),
        // No count of draft rounds: `decode_rounds_total` counts decode
        // rounds, drafted or not. So no mean acceptance length either.
        spec_decode_acceptance_rate: spec_acceptance_rate(spec_accepted, spec_draft),
        spec_decode_acceptance_rate_live: live(rates.spec_acceptance_rate_live),
        ttft_ms: retained(histogram_mean(TTFT)),
        per_request_prompt_tps: retained(per_request_prompt_tps),
        ttft_percentiles: percentiles_ms(parsed, TTFT).filter(|_| !blank),
        ttft_buckets: wire_buckets(parsed, TTFT).filter(|_| !blank),
        ttft_goodput_pct: retained(goodput_pct(parsed, TTFT, TTFT_SLO_MS)),
        e2e_latency_ms: retained(histogram_mean(E2E)),
        e2e_percentiles: percentiles_ms(parsed, E2E).filter(|_| !blank),
        e2e_buckets: wire_buckets(parsed, E2E).filter(|_| !blank),
        e2e_goodput_pct: retained(goodput_pct(parsed, E2E, E2E_SLO_MS)),
        tpot_ms: retained(tpot_ms),
        per_request_tps: retained(per_request_tps),
        tpot_percentiles: percentiles_ms(parsed, TPOT).filter(|_| !blank),
        tpot_buckets: wire_buckets(parsed, TPOT).filter(|_| !blank),
        tpot_goodput_pct: retained(goodput_pct(parsed, TPOT, TPOT_SLO_MS)),
        warming_up,
        ..EngineMetrics::default()
    }
}

/// What `/health` says: 2xx is running. A 503 `{"status": "unavailable"}`
/// without an error is an engine that parked its model, or reloads or
/// switches it: it takes requests and loads the model for the first, so it
/// is running too. Draining, a failed engine and any other answer are
/// errors.
fn health_status(status: u16, body: &str) -> EngineStatus {
    #[derive(serde::Deserialize)]
    struct Health {
        status: String,
        #[serde(default)]
        error: Option<serde_json::Value>,
    }
    let unavailable = || {
        serde_json::from_str::<Health>(body)
            .is_ok_and(|health| health.status == "unavailable" && health.error.is_none())
    };
    match status {
        200..=299 => EngineStatus::Running,
        503 if unavailable() => EngineStatus::Running,
        _ => EngineStatus::Error(format!("HTTP {status}")),
    }
}

/// Whether the server behind `http` is TensorFold. Every answer it gives —
/// `/health` included, keyed, parked or not — carries `Server: TensorFold`,
/// which no other engine the dashboard knows sends. Where something in
/// between strips the header, an open `/health` stands in that lists
/// `model_ids`, or names the backend `tensorfold` as the Python server
/// (0.6.6, `python -m tensorfold serve`) does.
pub(crate) async fn identify(http: &EngineHttp) -> bool {
    let Ok(health) = http.get("/health").send().await else {
        return false;
    };
    let status = health.status().as_u16();
    let named = health
        .headers()
        .get(reqwest::header::SERVER)
        .and_then(|value| value.to_str().ok())
        .map(|server| server.eq_ignore_ascii_case("TensorFold"));
    if let Some(named) = named {
        return named && matches!(status, 200..=299 | 503);
    }
    #[derive(serde::Deserialize)]
    struct Health {
        #[serde(default)]
        model_ids: Vec<String>,
        #[serde(default)]
        backend: String,
    }
    (200..=299).contains(&status)
        && health
            .json::<Health>()
            .await
            .is_ok_and(|health| !health.model_ids.is_empty() || health.backend == "tensorfold")
}

pub struct TensorFoldAdapter {
    http: EngineHttp,
    model: ModelResolver,
    rates: Mutex<Rates>,
    /// The MTP counters of the last scrape, for the live acceptance rate.
    prev_spec: Mutex<Option<(f64, f64)>>,
    /// Every counter the engine's scrapes have shown, as it last stood: a
    /// parked engine's scrape leaves some out.
    shown_counters: Mutex<HashMap<String, f64>>,
    warmup: WarmupTracker,
    seen: std::sync::Mutex<Seen>,
    /// Latched by each answered scrape (`get_metrics`); a server that could
    /// not be reached leaves it alone.
    metrics_refused: AtomicBool,
}

impl TensorFoldAdapter {
    pub fn new(
        client: reqwest::Client,
        endpoint: String,
        served_model: Option<String>,
        api_key: Option<String>,
    ) -> Self {
        Self {
            http: EngineHttp::new(client, endpoint, api_key),
            model: ModelResolver::new(served_model),
            rates: Mutex::default(),
            prev_spec: Mutex::default(),
            shown_counters: Mutex::default(),
            warmup: WarmupTracker::new(warmup_skip_from_env(), REQUESTS),
            seen: std::sync::Mutex::default(),
            metrics_refused: AtomicBool::new(false),
        }
    }

    /// The adapter for a launch that loaded HF repo `hf_repo`.
    pub fn with_hf_repo(mut self, hf_repo: Option<String>) -> Self {
        self.model.hf_repo = hf_repo;
        self
    }

    fn seen(&self) -> std::sync::MutexGuard<'_, Seen> {
        self.seen
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// The snapshot of a scrape taken at `now`.
    async fn read(
        &self,
        raw: &ParsedMetrics,
        now: Instant,
        retained: &RetentionScope,
    ) -> EngineMetrics {
        let mut raw = raw.clone();
        raw.counters.remove(PROMPT_CACHE_MISSES);
        {
            // A parked or unloading engine's scrape leaves out families it
            // still has: they read as they last stood.
            let mut shown = self.shown_counters.lock().await;
            for (name, value) in shown.iter() {
                raw.counters.entry(name.clone()).or_insert(*value);
            }
            shown.clone_from(&raw.counters);
        }
        *self.seen() = Seen::of(&raw);
        let folded = retained.observe(&raw, &self.warmup);
        if folded.just_transitioned {
            *self.rates.lock().await = Rates::default();
            *self.prev_spec.lock().await = None;
            tracing::info!(
                endpoint = %self.http.endpoint(),
                "warmup complete — steady-state metrics now reported"
            );
        }
        let tokens = self.rates.lock().await.observe(&raw, now);
        for &(seconds, rate) in &tokens.generation_means {
            retained.mean_rates_over(seconds, Some(rate), None);
        }
        let (seconds, prompt) = tokens.prompt_mean.unzip();
        let (avg_tokens_per_sec, avg_prompt_tokens_per_sec) =
            retained.mean_rates_over(seconds.unwrap_or_default(), None, prompt);
        let spec_live = {
            let mut prev = self.prev_spec.lock().await;
            let now = spec_counters(&raw);
            let live = spec_live_acceptance_rate(*prev, now);
            *prev = now;
            live
        };
        engine_metrics(
            &folded.adjusted,
            RateInputs {
                tokens_per_sec: tokens.generation,
                avg_tokens_per_sec,
                prompt_tokens_per_sec: tokens.prompt,
                avg_prompt_tokens_per_sec,
                spec_acceptance_rate_live: spec_live,
            },
            folded.warmup,
        )
    }
}

#[async_trait]
impl EngineAdapter for TensorFoldAdapter {
    fn engine_type(&self) -> EngineType {
        EngineType::TensorFold
    }

    fn endpoint(&self) -> &str {
        self.http.endpoint()
    }

    fn metric_groups(&self) -> BTreeSet<MetricGroup> {
        tensorfold_groups(*self.seen())
    }

    /// The metrics route is mounted on every launch: there is no flag to
    /// name.
    fn metrics_launch_flag(&self) -> Option<&'static str> {
        None
    }

    fn metrics_off(&self) -> bool {
        false
    }

    fn metrics_error(&self) -> Option<MetricsError> {
        self.metrics_refused
            .load(Ordering::Relaxed)
            .then_some(MetricsError::AuthRequired)
    }

    async fn health_check(&self) -> EngineStatus {
        match self.http.get("/health").send().await {
            Ok(response) => {
                let status = response.status().as_u16();
                health_status(status, &response.text().await.unwrap_or_default())
            }
            Err(e) => EngineStatus::Error(e.to_string()),
        }
    }

    async fn get_model_info(&self) -> ModelResolution {
        self.model.resolve(&self.http).await
    }

    async fn get_metrics(&self, retained: &RetentionScope) -> Option<EngineMetrics> {
        let response = self.http.get(METRICS_PATH).send().await.ok()?;
        let status = response.status().as_u16();
        // 2xx is read, 401/403 a key the dashboard lacks or that may not
        // read metrics. Any other answer says nothing.
        if matches!(status, 200..=299 | 401 | 403) {
            let refused = matches!(status, 401 | 403);
            let was_refused = self.metrics_refused.swap(refused, Ordering::Relaxed);
            if refused && !was_refused {
                tracing::warn!(
                    endpoint = %self.http.endpoint(),
                    "/v1/metrics refused the dashboard's API key — \
                     configure a provider API key to read its metrics",
                );
            }
        }
        if !(200..=299).contains(&status) {
            return None;
        }
        let raw = parse_prometheus_text(&response.text().await.ok()?)?;
        Some(self.read(&raw, Instant::now(), retained).await)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engines::prometheus::GaugeSeries;
    use crate::engines::retention::Retention;
    use crate::engines::test_server::TestServer;
    use std::sync::atomic::AtomicUsize;
    use std::sync::Arc;
    use std::time::Duration;

    /// The captured servers' answers (`curl -i`, v1.4.2 on a DGX Spark
    /// serving mlx-community/Qwen3.5-2B-MLX-4bit, 2026-12-11). Open: fresh,
    /// with four requests running and two waiting, and 137 s later after a
    /// prompt cache hit. Keyed, with `TENSORFOLD_PHASE_METRICS=1`: `/health`
    /// and the 401s without a key, a read key's 403, and the scrape with a
    /// key. With `--idle-unload 30`: parked, a second after unloading, and
    /// reloaded. The official image's `/health`. And #155's scrape of a
    /// family build without the scheduler's counters (deepseek-v4.1-flash,
    /// v1.2.5), the body only. And one idle unload cycle, the bodies only:
    /// loaded and idle after four requests, parked, reloading for the next
    /// request, and that request finished.
    const HEALTH: &str = include_str!("fixtures/tensorfold_health.txt");
    const CONTAINER_HEALTH: &str = include_str!("fixtures/tensorfold_container_health.txt");
    const FLASH: &str = include_str!("fixtures/tensorfold_flash_metrics.txt");
    const MODELS: &str = include_str!("fixtures/tensorfold_v1_models.txt");
    const FRESH: &str = include_str!("fixtures/tensorfold_metrics_fresh.txt");
    const BUSY: &str = include_str!("fixtures/tensorfold_metrics_busy.txt");
    const PROMPT_CACHE: &str = include_str!("fixtures/tensorfold_metrics_prompt_cache.txt");
    const KEYED_HEALTH: &str = include_str!("fixtures/tensorfold_keyed_health.txt");
    const KEYED_MODELS_401: &str = include_str!("fixtures/tensorfold_keyed_models_401.txt");
    const KEYED_METRICS_401: &str = include_str!("fixtures/tensorfold_keyed_metrics_401.txt");
    const KEYED_403: &str = include_str!("fixtures/tensorfold_keyed_completions_403.txt");
    const KEYED_METRICS: &str = include_str!("fixtures/tensorfold_keyed_metrics.txt");
    const PARKED_HEALTH: &str = include_str!("fixtures/tensorfold_parked_health.txt");
    const PARKED_MODELS: &str = include_str!("fixtures/tensorfold_parked_models.txt");
    const PARKED: &str = include_str!("fixtures/tensorfold_parked_metrics.txt");
    const UNLOADING: &str = include_str!("fixtures/tensorfold_unloading_metrics.txt");
    const RELOADED: &str = include_str!("fixtures/tensorfold_reloaded_metrics.txt");
    const CYCLE_LOADED: &str = include_str!("fixtures/tensorfold_cycle_loaded_metrics.txt");
    const CYCLE_PARKED: &str = include_str!("fixtures/tensorfold_cycle_parked_metrics.txt");
    const CYCLE_RELOADING: &str = include_str!("fixtures/tensorfold_cycle_reloading_metrics.txt");
    const CYCLE_RELOADED: &str = include_str!("fixtures/tensorfold_cycle_reloaded_metrics.txt");

    /// A capture's status and body.
    fn answer(capture: &str) -> (u16, &str) {
        let (head, body) = capture.split_once("\r\n\r\n").expect("a curl -i capture");
        let status = head.split(' ').nth(1).expect("a status line");
        (status.parse().expect("a status"), body)
    }

    fn scrape(capture: &str) -> ParsedMetrics {
        let (status, body) = answer(capture);
        assert_eq!(status, 200);
        parse_prometheus_text(body).expect("a TensorFold scrape")
    }

    fn flash() -> ParsedMetrics {
        parse_prometheus_text(FLASH).expect("a TensorFold scrape")
    }

    fn metrics_of(capture: &str) -> EngineMetrics {
        engine_metrics(&scrape(capture), RateInputs::default(), Warmup::Over)
    }

    fn assert_close(got: Option<f64>, want: f64) {
        let got = got.expect("a value");
        assert!(
            (got - want).abs() < 1e-9 * want.abs().max(1.0),
            "{got} != {want}"
        );
    }

    fn adapter(url: &str, skip: u64) -> TensorFoldAdapter {
        let mut adapter =
            TensorFoldAdapter::new(reqwest::Client::new(), url.to_string(), None, None);
        adapter.warmup = WarmupTracker::new(skip, REQUESTS);
        adapter
    }

    /// A server answering each route with a capture, by the path asked.
    async fn tensorfold_server(
        route: impl Fn(&str) -> &'static str + Send + Sync + 'static,
    ) -> TestServer {
        TestServer::start_with_headers(move |r| {
            let (status, body) = answer(route(&r.path));
            (
                status,
                body.to_string(),
                vec![("Server", "TensorFold".to_string())],
            )
        })
        .await
    }

    #[test]
    fn a_scrape_maps_onto_the_snapshot() {
        let m = metrics_of(PROMPT_CACHE);
        assert_eq!(m.total_prompt_tokens, Some(47_764));
        assert_eq!(m.total_generation_tokens, Some(43_716));
        assert_eq!(m.total_requests, Some(35));
        assert_eq!((m.active_requests, m.queued_requests), (Some(0), Some(0)));
        assert_eq!(m.request_slots, Some(4));
        assert_close(m.kv_cache_percent, 0.0);
        assert_eq!(m.preemptions_total, Some(5));
        assert_eq!(m.swapped_requests, None);
        // 12,288 of the 47,764 prompt tokens came from kept prompt states,
        // which were not prefilled.
        assert_close(m.prefix_cache_hit_rate, 12_288.0 / 47_764.0 * 100.0);
        assert_eq!(m.prefix_cache_queries_total, Some(47_764));
        assert_close(m.per_request_prompt_tps, (47_764.0 - 12_288.0) / 2.385_643);
        assert_eq!(m.spec_decode_draft_tokens_total, Some(57_275));
        assert_eq!(m.spec_decode_accepted_tokens_total, Some(23_451));
        assert_close(m.spec_decode_acceptance_rate, 23_451.0 / 57_275.0 * 100.0);
        // 57,275 drafted over 20,244 decode rounds is 2.83 a round: a round
        // is no draft attempt, so there is no mean acceptance length.
        assert_eq!(m.spec_decode_drafts_total, None);
        assert_eq!(m.spec_decode_mean_acceptance_length, None);
        assert_eq!(m.avg_batch_size, None);
        assert_eq!(m.inter_token_latency_ms, None);
        let tpot = m.tpot_ms.expect("a TPOT");
        assert_close(Some(tpot), 0.122_598 / 35.0 * 1000.0);
        assert_close(m.per_request_tps, 1000.0 / tpot);
        assert!(m.ttft_ms.is_some() && m.e2e_latency_ms.is_some());
        assert!(m.ttft_percentiles.is_some() && m.ttft_buckets.is_some());
        assert!(m.e2e_percentiles.is_some() && m.tpot_percentiles.is_some());
        assert_eq!(m.queue_time_ms, None);

        let busy = metrics_of(BUSY);
        assert_eq!(
            (busy.active_requests, busy.queued_requests),
            (Some(4), Some(2))
        );
        // Four KV pools, each its own lane's: their mean, in percent.
        assert_close(
            busy.kv_cache_percent,
            (0.008_179 + 0.008_179 + 0.008_423 + 0.008_423) / 4.0 * 100.0,
        );
        assert_eq!(format!("{:.2}", busy.kv_cache_percent.unwrap()), "0.83");

        // The phase families: the queue wait of each finished request.
        let keyed = metrics_of(KEYED_METRICS);
        assert_close(keyed.queue_time_ms, 15.978_68 / 7.0 * 1000.0);
        assert_eq!(keyed.request_slots, Some(2));
    }

    /// The groups a launch reports follow what its scrapes show. Open: a
    /// source of token rates, the prompt cache and preemptions beside the
    /// groups every TensorFold reports. Keyed with the phase families: the
    /// queue time too. A parked engine first seen parked shows its rates,
    /// off its finished requests, and nothing else until its model is back;
    /// so does a family build without the scheduler's counters. Before a
    /// scrape, and from one with neither source, no rates.
    #[tokio::test]
    async fn the_scrapes_decide_the_optional_groups() {
        let base = tensorfold_groups(Seen::default());
        for group in [
            MetricGroup::BatchSize,
            MetricGroup::ItlMean,
            MetricGroup::ItlPercentiles,
            MetricGroup::ExpertPlacement,
            MetricGroup::Throughput,
            MetricGroup::QueueTime,
            MetricGroup::PrefixCache,
            MetricGroup::Preemptions,
        ] {
            assert!(!base.contains(&group), "{group:?}");
        }
        assert_eq!(base.len(), 12);
        let unscraped = adapter("http://127.0.0.1:1", 0).metric_groups();
        assert_eq!(unscraped, base);

        let optional = [
            MetricGroup::Throughput,
            MetricGroup::QueueTime,
            MetricGroup::PrefixCache,
            MetricGroup::Preemptions,
        ];
        let mut sourceless = scrape(FRESH);
        sourceless.counters.clear();
        sourceless.counter_series.clear();
        for (name, scrapes, declared) in [
            ("open", vec![scrape(FRESH)], [true, false, true, true]),
            (
                "keyed",
                vec![scrape(KEYED_METRICS)],
                [true, true, true, true],
            ),
            ("parked", vec![scrape(PARKED)], [true, false, false, false]),
            (
                "reloaded",
                vec![scrape(PARKED), scrape(RELOADED), scrape(UNLOADING)],
                [true, false, true, true],
            ),
            ("flash", vec![flash()], [true, false, false, false]),
            ("sourceless", vec![sourceless], [false, false, false, false]),
        ] {
            let adapter = adapter("http://127.0.0.1:1", 0);
            let retained = RetentionScope::detached();
            for raw in scrapes {
                adapter.read(&raw, Instant::now(), &retained).await;
            }
            let groups = adapter.metric_groups();
            for (group, declared) in optional.iter().zip(declared) {
                assert_eq!(groups.contains(group), declared, "{name}: {group:?}");
            }
            assert!(groups.is_superset(&base), "{name}");
        }
    }

    /// Token totals count from the end of warmup (#154): the captured
    /// engine's fresh scrape, then the busy one, on which its 16th request
    /// ends warmup, then the one after the prompt cache hits.
    #[tokio::test]
    async fn token_counters_count_from_the_warmup_baseline() {
        let adapter = adapter("http://127.0.0.1:1", 1);
        let retained = RetentionScope::detached();
        let t0 = Instant::now();
        let fresh = adapter.read(&scrape(FRESH), t0, &retained).await;
        assert!(fresh.warming_up);
        assert_eq!(fresh.total_generation_tokens, Some(0));
        let busy = adapter
            .read(&scrape(BUSY), t0 + Duration::from_secs(60), &retained)
            .await;
        assert!(!busy.warming_up);
        assert_eq!(busy.total_generation_tokens, Some(0));
        let after = adapter
            .read(
                &scrape(PROMPT_CACHE),
                t0 + Duration::from_secs(120),
                &retained,
            )
            .await;
        assert_eq!(after.total_generation_tokens, Some(43_716 - 25_216));
        assert_eq!(after.total_requests, Some(35 - 16));
    }

    #[test]
    fn warmup_blanks_the_rates_and_a_first_warmup_the_retained_figures_too() {
        let parsed = scrape(PROMPT_CACHE);
        let rate = Some(5.0);
        let rates = RateInputs {
            tokens_per_sec: rate,
            avg_tokens_per_sec: rate,
            prompt_tokens_per_sec: rate,
            avg_prompt_tokens_per_sec: rate,
            spec_acceptance_rate_live: rate,
        };
        let again = engine_metrics(&parsed, rates, Warmup::Again);
        assert!(again.warming_up);
        assert_eq!(again.tokens_per_sec, None);
        assert_eq!(again.prompt_tokens_per_sec, None);
        assert_eq!(again.spec_decode_acceptance_rate_live, None);
        assert_eq!(again.avg_tokens_per_sec, rate);
        assert_eq!(again.total_generation_tokens, Some(43_716));
        assert!(again.ttft_ms.is_some());
        let first = engine_metrics(&parsed, rates, Warmup::First);
        assert_eq!(first.avg_tokens_per_sec, None);
        assert_eq!(first.ttft_ms, None);
        assert!(first.ttft_percentiles.is_none());
        assert_eq!(first.per_request_prompt_tps, None);
    }

    /// An engine `--idle-unload` parked: requests, rates and KV cache 0,
    /// its slots still there, the families its scrape drops at their last
    /// values, its finish-time counters carrying on across the reload, and
    /// never a restart: not while parked, not while unloading, not once
    /// reloaded.
    #[tokio::test]
    async fn a_parked_engine_is_idle_not_restarted() {
        let retention = Retention::in_memory();
        let adapter = adapter("http://127.0.0.1:1", 0);
        let t0 = Instant::now();
        let mut reads = Vec::new();
        for (n, capture) in [PARKED, RELOADED, UNLOADING].into_iter().enumerate() {
            let retained = retention.scope(EngineType::TensorFold, "http://e", Some("qwen3.5-2b"));
            let at = t0 + Duration::from_secs(n as u64 + 1);
            reads.push(adapter.read(&scrape(capture), at, &retained).await);
            assert!(!retained.engine_restarted(), "poll {n}");
        }
        let [parked, reloaded, unloading] = &reads[..] else {
            unreachable!()
        };
        for idle in [parked, unloading] {
            assert_eq!(idle.tokens_per_sec, Some(0.0));
            assert_eq!(idle.prompt_tokens_per_sec, Some(0.0));
            assert_eq!(
                (idle.active_requests, idle.queued_requests),
                (Some(0), Some(0))
            );
            assert_close(idle.kv_cache_percent, 0.0);
            assert_eq!(idle.request_slots, Some(4));
        }
        // From the first poll on: 200 tokens then, 400 once reloaded.
        assert_eq!(parked.total_generation_tokens, Some(0));
        assert_eq!(reloaded.total_generation_tokens, Some(200));
        assert_eq!(unloading.total_generation_tokens, Some(200));
        assert!(reloaded.prefix_cache_hit_rate.is_some());
        assert_eq!(
            unloading.prefix_cache_hit_rate,
            reloaded.prefix_cache_hit_rate
        );
        assert_eq!(unloading.preemptions_total, reloaded.preemptions_total);
    }

    /// One idle unload cycle, polled each second: loaded and idle after
    /// four requests, parked, reloading for a 200-token request, and that
    /// request finished. The engine counts the prompt cache's misses per
    /// load: 4 before it parked, 1 once the reloaded model misses. The
    /// reload is no restart: the session never warms up again, the request
    /// that reloaded the model is counted, and the tokens it decoded in
    /// its last second, 595 - 510 on the scheduler's counter, read as the
    /// live rate.
    #[tokio::test]
    async fn the_request_that_reloads_a_parked_engine_counts() {
        let retention = Retention::in_memory();
        let adapter = adapter("http://127.0.0.1:1", 0);
        let t0 = Instant::now();
        let polls = [
            (23.06, CYCLE_LOADED),
            (49.23, CYCLE_PARKED),
            (50.23, CYCLE_PARKED),
            (51.23, CYCLE_PARKED),
            (52.23, CYCLE_PARKED),
            (53.23, CYCLE_RELOADING),
            (54.23, CYCLE_RELOADED),
        ];
        let mut reads = Vec::new();
        for (seconds, body) in polls {
            let retained = retention.scope(EngineType::TensorFold, "http://e", Some("qwen3.5-2b"));
            let raw = parse_prometheus_text(body).expect("a TensorFold scrape");
            let at = t0 + Duration::from_secs_f64(seconds);
            let read = adapter.read(&raw, at, &retained).await;
            assert!(!retained.engine_restarted(), "{seconds} s");
            assert!(!read.warming_up, "{seconds} s");
            reads.push(read);
        }
        let (loaded, reloaded) = (&reads[0], &reads[reads.len() - 1]);
        assert_eq!(loaded.total_requests, Some(0));
        assert_eq!(reloaded.total_requests, Some(1));
        assert_eq!(reloaded.total_generation_tokens, Some(200));
        assert_close(reloaded.tokens_per_sec, 85.0);
    }

    /// `/health`: running when 2xx, keyed or not, and when parked, reloading
    /// or switching models (503 `unavailable`); an error when draining, when
    /// the engine failed, and on any other answer.
    #[test]
    fn health_reads_a_parked_engine_as_running() {
        for capture in [HEALTH, CONTAINER_HEALTH, KEYED_HEALTH, PARKED_HEALTH] {
            let (status, body) = answer(capture);
            assert_eq!(health_status(status, body), EngineStatus::Running, "{body}");
        }
        for (status, body) in [
            (503, r#"{"status": "draining", "active": 2}"#),
            (
                503,
                r#"{"status": "unavailable", "error": "model load failed"}"#,
            ),
            (503, "Service Unavailable"),
            (500, r#"{"status": "unavailable"}"#),
        ] {
            assert_eq!(
                health_status(status, body),
                EngineStatus::Error(format!("HTTP {status}")),
                "{body}"
            );
        }
    }

    /// The `Server: TensorFold` header names it on every `/health` answer,
    /// parked too. Without the header an open `/health` that lists its
    /// models, or names the Python server's backend, does; a keyed one says
    /// too little, and another server's header says no.
    #[tokio::test]
    async fn identify_by_the_server_header_or_an_open_health() {
        for health in [HEALTH, CONTAINER_HEALTH, KEYED_HEALTH, PARKED_HEALTH] {
            let server = tensorfold_server(move |_| health).await;
            let http = EngineHttp::new(reqwest::Client::new(), server.url.clone(), None);
            assert!(identify(&http).await);
        }
        for (header, body, identified) in [
            (None, answer(HEALTH).1, true),
            (None, r#"{"ok": true, "backend": "tensorfold"}"#, true),
            (None, answer(KEYED_HEALTH).1, false),
            (Some("llama.cpp"), answer(HEALTH).1, false),
        ] {
            let server = TestServer::start_with_headers(move |_| {
                let headers = header
                    .map(|name: &str| vec![("Server", name.to_string())])
                    .unwrap_or_default();
                (200, body.to_string(), headers)
            })
            .await;
            let http = EngineHttp::new(reqwest::Client::new(), server.url.clone(), None);
            assert_eq!(identify(&http).await, identified, "{header:?} {body}");
        }
    }

    /// A poll reads `/v1/metrics` and nothing else; the model's resolution
    /// reads `/v1/models`, which a parked engine answers too.
    #[tokio::test]
    async fn a_poll_reads_the_metrics_route_only() {
        for (metrics, models, health) in [
            (FRESH, MODELS, HEALTH),
            (PARKED, PARKED_MODELS, PARKED_HEALTH),
        ] {
            let server = tensorfold_server(move |path| match path {
                METRICS_PATH => metrics,
                "/v1/models" => models,
                _ => health,
            })
            .await;
            let adapter = adapter(&server.url, 0);
            assert!(adapter
                .get_metrics(&RetentionScope::detached())
                .await
                .is_some());
            let resolution = adapter.get_model_info().await;
            assert_eq!(
                resolution.model.map(|model| model.name).as_deref(),
                Some("qwen3.5-2b")
            );
            let paths: Vec<String> = server.requests().into_iter().map(|r| r.path).collect();
            assert_eq!(paths, [METRICS_PATH, "/v1/models"]);
            assert_eq!(adapter.health_check().await, EngineStatus::Running);
        }
    }

    /// A keyed launch refuses the scrape without a key (401) and to a key
    /// that may not read it (403): `AuthRequired`, never metrics off, until
    /// a scrape is read again. A server that answers something else says
    /// nothing either way. The key goes along as a bearer token.
    #[tokio::test]
    async fn a_refused_scrape_latches_auth_required_until_one_is_read() {
        let step = Arc::new(AtomicUsize::new(0));
        let answers = step.clone();
        let server = tensorfold_server(move |path| match path {
            METRICS_PATH => [KEYED_METRICS_401, KEYED_403, SERVER_ERROR, KEYED_METRICS]
                [answers.fetch_add(1, Ordering::SeqCst)],
            "/v1/models" => KEYED_MODELS_401,
            _ => KEYED_HEALTH,
        })
        .await;
        let mut adapter = adapter(&server.url, 0);
        adapter.http =
            EngineHttp::new(reqwest::Client::new(), server.url.clone(), Some("k".into()));
        let retained = RetentionScope::detached();
        for refused in [true, true, true] {
            assert!(adapter.get_metrics(&retained).await.is_none());
            assert_eq!(adapter.metrics_error().is_some(), refused);
            assert!(!adapter.metrics_off());
            assert_eq!(adapter.metrics_launch_flag(), None);
        }
        assert!(adapter.get_metrics(&retained).await.is_some());
        assert_eq!(adapter.metrics_error(), None);
        assert!(adapter.metric_groups().contains(&MetricGroup::QueueTime));
        assert!(server
            .requests()
            .iter()
            .all(|r| r.authorization.as_deref() == Some("Bearer k")));
    }

    const SERVER_ERROR: &str = "HTTP/1.1 500 Internal Server Error\r\n\r\n";

    // -----------------------------------------------------------------------
    // Token rates, replayed from the captured load runs
    // -----------------------------------------------------------------------

    /// The scrapes of four load runs a second apart (`short`, `long`,
    /// `keyed`, `container`; see the fixtures' commit): the scheduler's
    /// counters, the finished requests' and the request gauges. And each
    /// answer as its client saw it: when it started and ended, and its
    /// tokens.
    const SERIES: &str = include_str!("fixtures/tensorfold_series.tsv");
    const STREAMS: &str = include_str!("fixtures/tensorfold_streams.tsv");

    /// One poll of `SERIES`.
    #[derive(Debug, Clone, Copy)]
    struct Row {
        phase: &'static str,
        seconds: f64,
        decode: f64,
        prefill_compute: f64,
        prefill_cache: f64,
        generation: f64,
        prompt: f64,
        running: f64,
        waiting: f64,
        decode_seconds: f64,
        prefill_seconds: f64,
        finished: f64,
    }

    fn series(run: &str) -> Vec<Row> {
        SERIES
            .lines()
            .skip(1)
            .map(|line| line.split('\t').collect::<Vec<_>>())
            .filter(|cells| cells[0] == run)
            .map(|cells| {
                let n = |i: usize| cells[i].parse::<f64>().unwrap();
                Row {
                    phase: cells[1],
                    seconds: n(2),
                    decode: n(3),
                    prefill_compute: n(4),
                    prefill_cache: n(5),
                    generation: n(6),
                    prompt: n(7),
                    running: n(8),
                    waiting: n(9),
                    decode_seconds: n(10),
                    prefill_seconds: n(11),
                    finished: n(12),
                }
            })
            .collect()
    }

    /// How a replay reads a row: with the scheduler's counters or without.
    type Scrape = fn(&Row) -> ParsedMetrics;

    /// The scrape a poll read, as far as the token rates read it.
    fn scrape_of(row: &Row) -> ParsedMetrics {
        let mut raw = finished_scrape_of(row);
        let by_mode = |mode: &str, value: f64| GaugeSeries {
            labels: HashMap::from([("mode".to_string(), mode.to_string())]),
            value,
        };
        raw.counter_series.insert(
            SCHEDULER_TOKENS.into(),
            vec![
                by_mode("prefill_compute", row.prefill_compute),
                by_mode("prefill_cache", row.prefill_cache),
                by_mode("decode", row.decode),
            ],
        );
        raw.counters.insert(
            SCHEDULER_TOKENS.into(),
            row.prefill_compute + row.prefill_cache + row.decode,
        );
        raw
    }

    /// As `scrape_of`, of an engine that publishes no scheduler counters.
    fn finished_scrape_of(row: &Row) -> ParsedMetrics {
        let mut raw = ParsedMetrics::default();
        for (counter, value) in [
            (GENERATION_TOKENS.to_string(), row.generation),
            (PROMPT_TOKENS.to_string(), row.prompt),
            (format!("{DECODE}_sum"), row.decode_seconds),
            (format!("{DECODE}_count"), row.finished),
            (PREFILL_SECONDS.to_string(), row.prefill_seconds),
        ] {
            raw.counters.insert(counter, value);
        }
        for (gauge, value) in [(RUNNING, row.running), (WAITING, row.waiting)] {
            let labels = HashMap::new();
            raw.gauges
                .insert(gauge.into(), vec![GaugeSeries { labels, value }]);
        }
        raw
    }

    /// The tokens of the answers that started from a second before `from`
    /// to `to`, and the seconds at least one of them ran.
    fn served(run: &str, from: f64, to: f64) -> (f64, f64) {
        let mut answers: Vec<(f64, f64, f64)> = STREAMS
            .lines()
            .skip(1)
            .map(|line| line.split('\t').collect::<Vec<_>>())
            .filter(|cells| cells[0] == run)
            .map(|cells| {
                let n = |i: usize| cells[i].parse::<f64>().unwrap();
                (n(1), n(2), n(3))
            })
            .filter(|&(start, _, _)| from - 1.0 <= start && start <= to)
            .collect();
        answers.sort_by(|a, b| a.0.total_cmp(&b.0));
        let tokens = answers.iter().map(|a| a.2).sum();
        let (mut seconds, mut span) = (0.0, (answers[0].0, answers[0].1));
        for &(start, end, _) in &answers[1..] {
            if start > span.1 {
                seconds += span.1 - span.0;
                span = (start, end);
            } else {
                span.1 = span.1.max(end);
            }
        }
        (tokens, seconds + span.1 - span.0)
    }

    fn assert_within(got: f64, want: f64, share: f64, what: &str) {
        assert!(
            (got - want).abs() <= share * want,
            "{what}: {got} vs {want}"
        );
    }

    /// Poll `rows` through `adapter` as `scrape` reads them, on a clock that
    /// starts at `t0`; the live rate of each poll and the snapshot of the
    /// last.
    async fn replay(
        adapter: &TensorFoldAdapter,
        retained: &RetentionScope,
        t0: Instant,
        rows: &[Row],
        scrape: Scrape,
    ) -> (Vec<f64>, EngineMetrics) {
        let mut rates = Vec::new();
        let mut last = EngineMetrics::default();
        for row in rows {
            let at = t0 + Duration::from_secs_f64(row.seconds);
            last = adapter.read(&scrape(row), at, retained).await;
            rates.push(last.tokens_per_sec.unwrap_or_default());
        }
        (rates, last)
    }

    /// The phases of a run in order: 1, 2, 4 (and 6) answers side by side.
    fn phases(rows: &[Row]) -> Vec<&'static str> {
        let mut phases: Vec<&str> = Vec::new();
        for row in rows.iter().filter(|row| row.phase != "start") {
            if phases.last() != Some(&row.phase) {
                phases.push(row.phase);
            }
        }
        phases
    }

    /// The token rates are the tokens over the time they took, by the
    /// clients' clock. Each phase of each captured run, polled a second
    /// apart from the poll before it: the live rates, over the seconds
    /// between polls, add up to the phase's tokens within 5 % (each
    /// answer's first token is the prefill's, not the decoder's); the
    /// average reads, within 5 %, the phase's tokens over the seconds its
    /// answers ran. Short answers (600 tokens, three polls) and long ones
    /// (3,000), one to six side by side on four lanes, two waiting for one;
    /// keyed; in the official container.
    ///
    /// One phase reads 5.2 % low, within 6 %: two 3,000-token answers of
    /// the long run end in a burst of drafts accepted whole, 1,477 tokens in
    /// the last 0.57 s, which a rate read off polls a second apart cannot
    /// place in time. The dashboard's average over the whole run is within
    /// 5 % (`the_running_average_reads_the_runs_tokens_over_their_time`).
    #[tokio::test]
    async fn each_phase_reads_its_tokens_over_the_time_they_took() {
        let mut checked = 0;
        for run in ["short", "long", "keyed", "container"] {
            let rows = series(run);
            for phase in phases(&rows) {
                let first = rows.iter().position(|row| row.phase == phase).unwrap();
                let last = rows.iter().rposition(|row| row.phase == phase).unwrap();
                let adapter = adapter("http://127.0.0.1:1", 0);
                let retained = RetentionScope::detached();
                let (rates, metrics) = replay(
                    &adapter,
                    &retained,
                    Instant::now(),
                    &rows[first - 1..=last],
                    scrape_of,
                )
                .await;
                let what = format!("{run} {phase}");
                let (tokens, seconds) = served(run, rows[first].seconds, rows[last].seconds);
                let decoded: f64 = (first..=last)
                    .map(|k| rates[k - first + 1] * (rows[k].seconds - rows[k - 1].seconds))
                    .sum();
                assert_within(decoded, tokens, 0.05, &format!("{what}, live"));
                let share = if (run, phase) == ("long", "c2") {
                    0.06
                } else {
                    0.05
                };
                let average = metrics.avg_tokens_per_sec.expect("an average");
                assert_within(
                    average,
                    tokens / seconds,
                    share,
                    &format!("{what}, average"),
                );
                checked += 1;
            }
        }
        assert_eq!(checked, 11);
    }

    /// As the dashboard polls them, one adapter for each whole run: after
    /// each phase the running average reads, within 5 %, the run's tokens
    /// so far over the seconds its answers ran, idle seconds between the
    /// phases left out. Read off the scheduler's counters, and off the
    /// finished requests' alone, as an engine without the scheduler's is
    /// (within 2 %: −2.0 % after the keyed run's four on two lanes, the
    /// rest within 1 %).
    #[tokio::test]
    async fn the_running_average_reads_the_runs_tokens_over_their_time() {
        let sources: [(&str, Scrape); 2] = [
            ("scheduler", scrape_of),
            ("finished requests", finished_scrape_of),
        ];
        for (run, (source, scrape)) in ["short", "long", "keyed", "container"]
            .into_iter()
            .flat_map(|run| sources.map(|source| (run, source)))
        {
            let rows = series(run);
            let adapter = adapter("http://127.0.0.1:1", 0);
            let retained = RetentionScope::detached();
            let t0 = Instant::now();
            let (mut polled, mut tokens, mut seconds) = (0, 0.0, 0.0);
            for phase in phases(&rows) {
                let first = rows.iter().position(|row| row.phase == phase).unwrap();
                let last = rows.iter().rposition(|row| row.phase == phase).unwrap();
                let (_, metrics) =
                    replay(&adapter, &retained, t0, &rows[polled..=last], scrape).await;
                polled = last + 1;
                let (phase_tokens, phase_seconds) =
                    served(run, rows[first].seconds, rows[last].seconds);
                tokens += phase_tokens;
                seconds += phase_seconds;
                let average = metrics.avg_tokens_per_sec.expect("an average");
                assert_within(
                    average,
                    tokens / seconds,
                    0.05,
                    &format!("{run} to {phase}, {source}"),
                );
            }
        }
    }

    /// The prompt rates read the scheduler's prefill, of prompt tokens read
    /// from a kept state too, as the prompt token total counts them: 47,340
    /// prompt tokens over the 137 s from the busy capture to the one after
    /// the prompt cache hit, 12,288 of them read from kept states.
    #[tokio::test]
    async fn the_prompt_rate_counts_prefilled_and_cached_tokens() {
        let captured = adapter("http://127.0.0.1:1", 0);
        let retained = RetentionScope::detached();
        let t0 = Instant::now();
        captured.read(&scrape(BUSY), t0, &retained).await;
        let later = t0 + Duration::from_secs(137);
        let m = captured.read(&scrape(PROMPT_CACHE), later, &retained).await;
        let scheduled = (35_476.0 + 12_288.0) - (424.0 + 0.0);
        assert_close(m.prompt_tokens_per_sec, scheduled / 137.0);
        assert_close(m.avg_prompt_tokens_per_sec, scheduled / 137.0);

        let rows = series("short");
        let adapter = adapter("http://127.0.0.1:1", 0);
        let retained = RetentionScope::detached();
        let t0 = Instant::now();
        let mut prompted = 0.0;
        let mut average = None;
        for pair in rows.windows(2) {
            if pair[0].seconds == rows[0].seconds {
                adapter.read(&scrape_of(&pair[0]), t0, &retained).await;
            }
            let at = t0 + Duration::from_secs_f64(pair[1].seconds - rows[0].seconds);
            let m = adapter.read(&scrape_of(&pair[1]), at, &retained).await;
            prompted += m.prompt_tokens_per_sec.unwrap() * (pair[1].seconds - pair[0].seconds);
            average = m.avg_prompt_tokens_per_sec;
        }
        let scheduled = |row: &Row| row.prefill_compute + row.prefill_cache;
        let want = scheduled(&rows[rows.len() - 1]) - scheduled(&rows[0]);
        assert_within(prompted, want, 1e-9, "prompt");
        assert!(average.is_some_and(|rate| rate > 0.0));
    }

    /// The rates start over when warmup ends: the poll that ends it reads no
    /// rate across the warmup it leaves, the next the tokens since. The
    /// captured fresh engine, then the busy scrape on which its 16th request
    /// ends warmup, then the one 137 s later.
    #[tokio::test]
    async fn the_rates_start_over_when_warmup_ends() {
        let adapter = adapter("http://127.0.0.1:1", 1);
        let retained = RetentionScope::detached();
        let t0 = Instant::now();
        adapter.read(&scrape(FRESH), t0, &retained).await;
        let at = t0 + Duration::from_secs(60);
        let busy = adapter.read(&scrape(BUSY), at, &retained).await;
        assert!(!busy.warming_up);
        assert_eq!(busy.tokens_per_sec, None);
        assert_eq!(busy.prompt_tokens_per_sec, None);
        assert_eq!(busy.spec_decode_acceptance_rate_live, None);
        let at = at + Duration::from_secs(137);
        let after = adapter.read(&scrape(PROMPT_CACHE), at, &retained).await;
        assert_close(after.tokens_per_sec, (43_681.0 - 25_372.0) / 137.0);
        assert_close(
            after.spec_decode_acceptance_rate_live,
            (23_451.0 - 12_543.0) / (57_275.0 - 31_867.0) * 100.0,
        );
    }

    /// A load row of the short run, requests running at both ends.
    fn running_row() -> Row {
        let rows = series("short");
        *rows.iter().find(|row| row.running > 0.0).unwrap()
    }

    /// A scrape whose scheduler counters fell is of a restarted engine,
    /// which warms up again: no rate across the restart, nor on the poll
    /// that ends its warmup, then the rates of the new counters.
    #[tokio::test]
    async fn a_restarted_engine_reads_no_rate_across_the_restart() {
        let row = running_row();
        let restarted = Row {
            decode: 10.0,
            prefill_compute: 5.0,
            ..row
        };
        let adapter = adapter("http://127.0.0.1:1", 0);
        let retained = RetentionScope::detached();
        let t0 = Instant::now();
        adapter.read(&scrape_of(&row), t0, &retained).await;
        let at = t0 + Duration::from_secs(1);
        let m = adapter.read(&scrape_of(&restarted), at, &retained).await;
        assert_eq!((m.tokens_per_sec, m.prompt_tokens_per_sec), (None, None));
        let warm = Row {
            decode: 30.0,
            ..restarted
        };
        let at = at + Duration::from_secs(1);
        let m = adapter.read(&scrape_of(&warm), at, &retained).await;
        assert_eq!((m.tokens_per_sec, m.prompt_tokens_per_sec), (None, None));
        let on = Row {
            decode: 70.0,
            ..warm
        };
        let at = at + Duration::from_secs(1);
        let m = adapter.read(&scrape_of(&on), at, &retained).await;
        assert_close(m.tokens_per_sec, 40.0);
    }

    /// A parked engine's polls keep the rates' clock: the poll after the
    /// model is back reads its tokens over the second since the last parked
    /// poll, not over the minute it was parked.
    #[tokio::test]
    async fn the_poll_after_a_reload_reads_the_seconds_since_the_last_parked_one() {
        let row = running_row();
        let mut parked = scrape_of(&row);
        parked.gauges.clear();
        parked.counter_series.clear();
        parked.counters.remove(SCHEDULER_TOKENS);
        let adapter = adapter("http://127.0.0.1:1", 0);
        let retained = RetentionScope::detached();
        let t0 = Instant::now();
        adapter.read(&scrape_of(&row), t0, &retained).await;
        for second in 1..=60 {
            let at = t0 + Duration::from_secs(second);
            let m = adapter.read(&parked, at, &retained).await;
            assert_eq!(m.tokens_per_sec, Some(0.0));
        }
        let reloaded = Row {
            decode: row.decode + 100.0,
            ..row
        };
        let at = t0 + Duration::from_secs(61);
        let m = adapter.read(&scrape_of(&reloaded), at, &retained).await;
        assert_close(m.tokens_per_sec, 100.0);
    }

    /// A reply a one-at-a-time engine served, in seconds: when it started,
    /// how long its prompt pass and its decoding took, and its tokens.
    #[derive(Debug, Clone, Copy)]
    struct Reply {
        start: f64,
        prefill: f64,
        decode: f64,
        tokens: f64,
    }

    impl Reply {
        fn end(&self) -> f64 {
            self.start + self.prefill + self.decode
        }
    }

    /// #155's scrape, with the replies that finished by `at` added to its
    /// finished requests' counters, and the one running then.
    fn flash_at(replies: &[Reply], at: f64) -> ParsedMetrics {
        let mut raw = flash();
        for reply in replies.iter().filter(|reply| reply.end() <= at) {
            for (counter, value) in [
                (GENERATION_TOKENS.to_string(), reply.tokens),
                (PROMPT_TOKENS.to_string(), 300.0),
                (format!("{DECODE}_sum"), reply.decode),
                (format!("{DECODE}_count"), 1.0),
                (PREFILL_SECONDS.to_string(), reply.prefill),
            ] {
                *raw.counters.get_mut(&counter).expect(&counter) += value;
            }
        }
        let running = replies
            .iter()
            .filter(|reply| reply.start <= at && at < reply.end())
            .count();
        raw.gauges.get_mut(RUNNING).expect("requests_running")[0].value = running as f64;
        raw
    }

    /// An engine without the scheduler's counters, as #155's family build:
    /// its rates are read off the finished requests, over the seconds they
    /// decoded and prefilled. Flash Next's host serves one reply at a time.
    /// A client sending a reply 50 ms after the last finished, served 40
    /// tokens for each second in service, replies 2 to 30 s long, polled
    /// every 1.04 s from #155's scrape on: from the first reply's finish to
    /// the last's, every poll reads within 5 % of the client's tokens over
    /// the wall seconds it was served, and so does the average; once no
    /// reply runs, 0.
    #[tokio::test]
    async fn without_the_scheduler_the_rates_are_read_off_finished_requests() {
        assert!(!flash().counters.contains_key(SCHEDULER_TOKENS));
        let mut replies = Vec::new();
        let mut start = 0.5;
        for decode in [5.1, 12.3, 2.2, 30.0, 7.7, 4.0, 18.5, 2.9] {
            let prefill = 0.2;
            let tokens = 40.0 * (prefill + decode);
            replies.push(Reply {
                start,
                prefill,
                decode,
                tokens,
            });
            start += prefill + decode + 0.05;
        }
        let (first, last) = (replies[0], replies[replies.len() - 1]);
        let tokens: f64 = replies.iter().map(|reply| reply.tokens).sum();
        let wall = tokens / (last.end() - first.start);

        let adapter = adapter("http://127.0.0.1:1", 0);
        let retained = RetentionScope::detached();
        let t0 = Instant::now();
        let (mut seen, mut idle, mut average) = (0, 0, None);
        for at in (0..)
            .map(|n| 1.04 * n as f64)
            .take_while(|at| *at < last.end() + 5.0)
        {
            let now = t0 + Duration::from_secs_f64(at);
            let m = adapter.read(&flash_at(&replies, at), now, &retained).await;
            let rate = m.tokens_per_sec;
            if at > 0.0 {
                assert!(rate.is_some(), "{at} s");
            }
            let ended = replies.iter().filter(|reply| reply.end() <= at).count();
            if seen == replies.len() {
                assert_eq!(rate, Some(0.0), "{at} s");
                idle += 1;
            } else if ended > 0 {
                assert_within(rate.unwrap(), wall, 0.05, &format!("{at} s"));
            }
            seen = ended;
            average = m.avg_tokens_per_sec;
        }
        assert!(idle > 2);
        assert_within(average.expect("an average"), wall, 0.05, "average");
        assert!(adapter.metric_groups().contains(&MetricGroup::Throughput));
    }

    /// A counter a scrape leaves out reads as it last stood, loaded or not,
    /// and so does its group: a reloading engine's scrape, whose families
    /// come back as it loads, reads like the parked one's before it.
    #[tokio::test]
    async fn a_counter_a_scrape_leaves_out_reads_as_it_last_stood() {
        let row = running_row();
        let preempted = |count: f64| {
            let mut raw = scrape_of(&row);
            raw.counters.insert(PREEMPTIONS.into(), count);
            raw
        };
        let mut parked = scrape_of(&row);
        parked.gauges.clear();
        let adapter = adapter("http://127.0.0.1:1", 0);
        let retained = RetentionScope::detached();
        let t0 = Instant::now();
        let scrapes = [preempted(5.0), preempted(7.0), scrape_of(&row), parked];
        for (n, (raw, since)) in scrapes.iter().zip([0, 2, 2, 2]).enumerate() {
            let at = t0 + Duration::from_secs(n as u64);
            let m = adapter.read(raw, at, &retained).await;
            assert_eq!(m.preemptions_total, Some(since), "poll {n}");
            let groups = adapter.metric_groups();
            assert!(groups.contains(&MetricGroup::Preemptions), "poll {n}");
        }
    }
}
