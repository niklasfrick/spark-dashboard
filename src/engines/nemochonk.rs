//! NemoChonk Engine's OpenAI-compatible HTTP API and Prometheus exporter.
//!
//! Its metric names reuse vLLM's spellings, but it has no vLLM latency
//! histograms. Its launch performs no inference warmup; live rates resume from
//! a fresh baseline when the engine restarts.

use super::common::{spec_acceptance_rate, spec_live_acceptance_rate, CounterRate, EngineHttp};
use super::model_info::ModelResolver;
use super::prometheus::{parse_prometheus_text, ParsedMetrics};
use super::retention::RetentionScope;
use super::warmup::{Warmup, WarmupTracker};
use super::{EngineAdapter, EngineMetrics, EngineStatus, EngineType, MetricGroup, ModelResolution};
use async_trait::async_trait;
use std::collections::BTreeSet;
use std::time::Instant;
use tokio::sync::Mutex;

pub const DEFAULT_PORT: u16 = 8888;

const PROMPT_TOKENS: &str = "vllm_prompt_tokens_total";
const GENERATION_TOKENS: &str = "vllm_generation_tokens_total";
const RUNNING: &str = "vllm_num_requests_running";
const WAITING: &str = "vllm_num_requests_waiting";
const KV_USAGE: &str = "vllm_gpu_cache_usage_perc";
const PREFIX_HITS: &str = "vllm_prefix_cache_hits_total";
const PREFIX_QUERIES: &str = "vllm_prefix_cache_queries_total";
const MTP_DRAFTED: &str = "nemochonk_mtp_drafted_total";
const MTP_ACCEPTED: &str = "nemochonk_mtp_accepted_total";

pub(crate) fn supported_groups() -> BTreeSet<MetricGroup> {
    MetricGroup::all()
        .into_iter()
        .filter(|group| {
            !matches!(
                group,
                MetricGroup::TtftMean
                    | MetricGroup::TtftPercentiles
                    | MetricGroup::TtftTail
                    | MetricGroup::E2eMean
                    | MetricGroup::E2ePercentiles
                    | MetricGroup::ItlMean
                    | MetricGroup::QueueTime
                    | MetricGroup::ItlPercentiles
                    | MetricGroup::TpotMean
                    | MetricGroup::TpotPercentiles
                    | MetricGroup::Preemptions
                    | MetricGroup::BatchSize
                    | MetricGroup::RequestTotal
                    | MetricGroup::ExpertPlacement
                    | MetricGroup::ExpertActivity
            )
        })
        .collect()
}

pub struct NemoChonkAdapter {
    http: EngineHttp,
    model: ModelResolver,
    prompt_rate: Mutex<CounterRate>,
    generation_rate: Mutex<CounterRate>,
    previous_spec: Mutex<Option<(f64, f64)>>,
    warmup: WarmupTracker,
}

impl NemoChonkAdapter {
    pub fn new(
        client: reqwest::Client,
        endpoint: String,
        served_model: Option<String>,
        api_key: Option<String>,
    ) -> Self {
        Self {
            http: EngineHttp::new(client, endpoint, api_key),
            model: ModelResolver::new(served_model),
            prompt_rate: Mutex::default(),
            generation_rate: Mutex::default(),
            previous_spec: Mutex::default(),
            warmup: WarmupTracker::new(0, GENERATION_TOKENS),
        }
    }
}

pub(crate) async fn identify(http: &EngineHttp) -> bool {
    readiness(http).await == EngineStatus::Running
}

/// Health alone only proves that the HTTP server is up. A successful scrape
/// naming NemoChonk and reporting it up proves its metrics endpoint is ready;
/// no inference request is required.
async fn readiness(http: &EngineHttp) -> EngineStatus {
    let health = http.health("/health").await;
    if health != EngineStatus::Running {
        return health;
    }
    let response = match http.get("/metrics").send().await {
        Ok(response) => response,
        Err(error) => return EngineStatus::Error(super::common::error_chain(&error)),
    };
    if !response.status().is_success() {
        return EngineStatus::Error(format!("HTTP {}", response.status()));
    }
    let body = match response.text().await {
        Ok(body) => body,
        Err(error) => return EngineStatus::Error(super::common::error_chain(&error)),
    };
    match parse_nemochonk(&body) {
        Some(_) => EngineStatus::Running,
        None => EngineStatus::Error("metrics do not report nemochonk_up=1".into()),
    }
}

fn parse_nemochonk(body: &str) -> Option<ParsedMetrics> {
    let mut parsed = parse_prometheus_text(body)?;
    (parsed.gauge_sum("nemochonk_up") == Some(1.0)
        && parsed.counters.contains_key(PROMPT_TOKENS)
        && parsed.counters.contains_key(GENERATION_TOKENS))
    .then(|| {
        // Only the displayed monotonic counters participate in retention and
        // restart detection. Other counters may use different semantics, such
        // as the per-batch GPU timing distribution.
        parsed.counters.retain(|name, _| {
            matches!(
                name.as_str(),
                PROMPT_TOKENS
                    | GENERATION_TOKENS
                    | PREFIX_HITS
                    | PREFIX_QUERIES
                    | MTP_DRAFTED
                    | MTP_ACCEPTED
            )
        });
        parsed
    })
}

fn spec_counters(parsed: &ParsedMetrics) -> Option<(f64, f64)> {
    Some((
        *parsed.counters.get(MTP_ACCEPTED)?,
        *parsed.counters.get(MTP_DRAFTED)?,
    ))
}

struct Rates {
    generation: Option<f64>,
    prompt: Option<f64>,
    avg_generation: Option<f64>,
    avg_prompt: Option<f64>,
    acceptance: Option<f64>,
}

fn engine_metrics(parsed: &ParsedMetrics, rates: Rates) -> EngineMetrics {
    let counter = |name: &str| parsed.counters.get(name).copied();
    let count = |value: f64| value.max(0.0) as u64;
    let mtp_accepted = counter(MTP_ACCEPTED);
    let mtp_drafted = counter(MTP_DRAFTED);
    let prefix_hits = counter(PREFIX_HITS);
    let prefix_queries = counter(PREFIX_QUERIES);
    EngineMetrics {
        tokens_per_sec: rates.generation,
        avg_tokens_per_sec: rates.avg_generation,
        prompt_tokens_per_sec: rates.prompt,
        avg_prompt_tokens_per_sec: rates.avg_prompt,
        total_prompt_tokens: counter(PROMPT_TOKENS).map(count),
        total_generation_tokens: counter(GENERATION_TOKENS).map(count),
        active_requests: parsed.gauge_sum(RUNNING).map(count),
        queued_requests: parsed.gauge_sum(WAITING).map(count),
        request_slots: parsed.gauge_sum("nemochonk_max_slots").map(count),
        kv_cache_percent: parsed.gauge_mean(KV_USAGE).map(|v| v * 100.0),
        prefix_cache_hit_rate: match (prefix_hits, prefix_queries) {
            (Some(hits), Some(queries)) if queries > 0.0 => Some(hits * 100.0 / queries),
            _ => None,
        },
        prefix_cache_queries_total: prefix_queries.map(count),
        spec_decode_draft_tokens_total: mtp_drafted.map(count),
        spec_decode_accepted_tokens_total: mtp_accepted.map(count),
        spec_decode_acceptance_rate: spec_acceptance_rate(mtp_accepted, mtp_drafted),
        spec_decode_acceptance_rate_live: rates.acceptance,
        ..EngineMetrics::default()
    }
}

#[async_trait]
impl EngineAdapter for NemoChonkAdapter {
    fn engine_type(&self) -> EngineType {
        EngineType::NemoChonk
    }

    fn endpoint(&self) -> &str {
        self.http.endpoint()
    }

    fn metric_groups(&self) -> BTreeSet<MetricGroup> {
        supported_groups()
    }

    async fn health_check(&self) -> EngineStatus {
        readiness(&self.http).await
    }

    async fn get_model_info(&self) -> ModelResolution {
        self.model.resolve(&self.http).await
    }

    async fn get_metrics(&self, retained: &RetentionScope) -> Option<EngineMetrics> {
        let (status, body) = self.http.scrape("/metrics", retained).await?;
        if !(200..300).contains(&status) {
            return None;
        }
        let raw = parse_nemochonk(&body)?;

        let folded = retained.observe(&raw, &self.warmup);
        if folded.just_transitioned || folded.warmup == Warmup::Again {
            self.generation_rate.lock().await.reset();
            self.prompt_rate.lock().await.reset();
            *self.previous_spec.lock().await = None;
        }
        let now = Instant::now();
        let generation = self
            .generation_rate
            .lock()
            .await
            .observe(raw.counters.get(GENERATION_TOKENS).copied(), now)
            .filter(|rate| rate.is_finite() && *rate >= 0.0)
            .filter(|_| !folded.warmup.warming_up());
        let prompt = self
            .prompt_rate
            .lock()
            .await
            .observe(raw.counters.get(PROMPT_TOKENS).copied(), now)
            .filter(|rate| rate.is_finite() && *rate >= 0.0)
            .filter(|_| !folded.warmup.warming_up());
        let (avg_generation, avg_prompt) = retained.mean_rates(generation, prompt);
        let acceptance = {
            let mut previous = self.previous_spec.lock().await;
            let current = spec_counters(&raw);
            let live = spec_live_acceptance_rate(*previous, current)
                .filter(|_| !folded.warmup.warming_up());
            *previous = current;
            live
        };
        Some(engine_metrics(
            &folded.adjusted,
            Rates {
                generation,
                prompt,
                avg_generation: avg_generation.filter(|_| !folded.warmup.blanks_retained()),
                avg_prompt: avg_prompt.filter(|_| !folded.warmup.blanks_retained()),
                acceptance,
            },
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engines::test_server::TestServer;
    use crate::engines::Retention;
    use std::sync::atomic::{AtomicUsize, Ordering};

    const FIRST: &str = include_str!("fixtures/nemochonk_metrics_first.txt");
    const SECOND: &str = include_str!("fixtures/nemochonk_metrics_second.txt");

    fn adapter(url: String) -> NemoChonkAdapter {
        NemoChonkAdapter::new(
            reqwest::Client::new(),
            url,
            Some("NemoChonk-Nano".into()),
            Some("secret".into()),
        )
    }

    fn close(actual: Option<f64>, expected: f64) {
        let actual = actual.expect("expected a value");
        assert!(
            (actual - expected).abs() < 1e-9,
            "expected {expected}, got {actual}"
        );
    }

    #[test]
    fn real_scrapes_map_to_only_the_reported_metric_groups() {
        let first = parse_nemochonk(FIRST).unwrap();
        let metrics = engine_metrics(
            &first,
            Rates {
                generation: Some(50.0),
                prompt: Some(100.0),
                avg_generation: Some(45.0),
                avg_prompt: Some(90.0),
                acceptance: Some(70.0),
            },
        );
        assert_eq!(metrics.active_requests, Some(5));
        assert_eq!(metrics.queued_requests, Some(2));
        assert_eq!(metrics.request_slots, Some(8));
        assert_eq!(metrics.kv_cache_percent, Some(62.5));
        assert_eq!(metrics.total_prompt_tokens, Some(1000));
        assert_eq!(metrics.total_generation_tokens, Some(600));
        assert_eq!(metrics.tokens_per_sec, Some(50.0));
        assert_eq!(metrics.avg_tokens_per_sec, Some(45.0));
        assert_eq!(metrics.prompt_tokens_per_sec, Some(100.0));
        assert_eq!(metrics.avg_prompt_tokens_per_sec, Some(90.0));
        assert_eq!(metrics.prefix_cache_hit_rate, Some(80.0));
        assert_eq!(metrics.prefix_cache_queries_total, Some(100));
        assert_eq!(metrics.spec_decode_draft_tokens_total, Some(200));
        assert_eq!(metrics.spec_decode_accepted_tokens_total, Some(150));
        assert_eq!(metrics.spec_decode_acceptance_rate, Some(75.0));
        assert_eq!(metrics.spec_decode_acceptance_rate_live, Some(70.0));
        assert_eq!(metrics.total_requests, None);
        assert_eq!(metrics.spec_decode_drafts_total, None);
        assert_eq!(metrics.spec_decode_mean_acceptance_length, None);
        assert_eq!(metrics.ttft_ms, None);
        assert_eq!(metrics.tpot_ms, None);
        assert_eq!(metrics.inter_token_latency_ms, None);
        assert_eq!(metrics.e2e_latency_ms, None);
        assert_eq!(metrics.queue_time_ms, None);
        assert_eq!(metrics.avg_batch_size, None);
        assert_eq!(metrics.preemptions_total, None);
        assert!(!first
            .counters
            .keys()
            .any(|name| name.starts_with("nemochonk_gpu_")));
        assert_eq!(supported_groups().len(), 6);
        for absent in [
            MetricGroup::RequestTotal,
            MetricGroup::TtftMean,
            MetricGroup::TtftPercentiles,
            MetricGroup::E2eMean,
            MetricGroup::ItlMean,
            MetricGroup::TpotMean,
            MetricGroup::Preemptions,
            MetricGroup::BatchSize,
        ] {
            assert!(!supported_groups().contains(&absent));
        }
    }

    #[tokio::test]
    async fn consecutive_golden_scrapes_drive_rates_and_retained_counters() {
        let calls = AtomicUsize::new(0);
        let server = TestServer::start(move |request| {
            assert_eq!(request.authorization.as_deref(), Some("Bearer secret"));
            let body = if calls.fetch_add(1, Ordering::SeqCst) == 0 {
                FIRST
            } else {
                SECOND
            };
            (200, body.into())
        })
        .await;
        let adapter = adapter(server.url.clone());
        let retained = Retention::in_memory().scope(
            EngineType::NemoChonk,
            &server.url,
            Some("NemoChonk-Nano"),
        );
        let first = adapter.get_metrics(&retained).await.unwrap();
        assert_eq!(first.active_requests, Some(5));
        assert_eq!(first.tokens_per_sec, None);
        assert_eq!(first.total_prompt_tokens, Some(0));
        let second = adapter.get_metrics(&retained).await.unwrap();
        assert_eq!(second.active_requests, Some(4));
        assert_eq!(second.queued_requests, Some(1));
        assert_eq!(second.kv_cache_percent, Some(75.0));
        assert_eq!(second.total_prompt_tokens, Some(400));
        assert_eq!(second.total_generation_tokens, Some(400));
        close(second.prefix_cache_hit_rate, 100.0);
        assert_eq!(second.prefix_cache_queries_total, Some(5));
        assert_eq!(second.spec_decode_draft_tokens_total, Some(100));
        assert_eq!(second.spec_decode_accepted_tokens_total, Some(80));
        close(second.spec_decode_acceptance_rate, 80.0);
        assert!(second.tokens_per_sec.is_some());
        assert!(second.prompt_tokens_per_sec.is_some());
        assert_eq!(second.total_requests, None);
    }

    #[tokio::test]
    async fn readiness_requires_health_and_a_valid_up_metrics_scrape() {
        for (health, metrics, up, expected) in [
            (200, FIRST, 1.0, true),
            (503, FIRST, 1.0, false),
            (200, "# TYPE other gauge\nother 1\n", 1.0, false),
            (200, FIRST, 0.0, false),
        ] {
            let server = TestServer::start(move |request| match request.path.as_str() {
                "/health" => (health, String::new()),
                "/metrics" => (
                    200,
                    metrics.replace("nemochonk_up 1", &format!("nemochonk_up {up}")),
                ),
                _ => (404, String::new()),
            })
            .await;
            let http = EngineHttp::new(reqwest::Client::new(), server.url.clone(), None);
            assert_eq!(identify(&http).await, expected);
        }
    }

    #[tokio::test]
    async fn rejects_non_nemochonk_or_unhealthy_prometheus_bodies() {
        for body in [
            "not prometheus",
            "# TYPE other gauge\nother 1\n",
            "# TYPE nemochonk_up gauge\nnemochonk_up 0\n",
            "# TYPE vllm:prompt_tokens_total counter\nvllm:prompt_tokens_total 1\n",
        ] {
            assert!(parse_nemochonk(body).is_none(), "{body}");
        }
    }

    #[tokio::test]
    async fn a_restart_resets_rates_without_losing_retained_totals() {
        let reset = SECOND
            .replace(
                "vllm:prompt_tokens_total{model_name=\"NemoChonk-Nano\"} 1400",
                "vllm:prompt_tokens_total{model_name=\"NemoChonk-Nano\"} 100",
            )
            .replace(
                "vllm:generation_tokens_total{model_name=\"NemoChonk-Nano\"} 1000",
                "vllm:generation_tokens_total{model_name=\"NemoChonk-Nano\"} 50",
            )
            .replace(
                "nemochonk_mtp_drafted_total{model_name=\"NemoChonk-Nano\"} 300",
                "nemochonk_mtp_drafted_total{model_name=\"NemoChonk-Nano\"} 10",
            )
            .replace(
                "nemochonk_mtp_accepted_total{model_name=\"NemoChonk-Nano\"} 230",
                "nemochonk_mtp_accepted_total{model_name=\"NemoChonk-Nano\"} 8",
            );
        let calls = AtomicUsize::new(0);
        let server = TestServer::start(move |_| {
            let index = calls.fetch_add(1, Ordering::SeqCst);
            let body = match index {
                0 => FIRST.to_string(),
                1 => SECOND.to_string(),
                _ => reset.clone(),
            };
            (200, body)
        })
        .await;
        let adapter = adapter(server.url.clone());
        let retained = Retention::in_memory().scope(
            EngineType::NemoChonk,
            &server.url,
            Some("NemoChonk-Nano"),
        );
        adapter.get_metrics(&retained).await.unwrap();
        let second = adapter.get_metrics(&retained).await.unwrap();
        assert!(second.tokens_per_sec.is_some());

        let restarted = adapter.get_metrics(&retained).await.unwrap();
        assert_eq!(restarted.tokens_per_sec, None);
        assert_eq!(restarted.prompt_tokens_per_sec, None);
        assert_eq!(restarted.spec_decode_acceptance_rate_live, None);
        assert_eq!(restarted.total_prompt_tokens, Some(400));
        assert_eq!(restarted.total_generation_tokens, Some(400));
    }

    #[test]
    fn default_port_is_nemo_chonks_own() {
        assert_eq!(DEFAULT_PORT, 8888);
    }
}
