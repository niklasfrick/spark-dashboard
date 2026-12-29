//! `--demo`: two engines that answer from formulas instead of a server.
//!
//! A vLLM serving `Qwen/Qwen3-32B` and an Ollama with two models loaded,
//! seeded and pinned like `--engine-url` overrides and polled through the
//! normal `EngineState` path — so `reported_only`, the model cache and the
//! Hugging Face lookups treat them as they treat real engines. Each
//! reports exactly what a real adapter of its type can: the vLLM every metric
//! group, the Ollama none, only its loaded models.
//!
//! Every figure is a pure function of the milliseconds since the demo started
//! (the clock `metrics::demo` stamps snapshots with). The latency histograms
//! are synthesized on vLLM's own bucket edges and read through the same
//! helpers the vLLM adapter uses, so the percentiles, goodput and the buckets
//! the frontend recomputes goodput from agree as they do for a real engine.

use super::common::{spec_acceptance_rate, spec_mean_acceptance_length};
use super::histogram::{goodput_pct, percentiles_ms, wire_buckets};
use super::ollama::{self, hf_org_of_name};
use super::prometheus::ParsedMetrics;
use super::retention::RetentionScope;
use super::{
    EngineAdapter, EngineMetrics, EngineStatus, EngineType, LoadedModel, MetricGroup, ModelInfo,
    ModelResolution, E2E_SLO_MS, ITL_SLO_MS, TPOT_SLO_MS, TTFT_SLO_MS,
};
use async_trait::async_trait;
use std::collections::BTreeSet;
use std::f64::consts::{PI, TAU};
use std::time::Instant;

const VLLM_ENDPOINT: &str = "http://127.0.0.1:8000";
const VLLM_MODEL: &str = "Qwen/Qwen3-32B";

/// How long the vLLM has been serving when the demo opens, so its lifetime
/// counters and running averages read like an engine that has been up a
/// while rather than one that just started.
const LIFETIME_S: f64 = 5400.0;
/// Generated tokens per request: turns the token count into a request count
/// and sets the end-to-end latency (TTFT plus this many output tokens).
const TOKENS_PER_REQUEST: f64 = 120.0;
/// Draft tokens over which the acceptance rate swings once (~45 s at the
/// mean draft rate).
const ACCEPTANCE_SWING_TOKENS: f64 = 5000.0;

// vLLM's default histogram bucket edges, in seconds (`vllm/v1/metrics/buckets.py`:
// `TIME_TO_FIRST_TOKEN_BUCKETS`, `INTER_TOKEN_LATENCY_BUCKETS`, `REQUEST_LATENCY_BUCKETS`).
const TTFT_EDGES: &[f64] = &[
    0.001, 0.005, 0.01, 0.02, 0.04, 0.06, 0.08, 0.1, 0.25, 0.5, 0.75, 1.0, 2.5, 5.0, 7.5, 10.0,
    20.0, 40.0, 80.0, 160.0, 640.0, 2560.0,
];
/// Shared by the inter-token latency and time-per-output-token histograms.
const ITL_EDGES: &[f64] = &[
    0.01, 0.025, 0.05, 0.075, 0.1, 0.15, 0.2, 0.3, 0.4, 0.5, 0.75, 1.0, 2.5, 5.0, 7.5, 10.0, 20.0,
    40.0, 80.0,
];
const E2E_EDGES: &[f64] = &[
    0.3, 0.5, 0.8, 1.0, 1.5, 2.0, 2.5, 5.0, 10.0, 15.0, 20.0, 30.0, 40.0, 50.0, 60.0, 120.0, 240.0,
    480.0, 960.0, 1920.0, 7680.0,
];

// The histogram names the vLLM adapter reads (after `vllm:` → `vllm_`).
const TTFT: &str = "vllm_time_to_first_token_seconds";
const ITL: &str = "vllm_inter_token_latency_seconds";
const TPOT: &str = "vllm_request_time_per_output_token_seconds";
const E2E: &str = "vllm_e2e_request_latency_seconds";

#[derive(Clone, Copy, Debug, PartialEq)]
enum Kind {
    Vllm,
    Ollama,
}

struct DemoAdapter {
    kind: Kind,
    endpoint: String,
    /// When the demo started — the clock every figure is a function of.
    start: Instant,
}

/// The demo's engines: a vLLM on its default port and an Ollama on its own.
pub fn demo_adapters(start: Instant) -> Vec<Box<dyn EngineAdapter>> {
    vec![
        Box::new(DemoAdapter {
            kind: Kind::Vllm,
            endpoint: VLLM_ENDPOINT.into(),
            start,
        }),
        Box::new(DemoAdapter {
            kind: Kind::Ollama,
            endpoint: format!("http://127.0.0.1:{}", ollama::DEFAULT_PORT),
            start,
        }),
    ]
}

#[async_trait]
impl EngineAdapter for DemoAdapter {
    fn engine_type(&self) -> EngineType {
        match self.kind {
            Kind::Vllm => EngineType::Vllm,
            Kind::Ollama => EngineType::Ollama,
        }
    }

    fn endpoint(&self) -> &str {
        &self.endpoint
    }

    /// What the real adapter of the type declares: vLLM's groups, none for
    /// Ollama.
    fn metric_groups(&self) -> BTreeSet<MetricGroup> {
        match self.kind {
            Kind::Vllm => super::vllm::vllm_groups(),
            Kind::Ollama => BTreeSet::new(),
        }
    }

    fn loaded_models(&self) -> Option<Vec<LoadedModel>> {
        (self.kind == Kind::Ollama).then(ollama_models)
    }

    async fn health_check(&self) -> EngineStatus {
        EngineStatus::Running
    }

    async fn get_model_info(&self) -> ModelResolution {
        match self.kind {
            Kind::Vllm => ModelResolution {
                model: Some(vllm_model()),
                metadata_error: None,
            },
            Kind::Ollama => ModelResolution::default(),
        }
    }

    async fn get_metrics(&self, _retained: &RetentionScope) -> Option<EngineMetrics> {
        match self.kind {
            Kind::Vllm => Some(vllm_metrics(self.start.elapsed().as_millis() as u64)),
            Kind::Ollama => None,
        }
    }
}

/// The vLLM's model as the HF-enriched resolution words it.
fn vllm_model() -> ModelInfo {
    ModelInfo {
        parameter_size: Some("32.8B params".into()),
        tensor_type: Some("BF16".into()),
        model_type: Some("qwen3".into()),
        pipeline_tag: Some("text-generation".into()),
        served_name: Some(VLLM_MODEL.into()),
        root: Some(VLLM_MODEL.into()),
        ..ModelInfo::named(VLLM_MODEL)
    }
}

/// The Ollama's two models, sorted by name as the real adapter sorts
/// `/api/ps`: a library model and one pulled from Hugging Face.
fn ollama_models() -> Vec<LoadedModel> {
    let model = |name: &str, params: &str, size_bytes: u64, context_length: u32| LoadedModel {
        name: name.into(),
        official_name: None,
        parameter_size: Some(params.into()),
        quantization: Some("Q4_K_M".into()),
        size_bytes,
        vram_bytes: size_bytes,
        context_length: Some(context_length),
        expires_at: None,
        hf_org: hf_org_of_name(name),
        avatar_url: None,
    };
    vec![
        model("gemma3:12b", "12.2B", 11_400_000_000, 8192),
        model(
            "hf.co/unsloth/Llama-3.2-3B-Instruct-GGUF:Q4_K_M",
            "3.2B",
            3_400_000_000,
            4096,
        ),
    ]
}

fn wave(t: f64, period_s: f64) -> f64 {
    (t * TAU / period_s).sin()
}

/// The vLLM's load, 0.05..0.95: a five-minute swell in step with GPU 0's
/// utilization, and a faster ripple on top.
fn load(t: f64) -> f64 {
    0.5 + 0.3 * wave(t, 300.0) + 0.15 * wave(t, 37.0)
}

/// The load served from `LIFETIME_S` before the demo opened until `t`: the
/// integral of [`load`], in closed form so counters stay pure functions of
/// time. Strictly increasing, since the load never reaches zero.
fn served_load(t: f64) -> f64 {
    let antiderivative = |t: f64| {
        0.5 * t
            - 0.3 * 300.0 / TAU * (t * TAU / 300.0).cos()
            - 0.15 * 37.0 / TAU * (t * TAU / 37.0).cos()
    };
    antiderivative(t) - antiderivative(-LIFETIME_S)
}

/// A lifetime counter whose rate is `base + per_load × load`.
fn counter(t: f64, base: f64, per_load: f64) -> f64 {
    base * (t + LIFETIME_S) + per_load * served_load(t)
}

/// Buckets are recomputed from a moving median, so low buckets can fall over
/// time, unlike real Prometheus counters; nothing diffs buckets today.
/// Cumulative Prometheus buckets on `edges` for `count` observations with a
/// log-logistic distribution of median `median_s` and shape `shape` (higher
/// is narrower), ending in the `+Inf` bucket as vLLM's do.
fn histogram(edges: &[f64], median_s: f64, shape: f64, count: f64) -> Vec<(f64, f64)> {
    edges
        .iter()
        .map(|&le| (le, (count / (1.0 + (median_s / le).powf(shape))).round()))
        .chain(std::iter::once((f64::INFINITY, count.round())))
        .collect()
}

/// The mean of a log-logistic distribution of median `median` and shape
/// `shape` (> 1), so the mean tiles agree with the histograms.
fn log_logistic_mean(median: f64, shape: f64) -> f64 {
    let b = PI / shape;
    median * b / b.sin()
}

/// The vLLM's metrics `elapsed_ms` into the demo: every field filled, as a
/// vLLM past warmup with speculative decoding configured fills them.
pub(crate) fn vllm_metrics(elapsed_ms: u64) -> EngineMetrics {
    let t = elapsed_ms as f64 / 1000.0;
    let l = load(t);
    let lifetime = t + LIFETIME_S;

    let generation_total = counter(t, 150.0, 1100.0);
    let prompt_total = counter(t, 900.0, 5200.0);
    let requests = generation_total / TOKENS_PER_REQUEST;

    // Medians in ms: TTFT climbs steeply with load (its goodput at the
    // 500 ms SLO falls from ~100% to ~60%), decode slows gently.
    let ttft_median = 110.0 + 380.0 * l * l;
    let tpot_median = 18.0 + 14.0 * l;
    let itl_median = 0.97 * tpot_median;
    let e2e_median = ttft_median + TOKENS_PER_REQUEST * tpot_median;

    let mut parsed = ParsedMetrics::default();
    for (name, edges, median_ms, shape, count) in [
        (TTFT, TTFT_EDGES, ttft_median, 4.0, requests),
        (ITL, ITL_EDGES, itl_median, 5.0, generation_total),
        (TPOT, ITL_EDGES, tpot_median, 6.0, requests),
        (E2E, E2E_EDGES, e2e_median, 4.0, requests),
    ] {
        parsed.histograms.insert(
            name.to_string(),
            histogram(edges, median_ms / 1000.0, shape, count),
        );
    }
    let ttft_ms = log_logistic_mean(ttft_median, 4.0);
    let itl_ms = log_logistic_mean(itl_median, 5.0);
    let tpot_ms = log_logistic_mean(tpot_median, 6.0);
    let e2e_ms = log_logistic_mean(e2e_median, 4.0);

    // Speculative decoding, three draft tokens per attempt. Accepted tokens
    // follow the draft count at a rate swinging 58..78%: the integral of
    // that rate over the draft tokens, so it never falls and never passes them.
    let drafts = (generation_total / 3.0).floor();
    let draft_tokens = 3.0 * drafts;
    let swing = draft_tokens / ACCEPTANCE_SWING_TOKENS;
    let accepted =
        (0.68 * draft_tokens + 0.1 * ACCEPTANCE_SWING_TOKENS * (1.0 - swing.cos())).floor();

    EngineMetrics {
        tokens_per_sec: Some(150.0 + 1100.0 * l),
        avg_tokens_per_sec: Some(generation_total / lifetime),
        per_request_tps: Some(1000.0 / tpot_ms),
        ttft_ms: Some(ttft_ms),
        active_requests: Some((2.0 + 22.0 * l).round() as u64),
        queued_requests: Some((30.0 * (l - 0.8)).max(0.0).round() as u64),
        kv_cache_percent: Some((18.0 + 62.0 * l).min(95.0)),
        kv_cache_is_estimated: false,
        total_requests: Some(requests as u64),
        e2e_latency_ms: Some(e2e_ms),
        prompt_tokens_per_sec: Some(900.0 + 5200.0 * l),
        avg_prompt_tokens_per_sec: Some(prompt_total / lifetime),
        per_request_prompt_tps: Some(1500.0 / (ttft_ms / 1000.0)),
        // vLLM V1 never emits `num_requests_swapped`.
        swapped_requests: None,
        prefix_cache_hit_rate: Some(62.0 + 8.0 * wave(t, 90.0)),
        queue_time_ms: Some(2.0 + 400.0 * (l - 0.7).max(0.0).powi(2)),
        inter_token_latency_ms: Some(itl_ms),
        preemptions_total: Some((served_load(t) / 40.0) as u64),
        total_prompt_tokens: Some(prompt_total as u64),
        total_generation_tokens: Some(generation_total as u64),
        prefix_cache_queries_total: Some(prompt_total as u64),
        avg_batch_size: Some(8.0 + 120.0 * l),
        ttft_percentiles: percentiles_ms(&parsed, TTFT),
        itl_percentiles: percentiles_ms(&parsed, ITL),
        e2e_percentiles: percentiles_ms(&parsed, E2E),
        ttft_goodput_pct: goodput_pct(&parsed, TTFT, TTFT_SLO_MS),
        itl_goodput_pct: goodput_pct(&parsed, ITL, ITL_SLO_MS),
        e2e_goodput_pct: goodput_pct(&parsed, E2E, E2E_SLO_MS),
        ttft_buckets: wire_buckets(&parsed, TTFT),
        itl_buckets: wire_buckets(&parsed, ITL),
        e2e_buckets: wire_buckets(&parsed, E2E),
        tpot_ms: Some(tpot_ms),
        tpot_percentiles: percentiles_ms(&parsed, TPOT),
        tpot_goodput_pct: goodput_pct(&parsed, TPOT, TPOT_SLO_MS),
        tpot_buckets: wire_buckets(&parsed, TPOT),
        spec_decode_draft_tokens_total: Some(draft_tokens as u64),
        spec_decode_accepted_tokens_total: Some(accepted as u64),
        spec_decode_drafts_total: Some(drafts as u64),
        spec_decode_acceptance_rate: spec_acceptance_rate(Some(accepted), Some(draft_tokens)),
        // The derivative of `accepted` over the draft tokens: what the
        // per-poll delta of the two counters reads.
        spec_decode_acceptance_rate_live: Some((0.68 + 0.1 * swing.sin()) * 100.0),
        spec_decode_mean_acceptance_length: spec_mean_acceptance_length(
            Some(accepted),
            Some(drafts),
        ),
        request_slots: None,
        experts_total: None,
        experts_on_gpu: None,
        expert_gpu_cache_mib: None,
        expert_host_ram_mib: None,
        expert_activity: None,
        warming_up: false,
    }
}

#[cfg(test)]
mod tests {
    use super::super::{
        ollama::OllamaAdapter, vllm::VllmAdapter, DeploymentMode, EngineState, LatencyPercentiles,
    };
    use super::*;

    /// ~30 days, to cover the lifetime counters long after the demo opened.
    const MONTH_MS: u64 = 2_592_000_000;

    fn adapter(kind: Kind) -> DemoAdapter {
        DemoAdapter {
            kind,
            endpoint: "http://demo".into(),
            start: Instant::now(),
        }
    }

    #[test]
    fn each_engine_declares_what_the_real_adapter_of_its_type_does() {
        let client = reqwest::Client::new();
        let vllm = VllmAdapter::new(client.clone(), "http://x".into(), None, None);
        let ollama = OllamaAdapter::new(client, "http://x".into(), None);
        assert_eq!(adapter(Kind::Vllm).metric_groups(), vllm.metric_groups());
        assert_eq!(
            adapter(Kind::Ollama).metric_groups(),
            ollama.metric_groups()
        );
        assert_eq!(adapter(Kind::Vllm).loaded_models(), vllm.loaded_models());
    }

    #[test]
    fn the_engines_are_a_vllm_and_an_ollama_on_their_default_ports() {
        let engines: Vec<_> = demo_adapters(Instant::now())
            .iter()
            .map(|a| (a.engine_type(), a.endpoint().to_string()))
            .collect();
        assert_eq!(
            engines,
            [
                (EngineType::Vllm, "http://127.0.0.1:8000".to_string()),
                (EngineType::Ollama, "http://127.0.0.1:11434".to_string()),
            ]
        );
    }

    /// A vLLM past warmup with a draft model fills every metric; a field
    /// the demo forgot would leave a tile blank.
    #[test]
    fn the_vllm_fills_every_metric() {
        let json = serde_json::to_value(vllm_metrics(60_000)).unwrap();
        for (key, value) in json.as_object().unwrap() {
            if NOT_VLLM.contains(&key.as_str()) {
                continue;
            }
            assert!(!value.is_null(), "{key} is null");
        }
        assert_eq!(json["warming_up"], false);
        assert_eq!(json["kv_cache_is_estimated"], false);
    }

    /// What a vLLM leaves null: `num_requests_swapped`, which V1 never
    /// emits, and the groups it does not report: its request slots, where a
    /// mixture of experts' experts live and how busy they are.
    const NOT_VLLM: [&str; 7] = [
        "swapped_requests",
        "request_slots",
        "experts_total",
        "experts_on_gpu",
        "expert_gpu_cache_mib",
        "expert_host_ram_mib",
        "expert_activity",
    ];

    fn ordered(p: &Option<LatencyPercentiles>) -> bool {
        let p = p.as_ref().unwrap();
        let (p50, p95, p99) = (p.p50_ms.unwrap(), p.p95_ms.unwrap(), p.p99_ms.unwrap());
        p50 > 0.0 && p50 <= p95 && p95 <= p99
    }

    #[test]
    fn the_vllm_metrics_stay_plausible_and_its_counters_never_fall() {
        let mut prev: Option<EngineMetrics> = None;
        for elapsed_ms in (0..600_000).step_by(1_000).chain([MONTH_MS]) {
            let m = vllm_metrics(elapsed_ms);
            let at = format!("at {elapsed_ms} ms");
            for pct in [
                m.kv_cache_percent,
                m.prefix_cache_hit_rate,
                m.ttft_goodput_pct,
                m.itl_goodput_pct,
                m.e2e_goodput_pct,
                m.tpot_goodput_pct,
                m.spec_decode_acceptance_rate,
                m.spec_decode_acceptance_rate_live,
            ] {
                assert!((0.0..=100.0).contains(&pct.unwrap()), "{pct:?} {at}");
            }
            for p in [
                &m.ttft_percentiles,
                &m.itl_percentiles,
                &m.e2e_percentiles,
                &m.tpot_percentiles,
            ] {
                assert!(ordered(p), "{p:?} {at}");
            }
            for buckets in [
                &m.ttft_buckets,
                &m.itl_buckets,
                &m.e2e_buckets,
                &m.tpot_buckets,
            ] {
                let buckets = buckets.as_ref().unwrap();
                assert!(buckets.windows(2).all(|w| w[0].le_seconds < w[1].le_seconds
                    && w[0].cumulative_count <= w[1].cumulative_count));
                assert_eq!(buckets.last().unwrap().le_seconds, f64::MAX, "{at}");
            }
            assert!(m.e2e_percentiles.as_ref().unwrap().p50_ms.unwrap() < 5000.0);
            assert!(
                m.spec_decode_accepted_tokens_total <= m.spec_decode_draft_tokens_total,
                "{at}"
            );
            assert!(m.tokens_per_sec.unwrap() > 0.0 && m.active_requests.unwrap() > 0);

            if let Some(prev) = prev {
                for (before, now) in [
                    (prev.total_requests, m.total_requests),
                    (prev.total_prompt_tokens, m.total_prompt_tokens),
                    (prev.total_generation_tokens, m.total_generation_tokens),
                    (
                        prev.prefix_cache_queries_total,
                        m.prefix_cache_queries_total,
                    ),
                    (prev.preemptions_total, m.preemptions_total),
                    (
                        prev.spec_decode_draft_tokens_total,
                        m.spec_decode_draft_tokens_total,
                    ),
                    (
                        prev.spec_decode_accepted_tokens_total,
                        m.spec_decode_accepted_tokens_total,
                    ),
                    (prev.spec_decode_drafts_total, m.spec_decode_drafts_total),
                ] {
                    assert!(before.unwrap() <= now.unwrap(), "{before:?} > {now:?} {at}");
                }
            }
            prev = Some(m);
        }
    }

    /// The TTFT goodput swings with load, from almost every request inside
    /// the SLO at the trough to well under it at the peak.
    #[test]
    fn the_ttft_goodput_swings_with_load() {
        let goodputs: Vec<f64> = (0..300)
            .map(|s| vllm_metrics(s * 1000).ttft_goodput_pct.unwrap())
            .collect();
        let max = goodputs.iter().copied().fold(f64::MIN, f64::max);
        let min = goodputs.iter().copied().fold(f64::MAX, f64::min);
        assert!(max > 95.0, "max {max}");
        assert!(min < 70.0, "min {min}");
    }

    #[test]
    fn the_vllm_metrics_are_deterministic_and_move() {
        let a = format!("{:?}", vllm_metrics(123_456));
        assert_eq!(a, format!("{:?}", vllm_metrics(123_456)));
        assert_ne!(a, format!("{:?}", vllm_metrics(133_456)));
    }

    #[tokio::test]
    async fn the_ollama_reports_its_loaded_models_only() {
        let retained = RetentionScope::detached();
        let ollama = adapter(Kind::Ollama);
        assert!(ollama.get_metrics(&retained).await.is_none());
        assert!(ollama.get_model_info().await.model.is_none());
        let models = ollama.loaded_models().unwrap();
        let names_and_orgs: Vec<_> = models
            .iter()
            .map(|m| (m.name.as_str(), m.hf_org.as_deref()))
            .collect();
        assert_eq!(
            names_and_orgs,
            [
                ("gemma3:12b", None),
                (
                    "hf.co/unsloth/Llama-3.2-3B-Instruct-GGUF:Q4_K_M",
                    Some("unsloth")
                ),
            ]
        );
        assert!(models.windows(2).all(|w| w[0].name < w[1].name));
    }

    #[tokio::test]
    async fn the_vllm_serves_a_qwen_model() {
        let model = adapter(Kind::Vllm).get_model_info().await.model.unwrap();
        assert_eq!(model.name, "Qwen/Qwen3-32B");
        assert_eq!(model.served_name.as_deref(), Some("Qwen/Qwen3-32B"));
        assert_eq!(model.official_name, None, "looked up on poll");
    }

    /// Through the real poll: both engines run, the vLLM's metrics survive
    /// `reported_only` whole, the Ollama carries none, and neither has
    /// per-request records.
    #[tokio::test]
    async fn the_engines_poll_like_real_ones() {
        for adapter in demo_adapters(Instant::now()) {
            let mut state = EngineState::new(adapter, DeploymentMode::Native);
            let snapshot = state.poll().await;
            assert_eq!(snapshot.status, EngineStatus::Running);
            assert!(snapshot.recent_requests.is_empty());
            match snapshot.engine_type {
                EngineType::Vllm => {
                    let metrics = serde_json::to_value(snapshot.metrics.unwrap()).unwrap();
                    let nulls: BTreeSet<_> = metrics
                        .as_object()
                        .unwrap()
                        .iter()
                        .filter(|(_, v)| v.is_null())
                        .map(|(k, _)| k.as_str())
                        .collect();
                    assert_eq!(nulls, BTreeSet::from(NOT_VLLM));
                    assert_eq!(snapshot.model.unwrap().hf_org.as_deref(), Some("Qwen"));
                    assert!(snapshot.loaded_models.is_none());
                }
                EngineType::Ollama => {
                    assert!(snapshot.metrics.is_none());
                    assert!(snapshot.model.is_none());
                    assert!(snapshot.metric_groups.is_empty());
                    assert_eq!(snapshot.loaded_models.unwrap().len(), 2);
                }
                other => panic!("unexpected demo engine {other:?}"),
            }
        }
    }
}
