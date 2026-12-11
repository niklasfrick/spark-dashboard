//! NVIDIA TensorRT-LLM's OpenAI-compatible server, `trtllm-serve`.
//!
//! What 1.3.0 and 1.4.0rc6 answer, none of it behind a key unless the
//! operator adds a `--middleware`: `GET /health` is an empty 200, or 503 when
//! the model is unavailable; `/version` says `{"version":"1.3.0"}`; `/v1/models`
//! lists the model, `owned_by: "tensorrt_llm"`; `/prometheus/metrics` is
//! Prometheus text, mounted only when the `--config` YAML sets
//! `return_perf_metrics: true` and a 404 otherwise. The iteration gauges
//! (requests running and waiting, KV cache, slots) need
//! `enable_iter_perf_stats: true` as well.
//!
//! Each poll reads `/prometheus/metrics` and nothing else. The adapter never
//! reads the JSON `/metrics`, whose every read drains stats other readers
//! wait for; nor `/kv_cache_events`, a consuming queue; `/health_generate`,
//! which runs a generation; `/steady_clock_offset`, which sleeps;
//! `/server_info`, which can block the server; or `/energy_metrics`.
//!
//! TensorRT-LLM writes a request's tokens and its finish into the counters
//! when the request finishes, so the token rates are read over the time the
//! finished requests ran, and the live rates hold between finishes while
//! requests still run (`FinishedRates`). Before the first request finishes
//! the request and token counters are absent altogether.

use super::common::{
    spec_acceptance_rate, spec_live_acceptance_rate, spec_mean_acceptance_length,
    warmup_skip_from_env, EngineHttp,
};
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
use std::collections::{BTreeSet, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;
use tokio::sync::Mutex;

/// The port `trtllm-serve` listens on without `--port`.
pub const DEFAULT_PORT: u16 = 8000;

/// What the dashboard names when the metrics route is not mounted: the key
/// of the `--config` YAML that mounts it.
pub const METRICS_LAUNCH_FLAG: &str = "return_perf_metrics: true in its --config YAML";

const METRICS_PATH: &str = "/prometheus/metrics";

/// Finished requests, one per output candidate, by finish reason: the request
/// total, and the counter warmup progress is measured on.
const FINISHED: &str = "trtllm_request_success_total";
const PROMPT_TOKENS: &str = "trtllm_prompt_tokens_total";
const GENERATION_TOKENS: &str = "trtllm_generation_tokens_total";
/// Prompt tokens served from the KV cache, counted per request with
/// `PROMPT_TOKENS`.
const CACHED_TOKENS: &str = "trtllm_prompt_cached_tokens_total";
/// The seconds the finished requests spent reading their prompts.
const PREFILL_SECONDS: &str = "trtllm_request_prefill_time_seconds_sum";
/// Draft tokens proposed and accepted per draft position, counted per
/// request. Not `trtllm_spec_decode_num_draft_tokens_total` and its accepted
/// twin: those sum the iterations TensorRT-LLM keeps, which 1.3.0 caps at the
/// newest 1000.
const DRAFTED: &str = "trtllm_spec_decode_drafted_tokens_total";
const ACCEPTED: &str = "trtllm_spec_decode_accepted_tokens_total";
/// Draft rounds: the tokens drafted at position 0, one per round that drafted
/// at all. Folded into the scrape's counters under this name so that it is
/// retained beside the token counters it divides.
const DRAFT_ROUNDS: &str = "trtllm:draft_rounds_total";
const RUNNING: &str = "trtllm_num_requests_running";
const WAITING: &str = "trtllm_num_requests_waiting";
/// KV cache use, 0 to 1. Not `trtllm_kv_cache_hit_rate`, which counts reused
/// blocks, not prompt tokens.
const KV_USAGE: &str = "trtllm_kv_cache_utilization";
/// How many requests the engine runs at once (`max_batch_size`); 0 until its
/// first iteration on 1.3.0.
const SLOTS: &str = "trtllm_max_num_active_requests";
/// From arrival to first token, the queue included.
const TTFT: &str = "trtllm_time_to_first_token_seconds";
/// From arrival to last token.
const E2E: &str = "trtllm_e2e_request_latency_seconds";
/// Per request, from first to last token over the tokens after the first.
const TPOT: &str = "trtllm_time_per_output_token_seconds";
/// From arrival to the first iteration that schedules the request; zero is
/// observed too.
const QUEUE: &str = "trtllm_request_queue_time_seconds";

/// Whether a TensorRT-LLM release refreshes its iteration gauges while it
/// runs. Before 1.4.0rc5 the server reads them only as a request finishes
/// (rc3 and rc4 also poll, but only in a multi-frontend launcher), so they
/// hold the last finished request's iteration: on 1.3.0
/// `num_requests_running` read 4 a minute after a load run ended, and
/// `num_requests_waiting` stayed 0 with four requests queued. From 1.4.0rc5
/// it reads them at least once a second (`_iteration_stats_poll_interval =
/// 1.0` in `tensorrt_llm/serve/openai_server.py`); 1.4.0rc6 was measured
/// live.
fn refreshes_gauges_live(version: &str) -> bool {
    /// The leading digits of `part`, and what follows them.
    fn number(part: &str) -> Option<(u64, &str)> {
        let end = part
            .find(|c: char| !c.is_ascii_digit())
            .unwrap_or(part.len());
        Some((part[..end].parse().ok()?, &part[end..]))
    }
    let mut parts = version.trim().trim_start_matches('v').split('.');
    let (Some((major, _)), Some((minor, _))) =
        (parts.next().and_then(number), parts.next().and_then(number))
    else {
        return false;
    };
    let (patch, rest) = parts.next().and_then(number).unwrap_or((0, ""));
    // A release candidate sorts before its release.
    let candidate = rest
        .strip_prefix("rc")
        .and_then(|n| n.parse().ok())
        .unwrap_or(u64::MAX);
    (major, minor, patch, candidate) >= (1, 4, 0, 5)
}

/// A TensorRT-LLM scrape, its draft rounds folded in (`DRAFT_ROUNDS`).
/// `None` for a body that is not Prometheus text or carries no `trtllm_`
/// series.
fn parse_trtllm(body: &str) -> Option<ParsedMetrics> {
    let mut parsed = parse_prometheus_text(body)?;
    let trtllm = parsed
        .gauges
        .keys()
        .chain(parsed.counters.keys())
        .chain(parsed.histograms.keys())
        .any(|name| name.starts_with("trtllm_"));
    if !trtllm {
        return None;
    }
    if let Some(rounds) = parsed
        .counter_by_label(DRAFTED, "token_position")
        .and_then(|drafted| drafted.get("0").copied())
    {
        parsed.counters.insert(DRAFT_ROUNDS.to_string(), rounds);
    }
    Some(parsed)
}

/// What the scrape fills. Requests running and waiting, KV cache use and the
/// slots they fill only where the gauges are live (`refreshes_gauges_live`)
/// and the scrape carries them: a stale "1 running" on an idle engine would
/// be a wrong number under a live heading. Not reported: batch size (no
/// tokens-per-step series), preemptions (`num_paused_requests` is a gauge,
/// not a counter), inter-token latency (no histogram; TPOT is a per-request
/// mean) and expert placement.
fn trtllm_groups(live_gauges: bool) -> BTreeSet<MetricGroup> {
    let mut groups = BTreeSet::from([
        MetricGroup::Throughput,
        MetricGroup::RequestTotal,
        MetricGroup::QueueTime,
        MetricGroup::PrefixCache,
        MetricGroup::SpeculativeDecoding,
        MetricGroup::TtftMean,
        MetricGroup::TtftPercentiles,
        MetricGroup::TtftTail,
        MetricGroup::E2eMean,
        MetricGroup::E2ePercentiles,
        MetricGroup::TpotMean,
        MetricGroup::TpotPercentiles,
    ]);
    if live_gauges {
        groups.extend([
            MetricGroup::ActiveRequests,
            MetricGroup::KvCache,
            MetricGroup::RequestSlots,
        ]);
    }
    groups
}

#[derive(Debug, Default, Clone, Copy)]
struct RateInputs {
    tokens_per_sec: Option<f64>,
    avg_tokens_per_sec: Option<f64>,
    prompt_tokens_per_sec: Option<f64>,
    avg_prompt_tokens_per_sec: Option<f64>,
    spec_acceptance_rate_live: Option<f64>,
}

#[derive(Debug, Default)]
struct LiveRates {
    tokens: FinishedRates,
    /// The `(accepted, drafted)` token counters of the last scrape.
    spec: Option<(f64, f64)>,
}

impl LiveRates {
    /// The token rates, and the acceptance rate since the last poll.
    fn observe(
        &mut self,
        raw: &ParsedMetrics,
        busy: Option<bool>,
        now: Instant,
    ) -> (TokenRates, Option<f64>) {
        let counter = |name: &str| raw.counters.get(name).copied();
        let spec = counter(ACCEPTED).zip(counter(DRAFTED));
        let spec_live = spec_live_acceptance_rate(self.spec, spec);
        self.spec = spec;
        (self.tokens.observe(raw, busy, now), spec_live)
    }
}

/// How far back the token rates look: a request that spent longer in the
/// engine is taken to have spent an hour.
const HORIZON_SECS: f64 = 3600.0;

/// The token counters, as a poll reads them.
#[derive(Debug, Default, Clone, Copy, PartialEq)]
struct Tokens {
    generation: f64,
    prompt: f64,
}

/// A poll that saw requests finish.
#[derive(Debug, Clone, Copy)]
struct Finish {
    /// Seconds since the first poll.
    at: f64,
    tokens: Tokens,
    /// The serving time the finishes up to this one added, in seconds.
    served: f64,
}

/// The live rates a finish read, which the polls after it read until a
/// finish replaces them or they end.
#[derive(Debug, Clone, Copy)]
struct Held {
    generation: f64,
    prompt: f64,
    /// When the finish was read, in seconds since the first poll.
    at: f64,
    /// How long after `at` the rates end where the scrape cannot say
    /// whether requests still run: the span the finished requests ran over,
    /// and a poll, since a finish is read up to a poll late.
    lasts: f64,
}

/// One poll's token rates.
#[derive(Debug, Default, Clone, Copy, PartialEq)]
struct TokenRates {
    generation: Option<f64>,
    prompt: Option<f64>,
    /// The poll's part in the mean rates: the rates of the tokens that
    /// finished over the serving time they add, and that time in seconds.
    mean_generation: Option<f64>,
    mean_prompt: Option<f64>,
    serving_seconds: f64,
}

/// Token rates from counters that move only when a request finishes.
///
/// The requests a poll sees finish ran over a span that ends now, as long
/// as their mean time in service: the E2E histogram's sum less the queue
/// time's, over its count. When several finished that cannot all have run
/// at once, as long as they took together, up to the time since the last
/// poll. A poll adds to the serving time what its span adds to the spans
/// before it, so that time requests share counts once.
///
/// The mean rates are the tokens a poll saw finish over the serving time it
/// added. The live rates are the tokens that finished since the span began
/// over the serving time added since: what the engine served while those
/// requests ran, whoever ran beside them.
///
/// A poll reads a finish up to a poll late, so a finish read less than a
/// poll after the span began may have happened before it: the last request
/// of a client that sends one after another did, and so did the request
/// whose slot a queued one took. Its tokens are not counted in the span.
/// Nor is an overlap with the last finish shorter than a poll taken for
/// time the requests shared, while such overlaps add up to less than a
/// poll (`lag`).
///
/// A poll that sees nothing finish reads the live rates of the last finish
/// (`held`) while requests still run, not zero. Where the scrape says
/// whether any run or wait (`busy`), they end once none do; elsewhere they
/// end when no finish has come for as long as the last one's requests ran.
#[derive(Debug, Default)]
struct FinishedRates {
    origin: Option<Instant>,
    /// When the last poll was, in seconds since the first.
    polled: f64,
    /// The seconds the finished requests were in service and their count,
    /// at the newest of `finishes`.
    ran: (f64, f64),
    /// The polls that saw requests finish, oldest first, after the first
    /// poll; from the newest one at least `HORIZON_SECS` old.
    finishes: VecDeque<Finish>,
    /// The disjoint spans the finished requests ran over, oldest first.
    serving: Vec<(f64, f64)>,
    /// The seconds of overlap not taken for shared time, less the pauses
    /// in serving since: how long before its poll the last finish happened
    /// if those requests ran one after another. Never more than a poll.
    lag: f64,
    /// The live rates of the last finish, until they end.
    held: Option<Held>,
}

impl FinishedRates {
    /// `busy`: whether requests run or wait, where the scrape can say.
    fn observe(&mut self, raw: &ParsedMetrics, busy: Option<bool>, now: Instant) -> TokenRates {
        // A counter the scrape lacks has counted nothing yet.
        let counter = |name: &str| raw.counters.get(name).copied().unwrap_or(0.0);
        let tokens = Tokens {
            generation: counter(GENERATION_TOKENS),
            prompt: counter(PROMPT_TOKENS),
        };
        let ran = (
            counter(&format!("{E2E}_sum")) - counter(&format!("{QUEUE}_sum")),
            counter(&format!("{E2E}_count")),
        );
        let at = now
            .duration_since(*self.origin.get_or_insert(now))
            .as_secs_f64();
        let poll = at - std::mem::replace(&mut self.polled, at);
        let Some(&last) = self.finishes.back() else {
            self.ran = ran;
            self.finishes.push_back(Finish {
                at,
                tokens,
                served: 0.0,
            });
            return TokenRates::default();
        };
        let finished = Tokens {
            generation: tokens.generation - last.tokens.generation,
            prompt: tokens.prompt - last.tokens.prompt,
        };
        let (seconds, requests) = (ran.0 - self.ran.0, ran.1 - self.ran.1);
        // Tokens whose requests the histograms do not hold yet wait for the
        // poll that reads them.
        if finished == Tokens::default() || seconds <= 0.0 || requests <= 0.0 {
            self.held = self.held.filter(|held| match busy {
                Some(busy) => busy,
                None => at - held.at <= held.lasts,
            });
            return TokenRates {
                generation: Some(self.held.map_or(0.0, |held| held.generation)),
                prompt: Some(self.held.map_or(0.0, |held| held.prompt)),
                ..TokenRates::default()
            };
        }
        self.ran = ran;

        let span = seconds
            .min((seconds / requests).max(poll))
            .min(HORIZON_SECS);
        let start = at - span;
        let overlap = self.serving.last().map_or(0.0, |&(_, end)| end - start);
        let (mut from, mut shared) = (start, 0.0);
        if overlap > 0.0 && self.lag + overlap <= poll {
            self.lag += overlap;
            from = self.serving.pop().map_or(start, |(begin, _)| begin);
        } else {
            self.lag = (self.lag + overlap.min(0.0)).max(0.0);
            while let Some(&(begin, end)) = self.serving.last().filter(|&&(_, end)| end >= start) {
                shared += end - begin.max(start);
                from = from.min(begin);
                self.serving.pop();
            }
        }
        self.serving.push((from, at));
        let added = span - shared;
        let served = last.served + added;
        let base = self
            .finishes
            .iter()
            .rev()
            .find(|finish| finish.at <= start + poll)
            .map_or(self.finishes[0], |finish| *finish);

        self.finishes.push_back(Finish { at, tokens, served });
        let horizon = at - HORIZON_SECS;
        while self
            .finishes
            .get(1)
            .is_some_and(|finish| finish.at <= horizon)
        {
            self.finishes.pop_front();
        }
        self.serving.retain(|&(_, end)| end >= horizon);

        let held = Held {
            generation: (tokens.generation - base.tokens.generation) / (served - base.served),
            prompt: (tokens.prompt - base.tokens.prompt) / (served - base.served),
            at,
            lasts: span + poll,
        };
        self.held = Some(held);
        TokenRates {
            generation: Some(held.generation),
            prompt: Some(held.prompt),
            mean_generation: Some(finished.generation / added),
            mean_prompt: Some(finished.prompt / added),
            serving_seconds: added,
        }
    }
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

    let prompt_tokens = counter(PROMPT_TOKENS);
    let cached_tokens = counter(CACHED_TOKENS);
    let prefix_cache_hit_rate = match (cached_tokens, prompt_tokens) {
        (Some(cached), Some(prompt)) if prompt > 0.0 => Some(cached / prompt * 100.0),
        _ => None,
    };
    // The prompt tokens actually read over the time spent reading them, as
    // Basalt's: TTFT includes the queue, and a cached prefix is not read.
    let per_request_prompt_tps = match (prompt_tokens, cached_tokens, counter(PREFILL_SECONDS)) {
        (Some(prompt), Some(cached), Some(seconds)) if seconds > 0.0 => {
            Some((prompt - cached).max(0.0) / seconds)
        }
        _ => None,
    };
    let tpot_ms = histogram_mean(TPOT);
    let per_request_tps = tpot_ms.filter(|ms| *ms > 0.0).map(|ms| 1000.0 / ms);

    let spec_draft = counter(DRAFTED);
    let spec_accepted = counter(ACCEPTED);
    let spec_drafts = counter(DRAFT_ROUNDS);

    let warming_up = warmup.warming_up();
    let blank = warmup.blanks_retained();
    let live = |rate: Option<f64>| rate.filter(|_| !warming_up);
    let retained = |value: Option<f64>| value.filter(|_| !blank);
    EngineMetrics {
        tokens_per_sec: live(rates.tokens_per_sec),
        avg_tokens_per_sec: retained(rates.avg_tokens_per_sec),
        prompt_tokens_per_sec: live(rates.prompt_tokens_per_sec),
        avg_prompt_tokens_per_sec: retained(rates.avg_prompt_tokens_per_sec),
        total_prompt_tokens: prompt_tokens.map(count),
        total_generation_tokens: counter(GENERATION_TOKENS).map(count),
        active_requests: parsed.gauge_sum(RUNNING).map(count),
        queued_requests: parsed.gauge_sum(WAITING).map(count),
        kv_cache_percent: parsed.gauge_mean(KV_USAGE).map(|usage| usage * 100.0),
        request_slots: parsed.gauge_sum(SLOTS).filter(|n| *n > 0.0).map(count),
        total_requests: counter(FINISHED).map(count),
        queue_time_ms: retained(histogram_mean(QUEUE)),
        prefix_cache_hit_rate,
        prefix_cache_queries_total: prompt_tokens.map(count),
        spec_decode_draft_tokens_total: spec_draft.map(count),
        spec_decode_accepted_tokens_total: spec_accepted.map(count),
        spec_decode_drafts_total: spec_drafts.map(count),
        spec_decode_acceptance_rate: spec_acceptance_rate(spec_accepted, spec_draft),
        spec_decode_acceptance_rate_live: live(rates.spec_acceptance_rate_live),
        spec_decode_mean_acceptance_length: spec_mean_acceptance_length(spec_accepted, spec_drafts),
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

/// Whether the server behind `http` is TensorRT-LLM: `/health` answers 2xx
/// and `/v1/models` lists a model owned by `tensorrt_llm`. Behind an
/// operator's middleware that refuses the dashboard's key, an empty
/// `/health` and a `/prometheus/metrics` that is not a 404 stand in: no other
/// engine the dashboard knows serves that route, and Basalt's, llama.cpp's,
/// infernix's and Hibana's `/health` have a body.
pub(crate) async fn identify(http: &EngineHttp) -> bool {
    #[derive(serde::Deserialize)]
    struct Models {
        data: Vec<Model>,
    }
    #[derive(serde::Deserialize)]
    struct Model {
        #[serde(default)]
        owned_by: String,
    }

    let empty_health = match http.get("/health").send().await {
        Ok(r) if r.status().is_success() => r.text().await.is_ok_and(|b| b.trim().is_empty()),
        _ => return false,
    };
    match http.get("/v1/models").send().await {
        Ok(r) if r.status().is_success() => r
            .json::<Models>()
            .await
            .is_ok_and(|models| models.data.iter().any(|m| m.owned_by == "tensorrt_llm")),
        Ok(r) if empty_health && matches!(r.status().as_u16(), 401 | 403) => http
            .get(METRICS_PATH)
            .send()
            .await
            .is_ok_and(|r| r.status() != reqwest::StatusCode::NOT_FOUND),
        _ => false,
    }
}

pub struct TrtllmAdapter {
    http: EngineHttp,
    model: ModelResolver,
    rates: Mutex<LiveRates>,
    warmup: WarmupTracker,
    /// Latched by each answered scrape (`get_metrics`); a server that could
    /// not be reached leaves both alone.
    metrics_off: AtomicBool,
    metrics_refused: AtomicBool,
    /// Whether the server's release refreshes its iteration gauges
    /// (`refreshes_gauges_live`), read off `/version` beside the model. False
    /// while the version is unknown.
    version_has_live_gauges: AtomicBool,
    /// Whether the last scrape carried the iteration gauges, which a launch
    /// without `enable_iter_perf_stats` leaves out.
    scrape_has_gauges: AtomicBool,
}

impl TrtllmAdapter {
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
            warmup: WarmupTracker::new(warmup_skip_from_env(), FINISHED),
            metrics_off: AtomicBool::new(false),
            metrics_refused: AtomicBool::new(false),
            version_has_live_gauges: AtomicBool::new(false),
            scrape_has_gauges: AtomicBool::new(false),
        }
    }

    /// The adapter for a launch that loaded HF repo `hf_repo`.
    pub fn with_hf_repo(mut self, hf_repo: Option<String>) -> Self {
        self.model.hf_repo = hf_repo;
        self
    }

    /// Read `/version` again. An answer without a version is an unknown
    /// version; a server that could not be reached changes nothing.
    async fn read_version(&self) {
        #[derive(serde::Deserialize)]
        struct Version {
            version: String,
        }
        let Ok(response) = self.http.get("/version").send().await else {
            return;
        };
        let version = match response.status().is_success() {
            true => response.json::<Version>().await.ok().map(|v| v.version),
            false => None,
        };
        let live = version.as_deref().is_some_and(refreshes_gauges_live);
        self.version_has_live_gauges.store(live, Ordering::Relaxed);
    }

    /// The snapshot of a scrape taken at `now`.
    async fn read(
        &self,
        raw: &ParsedMetrics,
        now: Instant,
        retained: &RetentionScope,
    ) -> EngineMetrics {
        self.scrape_has_gauges
            .store(raw.gauges.contains_key(RUNNING), Ordering::Relaxed);
        let folded = retained.observe(raw, &self.warmup);
        if folded.just_transitioned {
            *self.rates.lock().await = LiveRates::default();
            tracing::info!(
                endpoint = %self.http.endpoint(),
                "warmup complete — steady-state metrics now reported"
            );
        }
        // Whether requests run or wait, where the gauges are live.
        let busy = raw
            .gauge_sum(RUNNING)
            .filter(|_| self.version_has_live_gauges.load(Ordering::Relaxed))
            .map(|running| running + raw.gauge_sum(WAITING).unwrap_or(0.0) > 0.0);
        let (tokens, spec_live) = self.rates.lock().await.observe(raw, busy, now);
        let (avg_tokens_per_sec, avg_prompt_tokens_per_sec) = retained.mean_rates_over(
            tokens.serving_seconds,
            tokens.mean_generation,
            tokens.mean_prompt,
        );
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
impl EngineAdapter for TrtllmAdapter {
    fn engine_type(&self) -> EngineType {
        EngineType::TensorRtLlm
    }

    fn endpoint(&self) -> &str {
        self.http.endpoint()
    }

    fn metric_groups(&self) -> BTreeSet<MetricGroup> {
        trtllm_groups(
            self.version_has_live_gauges.load(Ordering::Relaxed)
                && self.scrape_has_gauges.load(Ordering::Relaxed),
        )
    }

    fn metrics_launch_flag(&self) -> Option<&'static str> {
        Some(METRICS_LAUNCH_FLAG)
    }

    fn metrics_off(&self) -> bool {
        self.metrics_off.load(Ordering::Relaxed)
    }

    fn metrics_error(&self) -> Option<MetricsError> {
        self.metrics_refused
            .load(Ordering::Relaxed)
            .then_some(MetricsError::AuthRequired)
    }

    async fn health_check(&self) -> EngineStatus {
        self.http.health("/health").await
    }

    /// The model, and the version beside it: both are read once per engine
    /// session, again after a restart.
    async fn get_model_info(&self) -> ModelResolution {
        self.read_version().await;
        self.model.resolve(&self.http).await
    }

    async fn get_metrics(&self, retained: &RetentionScope) -> Option<EngineMetrics> {
        let response = self.http.get(METRICS_PATH).send().await.ok()?;
        let status = response.status().as_u16();
        // 2xx is on, 404 the route not mounted (metrics off), 401/403 an
        // operator's middleware refusing the dashboard's key. Any other
        // answer says nothing.
        if matches!(status, 200..=299 | 401 | 403 | 404) {
            self.metrics_off.store(status == 404, Ordering::Relaxed);
            let refused = matches!(status, 401 | 403);
            let was_refused = self.metrics_refused.swap(refused, Ordering::Relaxed);
            if refused && !was_refused {
                tracing::warn!(
                    endpoint = %self.http.endpoint(),
                    "/prometheus/metrics refused the dashboard's API key — \
                     configure a provider API key to read its metrics",
                );
            }
        }
        if !(200..=299).contains(&status) {
            return None;
        }
        let raw = parse_trtllm(&response.text().await.ok()?)?;
        Some(self.read(&raw, Instant::now(), retained).await)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engines::test_server::TestServer;
    use std::sync::Arc;

    /// The captured servers' answers (`nvcr.io/nvidia/tensorrt-llm/release`
    /// 1.3.0 and 1.4.0rc6 on a DGX Spark serving nvidia/Qwen3-8B-NVFP4,
    /// 2026-12-11): 1.3.0 fresh, with a request generating, idle a minute
    /// after a load run, launched without iteration stats, and serving
    /// nvidia/Qwen3.6-35B-A3B-NVFP4 with MTP drafts; 1.4.0rc6 with eight
    /// requests running and four queued, and after a prompt repeated.
    const VERSION: &str = include_str!("fixtures/trtllm_version.json");
    const RC6_VERSION: &str = include_str!("fixtures/trtllm_rc6_version.json");
    const MODELS: &str = include_str!("fixtures/trtllm_v1_models.json");
    const FRESH: &str = include_str!("fixtures/trtllm_metrics_fresh.txt");
    const GENERATING: &str = include_str!("fixtures/trtllm_metrics_generating.txt");
    const IDLE: &str = include_str!("fixtures/trtllm_metrics_idle.txt");
    const ITER_STATS_OFF: &str = include_str!("fixtures/trtllm_metrics_iter_stats_off.txt");
    const MTP: &str = include_str!("fixtures/trtllm_metrics_mtp.txt");
    const RC6_BUSY: &str = include_str!("fixtures/trtllm_rc6_metrics_busy.txt");
    const RC6_PREFIX: &str = include_str!("fixtures/trtllm_rc6_metrics_prefix.txt");
    const METRICS_OFF: &str = include_str!("fixtures/trtllm_metrics_off_404.json");

    fn metrics_of(body: &str) -> EngineMetrics {
        engine_metrics(
            &parse_trtllm(body).expect("a TensorRT-LLM scrape"),
            RateInputs::default(),
            Warmup::Over,
        )
    }

    fn assert_close(got: Option<f64>, want: f64) {
        let got = got.expect("a value");
        assert!(
            (got - want).abs() < 1e-9 * want.abs().max(1.0),
            "{got} != {want}"
        );
    }

    fn adapter(url: &str, skip: u64) -> TrtllmAdapter {
        let mut adapter = TrtllmAdapter::new(reqwest::Client::new(), url.to_string(), None, None);
        adapter.warmup = WarmupTracker::new(skip, FINISHED);
        adapter
    }

    /// `/v1/models` under a bare name, so resolving it asks no model hub.
    fn models() -> String {
        MODELS.replace("nvidia/Qwen3-8B-NVFP4", "Qwen3-8B-NVFP4")
    }

    /// A server answering `/version` with `version` and the scrape with
    /// `scrape`, as the captured ones do.
    async fn trtllm_server(version: &'static str, scrape: &'static str) -> TestServer {
        TestServer::start(move |r| match r.path.as_str() {
            "/health" => (200, String::new()),
            "/version" => (200, version.to_string()),
            "/v1/models" => (200, models()),
            METRICS_PATH => (200, scrape.to_string()),
            _ => (404, METRICS_OFF.to_string()),
        })
        .await
    }

    #[test]
    fn gauges_refresh_live_from_1_4_0rc5() {
        for (version, live) in [
            ("1.3.0", false),
            ("1.2.1", false),
            ("0.21.0", false),
            ("1.4.0rc1", false),
            ("1.4.0rc4", false),
            ("1.4.0rc5", true),
            ("1.4.0rc6", true),
            ("1.4.0", true),
            ("1.4", true),
            ("v1.4.1", true),
            ("1.10.0", true),
            ("2.0.0rc1", true),
            ("", false),
            ("dev", false),
            ("1", false),
        ] {
            assert_eq!(refreshes_gauges_live(version), live, "{version:?}");
        }
    }

    #[test]
    fn the_idle_scrape_maps_onto_the_fields_tensorrt_llm_reports() {
        let m = metrics_of(IDLE);
        assert_eq!(m.total_requests, Some(3));
        assert_eq!(m.total_prompt_tokens, Some(14));
        assert_eq!(m.total_generation_tokens, Some(1516));
        assert_eq!(m.prefix_cache_queries_total, Some(14));
        assert_close(m.prefix_cache_hit_rate, 0.0);
        assert_close(m.ttft_ms, 0.092_572_999_652_475_12 / 3.0 * 1000.0);
        assert_close(m.e2e_latency_ms, 38.949_666_999_746_114 / 3.0 * 1000.0);
        let tpot_ms = 0.076_226_000_000_761_67 / 3.0 * 1000.0;
        assert_close(m.tpot_ms, tpot_ms);
        assert_close(m.per_request_tps, 1000.0 / tpot_ms);
        assert_close(m.queue_time_ms, 0.004_520_999_733_358_622 / 3.0 * 1000.0);
        // The prompt tokens read, none cached, over the time spent reading.
        assert_close(m.per_request_prompt_tps, 14.0 / 0.088_051_999_919_116_5);
        for (name, percentiles) in [
            ("TTFT", &m.ttft_percentiles),
            ("E2E", &m.e2e_percentiles),
            ("TPOT", &m.tpot_percentiles),
        ] {
            let p = percentiles.as_ref().expect(name);
            assert!(p.p50_ms.is_some() && p.p99_ms.is_some(), "{name}");
        }
        assert!(m.ttft_buckets.is_some() && m.e2e_buckets.is_some() && m.tpot_buckets.is_some());
        assert!(m.ttft_goodput_pct.is_some() && m.e2e_goodput_pct.is_some());
        assert_eq!(m.request_slots, Some(8));
        assert_eq!(m.spec_decode_draft_tokens_total, None);
        assert_eq!(m.spec_decode_acceptance_rate, None);
        // What 1.3.0's stale gauge says a minute after the run ended: the
        // reason it is not declared below 1.4 (`trtllm_groups`).
        assert_eq!(m.active_requests, Some(1));
    }

    /// 1.4.0rc6's gauges, read live, each carrying `pid="1"` and the KV
    /// cache's `dp_rank="0"` as well.
    #[test]
    fn the_busy_rc6_scrape_reads_its_live_gauges() {
        let m = metrics_of(RC6_BUSY);
        assert_eq!(m.active_requests, Some(8));
        assert_eq!(m.queued_requests, Some(4));
        assert_close(m.kv_cache_percent, 0.051_948_051_948_051_95 * 100.0);
        assert!(!m.kv_cache_is_estimated);
        assert_eq!(m.request_slots, Some(8));
        assert_eq!(m.total_requests, Some(3));
        assert_close(m.queue_time_ms, 0.006_743_000_121_787_190_4 / 3.0 * 1000.0);
    }

    /// Before its first request finishes, a server has no request or token
    /// counter, nor a latency histogram: nothing reads as zero.
    #[test]
    fn a_fresh_server_has_no_request_or_token_counts_yet() {
        let m = metrics_of(FRESH);
        assert_eq!(m.total_requests, None);
        assert_eq!(m.total_prompt_tokens, None);
        assert_eq!(m.total_generation_tokens, None);
        assert_eq!(m.prefix_cache_hit_rate, None);
        assert_eq!(m.ttft_ms, None);
        assert!(m.ttft_percentiles.is_none());
        // `max_num_active_requests` reads 0 until the first iteration.
        assert_eq!(m.request_slots, None);
    }

    /// The per-request counters at draft position 0, never the iteration
    /// counters (`num_draft_tokens`, 6191 drafted on this run) nor the
    /// acceptance-length gauge, which is one iteration's.
    #[test]
    fn speculative_decoding_reads_the_per_request_draft_counters() {
        let m = metrics_of(MTP);
        assert_eq!(m.spec_decode_draft_tokens_total, Some(6182));
        assert_eq!(m.spec_decode_accepted_tokens_total, Some(4924));
        assert_eq!(m.spec_decode_drafts_total, Some(6182));
        assert_close(m.spec_decode_acceptance_rate, 4924.0 / 6182.0 * 100.0);
        assert_close(m.spec_decode_mean_acceptance_length, 4924.0 / 6182.0);
    }

    /// The prefix cache's hit rate is the prompt tokens served from the KV
    /// cache: 850 of 1882 on this run, as the API's `cached_tokens` counted
    /// them. Neither the block-level `kv_cache_hit_rate` (9.5 %) nor 1.4's
    /// `prompt_cache_hit_tokens_total`, which counted 10 where the API
    /// counted 840.
    #[test]
    fn the_prefix_cache_rate_is_the_share_of_prompt_tokens_cached() {
        let m = metrics_of(RC6_PREFIX);
        assert_close(m.prefix_cache_hit_rate, 850.0 / 1882.0 * 100.0);
        assert_eq!(m.prefix_cache_queries_total, Some(1882));
    }

    #[test]
    fn a_scrape_without_trtllm_series_is_not_tensorrt_llm() {
        assert!(parse_trtllm(include_str!("fixtures/sglang_metrics.txt")).is_none());
        assert!(parse_trtllm(METRICS_OFF).is_none());
    }

    #[test]
    fn groups_need_live_gauges_for_requests_kv_cache_and_slots() {
        let live_only = [
            MetricGroup::ActiveRequests,
            MetricGroup::KvCache,
            MetricGroup::RequestSlots,
        ];
        let stale = trtllm_groups(false);
        let live = trtllm_groups(true);
        for group in live_only {
            assert!(
                !stale.contains(&group) && live.contains(&group),
                "{group:?}"
            );
        }
        for group in [
            MetricGroup::BatchSize,
            MetricGroup::Preemptions,
            MetricGroup::ItlMean,
            MetricGroup::ItlPercentiles,
            MetricGroup::ExpertPlacement,
        ] {
            assert!(!live.contains(&group), "{group:?}");
        }
        assert_eq!(live.len(), stale.len() + live_only.len());
    }

    #[test]
    fn warmup_blanks_the_rates_and_a_first_warmup_the_retained_figures_too() {
        let parsed = parse_trtllm(IDLE).unwrap();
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
        assert_eq!(again.spec_decode_acceptance_rate_live, None);
        assert_eq!(again.avg_tokens_per_sec, rate);
        assert!(again.ttft_ms.is_some());
        let first = engine_metrics(&parsed, rates, Warmup::First);
        assert_eq!(first.avg_tokens_per_sec, None);
        assert_eq!(first.ttft_ms, None);
        assert!(first.ttft_percentiles.is_none());
        assert_eq!(first.queue_time_ms, None);
    }

    /// Only the version decides whether the gauges are live, and a launch
    /// without iteration stats has none to declare.
    #[tokio::test]
    async fn the_version_and_the_scrape_decide_the_live_gauge_groups() {
        for (name, version, scrape, declared) in [
            ("1.3.0", VERSION, IDLE, false),
            ("1.4.0rc6", RC6_VERSION, RC6_BUSY, true),
            (
                "1.4.0rc6 without iteration stats",
                RC6_VERSION,
                ITER_STATS_OFF,
                false,
            ),
            ("no version", r#"{"detail":"Not Found"}"#, RC6_BUSY, false),
        ] {
            let server = trtllm_server(version, scrape).await;
            let adapter = adapter(&server.url, 0);
            adapter.get_model_info().await;
            adapter
                .get_metrics(&RetentionScope::detached())
                .await
                .expect(name);
            let groups = adapter.metric_groups();
            assert_eq!(
                groups.contains(&MetricGroup::ActiveRequests),
                declared,
                "{name}"
            );
            assert_eq!(groups.contains(&MetricGroup::KvCache), declared, "{name}");
            assert_eq!(
                groups.contains(&MetricGroup::RequestSlots),
                declared,
                "{name}"
            );
            assert!(groups.contains(&MetricGroup::Throughput), "{name}");
        }
    }

    /// A version answered later replaces the one read before, an unknown
    /// one included.
    #[tokio::test]
    async fn a_version_read_again_replaces_the_last() {
        let known = Arc::new(AtomicBool::new(true));
        let answer = known.clone();
        let server = TestServer::start(move |r| match r.path.as_str() {
            "/version" if answer.load(Ordering::SeqCst) => (200, RC6_VERSION.to_string()),
            "/v1/models" => (200, models()),
            METRICS_PATH => (200, RC6_BUSY.to_string()),
            _ => (404, METRICS_OFF.to_string()),
        })
        .await;
        let adapter = adapter(&server.url, 0);
        adapter.get_model_info().await;
        adapter.get_metrics(&RetentionScope::detached()).await;
        assert!(adapter.metric_groups().contains(&MetricGroup::KvCache));
        known.store(false, Ordering::SeqCst);
        adapter.get_model_info().await;
        assert!(!adapter.metric_groups().contains(&MetricGroup::KvCache));
    }

    /// A poll reads `/prometheus/metrics` and nothing else; the model's
    /// resolution reads `/version` and `/v1/models`. Never the JSON
    /// `/metrics`, whose read drains the stats the scrape is built from.
    #[tokio::test]
    async fn a_poll_reads_the_prometheus_route_only() {
        let server = trtllm_server(RC6_VERSION, RC6_BUSY).await;
        let adapter = adapter(&server.url, 0);
        adapter.get_metrics(&RetentionScope::detached()).await;
        let paths: Vec<String> = server.requests().into_iter().map(|r| r.path).collect();
        assert_eq!(paths, [METRICS_PATH]);
        let resolution = adapter.get_model_info().await;
        assert_eq!(
            resolution.model.map(|model| model.name).as_deref(),
            Some("Qwen3-8B-NVFP4")
        );
        let paths: Vec<String> = server.requests().into_iter().map(|r| r.path).collect();
        assert_eq!(paths, [METRICS_PATH, "/version", "/v1/models"]);
    }

    /// A 404 on the metrics route is a launch without
    /// `return_perf_metrics`: metrics off, the YAML key named, until a
    /// scrape answers. Another failure changes nothing.
    #[tokio::test]
    async fn a_404_is_metrics_off_until_a_scrape_answers() {
        let status = Arc::new(std::sync::atomic::AtomicU16::new(404));
        let answer = status.clone();
        let server = TestServer::start(move |r| match r.path.as_str() {
            METRICS_PATH => match answer.load(Ordering::SeqCst) {
                200 => (200, IDLE.to_string()),
                code => (code, METRICS_OFF.to_string()),
            },
            _ => (404, METRICS_OFF.to_string()),
        })
        .await;
        let adapter = adapter(&server.url, 0);
        let retained = RetentionScope::detached();
        assert!(adapter.get_metrics(&retained).await.is_none());
        assert!(adapter.metrics_off());
        assert_eq!(
            adapter.metrics_launch_flag(),
            Some("return_perf_metrics: true in its --config YAML")
        );
        status.store(500, Ordering::SeqCst);
        assert!(adapter.get_metrics(&retained).await.is_none());
        assert!(adapter.metrics_off(), "a 500 says nothing");
        status.store(200, Ordering::SeqCst);
        assert!(adapter.get_metrics(&retained).await.is_some());
        assert!(!adapter.metrics_off());

        let unreachable = self::adapter("http://127.0.0.1:1", 0);
        assert!(unreachable.get_metrics(&retained).await.is_none());
        assert!(!unreachable.metrics_off());
    }

    /// An operator's middleware refusing the dashboard's key is an auth
    /// error, not metrics off; an accepted key clears it.
    #[tokio::test]
    async fn a_refused_key_is_an_auth_error_until_one_is_accepted() {
        let open = Arc::new(AtomicBool::new(false));
        let answer = open.clone();
        let server = TestServer::start(move |r| match r.path.as_str() {
            METRICS_PATH if answer.load(Ordering::SeqCst) => (200, IDLE.to_string()),
            _ => (401, r#"{"detail":"Unauthorized"}"#.to_string()),
        })
        .await;
        let adapter = adapter(&server.url, 0);
        let retained = RetentionScope::detached();
        assert!(adapter.get_metrics(&retained).await.is_none());
        assert_eq!(adapter.metrics_error(), Some(MetricsError::AuthRequired));
        assert!(!adapter.metrics_off());
        open.store(true, Ordering::SeqCst);
        assert!(adapter.get_metrics(&retained).await.is_some());
        assert_eq!(adapter.metrics_error(), None);
    }

    /// Warmup counts finished requests on a counter a fresh server does not
    /// have yet: absent reads as none finished. Its first request finishes
    /// the warmup; what finishes after it counts.
    #[tokio::test]
    async fn warmup_waits_for_the_counters_a_fresh_server_lacks() {
        let poll = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let step = poll.clone();
        let server = TestServer::start(move |r| match r.path.as_str() {
            METRICS_PATH => {
                let scrape = [FRESH, GENERATING, IDLE][step.fetch_add(1, Ordering::SeqCst)];
                (200, scrape.to_string())
            }
            _ => (404, METRICS_OFF.to_string()),
        })
        .await;
        let adapter = adapter(&server.url, 1);
        let retained = RetentionScope::detached();

        let fresh = adapter.get_metrics(&retained).await.unwrap();
        assert!(fresh.warming_up);
        assert_eq!(fresh.total_requests, None);

        // Two requests finished: warmup is over, and nothing counted yet.
        let generating = adapter.get_metrics(&retained).await.unwrap();
        assert!(!generating.warming_up);
        assert_eq!(generating.total_requests, Some(0));
        assert_eq!(generating.total_generation_tokens, Some(0));
        assert_eq!(generating.tokens_per_sec, None);

        let idle = adapter.get_metrics(&retained).await.unwrap();
        assert_eq!(idle.total_requests, Some(1));
        assert_eq!(idle.total_generation_tokens, Some(1500));
        assert!(idle.tokens_per_sec.is_some_and(|rate| rate > 0.0));
    }

    /// Tokens reach the counters when their request finishes: a request
    /// generating between two polls moves no rate, and once it finishes its
    /// tokens are read over the time it ran, its E2E latency less its time
    /// in the queue, not over the poll.
    #[tokio::test]
    async fn the_token_rate_moves_when_a_request_finishes() {
        let poll = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let step = poll.clone();
        let server = TestServer::start(move |r| match r.path.as_str() {
            METRICS_PATH => {
                let scrape = [GENERATING, GENERATING, IDLE][step.fetch_add(1, Ordering::SeqCst)];
                (200, scrape.to_string())
            }
            _ => (404, METRICS_OFF.to_string()),
        })
        .await;
        let adapter = adapter(&server.url, 0);
        let retained = RetentionScope::detached();
        assert_eq!(
            adapter.get_metrics(&retained).await.unwrap().tokens_per_sec,
            None
        );
        assert_eq!(
            adapter.get_metrics(&retained).await.unwrap().tokens_per_sec,
            Some(0.0)
        );
        let finished = adapter.get_metrics(&retained).await.unwrap();
        let e2e_secs = 38.949_666_999_746_114 - 0.417_256_999_760_866_17;
        let queued_secs = 0.004_520_999_733_358_622 - 0.003_375_999_862_328_171_7;
        assert_close(finished.tokens_per_sec, 1500.0 / (e2e_secs - queued_secs));
        assert_close(
            finished.avg_tokens_per_sec,
            1500.0 / (e2e_secs - queued_secs),
        );
    }

    /// Polls of the captured servers, about a second apart, trimmed to the
    /// counters the token rates read and the request gauges: `lone`, one
    /// 1500-token answer on 1.3.0; `concurrent` and `queued`, twelve
    /// 800-token requests against eight slots on 1.4.0rc6 and on 1.3.0;
    /// `staggered`, twelve against four slots on 1.3.0 with MTP drafts,
    /// which finish a second or two apart. Each run starts on an idle server
    /// and sends its requests right after its first poll.
    const SERIES: &str = include_str!("fixtures/trtllm_series.tsv");

    /// A poll: when, the generation tokens counted by then, the seconds the
    /// finished requests spent in service by the server's histograms and
    /// their count, and the live rate and the average it read.
    #[derive(Debug, Clone, Copy)]
    struct Read {
        at: f64,
        tokens: f64,
        ran: (f64, f64),
        rate: f64,
        average: Option<f64>,
    }

    /// An adapter polled by hand, on a clock of its own.
    struct Polled {
        adapter: TrtllmAdapter,
        retained: RetentionScope,
        t0: Instant,
        average: Option<f64>,
        /// What the replayed server has counted, a column of `SERIES` each.
        counted: [f64; 8],
        /// Every poll, oldest first, and the series of the last.
        reads: Vec<Read>,
        last: Vec<(&'static str, f64)>,
    }

    impl Polled {
        fn new() -> Self {
            Self {
                adapter: adapter("http://127.0.0.1:1", 0),
                retained: RetentionScope::detached(),
                t0: Instant::now(),
                average: None,
                counted: [0.0; 8],
                reads: Vec::new(),
                last: Vec::new(),
            }
        }

        /// As `new`, for a release whose request gauges are live.
        fn live() -> Self {
            let polled = Self::new();
            polled
                .adapter
                .version_has_live_gauges
                .store(true, Ordering::Relaxed);
            polled
        }

        /// Poll a server that answers `series`, `at` seconds in: counters,
        /// and the request gauges under their names.
        async fn poll(&mut self, at: f64, series: &[(&'static str, f64)]) -> EngineMetrics {
            let mut raw = ParsedMetrics::default();
            for &(name, value) in series {
                if [RUNNING, WAITING].contains(&name) {
                    let labels = Default::default();
                    let gauge = crate::engines::prometheus::GaugeSeries { labels, value };
                    raw.gauges.insert(name.to_string(), vec![gauge]);
                } else {
                    raw.counters.insert(name.to_string(), value);
                }
            }
            let now = self.t0 + std::time::Duration::from_secs_f64(at);
            let metrics = self.adapter.read(&raw, now, &self.retained).await;
            self.average = metrics.avg_tokens_per_sec;
            self.last = series.to_vec();
            let counter = |name: &str| raw.counters.get(name).copied().unwrap_or(0.0);
            self.reads.push(Read {
                at,
                tokens: counter(GENERATION_TOKENS),
                ran: (
                    counter(&format!("{E2E}_sum")) - counter(&format!("{QUEUE}_sum")),
                    counter(&format!("{E2E}_count")),
                ),
                rate: metrics.tokens_per_sec.unwrap_or_default(),
                average: metrics.avg_tokens_per_sec,
            });
            metrics
        }

        /// The index of the last poll that saw requests finish.
        fn last_finish(&self) -> usize {
            (1..self.reads.len())
                .rev()
                .find(|&k| self.reads[k].tokens > self.reads[k - 1].tokens)
                .expect("a finish")
        }

        /// From the first poll that saw requests finish to the last, every
        /// other poll reads exactly the rate of the finish before it, never
        /// zero; and the average moves only as requests finish.
        fn assert_holds_between_finishes(&self, what: &str) {
            let mut held = None;
            for pair in self.reads[..=self.last_finish()].windows(2) {
                let (before, read) = (pair[0], pair[1]);
                if read.tokens > before.tokens {
                    held = Some(read.rate);
                }
                match held {
                    None => assert_eq!(read.rate, 0.0, "{what}: before any finish"),
                    Some(rate) => {
                        assert_eq!(read.rate, rate, "{what}: {read:?}");
                        assert!(rate > 0.0, "{what}: {read:?}");
                    }
                }
            }
            for pair in self.reads.windows(2) {
                let (before, read) = (pair[0], pair[1]);
                if read.tokens <= before.tokens {
                    assert_eq!(read.average, before.average, "{what}: {read:?}");
                }
            }
        }

        /// After the last poll that saw requests finish, every poll reads
        /// its rate up to `holds` seconds after it and zero from `ends`
        /// seconds after it on.
        fn assert_ends(&self, holds: f64, ends: f64, what: &str) {
            let last = self.reads[self.last_finish()];
            let idle = self.reads.iter().filter(|read| read.at > last.at);
            assert!(idle.clone().any(|read| read.at - last.at > ends), "{what}");
            for read in idle {
                let after = read.at - last.at;
                if after <= holds {
                    assert_eq!(read.rate, last.rate, "{what}: {after} s after");
                }
                if after > ends {
                    assert_eq!(read.rate, 0.0, "{what}: {after} s after");
                }
            }
        }

        /// The polls from the `from`th on that saw requests finish: the
        /// server's generation counter moved since the poll before.
        fn finishes_from(&self, from: usize) -> Vec<Read> {
            (from.max(1)..self.reads.len())
                .filter(|&k| self.reads[k].tokens > self.reads[k - 1].tokens)
                .map(|k| self.reads[k])
                .collect()
        }

        /// Poll through the captured `run` from `from` seconds in, the
        /// server counting on from what it had counted. The polls that saw
        /// requests finish, the run's first poll before them.
        async fn replay(&mut self, run: &str, from: f64) -> Vec<Read> {
            let mut lines = SERIES.lines();
            let header: Vec<&'static str> = lines.next().unwrap().split('\t').collect();
            let start = self.reads.len();
            let mut first = Vec::new();
            for poll in lines.filter(|line| line.split('\t').next() == Some(run)) {
                let columns: Vec<f64> = poll
                    .split('\t')
                    .skip(1)
                    .map(|value| value.parse().unwrap())
                    .collect();
                if first.is_empty() {
                    first = columns.clone();
                }
                let series: Vec<(&str, f64)> = (1..columns.len())
                    .map(|i| match header[i + 1] {
                        gauge @ (RUNNING | WAITING) => (gauge, columns[i]),
                        counter => (counter, self.counted[i - 1] + columns[i] - first[i]),
                    })
                    .collect();
                self.poll(from + columns[0], &series).await;
            }
            for (counted, (_, value)) in self.counted.iter_mut().zip(&self.last) {
                *counted = *value;
            }
            let mut reads = vec![self.reads[start]];
            reads.extend(self.finishes_from(start));
            reads
        }

        /// Poll the server, its answer what it last was, every 1.04 s for
        /// `seconds`: an idle one.
        async fn idle(&mut self, seconds: f64) {
            let (from, series) = (self.reads[self.reads.len() - 1].at, self.last.clone());
            for n in 1..=(seconds / 1.04) as usize {
                self.poll(from + 1.04 * n as f64, &series).await;
            }
        }
    }

    fn assert_within(got: f64, want: f64, share: f64, what: &str) {
        assert!(
            (got - want).abs() <= share * want,
            "{what}: {got} vs {want}"
        );
    }

    /// The token rates are the tokens over the time it took to serve them,
    /// by the clock of the capture: each poll that saw requests finish
    /// reads, within 5 %, the tokens finished since the last such poll over
    /// the seconds since, and the average the run's tokens over its
    /// seconds. A lone answer reads its own speed; eight requests side by
    /// side their sum; the four that waited for a slot the speed of four,
    /// not of twelve over the time they waited too. A second run through
    /// the same adapter, a minute later, reads the same.
    #[tokio::test]
    async fn the_token_rates_are_the_tokens_over_the_time_they_took() {
        for (run, finishes) in [("lone", 1), ("concurrent", 2), ("queued", 2)] {
            let mut polled = Polled::new();
            let (mut from, mut tokens, mut seconds) = (0.0, 0.0, 0.0);
            for pass in ["first", "second"] {
                let reads = polled.replay(run, from).await;
                assert_eq!(reads.len(), finishes + 1, "{run}, {pass}");
                for pair in reads.windows(2) {
                    let wall = (pair[1].tokens - pair[0].tokens) / (pair[1].at - pair[0].at);
                    assert_within(pair[1].rate, wall, 0.05, &format!("{run}, {pass}"));
                }
                let (first, last) = (reads[0], reads[finishes]);
                tokens += last.tokens - first.tokens;
                seconds += last.at - first.at;
                let average = polled.average.expect("an average");
                assert_within(average, tokens / seconds, 0.05, &format!("{run}, {pass}"));
                from = last.at + 60.0;
            }
        }
    }

    /// Requests that finish a second or two apart, each taking the slot of
    /// one that finished: 9600 tokens in 197 s on four slots, busy
    /// throughout. The average is within 5 % of that. A live rate counts
    /// only requests that finished, so it reads low while others of a batch
    /// still run, never more than 5 % high, and within 5 % as the last of
    /// each batch finishes and through the whole third batch.
    #[tokio::test]
    async fn requests_finishing_apart_read_the_rate_the_engine_served_at() {
        let mut polled = Polled::new();
        let reads = polled.replay("staggered", 0.0).await;
        let (first, last) = (reads[0], reads[reads.len() - 1]);
        let wall = (last.tokens - first.tokens) / (last.at - first.at);
        assert_within(polled.average.unwrap(), wall, 0.05, "average");

        let batches: Vec<&[Read]> = reads[1..].chunk_by(|a, b| b.at - a.at < 30.0).collect();
        assert_eq!(batches.len(), 3);
        for (n, batch) in batches.iter().enumerate() {
            for read in *batch {
                assert!(read.rate <= 1.05 * wall, "{read:?} vs {wall}");
            }
            let settled = if n == 2 {
                batch
            } else {
                &batch[batch.len() - 1..]
            };
            for read in settled {
                assert_within(read.rate, wall, 0.05, &format!("batch {n}, {read:?}"));
            }
        }
    }

    /// Between finishes a poll reads the live rate of the last finish, not
    /// zero. Where the scrape cannot say whether requests still run (1.3.0,
    /// whose gauges hold the last finished request's iteration), the rate
    /// holds for as long as the requests of the last finish ran, by the
    /// server's histograms, and is zero a poll after that: a lone 38 s
    /// answer reads its rate for 38 s after it finishes, then 0.
    #[tokio::test]
    async fn the_live_rate_holds_between_finishes_and_for_as_long_as_they_ran() {
        for run in ["lone", "queued", "staggered"] {
            let mut polled = Polled::new();
            polled.replay(run, 0.0).await;
            polled.idle(120.0).await;
            polled.assert_holds_between_finishes(run);

            let k = polled.last_finish();
            let (before, last) = (polled.reads[k - 1], polled.reads[k]);
            let ran = (last.ran.0 - before.ran.0) / (last.ran.1 - before.ran.1);
            assert!(ran > 15.0, "{run}: {ran}");
            polled.assert_ends(ran, ran + 1.04, run);
        }
    }

    /// Where the gauges are live (1.4.0rc5 on), the rate holds while the
    /// scrape shows requests running or waiting and is zero on the first
    /// poll that shows none: the four of twelve that waited for a slot read
    /// the rate of the eight that finished while they run, and nothing once
    /// they are done. On a release whose gauges are stale the same polls
    /// hold the rate on.
    #[tokio::test]
    async fn where_the_gauges_are_live_the_rate_holds_while_requests_run() {
        let mut polled = Polled::live();
        polled.replay("concurrent", 0.0).await;
        polled.idle(60.0).await;
        polled.assert_holds_between_finishes("1.4.0rc6");
        polled.assert_ends(0.0, 0.0, "1.4.0rc6");

        let mut stale = Polled::new();
        stale.replay("concurrent", 0.0).await;
        stale.idle(5.0).await;
        let k = stale.last_finish();
        assert_eq!(stale.reads[k + 1].rate, stale.reads[k].rate);
    }

    /// A request as the server timed it, in seconds: when it arrived, when
    /// it was first scheduled and when its last token left; and the tokens
    /// it generated.
    #[derive(Debug, Clone, Copy)]
    struct Served {
        arrived: f64,
        scheduled: f64,
        finished: f64,
        tokens: f64,
    }

    /// The counters and request gauges of a server that served `requests`,
    /// scraped at `at`.
    fn series_at(requests: &[Served], at: f64) -> [(&'static str, f64); 8] {
        let done = || requests.iter().filter(|r| r.finished <= at);
        let sum = |of: fn(&Served) -> f64| done().map(of).sum::<f64>();
        let between = |from: fn(&Served) -> f64, to: fn(&Served) -> f64| {
            let n = requests.iter().filter(|r| from(r) <= at && at < to(r));
            n.count() as f64
        };
        [
            (RUNNING, between(|r| r.scheduled, |r| r.finished)),
            (WAITING, between(|r| r.arrived, |r| r.scheduled)),
            (GENERATION_TOKENS, sum(|r| r.tokens)),
            (PROMPT_TOKENS, sum(|_| 20.0)),
            (FINISHED, sum(|_| 1.0)),
            (
                "trtllm_e2e_request_latency_seconds_sum",
                sum(|r| r.finished - r.arrived),
            ),
            ("trtllm_e2e_request_latency_seconds_count", sum(|_| 1.0)),
            (
                "trtllm_request_queue_time_seconds_sum",
                sum(|r| r.scheduled - r.arrived),
            ),
        ]
    }

    /// Poll a server that serves `requests` every 1.04 s from `from` until
    /// `until`. The polls that saw requests finish.
    async fn serve(polled: &mut Polled, requests: &[Served], from: f64, until: f64) -> Vec<Read> {
        let start = polled.reads.len();
        for at in (0..)
            .map(|n| from + 1.04 * n as f64)
            .take_while(|at| *at <= until)
        {
            polled.poll(at, &series_at(requests, at)).await;
        }
        polled.finishes_from(start)
    }

    /// The requests of a client that sends one 50 ms after the last
    /// finished, from `from` on: each `seconds` long, 40 tokens a second.
    fn one_after_another(from: f64, seconds: impl Iterator<Item = f64>) -> Vec<Served> {
        let mut arrived = from;
        seconds
            .map(|seconds| {
                let request = Served {
                    arrived,
                    scheduled: arrived,
                    finished: arrived + seconds,
                    tokens: 40.0 * seconds,
                };
                arrived += seconds + 0.05;
                request
            })
            .collect()
    }

    /// One client sending a request as the last finishes is served 40
    /// tok/s, whenever its finishes fall between polls and whatever its
    /// requests' lengths: every poll that sees one finish reads within 2 %
    /// of the client's tokens over its seconds, the 50 ms between requests
    /// included, and so does the average. The first run's finish is not
    /// read into the second's.
    #[tokio::test]
    async fn a_client_sending_one_request_after_another_reads_its_own_speed() {
        let even = (0..36).map(|n| 5.1 + 0.37 * ((7 * n) % 12) as f64);
        let mixed = [1.2, 30.0, 4.0, 2.3].into_iter().cycle().take(24);
        let runs: [Vec<f64>; 2] = [even.collect(), mixed.collect()];
        for seconds in runs {
            let mut polled = Polled::new();
            let alone = one_after_another(0.4, [30.0].into_iter());
            let reads = serve(&mut polled, &alone, 0.0, 90.0).await;
            assert_eq!(reads.len(), 1);
            assert_within(reads[0].rate, 40.0, 0.02, "alone");

            let requests = one_after_another(91.0, seconds.iter().copied());
            let (first, last) = (requests[0], requests[requests.len() - 1]);
            let tokens: f64 = requests.iter().map(|r| r.tokens).sum();
            let wall = tokens / (last.finished - first.arrived);
            let all: Vec<Served> = alone.iter().chain(&requests).copied().collect();
            let reads = serve(&mut polled, &all, 90.48, last.finished + 2.0).await;
            assert!(reads.len() >= requests.len() - 4, "{}", reads.len());
            for read in reads {
                assert_within(read.rate, wall, 0.02, &format!("{read:?}"));
            }
            assert_within(polled.average.unwrap(), wall, 0.02, "average");
        }
    }

    /// One client sending a request as the last finishes reads its speed
    /// on every poll from its first finish to its last, none zero: answers
    /// whose lengths differ by less than a poll on any release, and of any
    /// length where the gauges are live. Once it stops, the rate holds for as long as its last answer
    /// took and is zero a poll later, or on the next poll where the gauges
    /// are live.
    #[tokio::test]
    async fn a_client_sending_one_request_after_another_reads_no_zero_between_answers() {
        let about_38 = || one_after_another(0.4, [38.0, 38.9].into_iter().cycle().take(8));
        let mixed = one_after_another(0.4, [1.2, 30.0, 4.0, 2.3].into_iter().cycle().take(24));
        for (name, mut polled, requests) in [
            ("38 to 39 s answers, 1.3.0", Polled::new(), about_38()),
            ("38 to 39 s answers, 1.4.0rc6", Polled::live(), about_38()),
            ("mixed answers, 1.4.0rc6", Polled::live(), mixed),
        ] {
            let (first, last) = (requests[0], requests[requests.len() - 1]);
            let tokens: f64 = requests.iter().map(|r| r.tokens).sum();
            let wall = tokens / (last.finished - first.arrived);
            serve(&mut polled, &requests, 0.0, last.finished + 60.0).await;
            polled.assert_holds_between_finishes(name);
            let k = polled.last_finish();
            let first_finish = polled.finishes_from(0)[0].at;
            for read in polled.reads[..=k].iter().filter(|r| r.at >= first_finish) {
                assert_within(read.rate, wall, 0.02, &format!("{name}: {read:?}"));
            }
            let ran = last.finished - last.scheduled;
            match polled
                .adapter
                .version_has_live_gauges
                .load(Ordering::Relaxed)
            {
                true => polled.assert_ends(0.0, 0.0, name),
                false => polled.assert_ends(ran, ran + 1.04, name),
            }
        }
    }

    /// Requests that waited for a slot are read over the time they ran, not
    /// the time they waited: six against four slots, two run as the four
    /// finish. The four read 160 tok/s and the two 80, though the poll read
    /// the four's finish later than it read the two's.
    #[tokio::test]
    async fn requests_that_waited_for_a_slot_are_read_over_the_time_they_ran() {
        let request = |scheduled: f64, seconds: f64| Served {
            arrived: 0.2,
            scheduled,
            finished: scheduled + seconds,
            tokens: 40.0 * seconds,
        };
        let four = [request(0.2, 20.0); 4];
        let two = [request(20.2, 20.3); 2];
        let all: Vec<Served> = four.into_iter().chain(two).collect();
        let mut polled = Polled::new();
        let reads = serve(&mut polled, &all, 0.0, 45.0).await;
        assert_eq!(reads.len(), 2);
        // Read 0.6 s after the four finished and 0.06 s after the two did.
        assert_close(Some(reads[0].at), 20.8);
        assert_close(Some(reads[1].at), 40.56);
        assert_within(reads[0].rate, 160.0, 0.02, "the four");
        assert_within(reads[1].rate, 80.0, 0.02, "the two");
        assert_within(polled.average.unwrap(), 4824.0 / 40.3, 0.02, "average");
    }

    /// Requests side by side share their time once: three of ten, ten and
    /// twelve seconds that ran over thirteen between them are their tokens
    /// over thirteen seconds, on average and live.
    #[tokio::test]
    async fn requests_side_by_side_share_their_time_once() {
        let request = |from: f64, to: f64| Served {
            arrived: from,
            scheduled: from,
            finished: to,
            tokens: 400.0,
        };
        let requests = [request(0.0, 10.0), request(2.0, 12.0), request(1.0, 13.0)];
        let mut polled = Polled::new();
        let mut last = None;
        for at in 0..=13 {
            let series = series_at(&requests, at as f64);
            last = Some(polled.poll(at as f64, &series).await);
        }
        let last = last.unwrap();
        assert_close(last.avg_tokens_per_sec, 1200.0 / 13.0);
        assert_close(last.tokens_per_sec, 1200.0 / 13.0);
    }

    /// Two clients side by side are not taken for one: each sends 1.9 s
    /// requests one after another, half a request apart, so every poll sees
    /// a request finish that began less than a poll before the last finish
    /// was read. The average is within 5 % of their tokens over the seconds.
    #[tokio::test]
    async fn two_clients_side_by_side_are_not_taken_for_one() {
        let lengths = || std::iter::repeat_n(1.9, 40);
        let mut requests = one_after_another(0.3, lengths());
        requests.extend(one_after_another(1.275, lengths()));
        let until = requests[requests.len() - 1].finished;
        let tokens: f64 = requests.iter().map(|r| r.tokens).sum();
        let mut polled = Polled::new();
        serve(&mut polled, &requests, 0.0, until + 2.0).await;
        assert_within(
            polled.average.unwrap(),
            tokens / (until - 0.3),
            0.05,
            "average",
        );
    }

    /// A long answer beside a client's short ones shares their time: ten
    /// 3 s requests one after another and one of 31 s over the same half
    /// minute are their tokens over that half minute, not over a minute.
    #[tokio::test]
    async fn a_long_request_shares_the_time_of_the_short_ones_beside_it() {
        let mut requests = one_after_another(0.3, std::iter::repeat_n(3.0, 10));
        requests.extend(one_after_another(0.8, [31.0].into_iter()));
        let tokens: f64 = requests.iter().map(|r| r.tokens).sum();
        let mut polled = Polled::new();
        serve(&mut polled, &requests, 0.0, 34.0).await;
        assert_within(polled.average.unwrap(), tokens / 31.5, 0.05, "average");
    }

    /// Requests that finish within one poll and took less than it between
    /// them are read over the time they took together, not over one
    /// request's: twenty 50 ms answers of one token are 20 tok/s, not 400.
    #[tokio::test]
    async fn short_requests_finishing_together_are_read_over_the_time_they_took() {
        let finished = |tokens: f64, e2e: (f64, f64)| {
            [
                (GENERATION_TOKENS, tokens),
                (PROMPT_TOKENS, tokens),
                (FINISHED, e2e.1),
                ("trtllm_e2e_request_latency_seconds_sum", e2e.0),
                ("trtllm_e2e_request_latency_seconds_count", e2e.1),
            ]
        };
        let mut polled = Polled::new();
        polled.poll(0.0, &finished(0.0, (0.0, 0.0))).await;
        let m = polled.poll(1.0, &finished(20.0, (1.0, 20.0))).await;
        assert_close(m.tokens_per_sec, 20.0);
        assert_close(m.avg_tokens_per_sec, 20.0);
    }

    /// A scrape can fall between a request's latency and its tokens. The
    /// tokens are read once both are there, over the latency, whichever the
    /// scrape carried first; until then the rate is zero.
    #[tokio::test]
    async fn tokens_are_read_once_the_scrape_holds_their_requests_latency() {
        let scrape = |tokens: f64, e2e: (f64, f64)| {
            [
                (GENERATION_TOKENS, tokens),
                (PROMPT_TOKENS, tokens),
                ("trtllm_e2e_request_latency_seconds_sum", e2e.0),
                ("trtllm_e2e_request_latency_seconds_count", e2e.1),
            ]
        };
        let mut polled = Polled::new();
        polled.poll(0.0, &scrape(0.0, (0.0, 0.0))).await;
        // The latency first, then the tokens.
        let m = polled.poll(40.0, &scrape(0.0, (5.0, 1.0))).await;
        assert_eq!(m.tokens_per_sec, Some(0.0));
        let m = polled.poll(41.0, &scrape(100.0, (5.0, 1.0))).await;
        assert_close(m.tokens_per_sec, 20.0);
        assert_close(m.avg_tokens_per_sec, 20.0);
        // The tokens first, then the latency.
        let m = polled.poll(80.0, &scrape(300.0, (5.0, 1.0))).await;
        assert_eq!(m.tokens_per_sec, Some(0.0));
        assert_close(m.avg_tokens_per_sec, 20.0);
        let m = polled.poll(81.0, &scrape(300.0, (15.0, 2.0))).await;
        assert_close(m.tokens_per_sec, 20.0);
        assert_close(m.avg_tokens_per_sec, 20.0);
    }

    /// A fresh server has no counters until its first request finishes:
    /// that request is read like any other.
    #[tokio::test]
    async fn the_first_request_of_a_fresh_server_has_a_rate() {
        let mut polled = Polled::new();
        assert_eq!(polled.poll(0.0, &[]).await.tokens_per_sec, None);
        assert_eq!(polled.poll(1.0, &[]).await.tokens_per_sec, Some(0.0));
        let finished = [
            (GENERATION_TOKENS, 400.0),
            (PROMPT_TOKENS, 20.0),
            ("trtllm_e2e_request_latency_seconds_sum", 10.0),
            ("trtllm_e2e_request_latency_seconds_count", 1.0),
        ];
        let m = polled.poll(11.0, &finished).await;
        assert_close(m.tokens_per_sec, 40.0);
        assert_close(m.avg_tokens_per_sec, 40.0);
        assert_eq!(m.total_generation_tokens, Some(400));
    }

    #[tokio::test]
    async fn health_is_the_empty_health_route() {
        let server = trtllm_server(VERSION, IDLE).await;
        assert_eq!(
            adapter(&server.url, 0).health_check().await,
            EngineStatus::Running
        );
        let failing = TestServer::start(|_| (503, String::new())).await;
        assert!(matches!(
            adapter(&failing.url, 0).health_check().await,
            EngineStatus::Error(_)
        ));
    }

    /// TensorRT-LLM is the server whose `/v1/models` names it the owner;
    /// behind a key it lacks, the empty `/health` and the metrics route
    /// stand in. No other engine's answers pass.
    #[tokio::test]
    async fn identify_needs_a_model_owned_by_tensorrt_llm() {
        const VLLM_MODELS: &str = r#"{"object":"list","data":[{"id":"m","owned_by":"vllm"}]}"#;
        for (name, health, models, scrape, expected) in [
            ("TensorRT-LLM", (200, ""), (200, MODELS), 200, true),
            ("TensorRT-LLM, keyed", (200, ""), (401, ""), 401, true),
            // Keyed with its metrics off, it cannot be told apart.
            ("keyed, no metrics route", (200, ""), (401, ""), 404, false),
            ("vLLM", (200, ""), (200, VLLM_MODELS), 404, false),
            (
                "Hibana",
                (200, include_str!("fixtures/hibana_health.json")),
                (200, include_str!("fixtures/hibana_v1_models.json")),
                404,
                false,
            ),
            (
                "infernix",
                (200, include_str!("fixtures/infernix_health.json")),
                (401, include_str!("fixtures/infernix_no_key_401.json")),
                401,
                false,
            ),
            (
                "Basalt",
                (200, include_str!("fixtures/basalt_health.json")),
                (401, include_str!("fixtures/basalt_no_key_401.json")),
                401,
                false,
            ),
            ("a failing server", (503, ""), (200, MODELS), 200, false),
        ] {
            let server = TestServer::start(move |r| match r.path.as_str() {
                "/health" => (health.0, health.1.to_string()),
                "/v1/models" => (models.0, models.1.to_string()),
                METRICS_PATH => (scrape, String::new()),
                _ => (404, METRICS_OFF.to_string()),
            })
            .await;
            let http = EngineHttp::new(reqwest::Client::new(), server.url.clone(), None);
            assert_eq!(identify(&http).await, expected, "{name}");
        }
    }

    /// No other engine's probe takes TensorRT-LLM for its own, but vLLM's:
    /// its `/health` is the same empty 200, and a candidate is probed as
    /// vLLM only when its command or image says vLLM.
    #[tokio::test]
    async fn no_other_probe_but_vllms_takes_tensorrt_llm_for_its_engine() {
        let server = trtllm_server(VERSION, IDLE).await;
        let http = EngineHttp::new(reqwest::Client::new(), server.url.clone(), None);
        assert!(!crate::engines::llamacpp::identify(&http).await);
        assert!(!crate::engines::hibana::identify(&http).await);
        assert!(!crate::engines::infernix::identify(&http).await);
        assert!(!crate::engines::basalt::identify(&http).await);
        assert!(identify(&http).await);
    }
}
