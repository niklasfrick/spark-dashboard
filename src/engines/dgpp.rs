//! DGPP (`dgpp-serve`, github.com/HawkBearPig/dgpp): a C++ and CUDA inference
//! engine for NVIDIA DGX Spark (GB10) systems.
//!
//! Rank 0 serves the OpenAI-compatible HTTP API and metrics (`GET /health`,
//! `GET /v1/models`, `GET /metrics` / `GET /v1/metrics` in JSON, and
//! `GET /metrics/prometheus` in Prometheus text 0.0.4). Peer ranks (`--rank > 0`)
//! serve no OpenAI API, only an optional `dgpp_rank_*` metrics listener.
//!
//! Each poll reads `/metrics/prometheus`. Counters (`dgpp_generation_tokens_total`,
//! `dgpp_prompt_tokens_total`, `dgpp_prompt_tokens_computed_total`,
//! `dgpp_prefill_request_seconds_total`) increment live as tokens are decoded
//! and prefill chunks run, so live token rates come directly from counter deltas
//! between polls. Latency histograms (TTFT split across `prefix_cache="hit"`
//! and `prefix_cache="miss"`, queue time, E2E, TPOT, and ITL) are emitted in
//! seconds and merged by `parse_prometheus_text`.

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
    ModelResolution, E2E_SLO_MS, ITL_SLO_MS, TPOT_SLO_MS, TTFT_SLO_MS,
};
use async_trait::async_trait;
use serde::Deserialize;
use std::collections::BTreeSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;
use tokio::sync::Mutex;

/// The port `dgpp-serve` listens on without `--port` or `--config`.
pub const DEFAULT_PORT: u16 = 8080;

const METRICS_PATH: &str = "/metrics/prometheus";

/// Every request that reaches its first token observes TTFT once (split across
/// `prefix_cache="hit"` and `prefix_cache="miss"`, summed by
/// `parse_prometheus_text`).
const WARMUP_TRIGGER_KEY: &str = "dgpp_time_to_first_token_seconds_count";

const PROMPT_TOKENS: &str = "dgpp_prompt_tokens_total";
const PROMPT_TOKENS_COMPUTED: &str = "dgpp_prompt_tokens_computed_total";
const PROMPT_TOKENS_CACHED: &str = "dgpp_prompt_tokens_cached_total";
const PREFILL_REQUEST_SECONDS: &str = "dgpp_prefill_request_seconds_total";
const GENERATION_TOKENS: &str = "dgpp_generation_tokens_total";

const RUNNING: &str = "dgpp_num_requests_running";
const WAITING: &str = "dgpp_num_requests_waiting";
const REQUEST_SLOTS: &str = "dgpp_max_concurrent_requests";
const KV_USAGE: &str = "dgpp_kv_cache_usage_perc";
const PREFIX_SLOTS: &str = "dgpp_prefix_cache_slots";

const SPEC_DEPTH: &str = "dgpp_spec_decode_depth";
const SPEC_DRAFTS: &str = "dgpp_spec_decode_num_drafts_total";
const SPEC_DRAFT_TOKENS: &str = "dgpp_spec_decode_num_draft_tokens_total";
const SPEC_ACCEPTED_TOKENS: &str = "dgpp_spec_decode_num_accepted_tokens_total";

const TTFT: &str = "dgpp_time_to_first_token_seconds";
const QUEUE: &str = "dgpp_request_queue_time_seconds";
const E2E: &str = "dgpp_e2e_request_latency_seconds";
const TPOT: &str = "dgpp_request_time_per_output_token_seconds";
const ITL: &str = "dgpp_inter_token_latency_seconds";

/// Whether the server behind `http` is DGPP rank 0: its `/health` answers 2xx
/// JSON with `status: "ok"` and its `/v1/models` lists a model owned by `dgpp`.
pub(crate) async fn identify(http: &EngineHttp) -> bool {
    #[derive(Deserialize)]
    struct Health {
        status: String,
    }
    #[derive(Deserialize)]
    struct Models {
        data: Vec<Model>,
    }
    #[derive(Deserialize)]
    struct Model {
        #[serde(default)]
        owned_by: String,
    }

    let healthy = match http.get("/health").send().await {
        Ok(r) if r.status().is_success() => {
            r.json::<Health>().await.is_ok_and(|h| h.status == "ok")
        }
        _ => false,
    };
    if !healthy {
        return false;
    }
    match http.get("/v1/models").send().await {
        Ok(r) if r.status().is_success() => r
            .json::<Models>()
            .await
            .is_ok_and(|models| models.data.iter().any(|m| m.owned_by == "dgpp")),
        _ => false,
    }
}

/// A Prometheus scrape of DGPP: `None` when the body is not Prometheus text or
/// carries no `dgpp_` series (another engine on the port, or a proxy error).
fn parse_dgpp(body: &str) -> Option<ParsedMetrics> {
    let parsed = parse_prometheus_text(body)?;
    let dgpp = parsed
        .gauges
        .keys()
        .chain(parsed.counters.keys())
        .chain(parsed.histograms.keys())
        .any(|name| name.starts_with("dgpp_"));
    dgpp.then_some(parsed)
}

/// What DGPP reports: every serving group except `BatchSize` (no
/// per-iteration token histogram across prefill+decode steps), `Preemptions`
/// (no preemption/swap counter), and `ExpertPlacement` (weights stay
/// resident). `PrefixCache` is declared when the prefix cache is enabled
/// (`dgpp_prefix_cache_slots > 0`).
pub(crate) fn dgpp_groups(prefix_cache: bool) -> BTreeSet<MetricGroup> {
    let mut groups = MetricGroup::all();
    groups.remove(&MetricGroup::BatchSize);
    groups.remove(&MetricGroup::Preemptions);
    groups.remove(&MetricGroup::ExpertPlacement);
    if !prefix_cache {
        groups.remove(&MetricGroup::PrefixCache);
    }
    groups
}

/// What one answered `/metrics/prometheus` request says about the dashboard's
/// key: 2xx accepted it (`Some(false)`), 401/403 refused it (`Some(true)`), and
/// any other status says nothing (`None`).
fn refusal_signal(status: u16) -> Option<bool> {
    match status {
        200..=299 => Some(false),
        401 | 403 => Some(true),
        _ => None,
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

pub struct DgppAdapter {
    http: EngineHttp,
    model: ModelResolver,
    gen_rate: Mutex<CounterRate>,
    prompt_rate: Mutex<CounterRate>,
    prev_spec_decode: Mutex<Option<(f64, f64)>>,
    warmup: WarmupTracker,
    prefix_cache: AtomicBool,
    metrics_refused: AtomicBool,
}

impl DgppAdapter {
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
            prev_spec_decode: Mutex::default(),
            warmup: WarmupTracker::new(warmup_skip_from_env(), WARMUP_TRIGGER_KEY),
            prefix_cache: AtomicBool::new(false),
            metrics_refused: AtomicBool::new(false),
        }
    }

    /// The adapter for a launch that loaded HF repo `hf_repo`.
    pub fn with_hf_repo(mut self, hf_repo: Option<String>) -> Self {
        self.model.hf_repo = hf_repo;
        self
    }

    fn latch(&self, status: u16) {
        let Some(refused) = refusal_signal(status) else {
            return;
        };
        let was = self.metrics_refused.swap(refused, Ordering::Relaxed);
        if refused && !was {
            tracing::warn!(
                endpoint = %self.http.endpoint(),
                "/metrics/prometheus refused the dashboard's API key — \
                 configure a provider API key to read its metrics",
            );
        }
    }
}

fn spec_counters(raw: &ParsedMetrics) -> Option<(f64, f64)> {
    let accepted = raw.counters.get(SPEC_ACCEPTED_TOKENS).copied()?;
    let draft = raw.counters.get(SPEC_DRAFT_TOKENS).copied()?;
    Some((accepted, draft))
}

fn engine_metrics(
    parsed: &ParsedMetrics,
    raw: &ParsedMetrics,
    rates: RateInputs,
    warmup: Warmup,
    prefix_cache_enabled: bool,
) -> EngineMetrics {
    let count = |value: f64| value.max(0.0) as u64;
    let counter = |name: &str| parsed.counters.get(name).copied();
    let histogram_mean = |name: &str| {
        mean_ms(
            counter(&format!("{name}_sum")),
            counter(&format!("{name}_count")),
        )
    };

    let active_requests = parsed.gauge_sum(RUNNING).map(count);
    let queued_requests = parsed.gauge_sum(WAITING).map(count);
    let request_slots = parsed
        .gauge_sum(REQUEST_SLOTS)
        .filter(|n| *n > 0.0)
        .map(count);
    let kv_cache_percent = parsed.gauge_mean(KV_USAGE).map(|v| v * 100.0);

    let prompt_tokens = counter(PROMPT_TOKENS);
    let total_requests = counter(WARMUP_TRIGGER_KEY).map(count);

    // Computed prompt tokens over per-request prefill time: excludes cached
    // prefix attachments and queue wait.
    let per_request_prompt_tps = match (
        counter(PROMPT_TOKENS_COMPUTED),
        counter(PREFILL_REQUEST_SECONDS),
    ) {
        (Some(computed), Some(seconds)) if seconds > 0.0 => Some(computed.max(0.0) / seconds),
        _ => None,
    };

    let tpot_ms = histogram_mean(TPOT);
    let per_request_tps = tpot_ms.filter(|ms| *ms > 0.0).map(|ms| 1000.0 / ms);

    let (prefix_cache_hit_rate, prefix_cache_queries_total) = if prefix_cache_enabled {
        let hit_rate = match (counter(PROMPT_TOKENS_CACHED), prompt_tokens) {
            (Some(cached), Some(total)) if total > 0.0 => Some((cached / total) * 100.0),
            _ => None,
        };
        (hit_rate, prompt_tokens.map(count))
    } else {
        (None, None)
    };

    // Speculative decoding counters are always emitted by DGPP, with
    // `dgpp_spec_decode_depth == 0` when MTP/DFlash is disabled. Gate on
    // depth > 0 so the UI reports "not using speculative decoding" when off.
    let spec_enabled = raw.gauge_sum(SPEC_DEPTH).is_some_and(|d| d > 0.0);
    let spec_draft = counter(SPEC_DRAFT_TOKENS).filter(|_| spec_enabled);
    let spec_accepted = counter(SPEC_ACCEPTED_TOKENS).filter(|_| spec_enabled);
    let spec_drafts = counter(SPEC_DRAFTS).filter(|_| spec_enabled);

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
        active_requests,
        queued_requests,
        request_slots,
        total_requests,
        queue_time_ms: retained(histogram_mean(QUEUE)),
        kv_cache_percent,
        kv_cache_is_estimated: false,
        prefix_cache_hit_rate,
        prefix_cache_queries_total,
        spec_decode_draft_tokens_total: spec_draft.map(count),
        spec_decode_accepted_tokens_total: spec_accepted.map(count),
        spec_decode_drafts_total: spec_drafts.map(count),
        spec_decode_acceptance_rate: spec_acceptance_rate(spec_accepted, spec_draft),
        spec_decode_acceptance_rate_live: live(rates.spec_acceptance_rate_live)
            .filter(|_| spec_enabled),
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
        inter_token_latency_ms: retained(histogram_mean(ITL)),
        itl_percentiles: percentiles_ms(parsed, ITL).filter(|_| !blank),
        itl_buckets: wire_buckets(parsed, ITL).filter(|_| !blank),
        itl_goodput_pct: retained(goodput_pct(parsed, ITL, ITL_SLO_MS)),
        tpot_ms: retained(tpot_ms),
        per_request_tps: retained(per_request_tps),
        tpot_percentiles: percentiles_ms(parsed, TPOT).filter(|_| !blank),
        tpot_buckets: wire_buckets(parsed, TPOT).filter(|_| !blank),
        tpot_goodput_pct: retained(goodput_pct(parsed, TPOT, TPOT_SLO_MS)),
        warming_up,
        ..EngineMetrics::default()
    }
}

#[async_trait]
impl EngineAdapter for DgppAdapter {
    fn engine_type(&self) -> EngineType {
        EngineType::Dgpp
    }

    fn endpoint(&self) -> &str {
        self.http.endpoint()
    }

    fn metric_groups(&self) -> BTreeSet<MetricGroup> {
        dgpp_groups(self.prefix_cache.load(Ordering::Relaxed))
    }

    fn metrics_error(&self) -> Option<MetricsError> {
        self.metrics_refused
            .load(Ordering::Relaxed)
            .then_some(MetricsError::AuthRequired)
    }

    async fn health_check(&self) -> EngineStatus {
        self.http.health("/health").await
    }

    async fn get_model_info(&self) -> ModelResolution {
        self.model.resolve(&self.http).await
    }

    async fn get_metrics(&self, retained: &RetentionScope) -> Option<EngineMetrics> {
        let response = self.http.get(METRICS_PATH).send().await.ok()?;
        let status = response.status();
        self.latch(status.as_u16());
        if !status.is_success() {
            return None;
        }
        let body = response.text().await.ok()?;
        let raw = parse_dgpp(&body)?;

        let prefix_cache_enabled = raw.gauge_sum(PREFIX_SLOTS).is_some_and(|s| s > 0.0);
        self.prefix_cache
            .store(prefix_cache_enabled, Ordering::Relaxed);

        let warmup_out = retained.observe(&raw, &self.warmup);
        if warmup_out.just_transitioned {
            self.gen_rate.lock().await.reset();
            self.prompt_rate.lock().await.reset();
            *self.prev_spec_decode.lock().await = None;
            tracing::info!(
                endpoint = %self.http.endpoint(),
                "warmup complete — steady-state metrics now reported"
            );
        }

        let live = |name: &str| raw.counters.get(name).copied();
        let now = Instant::now();
        let tokens_per_sec = self
            .gen_rate
            .lock()
            .await
            .observe(live(GENERATION_TOKENS), now);
        let prompt_tokens_per_sec = self
            .prompt_rate
            .lock()
            .await
            .observe(live(PROMPT_TOKENS), now);
        let (avg_tokens_per_sec, avg_prompt_tokens_per_sec) =
            retained.mean_rates(tokens_per_sec, prompt_tokens_per_sec);

        let spec_acceptance_rate_live = {
            let mut prev_lock = self.prev_spec_decode.lock().await;
            let now_spec = spec_counters(&raw);
            let live_tar = spec_live_acceptance_rate(*prev_lock, now_spec);
            *prev_lock = now_spec;
            live_tar
        };

        Some(engine_metrics(
            &warmup_out.adjusted,
            &raw,
            RateInputs {
                tokens_per_sec,
                avg_tokens_per_sec,
                prompt_tokens_per_sec,
                avg_prompt_tokens_per_sec,
                spec_acceptance_rate_live,
            },
            warmup_out.warmup,
            prefix_cache_enabled,
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engines::retention::Retention;
    use crate::engines::test_server::TestServer;
    use std::sync::atomic::AtomicUsize;
    use std::sync::Arc;

    const HEALTH: &str = include_str!("fixtures/dgpp_health.json");
    const MODELS: &str = include_str!("fixtures/dgpp_v1_models.json");
    const METRICS: &str = include_str!("fixtures/dgpp_metrics.txt");

    fn adapter(url: &str, api_key: Option<&str>) -> DgppAdapter {
        DgppAdapter::new(
            reqwest::Client::new(),
            url.to_string(),
            Some("Qwen4-35B-A3B".to_string()),
            api_key.map(str::to_string),
        )
    }

    fn assert_close(actual: Option<f64>, expected: f64) {
        let actual = actual.expect("expected Some");
        assert!(
            (actual - expected).abs() < 1e-6 * expected.abs().max(1.0),
            "expected ~{expected}, got {actual}"
        );
    }

    #[test]
    fn live_scrape_maps_onto_every_field_dgpp_reports() {
        let raw = parse_dgpp(METRICS).expect("DGPP Prometheus scrape");
        let rates = RateInputs {
            tokens_per_sec: Some(92.5),
            avg_tokens_per_sec: Some(88.0),
            prompt_tokens_per_sec: Some(1500.0),
            avg_prompt_tokens_per_sec: Some(1200.0),
            spec_acceptance_rate_live: Some(78.5),
        };

        let m = engine_metrics(&raw, &raw, rates, Warmup::Over, true);

        assert_eq!(m.active_requests, Some(1));
        assert_eq!(m.queued_requests, Some(0));
        assert_eq!(m.request_slots, Some(8));
        assert_close(m.kv_cache_percent, 0.184_326_171_875 * 100.0);
        assert!(!m.kv_cache_is_estimated);

        assert_eq!(m.total_requests, Some(250));
        assert_eq!(m.total_prompt_tokens, Some(9_445_605));
        assert_eq!(m.total_generation_tokens, Some(179_031));
        assert_eq!(m.tokens_per_sec, Some(92.5));
        assert_eq!(m.avg_tokens_per_sec, Some(88.0));
        assert_eq!(m.prompt_tokens_per_sec, Some(1500.0));
        assert_eq!(m.avg_prompt_tokens_per_sec, Some(1200.0));

        assert_eq!(m.prefix_cache_queries_total, Some(9_445_605));
        assert_close(m.prefix_cache_hit_rate, 8_931_528.0 / 9_445_605.0 * 100.0);

        assert_close(m.per_request_prompt_tps, 514_077.0 / 260.059_634_624_000_07);
        assert_close(m.tpot_ms, (3.116_620_452_029_192 / 249.0) * 1000.0);
        assert_close(m.per_request_tps, 249.0 / 3.116_620_452_029_192);

        // TTFT is the cache hits' and misses' histograms together.
        assert_close(m.ttft_ms, 1_066.032_785_616);
        assert_close(m.queue_time_ms, 25.723_077_32);
        assert_close(m.e2e_latency_ms, 10_283.017_993_951_8);
        assert_close(m.inter_token_latency_ms, 32.962_856_691);
        for (percentiles, p50, p95, p99) in [
            (m.ttft_percentiles, 613.095_238_1, 4_350.0, 6_458.333_333_3),
            (m.e2e_percentiles, 4_925.595_238_1, 38_550.0, 93_600.0),
            (
                m.itl_percentiles,
                35.085_444_678,
                39.865_125_461,
                47.459_803_922,
            ),
            (m.tpot_percentiles, 12.5, 14.75, 14.95),
        ] {
            let percentiles = percentiles.expect("percentiles");
            assert_close(percentiles.p50_ms, p50);
            assert_close(percentiles.p95_ms, p95);
            assert_close(percentiles.p99_ms, p99);
        }
        assert_close(m.ttft_goodput_pct, 106.0 / 250.0 * 100.0);
        assert_close(m.e2e_goodput_pct, 127.0 / 249.0 * 100.0);
        assert_close(m.itl_goodput_pct, 69_626.0 / 69_675.0 * 100.0);
        assert_close(m.tpot_goodput_pct, 100.0);
        for (buckets, count) in [
            (m.ttft_buckets, 250.0),
            (m.e2e_buckets, 249.0),
            (m.itl_buckets, 69_675.0),
            (m.tpot_buckets, 249.0),
        ] {
            let buckets = buckets.expect("buckets");
            assert_eq!(buckets.last().unwrap().cumulative_count, count);
        }

        assert_eq!(m.spec_decode_drafts_total, Some(69_675));
        assert_eq!(m.spec_decode_draft_tokens_total, Some(139_350));
        assert_eq!(m.spec_decode_accepted_tokens_total, Some(109_257));
        assert_close(m.spec_decode_acceptance_rate, 109_257.0 / 139_350.0 * 100.0);
        assert_eq!(m.spec_decode_acceptance_rate_live, Some(78.5));
        assert_close(m.spec_decode_mean_acceptance_length, 109_257.0 / 69_675.0);

        // Unreported fields remain None.
        assert_eq!(m.avg_batch_size, None);
        assert_eq!(m.preemptions_total, None);
        assert_eq!(m.swapped_requests, None);
        assert_eq!(m.experts_total, None);
    }

    #[test]
    fn spec_decode_depth_zero_leaves_spec_fields_blank() {
        let disabled = METRICS.replace(
            r#"dgpp_spec_decode_depth{model_name="Qwen4-35B-A3B"} 2"#,
            r#"dgpp_spec_decode_depth{model_name="Qwen4-35B-A3B"} 0"#,
        );
        let raw = parse_dgpp(&disabled).unwrap();
        let rates = RateInputs {
            tokens_per_sec: Some(92.5),
            spec_acceptance_rate_live: Some(78.5),
            ..RateInputs::default()
        };
        let m = engine_metrics(&raw, &raw, rates, Warmup::Over, true);
        assert_eq!(m.tokens_per_sec, Some(92.5));
        assert_eq!(m.spec_decode_draft_tokens_total, None);
        assert_eq!(m.spec_decode_accepted_tokens_total, None);
        assert_eq!(m.spec_decode_drafts_total, None);
        assert_eq!(m.spec_decode_acceptance_rate, None);
        assert_eq!(m.spec_decode_acceptance_rate_live, None);
        assert_eq!(m.spec_decode_mean_acceptance_length, None);
    }

    /// `--no-prefix-cache` leaves the slots at 0 and the token counters in
    /// place: the prefix cache is then no group and has no figure, also on a
    /// server that had one at the last poll.
    #[tokio::test]
    async fn no_prefix_cache_slots_leave_the_prefix_cache_unreported() {
        let slots = Arc::new(AtomicUsize::new(99));
        let served = Arc::clone(&slots);
        let server = TestServer::start(move |_| {
            let slots = served.load(Ordering::SeqCst);
            let body = METRICS.replace(
                r#"dgpp_prefix_cache_slots{model_name="Qwen4-35B-A3B"} 99"#,
                &format!(r#"dgpp_prefix_cache_slots{{model_name="Qwen4-35B-A3B"}} {slots}"#),
            );
            (200, body)
        })
        .await;
        let retention = Retention::in_memory();
        let adapter = adapter(&server.url, None);
        let scope = retention.scope(EngineType::Dgpp, &server.url, Some("Qwen4-35B-A3B"));

        let on = adapter.get_metrics(&scope).await.unwrap();
        assert!(on.prefix_cache_queries_total.is_some());
        assert!(adapter.metric_groups().contains(&MetricGroup::PrefixCache));

        slots.store(0, Ordering::SeqCst);
        let off = adapter.get_metrics(&scope).await.unwrap();
        assert!(off.total_prompt_tokens.is_some());
        assert_eq!(off.prefix_cache_queries_total, None);
        assert_eq!(off.prefix_cache_hit_rate, None);
        assert!(!adapter.metric_groups().contains(&MetricGroup::PrefixCache));

        // The hit rate is blank on counters that would give one.
        let raw = parse_dgpp(METRICS).unwrap();
        let m = engine_metrics(&raw, &raw, RateInputs::default(), Warmup::Over, false);
        assert_eq!(m.prefix_cache_hit_rate, None);
        assert_eq!(m.prefix_cache_queries_total, None);
    }

    #[test]
    fn dgpp_declares_groups_matching_prefix_cache_enablement() {
        let with_prefix = dgpp_groups(true);
        assert!(with_prefix.contains(&MetricGroup::PrefixCache));
        assert!(with_prefix.contains(&MetricGroup::RequestSlots));
        assert!(with_prefix.contains(&MetricGroup::ItlMean));
        assert!(with_prefix.contains(&MetricGroup::ItlPercentiles));
        assert!(with_prefix.contains(&MetricGroup::TpotMean));
        assert!(with_prefix.contains(&MetricGroup::TpotPercentiles));
        assert!(!with_prefix.contains(&MetricGroup::BatchSize));
        assert!(!with_prefix.contains(&MetricGroup::Preemptions));
        assert!(!with_prefix.contains(&MetricGroup::ExpertPlacement));

        let without_prefix = dgpp_groups(false);
        assert!(!without_prefix.contains(&MetricGroup::PrefixCache));
        assert_eq!(with_prefix.len() - 1, without_prefix.len());
    }

    #[test]
    fn non_dgpp_scrapes_are_rejected() {
        assert!(parse_dgpp("vllm:num_requests_running 1\n").is_none());
        assert!(parse_dgpp("").is_none());
    }

    #[tokio::test]
    async fn identify_accepts_dgpp_and_rejects_other_engines() {
        let dgpp_server = TestServer::start(|req| match req.path.as_str() {
            "/health" => (200, HEALTH.to_string()),
            "/v1/models" => (200, MODELS.to_string()),
            _ => (404, String::new()),
        })
        .await;
        let http = EngineHttp::new(reqwest::Client::new(), dgpp_server.url.clone(), None);
        assert!(identify(&http).await);

        let vllm_server = TestServer::start(|req| match req.path.as_str() {
            "/health" => (200, String::new()),
            "/v1/models" => (
                200,
                r#"{"object":"list","data":[{"id":"qwen","owned_by":"vllm"}]}"#.to_string(),
            ),
            _ => (404, String::new()),
        })
        .await;
        let vllm_http = EngineHttp::new(reqwest::Client::new(), vllm_server.url.clone(), None);
        assert!(!identify(&vllm_http).await);
    }

    #[tokio::test]
    async fn retention_skips_warmup_then_accumulates_across_restart() {
        let scrape_idx = Arc::new(AtomicUsize::new(0));
        let idx_clone = Arc::clone(&scrape_idx);

        // Scrape 0: fresh attach (baseline)
        // Scrape 1: +1 request (ends warmup)
        // Scrape 2: +2 requests, +200 gen tokens, +500 prompt tokens
        // Scrape 3: restarted (counters reset to 0)
        // Scrape 4: +1 request after restart (ends warmup again)
        // Scrape 5: +1 request, +100 gen tokens
        let make_body = |ttft_count: u64, gen_tokens: u64, prompt_tokens: u64| {
            METRICS
                .replace(
                    r#"dgpp_time_to_first_token_seconds_count{model_name="Qwen4-35B-A3B",prefix_cache="hit"} 249"#,
                    &format!(
                        r#"dgpp_time_to_first_token_seconds_count{{model_name="Qwen4-35B-A3B",prefix_cache="hit"}} {ttft_count}"#
                    ),
                )
                .replace(
                    r#"dgpp_time_to_first_token_seconds_count{model_name="Qwen4-35B-A3B",prefix_cache="miss"} 1"#,
                    r#"dgpp_time_to_first_token_seconds_count{model_name="Qwen4-35B-A3B",prefix_cache="miss"} 0"#,
                )
                .replace(
                    r#"dgpp_generation_tokens_total{model_name="Qwen4-35B-A3B"} 179031"#,
                    &format!(
                        r#"dgpp_generation_tokens_total{{model_name="Qwen4-35B-A3B"}} {gen_tokens}"#
                    ),
                )
                .replace(
                    r#"dgpp_prompt_tokens_total{model_name="Qwen4-35B-A3B"} 9445605"#,
                    &format!(
                        r#"dgpp_prompt_tokens_total{{model_name="Qwen4-35B-A3B"}} {prompt_tokens}"#
                    ),
                )
        };

        let scrapes = vec![
            make_body(10, 1000, 5000),
            make_body(11, 1050, 5100),
            make_body(13, 1250, 5600),
            make_body(0, 0, 0),
            make_body(1, 50, 200),
            make_body(2, 150, 400),
        ];
        let scrapes = Arc::new(scrapes);
        let scrapes_clone = Arc::clone(&scrapes);

        let server = TestServer::start(move |req| match req.path.as_str() {
            "/health" => (200, HEALTH.to_string()),
            "/v1/models" => (200, MODELS.to_string()),
            "/metrics/prometheus" => {
                let i = idx_clone.fetch_add(1, Ordering::SeqCst);
                (200, scrapes_clone[i].clone())
            }
            _ => (404, String::new()),
        })
        .await;

        let retention = Retention::in_memory();
        let adapter = adapter(&server.url, None);
        let scope = retention.scope(EngineType::Dgpp, &server.url, Some("Qwen4-35B-A3B"));

        // Poll 0: warming up, nothing retained yet.
        let m0 = adapter.get_metrics(&scope).await.unwrap();
        assert!(m0.warming_up);
        assert_eq!(m0.total_requests, Some(0));
        assert_eq!(m0.tokens_per_sec, None);
        assert!(adapter.metric_groups().contains(&MetricGroup::PrefixCache));

        // Poll 1: 1st request completes warmup, cursor captured.
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        let m1 = adapter.get_metrics(&scope).await.unwrap();
        assert!(!m1.warming_up);
        assert_eq!(m1.total_requests, Some(0));

        // Poll 2: steady state folds +2 requests, +200 gen tokens, +500 prompt tokens.
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        let m2 = adapter.get_metrics(&scope).await.unwrap();
        assert!(!m2.warming_up);
        assert_eq!(m2.total_requests, Some(2));
        assert_eq!(m2.total_generation_tokens, Some(200));
        assert_eq!(m2.total_prompt_tokens, Some(500));
        assert!(m2.tokens_per_sec.is_some_and(|r| r > 0.0));

        // Poll 3: engine restarted (counters dropped to 0); retained totals preserved!
        let m3 = adapter.get_metrics(&scope).await.unwrap();
        assert!(m3.warming_up);
        assert_eq!(m3.total_requests, Some(2));
        assert_eq!(m3.total_generation_tokens, Some(200));
        assert_eq!(m3.tokens_per_sec, None);

        // Poll 4: 1st request after restart completes warmup.
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        let m4 = adapter.get_metrics(&scope).await.unwrap();
        assert!(!m4.warming_up);
        assert_eq!(m4.total_requests, Some(2));

        // Poll 5: steady state adds +1 request and +100 gen tokens onto retained totals.
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        let m5 = adapter.get_metrics(&scope).await.unwrap();
        assert!(!m5.warming_up);
        assert_eq!(m5.total_requests, Some(3));
        assert_eq!(m5.total_generation_tokens, Some(300));
    }

    #[tokio::test]
    async fn auth_refusal_latches_and_clears_on_success() {
        let code = Arc::new(AtomicUsize::new(401));
        let code_clone = Arc::clone(&code);
        let server = TestServer::start(move |req| match req.path.as_str() {
            "/metrics/prometheus" => {
                let status = code_clone.load(Ordering::SeqCst) as u16;
                if status == 200 {
                    (200, METRICS.to_string())
                } else {
                    (status, r#"{"error":"unauthorized"}"#.to_string())
                }
            }
            _ => (200, HEALTH.to_string()),
        })
        .await;

        let retention = Retention::in_memory();
        let adapter = adapter(&server.url, None);
        let scope = retention.scope(EngineType::Dgpp, &server.url, Some("Qwen4-35B-A3B"));

        assert!(adapter.get_metrics(&scope).await.is_none());
        assert_eq!(adapter.metrics_error(), Some(MetricsError::AuthRequired));

        code.store(200, Ordering::SeqCst);
        assert!(adapter.get_metrics(&scope).await.is_some());
        assert_eq!(adapter.metrics_error(), None);
    }
}
