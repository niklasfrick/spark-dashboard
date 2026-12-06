//! Hibana (github.com/sharar-project/hibana): a Python/CUDA server for the
//! DGX Spark with an OpenAI-compatible API, started as `hibana serve
//! <target>`.
//!
//! What v0.3.0 answers, from its `hibana/api/server.py`, none of it behind a
//! key: `GET /health` says `{"status":"ok"}` (200) while the engine is
//! healthy and `{"status":"unavailable"}` (503) once it is not; `/v1/models`
//! lists the one model it serves, `owned_by: "hibana"`; `/metrics` is one
//! `hibana_<name> <value>` line per figure of the engine's stats, with no
//! HELP, TYPE or labels.
//!
//! The scrape carries running totals (finished requests, prefill and decode
//! tokens), the queued, prefilling and running request counts, and the TTFT
//! p50 and p95 the engine computes over its most recent requests (up to
//! 2048). It has no TTFT mean and no histogram, so no TTFT p99, buckets or
//! goodput; and no end-to-end latency, ITL, TPOT, queue time, KV or prefix
//! cache, batch size, preemptions or speculative-decoding figures.

use super::common::{warmup_skip_from_env, CounterRate, EngineHttp};
use super::model_info::ModelResolver;
use super::prometheus::{parse_prometheus_text, ParsedMetrics};
use super::retention::RetentionScope;
use super::warmup::WarmupTracker;
use super::{
    EngineAdapter, EngineMetrics, EngineStatus, EngineType, LatencyPercentiles, MetricGroup,
    ModelResolution,
};
use async_trait::async_trait;
use std::collections::BTreeSet;
use std::time::Instant;
use tokio::sync::Mutex;

/// The port of Hibana's default target, the 27B, which `hibana serve`
/// listens on when neither a `--port`, `HIBANA_PORT` nor a target says
/// otherwise.
pub const DEFAULT_PORT: u16 = 30001;

/// Each target's own port, by every spelling `hibana serve` and
/// `HIBANA_TARGET` accept (`ALIASES` and `TARGET_SETTINGS` in
/// `hibana/launch/settings.py`).
const TARGET_PORTS: [(&[&str], u16); 6] = [
    (&["27b", "27B", "qwen38", "qwen3.8-27b"], 30001),
    (&["flashnext", "flash-next", "Flash-Next"], 30004),
    (&["nemotron", "nemotron-super", "Nemotron"], 30005),
    (&["bolt", "nemotron-bolt"], 30006),
    (&["inkling", "inkling-2-mini", "Inkling"], 30007),
    (&["qwen4", "qwen4-35b", "Qwen4", "35b", "35B"], 30008),
];

/// The port a Hibana target listens on when nothing else names one; `None`
/// for a word that is no target.
pub fn target_port(target: &str) -> Option<u16> {
    TARGET_PORTS
        .iter()
        .find(|(spellings, _)| spellings.contains(&target))
        .map(|&(_, port)| port)
}

/// Finished requests: the request counter warmup progress is measured on.
const FINISHED: &str = "hibana_finished";
const PREFILL_TOKENS: &str = "hibana_prefill_tokens";
const DECODE_TOKENS: &str = "hibana_decode_tokens";
/// How many requests the TTFT quantiles are over; 0 until one finishes.
const TTFT_WINDOW: &str = "hibana_ttft_window_count";

/// Hibana types none of its lines, so each reads as a gauge.
const TOTALS: [&str; 3] = [FINISHED, PREFILL_TOKENS, DECODE_TOKENS];

/// Parse a Hibana scrape so that its counters are its running totals and
/// nothing else. The parser files any untyped `_count` line as a counter, but
/// `hibana_ttft_window_count` is a gauge: how many requests in the TTFT
/// window have a TTFT, which can fall while the totals grow. As a counter,
/// the warmup tracker would read that fall as a restart. `None` for a body
/// that is not Prometheus text or carries no `hibana_` line.
fn parse_hibana(body: &str) -> Option<ParsedMetrics> {
    let mut parsed = parse_prometheus_text(body)?;
    parsed.counters.clear();
    for (name, series) in parsed.counter_series.drain() {
        parsed.gauges.entry(name).or_default().extend(series);
    }
    for name in TOTALS {
        if let Some(total) = parsed.gauge_sum(name) {
            parsed.counters.insert(name.to_string(), total);
        }
    }
    let hibana = parsed.gauges.keys().any(|name| name.starts_with("hibana_"));
    hibana.then_some(parsed)
}

/// The figures of one scrape that need no earlier one. The TTFT quantiles
/// are gauges, the engine's own over its window, which nothing retained
/// could stand in for.
fn engine_metrics(scrape: &ParsedMetrics) -> EngineMetrics {
    let gauge = |name: &str| scrape.gauge_sum(name);
    let count = |value: f64| value.max(0.0) as u64;
    let (running, prefilling) = (gauge("hibana_running"), gauge("hibana_prefilling"));

    // An empty window has no quantiles; Hibana leaves them out then, and a
    // figure left over beside an empty window would be stale.
    let window = gauge(TTFT_WINDOW).unwrap_or(0.0);
    let ttft_ms = |name: &str| gauge(name).filter(|_| window > 0.0).map(|s| s * 1000.0);
    let (p50_ms, p95_ms) = (ttft_ms("hibana_ttft_p50"), ttft_ms("hibana_ttft_p95"));

    EngineMetrics {
        // Prefilling and running requests are apart in Hibana's scheduler;
        // either one alone still counts.
        active_requests: match (running, prefilling) {
            (Some(r), Some(p)) => Some(count(r + p)),
            (one, other) => one.or(other).map(count),
        },
        queued_requests: gauge("hibana_queued").map(count),
        total_requests: scrape.counters.get(FINISHED).copied().map(count),
        ttft_percentiles: (p50_ms.is_some() || p95_ms.is_some()).then_some(LatencyPercentiles {
            p50_ms,
            p95_ms,
            p99_ms: None,
        }),
        ..EngineMetrics::default()
    }
}

/// Whether the server behind `http` is Hibana: its `/health` says `ok` and
/// a model its `/v1/models` lists is owned by `hibana`, which no other
/// OpenAI-compatible server answers.
pub(crate) async fn identify(http: &EngineHttp) -> bool {
    #[derive(serde::Deserialize)]
    struct Health {
        status: String,
    }
    #[derive(serde::Deserialize)]
    struct Models {
        data: Vec<Model>,
    }
    #[derive(serde::Deserialize)]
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
            .is_ok_and(|models| models.data.iter().any(|m| m.owned_by == "hibana")),
        _ => false,
    }
}

pub struct HibanaAdapter {
    http: EngineHttp,
    /// Model identity: `/v1/models`, else the command-line hint.
    model: ModelResolver,
    gen_rate: Mutex<CounterRate>,
    prompt_rate: Mutex<CounterRate>,
    warmup: WarmupTracker,
}

impl HibanaAdapter {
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
            warmup: WarmupTracker::new(warmup_skip_from_env(), FINISHED),
        }
    }
}

#[async_trait]
impl EngineAdapter for HibanaAdapter {
    fn engine_type(&self) -> EngineType {
        EngineType::Hibana
    }

    fn endpoint(&self) -> &str {
        self.http.endpoint()
    }

    /// What the scrape fills (see the module doc). The TTFT p50 and p95 are
    /// a group of their own, apart from the p99, buckets and goodput a
    /// histogram would give (ADR-0004's TTFT-tail amendment).
    fn metric_groups(&self) -> BTreeSet<MetricGroup> {
        BTreeSet::from([
            MetricGroup::Throughput,
            MetricGroup::ActiveRequests,
            MetricGroup::RequestTotal,
            MetricGroup::TtftPercentiles,
        ])
    }

    /// 200 is running; 503 is an engine that failed and stays up to say so.
    async fn health_check(&self) -> EngineStatus {
        self.http.health("/health").await
    }

    async fn get_model_info(&self) -> ModelResolution {
        self.model.resolve(&self.http).await
    }

    async fn get_metrics(&self, retained: &RetentionScope) -> Option<EngineMetrics> {
        let response = self.http.get("/metrics").send().await.ok()?;
        if !response.status().is_success() {
            return None;
        }
        let raw = parse_hibana(&response.text().await.ok()?)?;

        let folded = retained.observe(&raw, &self.warmup);
        if folded.just_transitioned {
            self.gen_rate.lock().await.reset();
            self.prompt_rate.lock().await.reset();
            tracing::info!(
                endpoint = %self.http.endpoint(),
                "warmup complete — steady-state metrics now reported"
            );
        }
        let total = |name: &str| folded.adjusted.counters.get(name).copied();
        let (generated, prompt) = (total(DECODE_TOKENS), total(PREFILL_TOKENS));
        let live = |name: &str| raw.counters.get(name).copied();
        let now = Instant::now();
        let tokens_per_sec = self.gen_rate.lock().await.observe(live(DECODE_TOKENS), now);
        let prompt_tokens_per_sec = self
            .prompt_rate
            .lock()
            .await
            .observe(live(PREFILL_TOKENS), now);
        let (avg_tokens_per_sec, avg_prompt_tokens_per_sec) =
            retained.mean_rates(tokens_per_sec, prompt_tokens_per_sec);

        let warmup = folded.warmup;
        let unless_warming = |rate: Option<f64>| rate.filter(|_| !warmup.warming_up());
        let unless_blank = |mean: Option<f64>| mean.filter(|_| !warmup.blanks_retained());
        Some(EngineMetrics {
            tokens_per_sec: unless_warming(tokens_per_sec),
            avg_tokens_per_sec: unless_blank(avg_tokens_per_sec),
            prompt_tokens_per_sec: unless_warming(prompt_tokens_per_sec),
            avg_prompt_tokens_per_sec: unless_blank(avg_prompt_tokens_per_sec),
            total_generation_tokens: generated.map(|v| v as u64),
            total_prompt_tokens: prompt.map(|v| v as u64),
            warming_up: warmup.warming_up(),
            ..engine_metrics(&folded.adjusted)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engines::test_server::TestServer;
    use crate::engines::ModelMetadataError;
    use std::sync::atomic::{AtomicUsize, Ordering};

    /// A scrape after 31 requests, from a Flash-Next server.
    const AFTER_31: &str = include_str!("fixtures/hibana_metrics.txt");
    /// The scrape of a server that has not finished a request yet (an Inkling
    /// server, Hibana v0.3.0): every total 0 and an empty TTFT window.
    const IDLE: &str = include_str!("fixtures/hibana_metrics_idle.txt");

    fn metrics_of(body: &str) -> EngineMetrics {
        engine_metrics(&parse_hibana(body).expect("a Hibana scrape"))
    }

    fn adapter(url: &str, skip: u64) -> HibanaAdapter {
        let mut adapter = HibanaAdapter::new(reqwest::Client::new(), url.to_string(), None, None);
        adapter.warmup = WarmupTracker::new(skip, FINISHED);
        adapter
    }

    /// A server whose `/metrics` answers each body of `scrapes` in turn,
    /// repeating the last.
    async fn scripted(scrapes: Vec<String>) -> TestServer {
        let calls = AtomicUsize::new(0);
        TestServer::start(move |r| {
            if r.path != "/metrics" {
                return (404, String::new());
            }
            let call = calls.fetch_add(1, Ordering::SeqCst);
            (200, scrapes[call.min(scrapes.len() - 1)].clone())
        })
        .await
    }

    /// A scrape with `finished` requests and the token totals they grew,
    /// over a TTFT window of `window`.
    fn scrape(finished: u64, window: u64) -> String {
        format!(
            "hibana_finished {finished}\nhibana_prefill_tokens {}\nhibana_decode_tokens {}\n\
             hibana_queued 0\nhibana_prefilling 0\nhibana_running 1\n\
             hibana_ttft_p50 0.25\nhibana_ttft_p95 0.5\n\
             hibana_ttft_window_count {window}\nhibana_ttft_window_capacity 2048\n",
            20 * finished,
            100 * finished,
        )
    }

    #[test]
    fn a_scrape_after_requests_reads_its_counts_and_ttft_p50_and_p95() {
        let m = metrics_of(AFTER_31);
        assert_eq!(m.active_requests, Some(0));
        assert_eq!(m.queued_requests, Some(0));
        assert_eq!(m.total_requests, Some(31));
        let ttft = m.ttft_percentiles.expect("TTFT quantiles");
        assert_eq!(ttft.p50_ms, Some(94.32393498718739));
        assert_eq!(ttft.p95_ms, Some(795.9507370251231));
        assert_eq!(ttft.p99_ms, None, "Hibana reports no p99");
        // No figure stands in for one Hibana does not report.
        assert_eq!(m.ttft_ms, None);
        assert_eq!(m.inter_token_latency_ms, None);
        assert_eq!(m.e2e_latency_ms, None);
    }

    #[test]
    fn a_scrape_before_the_first_request_has_no_ttft() {
        let m = metrics_of(IDLE);
        assert_eq!(m.total_requests, Some(0));
        assert_eq!(m.active_requests, Some(0));
        assert!(m.ttft_percentiles.is_none());
    }

    #[test]
    fn ttft_quantiles_beside_an_empty_window_are_not_read() {
        let m =
            metrics_of("hibana_ttft_p50 0.1\nhibana_ttft_p95 0.2\nhibana_ttft_window_count 0\n");
        assert!(m.ttft_percentiles.is_none());
    }

    #[test]
    fn prefilling_and_running_requests_are_both_active() {
        let active = |body: &str| metrics_of(body).active_requests;
        assert_eq!(active("hibana_running 1\nhibana_prefilling 2\n"), Some(3));
        assert_eq!(active("hibana_running 1\n"), Some(1));
        assert_eq!(active("hibana_prefilling 2\n"), Some(2));
    }

    #[test]
    fn a_body_without_hibana_lines_is_no_scrape() {
        assert!(parse_hibana("").is_none());
        assert!(parse_hibana("vllm:num_requests_running 1\n").is_none());
    }

    #[test]
    fn each_target_has_its_own_port() {
        for (target, port) in [
            ("27b", 30001),
            ("qwen38", 30001),
            ("flashnext", 30004),
            ("Flash-Next", 30004),
            ("nemotron", 30005),
            ("bolt", 30006),
            ("inkling", 30007),
            ("inkling-2-mini", 30007),
            ("qwen4", 30008),
            ("35b", 30008),
        ] {
            assert_eq!(target_port(target), Some(port), "{target}");
        }
        assert_eq!(target_port("--fast"), None);
        assert_eq!(target_port("serve"), None);
    }

    #[test]
    fn hibana_declares_the_groups_its_scrape_fills() {
        let adapter = adapter("http://127.0.0.1:1", 0);
        assert_eq!(
            adapter.metric_groups(),
            BTreeSet::from([
                MetricGroup::Throughput,
                MetricGroup::ActiveRequests,
                MetricGroup::RequestTotal,
                MetricGroup::TtftPercentiles,
            ]),
        );
        // What the declared groups keep of a full scrape is all of it.
        let m = metrics_of(AFTER_31);
        assert_eq!(
            serde_json::to_value(m.clone().reported_only(&adapter.metric_groups())).unwrap(),
            serde_json::to_value(&m).unwrap(),
        );
    }

    #[tokio::test]
    async fn a_warming_engine_reports_no_rates() {
        let retained = RetentionScope::detached();
        let server = scripted(vec![scrape(4, 4), scrape(5, 5)]).await;
        let adapter = adapter(&server.url, 10);
        for _ in 0..2 {
            let m = adapter.get_metrics(&retained).await.expect("a scrape");
            assert!(m.warming_up);
            assert_eq!(m.tokens_per_sec, None);
            assert_eq!(m.prompt_tokens_per_sec, None);
            assert!(m.ttft_percentiles.is_some_and(|p| p.p50_ms == Some(250.0)));
        }
        let m = adapter.get_metrics(&retained).await.expect("a scrape");
        assert_eq!(m.total_generation_tokens, Some(0));
        assert_eq!(m.total_requests, Some(0));
    }

    #[tokio::test]
    async fn totals_that_drop_are_a_restart_and_a_shrinking_window_is_not() {
        let retained = RetentionScope::detached();
        let server = scripted(vec![
            scrape(31, 31),
            scrape(32, 30),
            scrape(33, 29),
            scrape(1, 1),
        ])
        .await;
        let adapter = adapter(&server.url, 0);

        let baseline = adapter.get_metrics(&retained).await.expect("a scrape");
        assert!(!baseline.warming_up);
        assert_eq!(baseline.total_generation_tokens, Some(0));

        tokio::time::sleep(std::time::Duration::from_millis(15)).await;
        let next = adapter.get_metrics(&retained).await.expect("a scrape");
        assert!(!next.warming_up, "a shrinking window is no restart");
        assert_eq!(next.total_generation_tokens, Some(100));
        assert_eq!(next.total_prompt_tokens, Some(20));
        assert_eq!(next.total_requests, Some(1), "not the engine's own 32");
        assert!(next.tokens_per_sec.is_some_and(|r| r > 0.0));
        assert!(next.prompt_tokens_per_sec.is_some_and(|r| r > 0.0));

        assert!(
            !adapter
                .get_metrics(&retained)
                .await
                .expect("a scrape")
                .warming_up
        );

        let restarted = adapter.get_metrics(&retained).await.expect("a scrape");
        assert!(restarted.warming_up, "dropped totals are a restart");
        assert_eq!(restarted.tokens_per_sec, None);
        assert!(
            restarted.avg_tokens_per_sec.is_some(),
            "the retained mean shows through the warmup"
        );
        assert_eq!(restarted.total_requests, Some(2), "kept across the restart");
        assert_eq!(restarted.total_generation_tokens, Some(200));
    }

    #[tokio::test]
    async fn metrics_that_do_not_answer_are_no_metrics() {
        let retained = RetentionScope::detached();
        let server = TestServer::start(|_| (500, "Internal Server Error".into())).await;
        assert!(adapter(&server.url, 0)
            .get_metrics(&retained)
            .await
            .is_none());
    }

    #[tokio::test]
    async fn health_is_running_on_ok_and_an_error_on_unavailable() {
        for (status, body, running) in [
            (200, r#"{"status":"ok","uptime_seconds":16.0}"#, true),
            (
                503,
                r#"{"status":"unavailable","uptime_seconds":16.0}"#,
                false,
            ),
        ] {
            let server = TestServer::start(move |_| (status, body.to_string())).await;
            let health = adapter(&server.url, 0).health_check().await;
            assert_eq!(
                health == EngineStatus::Running,
                running,
                "{status}: {health:?}"
            );
            if !running {
                assert!(matches!(health, EngineStatus::Error(ref e) if e.contains("503")));
            }
        }
    }

    /// The model is the id `/v1/models` lists — a bare one, so the test never
    /// asks Hugging Face about it.
    #[tokio::test]
    async fn the_model_is_what_v1_models_lists() {
        let server = TestServer::start(|r| match r.path.as_str() {
            "/v1/models" => (
                200,
                r#"{"object":"list","data":[{"id":"inkling-local","object":"model","owned_by":"hibana"}]}"#
                    .to_string(),
            ),
            _ => (404, String::new()),
        })
        .await;
        let resolution = adapter(&server.url, 0).get_model_info().await;
        assert_eq!(resolution.model.expect("a model").name, "inkling-local");
        assert_eq!(resolution.metadata_error, None);
    }

    #[tokio::test]
    async fn models_refused_for_want_of_a_key_say_so() {
        let server = TestServer::start(|_| (401, r#"{"error":"unauthorized"}"#.to_string())).await;
        let resolution = adapter(&server.url, 0).get_model_info().await;
        assert_eq!(
            resolution.metadata_error,
            Some(ModelMetadataError::AuthRequired)
        );
    }
}
