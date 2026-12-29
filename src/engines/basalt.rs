//! Basalt (github.com/jesdga95/basalt): a C++/CUDA inference engine behind
//! a Python HTTP server. `basalt serve` execs `python -m serve.server
//! --engine-bin <path>/basalt`; that Python process owns the port (8080
//! unless `--port` says otherwise) and runs the engine binary as its child
//! (`basalt --serve`), which opens no port of its own.
//!
//! What v0.7.2 answers, from its `serve/handler.py`: `GET /health` is public
//! and says `{"status":"ok","service":"basalt",...}` (200), or 503 with
//! `status: "starting"` while the server registers its models. Every other
//! route takes the key the server was started with (`--api-key-file`), as a
//! bearer token or `x-api-key`, and refuses a request without it 401
//! `{"error":{"type":"authentication_error",...}}`. `/metrics` is
//! content-negotiated: JSON by default — the stats document Basalt's own
//! dashboard reads — and Prometheus text with `?format=prometheus`, whose
//! `basalt_*` series are labelled with the model and include TTFT,
//! end-to-end and TPOT histograms. Its TTFT runs from the request's arrival,
//! so it includes the time the request queued.
//!
//! Each poll reads the stats document for the model the server shows, then
//! that model's Prometheus text (`?model=`), and — only while a request
//! runs — `/slots`: Basalt adds a request's tokens to its counters when the
//! request finishes, so the generation rate of a running request comes from
//! the slots' own counts, as on llama.cpp. The mean generation rate is
//! taken as requests finish, over the seconds Basalt says they decoded. The
//! prompt rate is Basalt's own read rate (`read_rate`). The adapter never
//! reads `/api/state/stream` (it takes one of eight server-wide stream
//! slots), nor `/api/monitor`, `/status` or the logs, which carry prompts
//! and answers.

use super::common::{
    error_chain, live_count, spec_acceptance_rate, spec_live_acceptance_rate,
    spec_mean_acceptance_length, warmup_skip_from_env, CounterRate, EngineHttp,
};
use super::finished_rates::{Finished, FinishedRates, TokenRates};
use super::histogram::{goodput_pct, mean_ms, percentiles_ms, wire_buckets};
use super::model_info::ModelResolver;
use super::prometheus::{parse_prometheus_text, ParsedMetrics};
use super::retention::RetentionScope;
use super::warmup::{Warmup, WarmupTracker};
use super::{
    EngineAdapter, EngineMetrics, EngineStatus, EngineType, ExpertActivity, ExpertCells,
    MetricGroup, MetricsError, ModelInfo, ModelResolution, E2E_SLO_MS, TPOT_SLO_MS, TTFT_SLO_MS,
};
use async_trait::async_trait;
use serde_json::Value;
use std::collections::BTreeSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;
use tokio::sync::Mutex;

/// The port `basalt serve` listens on without `--port` (`serve/config.py`).
pub const DEFAULT_PORT: u16 = 8080;

/// Requests finished on every route: the stats document's
/// `totals.requests`, folded into the scrape's counters under this name as
/// `DRAFT_ROUNDS` is. It is the request total, and warmup progress is
/// measured on it. The scrape's own `basalt_requests_finished_total` and its
/// latency histograms leave out the raw completions (`/v1/completions` and
/// Kobold's routes).
const REQUESTS: &str = "basalt:requests_total";
/// Prompt tokens of finished requests, those read from the prefix cache
/// included.
const PROMPT_TOKENS: &str = "basalt_prompt_tokens_total";
/// The seconds Basalt spent reading the prompts of finished requests.
const PROMPT_SECONDS: &str = "basalt_prompt_seconds_total";
/// Output tokens of finished requests.
const GENERATION_TOKENS: &str = "basalt_generation_tokens_total";
/// The seconds finished requests spent decoding, each request's own: two
/// that ran side by side count twice.
const DECODE_SECONDS: &str = "basalt_decode_seconds_total";
const PREFIX_HIT_TOKENS: &str = "basalt_prefix_cache_hit_tokens_total";
const PREFIX_QUERY_TOKENS: &str = "basalt_prefix_cache_query_tokens_total";
/// Draft tokens proposed and accepted at each draft position, since the
/// engine started; present once the engine has drafted.
const DRAFT_OFFERED: &str = "basalt_draft_position_offered_total";
const DRAFT_ACCEPTED: &str = "basalt_draft_position_accepted_total";
/// Draft rounds: the tokens offered at position 1, one per round that
/// drafted at all. Not a series Basalt exposes, but folded into the scrape's
/// counters under this name, as infernix's decode request-seconds are, so
/// that it is retained beside the token counters it is the denominator of.
const DRAFT_ROUNDS: &str = "basalt:draft_rounds_total";
/// Requests holding a slot, and requests waiting for one.
const RUNNING: &str = "basalt_requests_running";
const WAITING: &str = "basalt_requests_waiting";
/// Time to first token, from the request's arrival.
const TTFT: &str = "basalt_time_to_first_token_seconds";
/// A request's duration, arrival to its last token.
const E2E: &str = "basalt_request_duration_seconds";
/// Time per output token, per request: its decode time over its output
/// tokens (`decode_ms / output_tokens`).
const TPOT: &str = "basalt_time_per_output_token_seconds";
/// The model's routed experts, one per (layer, expert) pair: a mixture of
/// experts only.
const EXPERTS: &str = "basalt_experts";
/// The routed experts each GPU's expert cache holds, one series per GPU.
const GPU_EXPERT_SLOTS: &str = "basalt_gpu_expert_slots";
/// The model's state, one series per state: 1 for the one it is in.
const MODEL_STATE: &str = "basalt_model_state";

/// Whether a `/health` body is Basalt's: a JSON object whose `service` is
/// `basalt`, which Basalt's answers carry while it starts (503) and once it
/// serves (200), and no other engine's do.
pub(crate) fn is_basalt_health(body: &str) -> bool {
    serde_json::from_str::<Value>(body)
        .ok()
        .is_some_and(|v| v.get("service").and_then(Value::as_str) == Some("basalt"))
}

/// Whether the server behind `http` is Basalt, by its public `/health`
/// (`is_basalt_health`), which needs no key.
pub(crate) async fn identify(http: &EngineHttp) -> bool {
    match http.get("/health").send().await {
        Ok(r) if r.status().is_success() || r.status().as_u16() == 503 => {
            r.text().await.is_ok_and(|body| is_basalt_health(&body))
        }
        _ => false,
    }
}

/// A Prometheus scrape of Basalt, with its draft rounds folded in
/// (`DRAFT_ROUNDS`). `None` for a body that is not Prometheus text or
/// carries no `basalt_` series — a proxy's or another engine's.
fn parse_basalt(body: &str) -> Option<ParsedMetrics> {
    let mut parsed = parse_prometheus_text(body)?;
    let basalt = parsed
        .gauges
        .keys()
        .chain(parsed.counters.keys())
        .any(|name| name.starts_with("basalt_"));
    if !basalt {
        return None;
    }
    if let Some(rounds) = parsed
        .counter_by_label(DRAFT_OFFERED, "position")
        .and_then(|offered| offered.get("1").copied())
    {
        parsed.counters.insert(DRAFT_ROUNDS.to_string(), rounds);
    }
    Some(parsed)
}

/// Fold the stats document's request total into the scrape (`REQUESTS`).
fn fold_request_total(parsed: &mut ParsedMetrics, stats: &Value) {
    if let Some(requests) = stats.pointer("/totals/requests").and_then(Value::as_f64) {
        parsed.counters.insert(REQUESTS.to_string(), requests);
    }
}

/// Basalt's own read rate (`live.prefill_tok_s_mean`): the tokens a read
/// has read so far, those from the prefix cache left out, over its time so
/// far, as the engine's `PP` and `PL` lines give them. The engine never
/// resets it: it holds a finished read's figure while that request
/// generates and into the next read, until that read reports. A read in one
/// chunk, or beside decoding slots, reports only as it ends (measured on
/// v0.7.2: `/slots` `prefill_done` stayed null through a 2 s read). `None`
/// while nothing runs.
fn read_rate(stats: &Value) -> Option<f64> {
    stats
        .pointer("/live/prefill_tok_s_mean")
        .and_then(Value::as_f64)
}

/// Whether the scrape's model is a mixture of experts: one with routed
/// experts (`EXPERTS`). `None` unless the model serves — idle, reading or
/// generating — since one that is loading, asleep or unloaded may not have
/// told the server yet.
fn mixture_of_experts(parsed: &ParsedMetrics) -> Option<bool> {
    let serving = parsed.gauges.get(MODEL_STATE)?.iter().any(|series| {
        series.value > 0.0
            && matches!(
                series.labels.get("state").map(String::as_str),
                Some("idle" | "reading" | "generating")
            )
    });
    serving.then(|| parsed.gauges.contains_key(EXPERTS))
}

/// What the stats document says that the scrape does not: how many request
/// slots the engine has (`live.slots.total`); the MiB its GPU expert cache
/// takes (`engine.expert_cache_mib`), which the scrape has only for a GPU
/// that reports its memory use, and a GB10 does not; the MiB the
/// experts' host-RAM copy takes (`engine.ram_experts_mib`), which the
/// scrape's `basalt_ram_part_bytes` reads as 0 when the engine never said;
/// and how busy the experts are (`experts_map`).
#[derive(Clone, Debug, Default, PartialEq)]
struct StatsFacts {
    request_slots: Option<u64>,
    expert_gpu_cache_mib: Option<f64>,
    expert_host_ram_mib: Option<f64>,
    expert_activity: Option<ExpertActivity>,
}

fn stats_facts(stats: &Value) -> StatsFacts {
    // The engine's facts come from its `key=value` lines: a number, or a
    // number in a string.
    let number = |pointer: &str| {
        let value = stats.pointer(pointer)?;
        value
            .as_f64()
            .or_else(|| value.as_str()?.trim().parse().ok())
    };
    StatsFacts {
        request_slots: number("/live/slots/total")
            .filter(|n| *n >= 0.0)
            .map(|n| n as u64),
        expert_gpu_cache_mib: number("/engine/expert_cache_mib"),
        expert_host_ram_mib: number("/engine/ram_experts_mib"),
        expert_activity: expert_activity(stats),
    }
}

/// The stats document's `experts_map` as expert activity. It comes in two
/// formats. v0.7.2 has no `kind`, and each of its up to 640 cells is one
/// sampled expert (`expert_map_pairs`). From v0.7.3 on `kind` is `experts`,
/// and each of up to 576 cells is the sum of a run of experts
/// (`expert_map_build`), or `weights` for a dense model, whose map says where
/// its bytes lie and counts nothing.
///
/// `None` for a dense model, before the engine's first report (`null`), and
/// for a map that is not of either format. Where each expert lives (`tier`) is
/// expert placement and is not read here.
fn expert_activity(stats: &Value) -> Option<ExpertActivity> {
    let map = stats.get("experts_map")?;
    let cells = match map.get("kind") {
        None => ExpertCells::Sampled,
        Some(kind) if kind == "experts" => ExpertCells::Summed,
        Some(_) => return None,
    };
    // To a tenth: twice a second this many digits go to every client.
    let counts = |key: &str| -> Option<Vec<f32>> {
        map.get(key)?
            .as_array()?
            .iter()
            .map(|count| {
                let tenths = (count.as_f64()? * 10.0).round() as f32 / 10.0;
                (tenths.is_finite() && tenths >= 0.0).then_some(tenths)
            })
            .collect()
    };
    let total = map.get("total")?.as_u64()?;
    let (routed, recent) = (counts("routed")?, counts("recent")?);
    let whole = !routed.is_empty() && routed.len() == recent.len() && routed.len() as u64 <= total;
    whole.then_some(ExpertActivity {
        total,
        cells,
        routed,
        recent,
    })
}

/// The path of the Prometheus text of `model`, the one the server shows;
/// every model's series when the stats document named none.
fn prometheus_path(model: Option<&str>) -> String {
    match model {
        Some(model) => format!("/metrics?format=prometheus&model={}", query_value(model)),
        None => "/metrics?format=prometheus".to_string(),
    }
}

/// `value` percent-encoded for a query string: every byte but the unreserved
/// characters.
fn query_value(value: &str) -> String {
    value
        .bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}

/// What the requests in flight have done so far, from `/slots`: the tokens
/// they have generated, and whether one is still reading its prompt.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct InFlight {
    generated: u64,
    reading: bool,
}

/// The requests in flight of a `/slots` answer: the rows of slots holding a
/// request (`is_processing`), a preempted one too. One in `prefill` has not
/// finished reading its prompt.
fn in_flight(body: &str) -> Option<InFlight> {
    #[derive(serde::Deserialize)]
    struct Slot {
        #[serde(default)]
        is_processing: bool,
        #[serde(default)]
        state: Option<String>,
        #[serde(default)]
        generated: Option<u64>,
    }
    let slots: Vec<Slot> = serde_json::from_str(body).ok()?;
    Some(
        slots
            .iter()
            .filter(|slot| slot.is_processing)
            .fold(InFlight::default(), |sum, slot| InFlight {
                generated: sum.generated + slot.generated.unwrap_or(0),
                reading: sum.reading || slot.state.as_deref() == Some("prefill"),
            }),
    )
}

#[derive(Debug, Default, Clone, Copy)]
struct RateInputs {
    tokens_per_sec: Option<f64>,
    avg_tokens_per_sec: Option<f64>,
    prompt_tokens_per_sec: Option<f64>,
    avg_prompt_tokens_per_sec: Option<f64>,
    spec_acceptance_rate_live: Option<f64>,
}

/// The per-poll rates and the readings they are taken between.
#[derive(Debug, Default)]
struct LiveRates {
    generation: CounterRate,
    /// The generated count last fed to the rate, which the next may not fall
    /// below (`live_count`).
    generated: Option<f64>,
    /// Basalt's read rate as the last poll read it, `None` when it read none.
    read_rate: Option<f64>,
    /// The `(accepted, draft)` token counters of the last scrape.
    spec: Option<(f64, f64)>,
    /// What the mean generation rate is taken from.
    finished: FinishedRates,
}

impl LiveRates {
    /// The rates since the last poll: of generation, from the scrape's
    /// counter plus what the requests in flight have generated
    /// (`in_flight`); of prompt reading, Basalt's own (`prompt_rate`); and
    /// the acceptance rate of the drafts in between.
    fn observe(
        &mut self,
        raw: &ParsedMetrics,
        in_flight: Option<InFlight>,
        read_rate: Option<f64>,
        now: Instant,
    ) -> (Option<f64>, Option<f64>, Option<f64>) {
        let counter = |name: &str| raw.counters.get(name).copied();
        let generated = live_count(
            counter(GENERATION_TOKENS),
            in_flight.map(|f| f.generated),
            self.generated,
        );
        self.generated = generated.or(self.generated);
        let tokens_per_sec = self.generation.observe(generated, now);
        // Requests running without slots to say what they do may be reading.
        let running = raw.gauge_sum(RUNNING).is_some_and(|n| n > 0.0);
        let reading = in_flight.map_or(running, |f| f.reading);
        let prompt_tokens_per_sec = self.prompt_rate(read_rate, reading);

        let spec = counter(DRAFT_ACCEPTED).zip(counter(DRAFT_OFFERED));
        let spec_live = spec_live_acceptance_rate(self.spec, spec);
        self.spec = spec;
        (tokens_per_sec, prompt_tokens_per_sec, spec_live)
    }

    /// The generation tokens this poll saw finish, over the time their
    /// requests decoded: its part in the mean rate. The live rate is no
    /// sample for the mean, since a request starts and ends partway through
    /// a poll, and that poll's rate counts its idle part too.
    fn finished(&mut self, raw: &ParsedMetrics, now: Instant) -> TokenRates {
        let counter = |name: &str| raw.counters.get(name).copied().unwrap_or(0.0);
        let finished = Finished {
            generation: counter(GENERATION_TOKENS),
            prompt: 0.0,
            service_seconds: counter(DECODE_SECONDS),
            requests: counter(REQUESTS),
        };
        // Basalt counts a request and its tokens at once, and the request
        // total is read first: a request without tokens here has none.
        self.finished.skip_tokenless(finished);
        self.finished.observe(finished, None, now)
    }

    /// This poll's prompt rate: Basalt's read rate where it moved between
    /// the last poll and this one, both of which saw it — a read reported in
    /// between, as it went or as it ended. A figure that has not moved, or
    /// that the last poll did not see, may be the read before's: no rate
    /// then while a read runs, and zero while none does. Basalt's prompt
    /// counter is no rate to take: it moves when a request finishes, by its
    /// whole prompt at once.
    fn prompt_rate(&mut self, read_rate: Option<f64>, reading: bool) -> Option<f64> {
        let last = std::mem::replace(&mut self.read_rate, read_rate);
        match (read_rate, last) {
            (Some(now), Some(last)) if now != last => Some(now),
            _ if reading => None,
            _ => Some(0.0),
        }
    }
}

/// Map one Basalt scrape, and what only its stats document says (`facts`),
/// onto the engine snapshot. `parsed` is the scrape with the counters and
/// histograms the model has retained in place of the engine's own; `warmup`
/// blanks the per-poll rates, and the figures read off what the model
/// retained while it has retained nothing yet.
fn engine_metrics(
    parsed: &ParsedMetrics,
    facts: StatsFacts,
    rates: RateInputs,
    warmup: Warmup,
) -> EngineMetrics {
    let counter = |name: &str| parsed.counters.get(name).copied();
    let count = |value: f64| value.max(0.0) as u64;
    let gauge = |name: &str| parsed.gauge_sum(name).map(count);
    let histogram_mean = |name: &str| {
        mean_ms(
            counter(&format!("{name}_sum")),
            counter(&format!("{name}_count")),
        )
    };

    let prompt_tokens = counter(PROMPT_TOKENS);
    let prefix_queries = counter(PREFIX_QUERY_TOKENS);
    // Prefix cache: prompt tokens read from cached prefixes over all prompt
    // tokens, the token ratio vLLM reports.
    let prefix_cache_hit_rate = match (counter(PREFIX_HIT_TOKENS), prefix_queries) {
        (Some(hits), Some(queries)) if queries > 0.0 => Some(hits / queries * 100.0),
        _ => None,
    };
    // Per-request prefill throughput, Basalt's own: the prompt tokens it
    // read — those from the prefix cache left out — over the seconds it
    // spent reading them, three counters of one population. Not vLLM's
    // prompt tokens over TTFT seconds: Basalt's TTFT includes the queue and
    // misses the raw completions its token counters hold.
    let per_request_prompt_tps = match (
        prompt_tokens,
        counter(PREFIX_HIT_TOKENS),
        counter(PROMPT_SECONDS),
    ) {
        (Some(tokens), Some(hits), Some(seconds)) if seconds > 0.0 => {
            Some((tokens - hits).max(0.0) / seconds)
        }
        _ => None,
    };
    // Per-request decode speed: the inverse of the mean time per output token.
    let tpot_ms = histogram_mean(TPOT);
    let per_request_tps = tpot_ms.filter(|ms| *ms > 0.0).map(|ms| 1000.0 / ms);

    // Speculative decoding, from the draft-position counters, which share
    // one window: every draft token offered and accepted, and the rounds.
    let spec_draft = counter(DRAFT_OFFERED);
    let spec_accepted = counter(DRAFT_ACCEPTED);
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
        active_requests: gauge(RUNNING),
        queued_requests: gauge(WAITING),
        total_requests: counter(REQUESTS).map(count),
        prefix_cache_hit_rate,
        prefix_cache_queries_total: prefix_queries.map(count),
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
        request_slots: facts.request_slots,
        experts_total: gauge(EXPERTS),
        experts_on_gpu: gauge(GPU_EXPERT_SLOTS),
        expert_gpu_cache_mib: facts.expert_gpu_cache_mib,
        expert_host_ram_mib: facts.expert_host_ram_mib,
        expert_activity: facts.expert_activity,
        warming_up,
        ..EngineMetrics::default()
    }
}

/// What a poll fills; expert placement only for a mixture of experts, the
/// models with routed experts, and expert activity only while the engine sends
/// a map of them. Not reported: batch size (Basalt counts no
/// tokens per engine step), preemptions and swapped requests (the stats
/// document has them only once a request has run, and only for some
/// models), queue time (its TTFT includes the queue, which it does not time
/// apart), KV cache use, and inter-token latency.
fn basalt_groups(mixture_of_experts: bool, expert_activity: bool) -> BTreeSet<MetricGroup> {
    let mut groups = BTreeSet::from([
        MetricGroup::Throughput,
        MetricGroup::ActiveRequests,
        MetricGroup::RequestTotal,
        MetricGroup::PrefixCache,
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
    if mixture_of_experts {
        groups.insert(MetricGroup::ExpertPlacement);
    }
    if expert_activity {
        groups.insert(MetricGroup::ExpertActivity);
    }
    groups
}

/// Warmup skipping the first `skip` requests, counted on every route
/// (`REQUESTS`).
fn warmup(skip: u64) -> WarmupTracker {
    WarmupTracker::new(skip, REQUESTS)
}

/// What one answered keyed request says about the dashboard's key: 2xx
/// accepted it (`Some(false)`), 401/403 refused it (`Some(true)`), and any
/// other answer says nothing (`None`).
fn refusal_signal(status: u16) -> Option<bool> {
    match status {
        200..=299 => Some(false),
        401 | 403 => Some(true),
        _ => None,
    }
}

pub struct BasaltAdapter {
    /// The endpoint, and the key of a server started with `--api-key-file`,
    /// which gates every route but `/health`.
    http: EngineHttp,
    /// Model identity when `/health` names none: `/v1/models`, else the
    /// command line's `--alias`.
    model: ModelResolver,
    rates: Mutex<LiveRates>,
    warmup: WarmupTracker,
    /// Latched by each answered stats request: true when it refused the
    /// dashboard's key (401/403), false when it answered. Any other answer,
    /// and a server that could not be reached, leaves it alone.
    metrics_refused: AtomicBool,
    /// Whether the model is a mixture of experts, as the last scrape of a
    /// serving model said (`mixture_of_experts`); not assumed until one has,
    /// so a dense model never shows experts it does not have as missing.
    mixture_of_experts: AtomicBool,
    /// Whether the last stats document held a map of the experts' activity.
    expert_activity: AtomicBool,
}

impl BasaltAdapter {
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
            warmup: warmup(warmup_skip_from_env()),
            metrics_refused: AtomicBool::new(false),
            mixture_of_experts: AtomicBool::new(false),
            expert_activity: AtomicBool::new(false),
        }
    }

    /// Record what an answered request says about the dashboard's key.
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

    /// `/health` as JSON, when it answers 2xx with JSON.
    async fn health(&self) -> Option<Value> {
        let response = self.http.get("/health").send().await.ok()?;
        if !response.status().is_success() {
            return None;
        }
        serde_json::from_str(&response.text().await.ok()?).ok()
    }

    /// What the requests in flight have counted, from `/slots`.
    async fn read_slots(&self) -> Option<InFlight> {
        let response = self.http.get("/slots").send().await.ok()?;
        if !response.status().is_success() {
            return None;
        }
        in_flight(&response.text().await.ok()?)
    }
}

#[async_trait]
impl EngineAdapter for BasaltAdapter {
    fn engine_type(&self) -> EngineType {
        EngineType::Basalt
    }

    fn endpoint(&self) -> &str {
        self.http.endpoint()
    }

    fn metric_groups(&self) -> BTreeSet<MetricGroup> {
        basalt_groups(
            self.mixture_of_experts.load(Ordering::Relaxed),
            self.expert_activity.load(Ordering::Relaxed),
        )
    }

    fn metrics_error(&self) -> Option<MetricsError> {
        self.metrics_refused
            .load(Ordering::Relaxed)
            .then_some(MetricsError::AuthRequired)
    }

    /// `/health` is public: 200 is running, or loading while it says
    /// `loading` (a model loading or waking); 503 is a server still
    /// registering its models.
    async fn health_check(&self) -> EngineStatus {
        match self.http.get("/health").send().await {
            Ok(r) if r.status().is_success() => {
                let loading = r
                    .text()
                    .await
                    .ok()
                    .and_then(|body| serde_json::from_str::<Value>(&body).ok())
                    .and_then(|health| health.get("loading")?.as_bool())
                    .unwrap_or(false);
                if loading {
                    EngineStatus::Loading
                } else {
                    EngineStatus::Running
                }
            }
            Ok(r) if r.status().as_u16() == 503 => EngineStatus::Loading,
            Ok(r) => EngineStatus::Error(format!("HTTP {}", r.status())),
            Err(e) => EngineStatus::Error(error_chain(&e)),
        }
    }

    /// The model `/health` names — public, so it shows without a key — else
    /// `/v1/models` or the command line's `--alias`.
    async fn get_model_info(&self) -> ModelResolution {
        let named = self.health().await.and_then(|health| {
            let model = health.get("model")?.as_str()?.trim();
            (!model.is_empty()).then(|| model.to_string())
        });
        match named {
            Some(model) => ModelResolution {
                model: Some(ModelInfo::named(model)),
                metadata_error: None,
            },
            None => self.model.resolve(&self.http).await,
        }
    }

    async fn get_metrics(&self, retained: &RetentionScope) -> Option<EngineMetrics> {
        // The stats document names the model the server shows; the scrape
        // is asked for that model's series alone.
        let (status, body) = self.http.scrape("/metrics", retained).await?;
        self.latch(status);
        if !(200..300).contains(&status) {
            return None;
        }
        let stats: Value = serde_json::from_str(&body).ok()?;
        let model = stats
            .pointer("/engine/model")
            .and_then(Value::as_str)
            .filter(|model| !model.is_empty());
        // Another model than the one this poll is for: the server swapped.
        // Its counters are not this model's to retain, nor its slots this
        // model's requests; the model is resolved again, as after a restart.
        if model
            .zip(retained.model())
            .is_some_and(|(shown, scoped)| shown != scoped)
        {
            retained.note_restart();
            *self.rates.lock().await = LiveRates::default();
            return None;
        }
        let (status, body) = self.http.scrape(&prometheus_path(model), retained).await?;
        if !(200..300).contains(&status) {
            return None;
        }
        let mut raw = parse_basalt(&body)?;
        fold_request_total(&mut raw, &stats);
        if let Some(moe) = mixture_of_experts(&raw) {
            self.mixture_of_experts.store(moe, Ordering::Relaxed);
        }
        let facts = stats_facts(&stats);
        self.expert_activity
            .store(facts.expert_activity.is_some(), Ordering::Relaxed);

        let folded = retained.observe(&raw, &self.warmup);
        if folded.just_transitioned {
            *self.rates.lock().await = LiveRates::default();
            tracing::info!(
                endpoint = %self.http.endpoint(),
                "warmup complete — steady-state metrics now reported"
            );
        }
        // A running request's tokens are in no counter until it finishes:
        // asked only now, with one in flight.
        let in_flight = if raw.gauge_sum(RUNNING).is_some_and(|n| n > 0.0) {
            self.read_slots().await
        } else {
            None
        };
        let now = Instant::now();
        let ((tokens_per_sec, prompt_tokens_per_sec, spec_live), finished) = {
            let mut rates = self.rates.lock().await;
            (
                rates.observe(&raw, in_flight, read_rate(&stats), now),
                rates.finished(&raw, now),
            )
        };
        retained.mean_rates_over(finished.serving_seconds, finished.mean_generation, None);
        let (avg_tokens_per_sec, avg_prompt_tokens_per_sec) =
            retained.mean_rates(None, prompt_tokens_per_sec);

        Some(engine_metrics(
            &folded.adjusted,
            facts,
            RateInputs {
                tokens_per_sec,
                avg_tokens_per_sec,
                prompt_tokens_per_sec,
                avg_prompt_tokens_per_sec,
                spec_acceptance_rate_live: spec_live,
            },
            folded.warmup,
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engines::retention::Retention;
    use crate::engines::test_server::TestServer;
    use std::sync::atomic::{AtomicU64, AtomicUsize};
    use std::sync::Arc;
    use std::time::Duration;

    /// The captured server's answers (Basalt v0.7.2 on a DGX Spark serving
    /// qwen4-35b-a3b with MTP drafts, 2026-12-10): its public `/health`, its
    /// refusal without the key, the stats document and Prometheus text idle
    /// after 163 requests and with two requests generating, and `/slots`
    /// with those two in flight.
    const HEALTH: &str = include_str!("fixtures/basalt_health.json");
    const NO_KEY: &str = include_str!("fixtures/basalt_no_key_401.json");
    const IDLE: &str = include_str!("fixtures/basalt_metrics_idle.txt");
    const GENERATING: &str = include_str!("fixtures/basalt_metrics_generating.txt");
    const STATS_IDLE: &str = include_str!("fixtures/basalt_metrics_idle.json");
    const STATS_GENERATING: &str = include_str!("fixtures/basalt_metrics_generating.json");
    const SLOTS_GENERATING: &str = include_str!("fixtures/basalt_slots_generating.json");
    /// An `experts_map` of v0.7.3 and later. Constructed, not captured: 576
    /// cells summed over 10,240 experts as `include/basalt/core/expert_map.hpp`
    /// sums them, for a made-up spread of lookups at 60 tok/s, and put into JSON
    /// by v0.12.0's own `serve/engine/console.py`.
    const EXPERTS_MAP_576: &str = include_str!("fixtures/basalt_experts_map_576.json");
    /// The scrape path of the captured server's model.
    const SCRAPE: &str = "/metrics?format=prometheus&model=qwen4-35b-a3b";

    fn metrics_of(body: &str, stats: &str) -> EngineMetrics {
        let mut parsed = parse_basalt(body).expect("a Basalt scrape");
        fold_request_total(&mut parsed, &serde_json::from_str(stats).unwrap());
        engine_metrics(
            &parsed,
            StatsFacts::default(),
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

    fn adapter(url: &str, api_key: Option<&str>) -> BasaltAdapter {
        let mut adapter = BasaltAdapter::new(
            reqwest::Client::new(),
            url.to_string(),
            None,
            api_key.map(str::to_string),
        );
        adapter.warmup = warmup(0);
        adapter
    }

    /// A server answering as the captured one does: `/health` to anyone,
    /// the keyed routes to key `k` while `open` holds, the stats document
    /// `stats` and the scrape `scrape` for its model.
    async fn basalt_server(
        stats: &'static str,
        scrape: &'static str,
        open: Arc<AtomicBool>,
    ) -> TestServer {
        TestServer::start(move |r| {
            let keyed =
                r.authorization.as_deref() == Some("Bearer k") && open.load(Ordering::SeqCst);
            match r.path.as_str() {
                "/health" => (200, HEALTH.to_string()),
                _ if !keyed => (401, NO_KEY.to_string()),
                "/metrics" => (200, stats.to_string()),
                SCRAPE => (200, scrape.to_string()),
                "/slots" => (200, SLOTS_GENERATING.to_string()),
                _ => (404, r#"{"error":{"message":"not found"}}"#.to_string()),
            }
        })
        .await
    }

    #[test]
    fn the_generating_scrape_maps_onto_the_fields_basalt_reports() {
        let m = metrics_of(GENERATING, STATS_GENERATING);
        assert_eq!(m.active_requests, Some(2));
        assert_eq!(m.queued_requests, Some(0));
        assert_eq!(m.total_requests, Some(164));
        assert_eq!(m.total_prompt_tokens, Some(5_666_518));
        assert_eq!(m.total_generation_tokens, Some(156_117));
        assert_eq!(m.prefix_cache_queries_total, Some(5_666_518));
        assert_close(m.prefix_cache_hit_rate, 3_906_864.0 / 5_666_518.0 * 100.0);
        // The draft positions' sums, and position 1's offers as the rounds.
        assert_eq!(m.spec_decode_draft_tokens_total, Some(146_960));
        assert_eq!(m.spec_decode_accepted_tokens_total, Some(99_612));
        assert_eq!(m.spec_decode_drafts_total, Some(49_520));
        assert_close(m.spec_decode_acceptance_rate, 99_612.0 / 146_960.0 * 100.0);
        assert_close(m.spec_decode_mean_acceptance_length, 99_612.0 / 49_520.0);
        let ttft_sum = 271.513_726_472_854_6;
        assert_close(m.ttft_ms, ttft_sum / 163.0 * 1000.0);
        // Basalt's own read rate: the 1,759,654 tokens it read, those from
        // the prefix cache left out, over its 240.17 s of reading.
        let prompt_seconds = 240.170_799_999_999_96;
        assert_close(
            m.per_request_prompt_tps,
            (5_666_518.0 - 3_906_864.0) / prompt_seconds,
        );
        assert_eq!(m.per_request_prompt_tps.map(f64::round), Some(7_327.0));
        assert_close(m.e2e_latency_ms, 1_792.662_149_906_158_4 / 164.0 * 1000.0);
        let tpot_ms = 1.828_080_384_620_965_7 / 163.0 * 1000.0;
        assert_close(m.tpot_ms, tpot_ms);
        assert_close(m.per_request_tps, 1000.0 / tpot_ms);
        for (name, percentiles) in [
            ("TTFT", &m.ttft_percentiles),
            ("E2E", &m.e2e_percentiles),
            ("TPOT", &m.tpot_percentiles),
        ] {
            let p = percentiles.as_ref().expect(name);
            assert!(
                p.p50_ms.is_some() && p.p95_ms.is_some() && p.p99_ms.is_some(),
                "{name}"
            );
        }
        assert!(m.ttft_buckets.is_some() && m.e2e_buckets.is_some() && m.tpot_buckets.is_some());
        assert!(m.ttft_goodput_pct.is_some());
        assert!(m.e2e_goodput_pct.is_some());
        assert!(m.tpot_goodput_pct.is_some());
        // Nothing stands in for a figure Basalt does not report.
        assert_eq!(m.avg_batch_size, None);
        assert_eq!(m.kv_cache_percent, None);
        assert_eq!(m.queue_time_ms, None);
        assert_eq!(m.inter_token_latency_ms, None);
        assert!(m.itl_percentiles.is_none());
        assert_eq!(m.preemptions_total, None);
        assert_eq!(m.swapped_requests, None);
    }

    #[test]
    fn the_idle_scrape_has_nothing_running() {
        let m = metrics_of(IDLE, STATS_IDLE);
        assert_eq!(m.active_requests, Some(0));
        assert_eq!(m.queued_requests, Some(0));
        assert_eq!(m.total_requests, Some(163));
        assert_eq!(m.spec_decode_drafts_total, Some(49_518));
    }

    #[test]
    fn basalt_declares_the_groups_its_scrape_fills() {
        // Expert placement and activity only once a poll says the model has
        // experts.
        assert_eq!(
            adapter("http://127.0.0.1:1", None).metric_groups(),
            BTreeSet::from([
                MetricGroup::Throughput,
                MetricGroup::ActiveRequests,
                MetricGroup::RequestTotal,
                MetricGroup::PrefixCache,
                MetricGroup::SpeculativeDecoding,
                MetricGroup::TtftMean,
                MetricGroup::TtftPercentiles,
                MetricGroup::TtftTail,
                MetricGroup::E2eMean,
                MetricGroup::E2ePercentiles,
                MetricGroup::TpotMean,
                MetricGroup::TpotPercentiles,
                MetricGroup::RequestSlots,
            ]),
        );
        // What the declared groups keep of a full poll is all of it.
        let rate = Some(1.0);
        let m = engine_metrics(
            &parse_basalt(GENERATING).unwrap(),
            stats_facts(&serde_json::from_str(STATS_GENERATING).unwrap()),
            RateInputs {
                tokens_per_sec: rate,
                avg_tokens_per_sec: rate,
                prompt_tokens_per_sec: rate,
                avg_prompt_tokens_per_sec: rate,
                spec_acceptance_rate_live: rate,
            },
            Warmup::Over,
        );
        assert_eq!(
            serde_json::to_value(m.clone().reported_only(&basalt_groups(true, true))).unwrap(),
            serde_json::to_value(&m).unwrap(),
        );
    }

    /// The captured model holds every one of its 10,240 routed experts in
    /// the GB10's expert cache, 17,282 MiB of it, and keeps a 17,969 MiB
    /// copy of them in host RAM: two allocations, side by side, not summed.
    /// It runs two of its eight request slots.
    #[test]
    fn a_poll_says_where_the_experts_live_and_how_many_slots_there_are() {
        let stats = serde_json::from_str(STATS_GENERATING).unwrap();
        let m = engine_metrics(
            &parse_basalt(GENERATING).unwrap(),
            stats_facts(&stats),
            RateInputs::default(),
            Warmup::Over,
        );
        assert_eq!(m.experts_total, Some(10_240));
        assert_eq!(m.experts_on_gpu, Some(10_240));
        assert_eq!(m.expert_gpu_cache_mib, Some(17_282.0));
        assert_eq!(m.expert_host_ram_mib, Some(17_969.0));
        assert_eq!(m.request_slots, Some(8));
        assert_eq!(m.active_requests, Some(2));
    }

    #[test]
    fn the_stats_facts_read_numbers_and_numbers_in_strings() {
        let facts = |json: &str| stats_facts(&serde_json::from_str(json).unwrap());
        assert_eq!(
            facts(
                r#"{"engine":{"expert_cache_mib":"512","ram_experts_mib":0},
                    "live":{"slots":{"total":4}}}"#
            ),
            StatsFacts {
                request_slots: Some(4),
                expert_gpu_cache_mib: Some(512.0),
                expert_host_ram_mib: Some(0.0),
                expert_activity: None,
            }
        );
        assert_eq!(
            facts(r#"{"engine":{"expert_cache_mib":null},"live":{}}"#),
            StatsFacts::default()
        );
    }

    /// The stats document of the captured server with another expert map.
    fn stats_with_map(map: Value) -> Value {
        let mut stats: Value = serde_json::from_str(STATS_IDLE).unwrap();
        stats["experts_map"] = map;
        stats
    }

    /// What v0.7.3 and later send for a dense model: the bytes of its weights
    /// as the total, and no lookups. Constructed from `weight_map_build`.
    fn weights_map() -> Value {
        serde_json::json!({
            "kind": "weights", "total": 17_179_869_184_u64, "window_s": 1,
            "tier": vec![0; 576], "routed": vec![0; 576], "recent": vec![0.0; 576],
        })
    }

    /// The captured v0.7.2 maps: 640 of the 10,240 experts, one to a cell.
    #[test]
    fn a_map_without_a_kind_is_a_sample_of_the_experts() {
        let activity = |stats: &str| {
            expert_activity(&serde_json::from_str(stats).unwrap()).expect("expert activity")
        };
        let busy = activity(STATS_GENERATING);
        assert_eq!((busy.total, busy.cells), (10_240, ExpertCells::Sampled));
        assert_eq!((busy.routed.len(), busy.recent.len()), (640, 640));
        // 1.93 lookups a second and 10.27 lately, 1.04 lately: to a tenth.
        assert_eq!(busy.routed[..2], [1.9, 0.0]);
        assert_eq!(busy.recent[..2], [10.3, 1.0]);

        let idle = activity(STATS_IDLE);
        assert_eq!(idle.total, 10_240);
        assert!(idle.routed.iter().chain(&idle.recent).all(|n| *n == 0.0));
    }

    #[test]
    fn a_map_of_kind_experts_adds_the_experts_up() {
        let map: Value = serde_json::from_str(EXPERTS_MAP_576).unwrap();
        let activity = expert_activity(&stats_with_map(map)).expect("expert activity");
        assert_eq!(
            (activity.total, activity.cells),
            (10_240, ExpertCells::Summed)
        );
        assert_eq!((activity.routed.len(), activity.recent.len()), (576, 576));
        // 60 tok/s through 40 layers that ask 8 experts each.
        assert_eq!(activity.routed.iter().sum::<f32>(), 19_200.0);
    }

    /// A model of fewer experts than a map has cells: as many cells as experts.
    #[test]
    fn a_map_has_as_many_cells_as_the_engine_sends() {
        let map = serde_json::json!({
            "kind": "experts", "total": 3, "tier": [0, 0, 0],
            "routed": [4, 0, 2.25], "recent": [9.04, 0, 1],
        });
        assert_eq!(
            expert_activity(&stats_with_map(map)),
            Some(ExpertActivity {
                total: 3,
                cells: ExpertCells::Summed,
                routed: vec![4.0, 0.0, 2.3],
                recent: vec![9.0, 0.0, 1.0],
            })
        );
    }

    #[test]
    fn a_map_that_counts_no_lookups_or_cannot_be_read_is_no_expert_activity() {
        let good = serde_json::json!({
            "kind": "experts", "total": 4, "tier": [0, 0], "routed": [1, 2], "recent": [3, 4],
        });
        assert!(expert_activity(&stats_with_map(good.clone())).is_some());
        let with = |key: &str, value: Value| {
            let mut map = good.clone();
            map[key] = value;
            map
        };
        for (name, map) in [
            ("a dense model's weights", weights_map()),
            ("before the engine's first report", Value::Null),
            ("a kind of a later Basalt", with("kind", "heads".into())),
            (
                "fewer recent than routed",
                with("recent", [3].as_slice().into()),
            ),
            ("no routed", with("routed", Value::Null)),
            (
                "words for a rate",
                with("routed", serde_json::json!([1, "2"])),
            ),
            ("a null rate", with("recent", serde_json::json!([1, null]))),
            (
                "a negative rate",
                with("routed", serde_json::json!([1, -2])),
            ),
            (
                "a rate past any number",
                with("routed", serde_json::json!([1, 1e300])),
            ),
            ("more cells than experts", with("total", 1.into())),
            ("a total that is no count", with("total", "4".into())),
            ("no total", with("total", Value::Null)),
            ("no cells", {
                let mut map = with("routed", serde_json::json!([]));
                map["recent"] = serde_json::json!([]);
                map
            }),
            ("not a map", serde_json::json!([1, 2])),
        ] {
            assert_eq!(expert_activity(&stats_with_map(map)), None, "{name}");
        }
        let without: Value = serde_json::json!({ "engine": {} });
        assert_eq!(expert_activity(&without), None, "a Basalt without a map");
    }

    /// The captured scrape without its expert count: a dense model's.
    fn dense(scrape: &str) -> String {
        scrape
            .lines()
            .filter(|line| !line.contains("basalt_experts"))
            .map(|line| format!("{line}\n"))
            .collect()
    }

    /// The captured scrape of a model loading.
    fn loading(scrape: &str) -> String {
        scrape
            .replace(r#"state="idle"} 1"#, r#"state="idle"} 0"#)
            .replace(r#"state="generating"} 1"#, r#"state="generating"} 0"#)
            .replace(r#"state="loading"} 0"#, r#"state="loading"} 1"#)
    }

    #[test]
    fn a_serving_model_with_routed_experts_is_a_mixture_of_experts() {
        assert_eq!(
            mixture_of_experts(&parse_basalt(GENERATING).unwrap()),
            Some(true)
        );
        assert_eq!(mixture_of_experts(&parse_basalt(IDLE).unwrap()), Some(true));
        assert_eq!(
            mixture_of_experts(&parse_basalt(&dense(GENERATING)).unwrap()),
            Some(false)
        );
        // A model loading has not said.
        assert_eq!(
            mixture_of_experts(&parse_basalt(&loading(&dense(GENERATING))).unwrap()),
            None
        );
    }

    /// Expert placement is declared once a scrape of the model serving says
    /// it has routed experts, and dropped once one says it has none; a
    /// scrape of it loading, which may not name its experts yet, leaves
    /// that be. Before any scrape has said, nothing is declared: a dense
    /// model never shows experts it does not have as missing.
    #[tokio::test]
    async fn only_a_mixture_of_experts_declares_expert_placement() {
        let scrapes = [IDLE.to_string(), loading(&dense(IDLE)), dense(IDLE)];
        let poll = Arc::new(AtomicUsize::new(0));
        let step = poll.clone();
        let server = TestServer::start(move |r| match r.path.as_str() {
            "/metrics" => (200, STATS_IDLE.to_string()),
            SCRAPE => (200, scrapes[step.fetch_add(1, Ordering::SeqCst)].clone()),
            _ => (404, String::new()),
        })
        .await;
        let adapter = adapter(&server.url, None);
        let retained = RetentionScope::detached();
        let declared = || {
            adapter
                .metric_groups()
                .contains(&MetricGroup::ExpertPlacement)
        };
        assert!(!declared());

        // A mixture of experts, serving.
        adapter.get_metrics(&retained).await.expect("metrics");
        assert!(declared());
        assert!(adapter.metric_groups().contains(&MetricGroup::RequestSlots));
        // Another model loading has not said.
        adapter.get_metrics(&retained).await.expect("metrics");
        assert!(declared());
        // A dense model, serving.
        adapter.get_metrics(&retained).await.expect("metrics");
        assert!(!declared());
        assert_eq!(poll.load(Ordering::SeqCst), 3);
    }

    /// Expert activity is declared by each poll for itself: with a map of
    /// experts, and not while the engine has sent none or serves a dense model.
    #[tokio::test]
    async fn only_a_poll_with_a_map_of_experts_declares_expert_activity() {
        let experts = serde_json::from_str(EXPERTS_MAP_576).unwrap();
        let polls =
            [Value::Null, experts, weights_map()].map(|map| stats_with_map(map).to_string());
        let poll = Arc::new(AtomicUsize::new(0));
        let step = poll.clone();
        let server = TestServer::start(move |r| match r.path.as_str() {
            "/metrics" => (200, polls[step.fetch_add(1, Ordering::SeqCst)].clone()),
            SCRAPE => (200, IDLE.to_string()),
            _ => (404, String::new()),
        })
        .await;
        let adapter = adapter(&server.url, None);
        let retained = RetentionScope::detached();
        for (name, declared) in [("null", false), ("experts", true), ("weights", false)] {
            let m = adapter.get_metrics(&retained).await.expect("metrics");
            assert_eq!(m.expert_activity.is_some(), declared, "{name}");
            assert_eq!(
                adapter
                    .metric_groups()
                    .contains(&MetricGroup::ExpertActivity),
                declared,
                "{name}"
            );
        }
        assert_eq!(poll.load(Ordering::SeqCst), 3);
    }

    #[test]
    fn warmup_blanks_the_rates_and_a_first_warmup_the_retained_figures_too() {
        let parsed = parse_basalt(GENERATING).unwrap();
        let rate = Some(5.0);
        let rates = RateInputs {
            tokens_per_sec: rate,
            avg_tokens_per_sec: rate,
            prompt_tokens_per_sec: rate,
            avg_prompt_tokens_per_sec: rate,
            spec_acceptance_rate_live: rate,
        };
        let again = engine_metrics(&parsed, StatsFacts::default(), rates, Warmup::Again);
        assert!(again.warming_up);
        assert_eq!(again.tokens_per_sec, None);
        assert_eq!(again.prompt_tokens_per_sec, None);
        assert_eq!(again.spec_decode_acceptance_rate_live, None);
        assert_eq!(again.avg_tokens_per_sec, rate);
        assert!(again.ttft_ms.is_some() && again.ttft_percentiles.is_some());

        let first = engine_metrics(&parsed, StatsFacts::default(), rates, Warmup::First);
        assert_eq!(first.avg_tokens_per_sec, None);
        assert_eq!(first.ttft_ms, None);
        assert!(first.ttft_percentiles.is_none() && first.tpot_buckets.is_none());
        assert_eq!(first.active_requests, Some(2));
    }

    #[test]
    fn a_scrape_without_basalt_series_is_not_basalt() {
        assert!(parse_basalt("vllm:num_requests_running 1\n").is_none());
        assert!(parse_basalt("").is_none());
    }

    #[test]
    fn the_scrape_asks_for_the_shown_model_by_its_escaped_name() {
        assert_eq!(prometheus_path(Some("qwen4-35b-a3b")), SCRAPE);
        assert_eq!(
            prometheus_path(Some("a b/c&d")),
            "/metrics?format=prometheus&model=a%20b%2Fc%26d"
        );
        assert_eq!(prometheus_path(None), "/metrics?format=prometheus");
    }

    #[test]
    fn the_slots_count_what_the_requests_in_flight_have_generated_and_whether_one_reads() {
        // Slots 3 and 7 decode: 7 and 4 tokens out.
        assert_eq!(
            in_flight(SLOTS_GENERATING),
            Some(InFlight {
                generated: 11,
                reading: false,
            })
        );
        assert_eq!(in_flight("[]"), Some(InFlight::default()));
        assert_eq!(
            in_flight(
                r#"[{"is_processing":true,"state":"prefill","generated":0,"prefill_done":null},
                    {"is_processing":true,"state":"decoding","generated":5}]"#
            ),
            Some(InFlight {
                generated: 5,
                reading: true,
            })
        );
        assert_eq!(in_flight("{}"), None);
    }

    /// Basalt counts a request's tokens when it finishes. While two run,
    /// the rate moves with what they have generated; when they finish it
    /// carries on from there, and a request in neither the counter nor the
    /// slots for one poll does not take it below zero.
    #[test]
    fn a_running_requests_tokens_move_the_rate_before_it_finishes() {
        let running = parse_basalt(GENERATING).unwrap();
        let finished = parse_basalt(&GENERATING.replace(
            r#"basalt_generation_tokens_total{model_name="qwen4-35b-a3b"} 156117"#,
            r#"basalt_generation_tokens_total{model_name="qwen4-35b-a3b"} 156177"#,
        ))
        .unwrap();
        let in_flight = |generated| {
            Some(InFlight {
                generated,
                reading: false,
            })
        };
        let start = Instant::now();
        let at = |s: u64| start + Duration::from_secs(s);
        let mut rates = LiveRates::default();
        assert_eq!(rates.observe(&running, in_flight(11), None, at(0)).0, None);
        let (generation, _, _) = rates.observe(&running, in_flight(51), None, at(1));
        assert_close(generation, 40.0);
        // They finish with 60 tokens between them: 9 more since the last poll.
        let (generation, _, _) = rates.observe(&finished, Some(InFlight::default()), None, at(2));
        assert_close(generation, 9.0);
        // A late scrape without their tokens, and slots without them.
        let (generation, _, _) = rates.observe(&running, Some(InFlight::default()), None, at(3));
        assert_close(generation, 0.0);
    }

    /// The live acceptance rate is that of the drafts between two scrapes:
    /// 12 of the 14 draft tokens offered between the captured idle and
    /// generating scrapes were accepted.
    #[test]
    fn the_live_acceptance_rate_is_the_drafts_since_the_last_poll() {
        let mut rates = LiveRates::default();
        let start = Instant::now();
        rates.observe(&parse_basalt(IDLE).unwrap(), None, None, start);
        let (_, _, live) = rates.observe(
            &parse_basalt(GENERATING).unwrap(),
            None,
            None,
            start + Duration::from_secs(1),
        );
        assert_close(live, 12.0 / 14.0 * 100.0);
    }

    /// Basalt's read rate and whether a slot read, once a second, as a live
    /// run on the Spark recorded them (2026-12-10): idle; one request
    /// reading 8,024 tokens; idle; five reading 8,004 to 17,063 tokens one
    /// after another, beside those generating; idle. `None` is idle, when
    /// Basalt shows no read rate. The clients' timings put each read at
    /// 5,120 to 8,095 tok/s, and the reads that reported as they went
    /// touched 8,370. The first figure of each read is the read before's.
    const RECORDED_RUN: [(Option<f64>, bool); 46] = {
        const IDLE: (Option<f64>, bool) = (None, false);
        const fn reading(rate: f64) -> (Option<f64>, bool) {
            (Some(rate), true)
        }
        const fn generating(rate: f64) -> (Option<f64>, bool) {
            (Some(rate), false)
        }
        [
            IDLE,
            IDLE,
            IDLE,
            IDLE,
            IDLE,
            IDLE,
            IDLE,
            IDLE,
            reading(6650.3),
            reading(6650.3),
            generating(7902.8),
            generating(7902.8),
            generating(7902.8),
            IDLE,
            IDLE,
            IDLE,
            IDLE,
            IDLE,
            IDLE,
            reading(7902.8),
            reading(7921.4),
            reading(7921.4),
            reading(7565.3),
            reading(8094.9),
            reading(8094.9),
            reading(7734.9),
            reading(8370.1),
            reading(6496.4),
            generating(5158.0),
            generating(5158.0),
            generating(5158.0),
            generating(5158.0),
            generating(5158.0),
            generating(5158.0),
            IDLE,
            IDLE,
            IDLE,
            IDLE,
            IDLE,
            IDLE,
            IDLE,
            IDLE,
            IDLE,
            IDLE,
            IDLE,
            IDLE,
        ]
    };

    /// The recorded run replayed through the adapter: while Basalt reads,
    /// the prompt rate is its own read rate or nothing, never the read
    /// before's, never zero and never a spike — the prompt counter, which
    /// moves a whole prompt at once, read 37,849 tok/s on this run. Each
    /// read shows once Basalt reports it; the mean is of the polls it
    /// showed on.
    #[tokio::test]
    async fn the_prompt_rate_is_basalts_read_rate_and_never_the_read_befores() {
        const RUNNING_2: &str = r#"basalt_requests_running{model_name="qwen4-35b-a3b"} 2"#;
        const RUNNING_0: &str = r#"basalt_requests_running{model_name="qwen4-35b-a3b"} 0"#;
        let poll = Arc::new(AtomicUsize::new(0));
        let step = poll.clone();
        let stats: Value = serde_json::from_str(STATS_GENERATING).unwrap();
        let reading_slots = r#"[{"id":0,"is_processing":true,"state":"prefill","generated":0,"prefill_done":null},
            {"id":3,"is_processing":true,"state":"decoding","generated":40}]"#;
        let server = TestServer::start(move |r| {
            // Each poll starts with the stats document.
            if r.path == "/metrics" {
                step.fetch_add(1, Ordering::SeqCst);
            }
            let (rate, reading) = RECORDED_RUN[step.load(Ordering::SeqCst) - 1];
            match r.path.as_str() {
                "/metrics" => {
                    let mut stats = stats.clone();
                    stats["live"]["prefill_tok_s_mean"] = rate.into();
                    (200, stats.to_string())
                }
                SCRAPE if rate.is_none() => (200, GENERATING.replace(RUNNING_2, RUNNING_0)),
                SCRAPE => (200, GENERATING.to_string()),
                "/slots" if reading => (200, reading_slots.to_string()),
                "/slots" => (200, SLOTS_GENERATING.to_string()),
                _ => (404, String::new()),
            }
        })
        .await;
        let adapter = adapter(&server.url, None);
        let retained = RetentionScope::detached();
        let mut polls = Vec::new();
        for _ in RECORDED_RUN {
            polls.push(adapter.get_metrics(&retained).await.expect("metrics"));
        }
        assert_eq!(poll.load(Ordering::SeqCst), RECORDED_RUN.len());

        let rates: Vec<Option<f64>> = polls.iter().map(|m| m.prompt_tokens_per_sec).collect();
        let shown: Vec<f64> = rates
            .iter()
            .flatten()
            .copied()
            .filter(|r| *r > 0.0)
            .collect();
        assert_eq!(
            shown,
            [7902.8, 7921.4, 7565.3, 8094.9, 7734.9, 8370.1, 6496.4, 5158.0]
        );
        for (second, ((figure, reading), rate)) in RECORDED_RUN.iter().zip(&rates).enumerate() {
            if *reading {
                assert!(
                    rate.is_none_or(|r| (5_000.0..=8_500.0).contains(&r)),
                    "{second} s: {rate:?} while reading"
                );
            } else if figure.is_none() {
                assert_eq!(*rate, Some(0.0), "{second} s: idle");
            }
        }
        // The first figure of a read is the read before's: never shown.
        assert_eq!((rates[8], rates[9], rates[19]), (None, None, None));
        let mean = shown.iter().sum::<f64>() / shown.len() as f64;
        assert_close(polls[45].avg_prompt_tokens_per_sec, mean);
    }

    /// A raw completion (`/v1/completions`, Kobold's routes) reaches
    /// neither Basalt's finished-request counter nor its histograms, only
    /// the stats document's request total: warmup counts it there.
    #[tokio::test]
    async fn warmup_counts_the_raw_completions_too() {
        let requests = Arc::new(AtomicU64::new(164));
        let total = requests.clone();
        let stats: Value = serde_json::from_str(STATS_GENERATING).unwrap();
        let server = TestServer::start(move |r| match r.path.as_str() {
            "/metrics" => {
                let mut stats = stats.clone();
                stats["totals"]["requests"] = total.load(Ordering::SeqCst).into();
                (200, stats.to_string())
            }
            SCRAPE => (200, GENERATING.to_string()),
            "/slots" => (200, SLOTS_GENERATING.to_string()),
            _ => (404, String::new()),
        })
        .await;
        let mut adapter = adapter(&server.url, None);
        adapter.warmup = warmup(1);
        let retained = RetentionScope::detached();
        assert!(adapter.get_metrics(&retained).await.unwrap().warming_up);

        // One raw completion: the request total moves, the scrape does not.
        requests.store(165, Ordering::SeqCst);
        let m = adapter.get_metrics(&retained).await.unwrap();
        assert!(!m.warming_up);
    }

    /// One raw completion of 791 tokens, decoded in 10 s. The mean rate is
    /// its tokens over those seconds, whatever the polls beside it read
    /// while it ran, and the request total counts it. Basalt puts no raw
    /// completion in its latency histograms, so the latencies stay empty.
    #[tokio::test]
    async fn a_raw_completion_counts_in_the_mean_rate_and_the_request_total() {
        const TOKENS: &str = r#"basalt_generation_tokens_total{model_name="qwen4-35b-a3b"} "#;
        const SECONDS: &str = r#"basalt_decode_seconds_total{model_name="qwen4-35b-a3b"} "#;
        let after = GENERATING
            .replace(&format!("{TOKENS}156117"), &format!("{TOKENS}156908"))
            .replace(
                &format!("{SECONDS}1519.6765999999986"),
                &format!("{SECONDS}1529.6765999999986"),
            );
        assert_ne!(after, GENERATING);
        let finished = Arc::new(AtomicBool::new(false));
        let done = finished.clone();
        let server = TestServer::start(move |r| {
            let done = done.load(Ordering::SeqCst);
            match r.path.as_str() {
                "/metrics" => {
                    let mut stats: Value = serde_json::from_str(STATS_GENERATING).unwrap();
                    stats["totals"]["requests"] = (164 + u64::from(done)).into();
                    (200, stats.to_string())
                }
                SCRAPE if done => (200, after.clone()),
                SCRAPE => (200, GENERATING.to_string()),
                "/slots" => (200, SLOTS_GENERATING.to_string()),
                _ => (404, String::new()),
            }
        })
        .await;
        let adapter = adapter(&server.url, None);
        let retained = RetentionScope::detached();
        for _ in 0..2 {
            let m = adapter.get_metrics(&retained).await.unwrap();
            assert_eq!(m.avg_tokens_per_sec, None);
            assert_eq!(m.total_requests, Some(0));
        }

        finished.store(true, Ordering::SeqCst);
        for _ in 0..2 {
            let m = adapter.get_metrics(&retained).await.unwrap();
            assert_close(m.avg_tokens_per_sec, 79.1);
            assert_eq!(m.total_requests, Some(1));
            assert_eq!(m.total_generation_tokens, Some(791));
            assert_eq!((m.ttft_ms, m.e2e_latency_ms, m.tpot_ms), (None, None, None));
        }
    }

    /// A request that ends before its first token counts in Basalt's request
    /// total, and may add a moment of decoding. The next request's mean rate
    /// is still its own: 791 tokens over its 10 s, also where the scrape
    /// holds it a poll before the request total does.
    #[test]
    fn a_request_without_tokens_does_not_raise_the_next_ones_mean_rate() {
        let idle = parse_basalt(GENERATING).unwrap();
        let scrape = |requests: f64, tokens: f64, seconds: f64| {
            let mut raw = idle.clone();
            raw.counters.insert(REQUESTS.to_string(), requests);
            raw.counters.insert(GENERATION_TOKENS.to_string(), tokens);
            raw.counters.insert(DECODE_SECONDS.to_string(), seconds);
            raw
        };
        let start = Instant::now();
        let at = |s: u64| start + Duration::from_secs(s);
        for errored_seconds in [0.0, 0.02] {
            let mut rates = LiveRates::default();
            let mut mean = |raw: ParsedMetrics, s| rates.finished(&raw, at(s)).mean_generation;
            let done = 100.0 + errored_seconds;
            assert_eq!(mean(scrape(5.0, 1000.0, 100.0), 0), None);
            assert_eq!(mean(scrape(6.0, 1000.0, done), 1), None);
            assert_eq!(mean(scrape(6.0, 1000.0, done), 11), None);
            assert_close(mean(scrape(7.0, 1791.0, done + 10.0), 12), 79.1);
            assert_eq!(mean(scrape(8.0, 1791.0, done + 10.0), 13), None);
            assert_eq!(mean(scrape(8.0, 1791.0, done + 10.0), 23), None);
            assert_eq!(mean(scrape(8.0, 2582.0, done + 20.0), 24), None);
            assert_close(mean(scrape(9.0, 2582.0, done + 20.0), 25), 79.1);
        }
    }

    /// A server that swapped models shows the new one in its stats document
    /// before the dashboard has resolved it. That poll retains nothing for
    /// the model it was for, asks neither the scrape nor `/slots`, and reads
    /// as a restart, so the model is resolved again.
    #[tokio::test]
    async fn a_poll_of_another_model_retains_nothing_and_resolves_the_model_again() {
        let server = basalt_server(
            STATS_GENERATING,
            GENERATING,
            Arc::new(AtomicBool::new(true)),
        )
        .await;
        let adapter = adapter(&server.url, Some("k"));
        let retention = Retention::in_memory();
        let before = retention.scope(EngineType::Basalt, &server.url, Some("qwen3-8b"));
        assert!(adapter.get_metrics(&before).await.is_none());
        assert!(before.engine_restarted());
        assert_eq!(before.since(), None, "nothing retained for it");
        let paths: Vec<String> = server.requests().into_iter().map(|r| r.path).collect();
        assert_eq!(paths, ["/metrics"]);

        // Resolved, the model it shows is polled as before.
        let after = retention.scope(EngineType::Basalt, &server.url, Some("qwen4-35b-a3b"));
        let m = adapter.get_metrics(&after).await.expect("metrics");
        assert!(!after.engine_restarted());
        assert_eq!(m.active_requests, Some(2));
        assert!(after.since().is_some());
    }

    /// A poll asks the stats document, then the scrape of the model it
    /// names, then — with requests running, and only then — `/slots`; every
    /// request with the key. Nothing else: no state stream, monitor, status
    /// or logs.
    #[tokio::test]
    async fn a_poll_reads_the_shown_models_scrape_and_its_slots_only_while_busy() {
        let open = Arc::new(AtomicBool::new(true));
        let busy = basalt_server(STATS_GENERATING, GENERATING, open.clone()).await;
        let idle = basalt_server(STATS_IDLE, IDLE, open).await;
        let retained = RetentionScope::detached();
        let m = adapter(&busy.url, Some("k"))
            .get_metrics(&retained)
            .await
            .expect("metrics");
        assert_eq!(m.active_requests, Some(2));
        let m = adapter(&idle.url, Some("k"))
            .get_metrics(&RetentionScope::detached())
            .await
            .expect("metrics");
        assert_eq!(m.active_requests, Some(0));

        let paths = |server: &TestServer| -> Vec<String> {
            server.requests().into_iter().map(|r| r.path).collect()
        };
        assert_eq!(paths(&busy), ["/metrics", SCRAPE, "/slots"]);
        assert_eq!(paths(&idle), ["/metrics", SCRAPE]);
        assert!(busy
            .requests()
            .iter()
            .all(|r| r.authorization.as_deref() == Some("Bearer k")));
    }

    /// Without its key Basalt refuses the metrics: the adapter says the key
    /// is missing — not that metrics are off — while its public `/health`
    /// still gives its state and model. Once metrics answer, it stops saying
    /// so.
    #[tokio::test]
    async fn without_its_key_basalt_shows_health_and_model_and_asks_for_the_key() {
        let open = Arc::new(AtomicBool::new(false));
        let server = basalt_server(STATS_IDLE, IDLE, open.clone()).await;
        let adapter = adapter(&server.url, Some("k"));
        let retained = RetentionScope::detached();
        assert_eq!(adapter.metrics_error(), None);

        assert!(adapter.get_metrics(&retained).await.is_none());
        assert_eq!(adapter.metrics_error(), Some(MetricsError::AuthRequired));
        assert!(!adapter.metrics_off());
        assert_eq!(adapter.metrics_launch_flag(), None);
        assert_eq!(adapter.health_check().await, EngineStatus::Running);
        let model = adapter.get_model_info().await;
        assert_eq!(
            model.model.map(|m| m.name).as_deref(),
            Some("qwen4-35b-a3b")
        );
        assert_eq!(model.metadata_error, None);

        open.store(true, Ordering::SeqCst);
        assert!(adapter.get_metrics(&retained).await.is_some());
        assert_eq!(adapter.metrics_error(), None);
    }

    /// `/health` 200 is running, or loading while a model loads; its 503
    /// is a server still registering its models.
    #[tokio::test]
    async fn health_is_running_and_loading_while_a_model_loads_or_registers() {
        let loading = HEALTH.replace(r#""loading": false"#, r#""loading": true"#);
        let starting = r#"{"status":"starting","service":"basalt","api_key":true}"#;
        for (status, body, expected) in [
            (200, HEALTH.to_string(), EngineStatus::Running),
            (200, loading, EngineStatus::Loading),
            (503, starting.to_string(), EngineStatus::Loading),
        ] {
            let server = TestServer::start(move |_| (status, body.clone())).await;
            assert_eq!(adapter(&server.url, None).health_check().await, expected);
        }
        let failing = TestServer::start(|_| (500, String::new())).await;
        assert!(matches!(
            adapter(&failing.url, None).health_check().await,
            EngineStatus::Error(_)
        ));
    }

    /// Basalt is the server whose `/health` names it, serving or starting;
    /// no other engine's `/health` does, and a failing one says nothing.
    #[tokio::test]
    async fn identify_needs_a_health_that_names_basalt() {
        const STARTING: &str = r#"{"status":"starting","service":"basalt","api_key":true}"#;
        for (name, status, body, expected) in [
            ("Basalt serving", 200, HEALTH, true),
            ("Basalt starting", 503, STARTING, true),
            ("vLLM", 200, "", false),
            ("llama-server", 200, r#"{"status":"ok"}"#, false),
            (
                "infernix",
                200,
                include_str!("fixtures/infernix_health.json"),
                false,
            ),
            (
                "Hibana",
                200,
                include_str!("fixtures/hibana_health.json"),
                false,
            ),
            ("a failing server", 500, HEALTH, false),
        ] {
            let server = TestServer::start(move |r| match r.path.as_str() {
                "/health" => (status, body.to_string()),
                _ => (404, String::new()),
            })
            .await;
            let http = EngineHttp::new(reqwest::Client::new(), server.url.clone(), None);
            assert_eq!(identify(&http).await, expected, "{name}");
        }
    }
}
