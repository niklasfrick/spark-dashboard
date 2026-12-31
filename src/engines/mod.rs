pub mod basalt;
mod common;
mod cumulative;
pub mod demo;
pub mod detector;
pub mod dgpp;
mod finished_rates;
pub mod hibana;
pub mod histogram;
mod identity;
pub mod infernix;
pub mod llamacpp;
mod model_info;
pub mod nemochonk;
pub mod ollama;
pub mod prometheus;
pub mod retention;
pub mod sglang;
pub mod tensorfold;
#[cfg(test)]
pub(crate) mod test_server;
pub mod trtllm;
pub mod vllm;
pub mod warmup;

pub(crate) use identity::without_location;

use async_trait::async_trait;
use retention::{Retention, RetentionScope};
use std::collections::{BTreeSet, HashMap};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::RwLock;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize, PartialEq, Eq, Hash)]
pub enum EngineType {
    Vllm,
    Sglang,
    Ollama,
    /// llama.cpp's `llama-server`.
    LlamaCpp,
    /// infernix's `infernix-serve`.
    Infernix,
    /// Hibana's `hibana serve`.
    Hibana,
    /// Basalt's `basalt serve`: its Python server, which runs the engine.
    Basalt,
    /// NVIDIA TensorRT-LLM's `trtllm-serve`.
    TensorRtLlm,
    /// TensorFold's `tensorfold-native serve`.
    TensorFold,
    /// DGPP's `dgpp-serve`.
    Dgpp,
    /// NemoChonk Engine's HTTP API and Prometheus exporter.
    NemoChonk,
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize, PartialEq, Eq, Hash)]
pub enum DeploymentMode {
    Docker,
    Native,
}

impl std::fmt::Display for EngineType {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            EngineType::Vllm => write!(f, "vLLM"),
            EngineType::Sglang => write!(f, "SGLang"),
            EngineType::Ollama => write!(f, "Ollama"),
            EngineType::LlamaCpp => write!(f, "llama.cpp"),
            EngineType::Infernix => write!(f, "infernix"),
            EngineType::Hibana => write!(f, "Hibana"),
            EngineType::Basalt => write!(f, "Basalt"),
            EngineType::TensorRtLlm => write!(f, "TensorRT-LLM"),
            EngineType::TensorFold => write!(f, "TensorFold"),
            EngineType::Dgpp => write!(f, "DGPP"),
            EngineType::NemoChonk => write!(f, "NemoChonk"),
        }
    }
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize, PartialEq)]
#[serde(tag = "type", content = "message")]
pub enum EngineStatus {
    Running,
    Loading,
    Stopped,
    Error(String),
}

/// A set of engine metrics an engine reports together or not at all
/// (ADR-0004). Each engine states on the metrics contract which groups it
/// reports; a tile whose group is not reported keeps its slot and says so
/// rather than showing a zero, which a `null` field cannot carry — `null`
/// already means "warming up", "not emitted yet" and "feature not
/// configured".
///
/// The groups are cut where the panels cut tiles, so that each is
/// all-or-nothing on every engine type (ADR-0004's amendment, #142). Every
/// `EngineMetrics` field but `warming_up` belongs to exactly one group — a
/// percentiles object by its quantiles, since TTFT's p99 is not in the group
/// its p50 and p95 are; the table is `EngineMetrics::reported_only`.
///
/// The variant names are the wire format, mirrored by `METRIC_GROUPS` in
/// `frontend/src/types/metrics.ts`, and the declaration order is the wire
/// order: a `BTreeSet` of groups serializes in it. Adding or splitting a
/// group is a metrics-contract change.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, serde::Serialize)]
pub enum MetricGroup {
    /// Prompt and generation token rates and their running averages
    /// (`prompt_tokens_per_sec`, `tokens_per_sec`, `avg_prompt_tokens_per_sec`,
    /// `avg_tokens_per_sec`), and the token counters behind them, as the
    /// model has retained them (`total_prompt_tokens`,
    /// `total_generation_tokens`).
    Throughput,
    /// Tokens per engine step (`avg_batch_size`).
    BatchSize,
    /// Running and queued requests (`active_requests`, `queued_requests`).
    ActiveRequests,
    /// The requests the model has retained (`total_requests`).
    RequestTotal,
    /// The preemption counter and swapped requests (`preemptions_total`,
    /// `swapped_requests`).
    Preemptions,
    /// Mean time a request waits in the queue before it is scheduled
    /// (`queue_time_ms`).
    QueueTime,
    /// KV cache utilization (`kv_cache_percent`, and its
    /// `kv_cache_is_estimated` flag).
    KvCache,
    /// Prefix cache hit rate and query volume (`prefix_cache_hit_rate`,
    /// `prefix_cache_queries_total`).
    PrefixCache,
    /// Draft/accepted token counters and the acceptance figures derived from
    /// them (the six `spec_decode_*` fields). Reported by an engine that
    /// *can* speculate; whether this one is configured to is what the
    /// counters themselves say.
    SpeculativeDecoding,
    /// Mean time to first token (`ttft_ms`), and the per-request prefill
    /// throughput derived from the TTFT sum (`per_request_prompt_tps`).
    TtftMean,
    /// TTFT p50 and p95 (`ttft_percentiles`' `p50_ms` and `p95_ms`).
    TtftPercentiles,
    /// TTFT p99 (`ttft_percentiles`' `p99_ms`), the histogram buckets
    /// (`ttft_buckets`) and the SLO goodput read off them
    /// (`ttft_goodput_pct`): what a histogram over every request gives,
    /// which an engine reporting only a p50 and a p95 lacks.
    TtftTail,
    /// Mean end-to-end request latency (`e2e_latency_ms`).
    E2eMean,
    /// End-to-end latency p50/p95/p99 (`e2e_percentiles`), the histogram
    /// buckets (`e2e_buckets`) and the SLO goodput (`e2e_goodput_pct`).
    E2ePercentiles,
    /// Mean inter-token latency (`inter_token_latency_ms`).
    ItlMean,
    /// Inter-token latency p50/p95/p99 (`itl_percentiles`), the histogram
    /// buckets (`itl_buckets`) and the SLO goodput (`itl_goodput_pct`).
    ItlPercentiles,
    /// Mean time per output token (`tpot_ms`), and the per-request decode
    /// throughput derived from it (`per_request_tps`).
    TpotMean,
    /// TPOT p50/p95/p99 (`tpot_percentiles`), the histogram buckets
    /// (`tpot_buckets`) and the SLO goodput (`tpot_goodput_pct`).
    TpotPercentiles,
    /// How many requests the engine can run at once (`request_slots`): the
    /// capacity `active_requests` fills.
    RequestSlots,
    /// Where a mixture-of-experts model holds its routed experts: how many
    /// there are (`experts_total`), how many the GPU expert cache holds
    /// (`experts_on_gpu`), the MiB that cache takes (`expert_gpu_cache_mib`)
    /// and the MiB of their copy in host RAM (`expert_host_ram_mib`).
    ExpertPlacement,
    /// How often a mixture-of-experts model looks its routed experts up now,
    /// as a map of them (`expert_activity`).
    ExpertActivity,
}

impl MetricGroup {
    /// Every metric group, in wire order — the declaration order above.
    pub const ALL: [MetricGroup; 21] = [
        MetricGroup::Throughput,
        MetricGroup::BatchSize,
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
        MetricGroup::ItlMean,
        MetricGroup::ItlPercentiles,
        MetricGroup::TpotMean,
        MetricGroup::TpotPercentiles,
        MetricGroup::RequestSlots,
        MetricGroup::ExpertPlacement,
        MetricGroup::ExpertActivity,
    ];

    /// The set of every group — what an engine reporting everything declares.
    pub fn all() -> BTreeSet<MetricGroup> {
        Self::ALL.into_iter().collect()
    }
}

/// Why model metadata could not be read from the engine's `/v1/models`
/// endpoint. Travels on the wire next to `model` so the frontend can say
/// *why* a name is missing (or provisional) instead of silently showing the
/// command-line fallback. `None` on the snapshot means metadata resolved
/// normally.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
pub enum ModelMetadataError {
    /// `/v1/models` rejected the request as unauthorized (401/403) — the
    /// dashboard lacks the engine's API key. Actionable: configure a
    /// provider API key.
    AuthRequired,
    /// `/v1/models` could not be used for any non-auth reason: unreachable,
    /// non-auth error status, unparseable body, or an empty model list.
    Unavailable,
}

/// Why a running engine's metrics endpoint answered without metrics. Travels
/// on the wire next to `metrics_off`, in the shape `ModelMetadataError` has,
/// so the frontend says what it says about a refused `/v1/models`: the
/// dashboard lacks the engine's key. `None` on the snapshot means the
/// endpoint did not refuse the dashboard — its metrics answered, are off, or
/// could not be reached for some other reason.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
pub enum MetricsError {
    /// The metrics endpoint refused the dashboard's request (401/403) —
    /// the dashboard lacks the engine's API key. Not metrics off: the engine
    /// publishes them, and the fix is a provider API key, not a launch flag.
    AuthRequired,
}

/// The outcome of a model-info fetch: what resolved (possibly from the
/// command-line fallback) and why the engine's own answer is missing, if it
/// is. Both can be populated at once — a fallback name accompanied by the
/// reason it is only a fallback.
#[derive(Clone, Debug, Default)]
pub struct ModelResolution {
    pub model: Option<ModelInfo>,
    pub metadata_error: Option<ModelMetadataError>,
}

#[derive(Clone, Debug, serde::Serialize, PartialEq)]
pub struct ModelInfo {
    pub name: String,
    /// The id the engine's own API lists, as it wrote it; `None` when it
    /// listed none, and `name` is the launch's.
    pub served_name: Option<String>,
    /// The published name of the model, without its org (`Qwen4-35B-A3B`);
    /// `None` when it is not known which published model this is.
    pub official_name: Option<String>,
    pub parameter_size: Option<String>,
    pub quantization: Option<String>,
    pub precision: Option<String>,
    pub tensor_type: Option<String>,
    pub model_type: Option<String>,
    pub pipeline_tag: Option<String>,
    /// The HF organization (or user) that made the model, or that owns the
    /// repo the engine loaded while it is not known which model that is.
    pub hf_org: Option<String>,
    /// `hf_org`'s avatar picture on Hugging Face's CDN; `None` when it has
    /// none or it could not be read.
    pub avatar_url: Option<String>,
    /// The repo or path the engine itself says it loaded (vLLM's `root`): a
    /// clue to which published model this is, not reported.
    #[serde(skip)]
    pub root: Option<String>,
}

impl ModelInfo {
    /// A model known by its name alone, every other field empty: a
    /// command-line name, or an engine's own that nothing enriched.
    pub fn named(name: impl Into<String>) -> Self {
        Self {
            name: name.into(),
            served_name: None,
            official_name: None,
            parameter_size: None,
            quantization: None,
            precision: None,
            tensor_type: None,
            model_type: None,
            pipeline_tag: None,
            hf_org: None,
            avatar_url: None,
            root: None,
        }
    }
}

/// One model an engine has loaded right now: an entry of the list an engine
/// type that serves several models at once (Ollama) carries in place of a
/// single `model`. The field names are the wire format, mirrored by
/// `LoadedModel` in `frontend/src/types/metrics.ts`.
#[derive(Clone, Debug, serde::Serialize, PartialEq)]
pub struct LoadedModel {
    /// The model's name as the engine lists it, e.g. `tinyllama:latest`.
    pub name: String,
    /// The model's published name, as on `ModelInfo`.
    pub official_name: Option<String>,
    /// The parameter count as the engine words it (`"1B"`); `None` when it
    /// gives none.
    pub parameter_size: Option<String>,
    /// The quantization level (`"Q4_0"`); `None` when the engine gives none.
    pub quantization: Option<String>,
    /// Memory the loaded model occupies, in bytes.
    pub size_bytes: u64,
    /// The part of `size_bytes` held in GPU memory.
    pub vram_bytes: u64,
    /// The context window the model was loaded with, in tokens; `None` when
    /// the engine does not say.
    pub context_length: Option<u32>,
    /// When the engine unloads the model if it stays idle, RFC 3339 exactly as
    /// the engine wrote it; `None` when it gives no time.
    pub expires_at: Option<String>,
    /// The HF organization that made the model, as on `ModelInfo`.
    pub hf_org: Option<String>,
    /// `hf_org`'s avatar URL, as on `ModelInfo`.
    pub avatar_url: Option<String>,
}

/// Tail-latency percentiles in milliseconds, derived from a Prometheus
/// histogram. Any quantile may be `None` if the histogram has not yet
/// observed enough data to interpolate.
#[derive(Clone, Debug, serde::Serialize, Default)]
pub struct LatencyPercentiles {
    pub p50_ms: Option<f64>,
    pub p95_ms: Option<f64>,
    pub p99_ms: Option<f64>,
}

/// SLO threshold for time-to-first-token (ms). Requests slower than this
/// are considered to have missed the SLO when computing goodput.
pub const TTFT_SLO_MS: f64 = 500.0;
/// SLO threshold for inter-token latency during decode (ms).
pub const ITL_SLO_MS: f64 = 50.0;
/// SLO threshold for end-to-end request latency (ms).
pub const E2E_SLO_MS: f64 = 5000.0;
/// SLO threshold for time per output token during decode (ms). A token
/// every 50ms is roughly 20 tok/s; mirrors the related `ITL_SLO_MS`.
pub const TPOT_SLO_MS: f64 = 50.0;

/// One Prometheus histogram bucket for transport to the frontend.
///
/// `le_seconds` is the upper bound (`le` label) for the bucket and
/// `cumulative_count` is the cumulative observation count Prometheus
/// emits. The frontend uses these to recompute goodput at custom
/// SLO thresholds without a backend roundtrip.
///
/// `+Inf` is replaced by `f64::MAX` before serialization — `serde_json`
/// emits non-finite floats as `null`/errors which would break the
/// frontend's `JSON.parse`. The interpolation logic treats values
/// at or beyond `f64::MAX` as the "overflow" bucket, matching the
/// Rust `fraction_le` semantics.
#[derive(Clone, Debug, serde::Serialize)]
pub struct HistogramBucket {
    pub le_seconds: f64,
    pub cumulative_count: f64,
}

/// What one cell of an [`ExpertActivity`] map stands for.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
pub enum ExpertCells {
    /// One expert each, picked at even steps through all of them. The map
    /// leaves out the others.
    Sampled,
    /// A run of neighbouring experts each, added up. The map holds them all.
    Summed,
}

/// How often a mixture-of-experts model looks up each part of its routed
/// experts: a map of cells, in the engine's own order.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct ExpertActivity {
    /// The model's routed experts, one per (layer, expert) pair.
    pub total: u64,
    pub cells: ExpertCells,
    /// Each cell's lookups a second, over about the last second.
    pub routed: Vec<f32>,
    /// Each cell's recent lookups: a count that fades within seconds. As many
    /// as `routed` has.
    pub recent: Vec<f32>,
}

/// One engine's metrics. A field is either live or retained.
///
/// A **live** field is the engine's reading of this poll: a gauge (requests
/// running, KV cache use) or a rate between this poll and the last.
///
/// A **retained** field is read off what the engine's model has accumulated
/// since `EngineSnapshot::retained_since`, across engine restarts and
/// dashboard restarts (`engines::retention`): every total, every mean,
/// percentile, goodput and histogram derived from the engine's counters, and
/// the running averages of the rates. Each field says which it is where
/// that is not plain from its name.
#[derive(Clone, Debug, serde::Serialize, Default)]
pub struct EngineMetrics {
    /// Live: generation tokens per second since the last poll.
    pub tokens_per_sec: Option<f64>,
    /// Retained: the running mean of `tokens_per_sec` over the polls with
    /// throughput.
    pub avg_tokens_per_sec: Option<f64>,
    pub per_request_tps: Option<f64>,
    pub ttft_ms: Option<f64>,
    pub active_requests: Option<u64>,
    pub queued_requests: Option<u64>,
    pub kv_cache_percent: Option<f64>,
    pub kv_cache_is_estimated: bool,
    /// Retained: the requests the engine counted for this model since
    /// `retained_since`. Not the engine's lifetime count: the requests an
    /// engine served before the dashboard first saw it, and the warmup
    /// requests of each engine start, are not in it.
    pub total_requests: Option<u64>,
    // --- New metrics ---
    /// Average end-to-end request latency in milliseconds.
    pub e2e_latency_ms: Option<f64>,
    /// Prompt (prefill) token throughput (tokens/sec), computed as rate from counter.
    pub prompt_tokens_per_sec: Option<f64>,
    /// Running average of prompt (prefill) token throughput (tokens/sec).
    /// Retained, as `avg_tokens_per_sec` is.
    pub avg_prompt_tokens_per_sec: Option<f64>,
    /// Per-request average prompt throughput: prompt_tokens / prefill_time (tokens/sec).
    pub per_request_prompt_tps: Option<f64>,
    /// Number of requests swapped to CPU memory (0 = healthy, >0 = memory pressure).
    pub swapped_requests: Option<u64>,
    /// GPU prefix cache hit rate as percentage (0-100).
    pub prefix_cache_hit_rate: Option<f64>,
    /// Average time a request spends waiting in the queue (ms).
    pub queue_time_ms: Option<f64>,
    /// Average inter-token latency during decode in milliseconds
    /// (gap between successive generated tokens).
    pub inter_token_latency_ms: Option<f64>,
    /// Retained count of scheduling preemptions.
    pub preemptions_total: Option<u64>,
    /// Prompt (prefill) tokens the model has retained.
    pub total_prompt_tokens: Option<u64>,
    /// Generation (decode) tokens the model has retained. The window every
    /// retained figure covers, and the weight of the combined inter-token
    /// latency (#151).
    pub total_generation_tokens: Option<u64>,
    /// Prefix-cache token queries the model has retained, the volume the hit
    /// rate is derived from. llama.cpp reports none.
    pub prefix_cache_queries_total: Option<u64>,
    /// Average tokens processed per engine iteration step (batch size proxy).
    pub avg_batch_size: Option<f64>,
    /// Tail latency percentiles for time-to-first-token (ms).
    pub ttft_percentiles: Option<LatencyPercentiles>,
    /// Tail latency percentiles for inter-token latency during decode (ms).
    pub itl_percentiles: Option<LatencyPercentiles>,
    /// Tail latency percentiles for end-to-end request latency (ms).
    pub e2e_percentiles: Option<LatencyPercentiles>,
    /// Goodput: percentage (0-100) of TTFT observations meeting `TTFT_SLO_MS`.
    pub ttft_goodput_pct: Option<f64>,
    /// Goodput: percentage (0-100) of ITL observations meeting `ITL_SLO_MS`.
    pub itl_goodput_pct: Option<f64>,
    /// Goodput: percentage (0-100) of E2E observations meeting `E2E_SLO_MS`.
    pub e2e_goodput_pct: Option<f64>,
    /// Raw TTFT histogram buckets (cumulative). Frontend uses these to
    /// recompute goodput at user-customized SLO thresholds.
    pub ttft_buckets: Option<Vec<HistogramBucket>>,
    /// Raw ITL histogram buckets (cumulative).
    pub itl_buckets: Option<Vec<HistogramBucket>>,
    /// Raw E2E histogram buckets (cumulative).
    pub e2e_buckets: Option<Vec<HistogramBucket>>,
    /// Average time per output token during decode in milliseconds — the
    /// gap between generating each subsequent token, excluding TTFT.
    pub tpot_ms: Option<f64>,
    /// Tail latency percentiles for time per output token (ms).
    pub tpot_percentiles: Option<LatencyPercentiles>,
    /// Goodput: percentage (0-100) of TPOT observations meeting `TPOT_SLO_MS`.
    pub tpot_goodput_pct: Option<f64>,
    /// Raw TPOT histogram buckets (cumulative).
    pub tpot_buckets: Option<Vec<HistogramBucket>>,
    // --- Speculative decoding ---
    // These are populated only when the served model has speculative decoding
    // configured (vLLM emits `vllm:spec_decode_*` only in that case). When the
    // metrics are absent all six fields are `None`, which the frontend uses to
    // hide the speculative-decoding section entirely.
    /// Retained speculatively-generated (draft) tokens.
    pub spec_decode_draft_tokens_total: Option<u64>,
    /// Retained draft tokens that passed verification.
    pub spec_decode_accepted_tokens_total: Option<u64>,
    /// Retained number of speculative-decode draft attempts.
    pub spec_decode_drafts_total: Option<u64>,
    /// Token acceptance rate (TAR) as a percentage: accepted/draft*100 of
    /// the retained counters, or the engine's own gauge where it has no
    /// counters (SGLang), which is live.
    pub spec_decode_acceptance_rate: Option<f64>,
    /// Live (windowed) TAR from per-poll deltas: Δaccepted/Δdraft*100. Fluctuates
    /// with recent traffic; `None` during warmup and on the first reading.
    pub spec_decode_acceptance_rate_live: Option<f64>,
    /// Mean accepted tokens per draft attempt: accepted/drafts (acceptance length).
    pub spec_decode_mean_acceptance_length: Option<f64>,
    // --- Capacity ---
    /// Live: how many requests the engine runs at once at most — its request
    /// slots, which `active_requests` fills.
    pub request_slots: Option<u64>,
    // --- Expert placement (mixture-of-experts models) ---
    /// Live: the model's routed experts, one per (layer, expert) pair.
    pub experts_total: Option<u64>,
    /// Live: how many of them the GPU expert cache holds, every GPU's summed.
    pub experts_on_gpu: Option<u64>,
    /// Live: MiB of GPU memory the expert cache takes.
    pub expert_gpu_cache_mib: Option<f64>,
    /// Live: MiB of host RAM the experts' copy takes. A separate allocation
    /// from the GPU cache, also where GPU and host share one memory pool
    /// (GB10): the two are never summed.
    pub expert_host_ram_mib: Option<f64>,
    // --- Expert activity (mixture-of-experts models) ---
    /// Live: how often each part of the experts is looked up. By far the
    /// largest field here, and of use only now: the feed's history keeps it for
    /// its newest snapshot alone (`feed`).
    pub expert_activity: Option<ExpertActivity>,
    /// True while the engine is still in warmup: its first requests since it
    /// started are not counted, so the first slow inference does not pollute
    /// steady-state metrics. The rates between two polls are `None`
    /// meanwhile, and the retained totals stand still. The means,
    /// percentiles and goodput show what the model retained, and are `None`
    /// only while it has retained nothing yet. See `engines::warmup` for the
    /// state machine.
    pub warming_up: bool,
}

impl EngineMetrics {
    /// These metrics with every field of a metric group outside `reported`
    /// blanked: `None`, and `kv_cache_is_estimated` `false`. A field of a
    /// group the engine does not report then never goes on the wire filled,
    /// whatever the adapter put in it — the declaration decides, and a tile
    /// reads "not reported" rather than a stray value.
    ///
    /// This is the field-to-group table of the metrics contract, mirrored by
    /// `METRIC_FIELD_GROUP` in `frontend/src/lib/engineMetrics.ts`. It is a
    /// struct literal without `..self` on purpose: a field added without a
    /// group does not compile. `warming_up` is engine state, not a metric,
    /// and passes through.
    pub fn reported_only(self, reported: &BTreeSet<MetricGroup>) -> EngineMetrics {
        use MetricGroup::*;
        let keep = |group: MetricGroup| reported.contains(&group);
        EngineMetrics {
            tokens_per_sec: self.tokens_per_sec.filter(|_| keep(Throughput)),
            avg_tokens_per_sec: self.avg_tokens_per_sec.filter(|_| keep(Throughput)),
            prompt_tokens_per_sec: self.prompt_tokens_per_sec.filter(|_| keep(Throughput)),
            avg_prompt_tokens_per_sec: self.avg_prompt_tokens_per_sec.filter(|_| keep(Throughput)),
            total_prompt_tokens: self.total_prompt_tokens.filter(|_| keep(Throughput)),
            total_generation_tokens: self.total_generation_tokens.filter(|_| keep(Throughput)),
            avg_batch_size: self.avg_batch_size.filter(|_| keep(BatchSize)),
            active_requests: self.active_requests.filter(|_| keep(ActiveRequests)),
            queued_requests: self.queued_requests.filter(|_| keep(ActiveRequests)),
            total_requests: self.total_requests.filter(|_| keep(RequestTotal)),
            preemptions_total: self.preemptions_total.filter(|_| keep(Preemptions)),
            swapped_requests: self.swapped_requests.filter(|_| keep(Preemptions)),
            queue_time_ms: self.queue_time_ms.filter(|_| keep(QueueTime)),
            kv_cache_percent: self.kv_cache_percent.filter(|_| keep(KvCache)),
            kv_cache_is_estimated: self.kv_cache_is_estimated && keep(KvCache),
            prefix_cache_hit_rate: self.prefix_cache_hit_rate.filter(|_| keep(PrefixCache)),
            prefix_cache_queries_total: self
                .prefix_cache_queries_total
                .filter(|_| keep(PrefixCache)),
            spec_decode_draft_tokens_total: self
                .spec_decode_draft_tokens_total
                .filter(|_| keep(SpeculativeDecoding)),
            spec_decode_accepted_tokens_total: self
                .spec_decode_accepted_tokens_total
                .filter(|_| keep(SpeculativeDecoding)),
            spec_decode_drafts_total: self
                .spec_decode_drafts_total
                .filter(|_| keep(SpeculativeDecoding)),
            spec_decode_acceptance_rate: self
                .spec_decode_acceptance_rate
                .filter(|_| keep(SpeculativeDecoding)),
            spec_decode_acceptance_rate_live: self
                .spec_decode_acceptance_rate_live
                .filter(|_| keep(SpeculativeDecoding)),
            spec_decode_mean_acceptance_length: self
                .spec_decode_mean_acceptance_length
                .filter(|_| keep(SpeculativeDecoding)),
            ttft_ms: self.ttft_ms.filter(|_| keep(TtftMean)),
            per_request_prompt_tps: self.per_request_prompt_tps.filter(|_| keep(TtftMean)),
            // The one percentiles object split between two groups: its p50
            // and p95 are TtftPercentiles', its p99 TtftTail's.
            ttft_percentiles: self.ttft_percentiles.and_then(|p| {
                let (head, tail) = (keep(TtftPercentiles), keep(TtftTail));
                (head || tail).then_some(LatencyPercentiles {
                    p50_ms: p.p50_ms.filter(|_| head),
                    p95_ms: p.p95_ms.filter(|_| head),
                    p99_ms: p.p99_ms.filter(|_| tail),
                })
            }),
            ttft_buckets: self.ttft_buckets.filter(|_| keep(TtftTail)),
            ttft_goodput_pct: self.ttft_goodput_pct.filter(|_| keep(TtftTail)),
            e2e_latency_ms: self.e2e_latency_ms.filter(|_| keep(E2eMean)),
            e2e_percentiles: self.e2e_percentiles.filter(|_| keep(E2ePercentiles)),
            e2e_buckets: self.e2e_buckets.filter(|_| keep(E2ePercentiles)),
            e2e_goodput_pct: self.e2e_goodput_pct.filter(|_| keep(E2ePercentiles)),
            inter_token_latency_ms: self.inter_token_latency_ms.filter(|_| keep(ItlMean)),
            itl_percentiles: self.itl_percentiles.filter(|_| keep(ItlPercentiles)),
            itl_buckets: self.itl_buckets.filter(|_| keep(ItlPercentiles)),
            itl_goodput_pct: self.itl_goodput_pct.filter(|_| keep(ItlPercentiles)),
            tpot_ms: self.tpot_ms.filter(|_| keep(TpotMean)),
            per_request_tps: self.per_request_tps.filter(|_| keep(TpotMean)),
            tpot_percentiles: self.tpot_percentiles.filter(|_| keep(TpotPercentiles)),
            tpot_buckets: self.tpot_buckets.filter(|_| keep(TpotPercentiles)),
            tpot_goodput_pct: self.tpot_goodput_pct.filter(|_| keep(TpotPercentiles)),
            request_slots: self.request_slots.filter(|_| keep(RequestSlots)),
            experts_total: self.experts_total.filter(|_| keep(ExpertPlacement)),
            experts_on_gpu: self.experts_on_gpu.filter(|_| keep(ExpertPlacement)),
            expert_gpu_cache_mib: self.expert_gpu_cache_mib.filter(|_| keep(ExpertPlacement)),
            expert_host_ram_mib: self.expert_host_ram_mib.filter(|_| keep(ExpertPlacement)),
            expert_activity: self.expert_activity.filter(|_| keep(ExpertActivity)),
            warming_up: self.warming_up,
        }
    }
}

/// A per-request inference metric record.
/// Empty for now; future engine adapter integration will populate these.
#[derive(Clone, Debug, serde::Serialize)]
pub struct RecentRequest {
    pub start_ms: u64,
    pub end_ms: u64,
    pub tokens_per_sec: f64,
    pub ttft_ms: f64,
}

#[derive(Clone, Debug, serde::Serialize)]
pub struct EngineSnapshot {
    pub engine_type: EngineType,
    pub endpoint: String,
    pub status: EngineStatus,
    pub model: Option<ModelInfo>,
    /// Why `model` is missing or only a command-line fallback. `None` when
    /// metadata resolved normally (or has not been attempted yet).
    pub model_metadata_error: Option<ModelMetadataError>,
    /// The models the engine has loaded now, sorted by name, for an engine
    /// type that serves several at once and names no single one — `model` is
    /// then always `None`, and an empty list is an engine with nothing
    /// loaded, which is still running. `None` for a single-model engine type
    /// (vLLM, SGLang), whose model is `model`. Always serialized, `null`
    /// included, as the adapter's `loaded_models` decides.
    pub loaded_models: Option<Vec<LoadedModel>>,
    /// The metric groups this engine reports, as its adapter declares them.
    /// Always serialized — an empty set is an engine that reports nothing,
    /// which is not the same as a snapshot from a backend that predates the
    /// field (the frontend reads that as "every group", which is what such a
    /// backend reported).
    pub metric_groups: BTreeSet<MetricGroup>,
    /// The engine runs and can report metrics, but was started without the
    /// launch flag that turns its metrics endpoint on; the value is that
    /// flag, named so the UI can tell the operator what to add. Distinct
    /// from an empty `metric_groups` ("this engine does not report these
    /// metrics at all"): here the metrics exist and are switched off.
    /// `None` when metrics are on or the engine type has no metrics toggle
    /// (the common case — most engines always expose `/metrics`).
    pub metrics_off: Option<String>,
    /// The engine runs, and its metrics endpoint refused the dashboard — for
    /// want of its API key, reported the way `model_metadata_error` reports
    /// a refused `/v1/models` rather than as `metrics_off`, since no launch
    /// flag fixes it. Carried only while the engine is running, exactly as
    /// `metrics_off` is. Always serialized, `null` included.
    pub metrics_error: Option<MetricsError>,
    pub metrics: Option<EngineMetrics>,
    /// When the retention of this engine's model began, in seconds since the
    /// Unix epoch: when the dashboard first saw the model on this endpoint,
    /// or when it was last reset (`DELETE /api/retention`). Every retained
    /// field of `metrics` counts from here. `None` for an
    /// engine nothing is retained for, which is one that reports no metrics.
    /// Always serialized, `null` included.
    pub retained_since: Option<u64>,
    /// When the poll round that read this snapshot began, in milliseconds
    /// since the Unix epoch. The metrics collector sends whatever round is
    /// newest on each of its own ticks, so two snapshots in a row can carry
    /// the same round; this is how a client tells a new reading from a
    /// repeat. Every engine of one round carries the same value.
    pub sampled_at_ms: u64,
    pub recent_requests: Vec<RecentRequest>,
    pub deployment_mode: DeploymentMode,
    /// Indexes of the GPU(s) this engine was observed running on, derived by
    /// matching `pids` against NVML's per-device compute-process lists.
    /// Empty = unknown (NVML unavailable, empty process lists, engine not on
    /// a GPU yet) — the UI shows nothing rather than a wrong guess. Filled in
    /// by the metrics collector at snapshot-assembly time (it owns the NVML
    /// device handles), so the copy in the shared engine state is always empty.
    pub gpu_indexes: Vec<u32>,
    /// Host-namespace PIDs belonging to the engine, used to compute
    /// `gpu_indexes`. Internal plumbing between the collector loops — not
    /// part of the wire format.
    #[serde(skip_serializing)]
    pub pids: Vec<u32>,
    /// Full Docker container id when the engine is running in a container
    /// discovered via the Docker scan layer. Internal-only: not serialized to
    /// the frontend (the dashboard has no use for it), but read by the log
    /// viewer to stream the exact container the dashboard is showing.
    #[serde(skip)]
    pub container_id: Option<String>,
}

// ---------------------------------------------------------------------------
// Trait
// ---------------------------------------------------------------------------

#[async_trait]
pub trait EngineAdapter: Send + Sync {
    fn engine_type(&self) -> EngineType;
    fn endpoint(&self) -> &str;
    /// Which metric groups this engine reports. The adapter decides, per
    /// engine rather than per type — what an engine exposes can depend on its
    /// version and on how it was launched, and only the adapter sees the
    /// scrape. A group listed here whose fields are momentarily `None` is
    /// "not yet"; a group left out is "not reported", and its tiles say so.
    /// The snapshot blanks a left-out group's fields whatever `get_metrics`
    /// put in them (`EngineMetrics::reported_only`).
    fn metric_groups(&self) -> BTreeSet<MetricGroup>;
    /// When the engine is running but its metrics endpoint is switched off by
    /// a launch flag, the name of that flag — so the UI can say "metrics are
    /// off; relaunch with `--enable-metrics`" instead of the vaguer "not
    /// reported". `None` (the default) means metrics are on, or the engine
    /// type has no metrics toggle at all. An engine type that grows this
    /// signal overrides the flag name; the collector loop and wire format
    /// need no change.
    fn metrics_launch_flag(&self) -> Option<&'static str> {
        None
    }
    /// Whether this instance is currently observed with its metrics endpoint
    /// off — see `metrics_launch_flag`. Read on every snapshot assembly; the
    /// adapter answers from its last scrape, without making a request.
    fn metrics_off(&self) -> bool {
        false
    }
    /// Why this instance's metrics endpoint last refused the dashboard, if it
    /// did: `AuthRequired` when it answered 401/403 for want of the engine's
    /// API key. `None` (the default) for an engine type whose metrics never
    /// need a key, and for one whose last answer did not refuse. Read on
    /// every snapshot assembly; the adapter answers from its last scrape,
    /// without making a request.
    fn metrics_error(&self) -> Option<MetricsError> {
        None
    }
    /// The models the engine has loaded now, as last read, for an engine type
    /// that serves several models at once and names none on its own: the
    /// list it carries in place of a single `model`. `None` (the default) is
    /// a single-model engine type. Read on every snapshot assembly; the
    /// adapter answers from its last read, without making a request.
    fn loaded_models(&self) -> Option<Vec<LoadedModel>> {
        None
    }
    /// Re-read what `loaded_models` answers from the engine. Called on every
    /// poll tick the engine passes its health check. A read that fails or
    /// times out keeps the last list: a slow answer must not empty an
    /// engine's models for a tick. Nothing to do for a single-model type.
    async fn refresh_loaded_models(&self) {}
    async fn health_check(&self) -> EngineStatus;
    async fn get_model_info(&self) -> ModelResolution;
    /// Scrape the engine. The adapter folds what the engine counts up into
    /// `retained`, and reads every cumulative figure off what the model has
    /// retained there; gauges and per-poll rates are the engine's own.
    /// `None` when it read nothing; a request that failed is noted on
    /// `retained` (`EngineHttp::scrape` does), for the poll to log.
    async fn get_metrics(&self, retained: &RetentionScope) -> Option<EngineMetrics>;
}

// ---------------------------------------------------------------------------
// Grace period state machine (D-09, D-10)
// ---------------------------------------------------------------------------

/// Safety-net refresh interval for cached model info. Model identity is static
/// for a running engine, so re-resolving `/v1/models` this rarely is enough to
/// pick up an out-of-band model swap while dropping ~99.8% of the traffic.
const MODEL_REFRESH_INTERVAL: Duration = Duration::from_secs(600);

/// Retry cooldown when nothing resolved yet (e.g. auth-gated `/v1/models` with
/// no key and no command-line hint). Prevents a 1-second hot loop while still
/// recovering a still-starting engine reasonably quickly.
const MODEL_UNRESOLVED_RETRY: Duration = Duration::from_secs(30);

/// How often at most one engine's failed polls are logged: an endpoint that
/// keeps failing is tried again on every poll.
const FAILED_POLL_LOG_INTERVAL: Duration = Duration::from_secs(60);

pub struct EngineState {
    pub adapter: Box<dyn EngineAdapter>,
    pub consecutive_failures: u32,
    pub last_seen: Instant,
    pub status: EngineStatus,
    pub stopped_at: Option<Instant>,
    pub deployment_mode: DeploymentMode,
    /// Last successfully resolved model info. Reused every poll tick instead of
    /// re-hitting `/v1/models`; invalidated on engine restart.
    pub cached_model: Option<ModelInfo>,
    /// Why the last fetch could not read metadata from the engine itself
    /// (`cached_model` is then absent or a command-line fallback). Cleared by
    /// the next fetch that resolves without error.
    pub model_metadata_error: Option<ModelMetadataError>,
    /// When `cached_model` was last populated — drives the 10-minute refresh.
    pub model_fetched_at: Option<Instant>,
    /// When a fetch was last attempted (success or unresolved) — drives the
    /// unresolved-retry cooldown.
    pub model_attempted_at: Option<Instant>,
    /// Host-namespace PIDs from the most recent detection tick. Empty for
    /// manual overrides until process/Docker detection also finds the engine.
    pub pids: Vec<u32>,
    /// The server processes this engine was detected as
    /// (`DetectedEngine::server_pids`), kept through rounds that miss it.
    server_pids: Vec<u32>,
    /// The last poll found the engine back after a failed probe, or restarted:
    /// another launch may be answering, which only detection can tell.
    may_be_replaced: bool,
    /// Docker container id captured at detection time (Linux Docker scan only).
    /// Forwarded into each `EngineSnapshot` for the log viewer to consume.
    pub container_id: Option<String>,
    /// What the launch loaded, as the last detection round read it
    /// (`DetectedEngine::model_source`).
    pub model_source: Option<String>,
    /// Where the published models and their makers' avatars are read from.
    pub hf: Arc<model_info::HfCache>,
    retention: Arc<Retention>,
    /// What the last poll read, and the model it read it for: shown once more
    /// when the next poll fails, then dropped.
    last_metrics: Option<(Option<String>, EngineMetrics)>,
    /// When a failed poll of this engine was last logged.
    failed_poll_logged_at: Option<Instant>,
}

impl EngineState {
    /// An engine whose retention lasts as long as this state does, until
    /// `retained_in` hands it the dashboard's.
    pub fn new(adapter: Box<dyn EngineAdapter>, deployment_mode: DeploymentMode) -> Self {
        Self {
            adapter,
            consecutive_failures: 0,
            last_seen: Instant::now(),
            status: EngineStatus::Running,
            stopped_at: None,
            deployment_mode,
            cached_model: None,
            model_metadata_error: None,
            model_fetched_at: None,
            model_attempted_at: None,
            pids: Vec::new(),
            server_pids: Vec::new(),
            may_be_replaced: false,
            container_id: None,
            model_source: None,
            hf: Arc::clone(&model_info::HF_CACHE),
            retention: Retention::in_memory(),
            last_metrics: None,
            failed_poll_logged_at: None,
        }
    }

    /// This engine, keeping what its model counts in `retention`.
    pub fn retained_in(mut self, retention: Arc<Retention>) -> Self {
        self.retention = retention;
        self
    }

    /// Whether `detected` is another launch than this engine: none of the
    /// server processes it was detected as is among `detected`'s. The launch's
    /// model name says less: one server's can differ between the Docker scan
    /// and the host scan. PIDs missing on either side show nothing.
    fn replaced_by(&self, detected: &detector::DetectedEngine) -> bool {
        !self.server_pids.is_empty()
            && !detected.server_pids.is_empty()
            && !self
                .server_pids
                .iter()
                .any(|pid| detected.server_pids.contains(pid))
    }

    /// Whether `/v1/models` should be hit on this poll tick. Returns `true`
    /// only when there is no cleanly resolved model and the unresolved
    /// cooldown has elapsed, or when the cached model is older than the
    /// refresh interval. A resolution that carried a metadata error is
    /// provisional even when it produced a name (the command-line fallback),
    /// so it retries on the short cooldown rather than being trusted for the
    /// full refresh interval — an operator who fixes the API key sees the
    /// warning clear within the cooldown, not after ten minutes.
    pub fn should_fetch_model(&self) -> bool {
        if self.model_metadata_error.is_some() {
            return match self.model_attempted_at {
                None => true,
                Some(attempted) => attempted.elapsed() >= MODEL_UNRESOLVED_RETRY,
            };
        }
        match (&self.cached_model, self.model_fetched_at) {
            (Some(_), Some(fetched)) => fetched.elapsed() >= MODEL_REFRESH_INTERVAL,
            (Some(_), None) => true,
            (None, _) => match self.model_attempted_at {
                None => true,
                Some(attempted) => attempted.elapsed() >= MODEL_UNRESOLVED_RETRY,
            },
        }
    }

    /// Record the outcome of a model-info fetch. Always stamps the attempt
    /// and the metadata error (so a clean fetch clears a stale warning);
    /// only updates the cache + refresh clock when something resolved. An
    /// errored fetch that produced no name keeps the last-known model
    /// visible, with the fresh error explaining why it may be stale.
    pub fn cache_model(&mut self, resolution: ModelResolution) {
        let now = Instant::now();
        self.model_attempted_at = Some(now);
        self.model_metadata_error = resolution.metadata_error;
        if resolution.model.is_some() {
            self.cached_model = resolution.model;
            self.model_fetched_at = Some(now);
        }
    }

    /// Drop the cached model so the next successful probe re-resolves it, and
    /// the metrics last read for it.
    fn invalidate_model_cache(&mut self) {
        self.last_metrics = None;
        self.cached_model = None;
        self.model_metadata_error = None;
        self.model_fetched_at = None;
        self.model_attempted_at = None;
    }

    /// Update state based on the result of a health probe.
    ///
    /// On success: reset failure counter, update last_seen, set Running.
    /// On failure: increment counter. If >= 3, transition to Stopped and
    /// record the moment we entered Stopped (only if not already stopped).
    pub fn record_probe_result(&mut self, success: bool) {
        if success {
            self.consecutive_failures = 0;
            self.last_seen = Instant::now();
            self.status = EngineStatus::Running;
            self.stopped_at = None;
        } else {
            self.consecutive_failures += 1;
            if self.consecutive_failures >= 3 {
                if self.stopped_at.is_none() {
                    self.stopped_at = Some(Instant::now());
                    // Engine left Running — treat a later recovery as a
                    // restart and re-resolve the model exactly once.
                    self.invalidate_model_cache();
                }
                self.status = EngineStatus::Stopped;
            }
        }
    }

    /// The snapshot this engine contributes to a poll tick. What it reports is
    /// whatever its adapter declares — the snapshot never decides that itself,
    /// but it holds the metrics to it: a field of a metric group the adapter
    /// does not declare goes on the wire empty (`EngineMetrics::reported_only`).
    fn snapshot(
        &self,
        status: EngineStatus,
        model: Option<ModelInfo>,
        metrics: Option<EngineMetrics>,
    ) -> EngineSnapshot {
        // The flag travels only while the engine is observed *running* with
        // metrics off: an engine that has since gone down must report as
        // offline, not as "running with metrics off" on the strength of a
        // latch from its last live scrape. Both parts come from the same
        // adapter state, so they cannot disagree.
        let metrics_off = match &status {
            EngineStatus::Running if self.adapter.metrics_off() => {
                self.adapter.metrics_launch_flag().map(str::to_string)
            }
            _ => None,
        };
        // The refusal travels on the same terms: a down engine reports
        // offline, not "refused the key" from its last live scrape.
        let metrics_error = match &status {
            EngineStatus::Running => self.adapter.metrics_error(),
            _ => None,
        };
        let metric_groups = self.adapter.metric_groups();
        // An engine that reports no group has no metrics to carry at all —
        // not an all-blank set whose `warming_up` flag could still say it is
        // warming up. Its tiles read "not reported", whatever the adapter
        // handed in.
        let metrics = metrics
            .filter(|_| !metric_groups.is_empty())
            .map(|m| m.reported_only(&metric_groups));
        EngineSnapshot {
            engine_type: self.adapter.engine_type(),
            endpoint: self.adapter.endpoint().to_string(),
            status,
            model,
            model_metadata_error: self.model_metadata_error,
            loaded_models: self.adapter.loaded_models(),
            metric_groups,
            metrics_off,
            metrics_error,
            metrics,
            retained_since: None,
            sampled_at_ms: 0,
            recent_requests: Vec::new(),
            deployment_mode: self.deployment_mode.clone(),
            gpu_indexes: Vec::new(),
            pids: self.pids.clone(),
            container_id: self.container_id.clone(),
        }
    }

    /// One poll tick of this engine: probe its health, refresh what it says
    /// about its model(s) and metrics, and assemble its snapshot.
    async fn poll(&mut self) -> EngineSnapshot {
        let health = self.adapter.health_check().await;
        let success = matches!(health, EngineStatus::Running | EngineStatus::Loading);
        let failed_probe = match &health {
            EngineStatus::Error(reason) => Some(format!("health check: {reason}")),
            _ => None,
        };
        self.may_be_replaced = success && self.consecutive_failures > 0;
        self.record_probe_result(success);

        // Use the health-check returned status for the snapshot
        // (may be more specific, e.g. Loading vs Running)
        let status = if success { health } else { self.status.clone() };

        // Model identity is static for a running engine, so only re-resolve
        // /v1/models on first success, after a restart, or on the 10-minute
        // safety net. During a transient blip keep the last-known model
        // visible. An engine still loading its model (llama.cpp answers 503
        // "Loading model" on every route) is asked once it runs, rather than
        // recorded as unavailable for the retry cooldown.
        if status == EngineStatus::Running && self.should_fetch_model() {
            let fetched = self.adapter.get_model_info().await;
            self.cache_model(fetched);
        }
        let model = self.cached_model.clone();

        let retained = self.retention.scope(
            self.adapter.engine_type(),
            self.adapter.endpoint(),
            model.as_ref().map(|m| m.name.as_str()),
        );
        let metrics = if success {
            self.adapter.get_metrics(&retained).await
        } else {
            None
        };
        if retained.engine_restarted() {
            self.may_be_replaced = true;
            self.invalidate_model_cache();
        }
        let failure = failed_probe.or_else(|| retained.take_failed_scrape());
        let metrics = self.hold_metrics(&status, retained.model(), metrics, failure);

        // What an engine serving several models has loaded changes from one
        // tick to the next, so it is re-read on every tick the engine answers;
        // through a blip the last list stands, as the last model does above.
        if success {
            self.adapter.refresh_loaded_models().await;
        }

        let mut snapshot = self.snapshot(status, model, metrics);
        snapshot.retained_since = retained.since();
        self.identify(&mut snapshot);
        snapshot
    }

    /// Say which published model each of the snapshot's models is, and whose.
    /// Read from the cache only: a lookup it starts lands on a later poll.
    fn identify(&self, snapshot: &mut EngineSnapshot) {
        let avatar = |org: &Option<String>| org.as_deref().and_then(|o| self.hf.avatar(o));
        if let Some(model) = snapshot.model.as_mut() {
            let root = model.root.take();
            let loaded: Vec<&str> = [&self.model_source, &root]
                .into_iter()
                .filter_map(|source| source.as_deref())
                .collect();
            let served = model.served_name.as_deref().unwrap_or(&model.name);
            match self.hf.model(&identity::clues(&loaded, served)) {
                Some(found) => {
                    model.official_name = Some(found.name);
                    model.hf_org = Some(found.org);
                    model.model_type = model.model_type.take().or(found.model_type);
                    model.pipeline_tag = model.pipeline_tag.take().or(found.pipeline_tag);
                }
                None => {
                    model.hf_org = loaded
                        .iter()
                        .find_map(|source| model_info::hf_org_of(source));
                }
            }
            model.avatar_url = avatar(&model.hf_org);
        }
        for model in snapshot.loaded_models.iter_mut().flatten() {
            let clues = identity::clues(&[], ollama::clue_in(&model.name));
            if let Some(found) = self.hf.model(&clues) {
                model.official_name = Some(found.name);
                model.hf_org = Some(found.org);
            }
            model.avatar_url = avatar(&model.hf_org);
        }
    }

    /// The metrics this poll reports: what it read or, when a running engine's
    /// poll failed, what the poll before it read. Only once: a second failure
    /// in a row reports none. Why it failed goes to the log.
    fn hold_metrics(
        &mut self,
        status: &EngineStatus,
        model: Option<&str>,
        read: Option<EngineMetrics>,
        failure: Option<String>,
    ) -> Option<EngineMetrics> {
        if let Some(metrics) = read {
            self.last_metrics = Some((model.map(str::to_string), metrics.clone()));
            return Some(metrics);
        }
        let held = self
            .last_metrics
            .take()
            .filter(|(of, _)| of.as_deref() == model)
            .map(|(_, metrics)| metrics);
        // An engine that is down, reports no metrics, has them off or refused
        // the key says so on its snapshot: nothing failed.
        if *status != EngineStatus::Running
            || self.adapter.metric_groups().is_empty()
            || self.adapter.metrics_off()
            || self.adapter.metrics_error().is_some()
        {
            return None;
        }
        // Without a failure or earlier metrics, it has none to read yet.
        let reason = match failure {
            Some(reason) => reason,
            None if held.is_some() => "the engine answered without metrics".to_string(),
            None => return None,
        };
        if self
            .failed_poll_logged_at
            .is_none_or(|at| at.elapsed() >= FAILED_POLL_LOG_INTERVAL)
        {
            self.failed_poll_logged_at = Some(Instant::now());
            tracing::warn!(
                engine = %self.adapter.engine_type(),
                endpoint = %self.adapter.endpoint(),
                "metrics poll failed: {reason}"
            );
        }
        held
    }

    /// Returns true when the engine has been in Stopped state for longer than
    /// 30 seconds, meaning it should be removed from the active engine list.
    pub fn should_remove(&self) -> bool {
        if let Some(stopped) = self.stopped_at {
            self.status == EngineStatus::Stopped && stopped.elapsed() > Duration::from_secs(30)
        } else {
            false
        }
    }
}

/// Clear the PID set of every engine the current detection pass did not see.
/// Their snapshots keep being emitted through the grace period, but matching
/// stale PIDs against NVML risks a wrong GPU badge once the OS recycles a PID.
fn clear_stale_pids(
    engine_map: &mut HashMap<(EngineType, String), EngineState>,
    detected_keys: &std::collections::HashSet<(EngineType, String)>,
) {
    for (key, state) in engine_map.iter_mut() {
        if !detected_keys.contains(key) {
            state.pids.clear();
        }
    }
}

/// Drop engines past the Stopped grace period, except manual overrides:
/// detection cannot find those, so nothing would ever re-add them.
fn remove_expired_engines(
    engine_map: &mut HashMap<(EngineType, String), EngineState>,
    pinned: &std::collections::HashSet<(EngineType, String)>,
) {
    engine_map.retain(|key, state| pinned.contains(key) || !state.should_remove());
}

/// Poll every engine at once, so a slow engine costs the round its own
/// timeout, not the sum of everyone's. Each snapshot carries `sampled_at_ms`,
/// when the round began.
async fn poll_engines(
    engine_map: &mut HashMap<(EngineType, String), EngineState>,
    sampled_at_ms: u64,
) -> Vec<EngineSnapshot> {
    let mut snapshots =
        futures_util::future::join_all(engine_map.values_mut().map(EngineState::poll)).await;
    for snapshot in &mut snapshots {
        snapshot.sampled_at_ms = sampled_at_ms;
    }
    snapshots
}

// ---------------------------------------------------------------------------
// Manual override (D-11, D-12)
// ---------------------------------------------------------------------------

#[derive(Clone)]
pub struct EngineOverride {
    pub engine_type: EngineType,
    pub endpoint: String,
    /// Optional bearer token for an auth-gated endpoint. Never printed.
    pub api_key: Option<String>,
}

// Manual Debug so the API key is never leaked into logs (the override list is
// logged with `{:?}` at startup).
impl std::fmt::Debug for EngineOverride {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("EngineOverride")
            .field("engine_type", &self.engine_type)
            .field("endpoint", &self.endpoint)
            .field("api_key", &self.api_key.as_ref().map(|_| "<redacted>"))
            .finish()
    }
}

// ---------------------------------------------------------------------------
// API key resolution
// ---------------------------------------------------------------------------

/// Resolves the bearer token for an engine endpoint: an explicit per-endpoint
/// key wins, otherwise the global fallback (env / `--provider-api-key`).
#[derive(Clone, Default)]
pub struct ApiKeyResolver {
    per_endpoint: HashMap<String, String>,
    global: Option<String>,
}

impl ApiKeyResolver {
    /// Build from index-paired `--engine-url` / `--engine-api-key` vectors plus
    /// a global fallback. Extra keys (no matching URL) and empty keys are
    /// ignored.
    pub fn from_pairs(
        engine_urls: &[String],
        engine_api_keys: &[String],
        global: Option<String>,
    ) -> Self {
        let per_endpoint = engine_urls
            .iter()
            .zip(engine_api_keys.iter())
            .filter(|(_, k)| !k.is_empty())
            .map(|(url, key)| (endpoint_identity(url), key.clone()))
            .collect();
        Self {
            per_endpoint,
            global: global.filter(|g| !g.is_empty()),
        }
    }

    /// The key to use for `endpoint`, if any: the one given for its URL, a
    /// loopback host by any of its names (`endpoint_identity`), else the global.
    pub fn resolve(&self, endpoint: &str) -> Option<String> {
        self.per_endpoint
            .get(&endpoint_identity(endpoint))
            .cloned()
            .or_else(|| self.global.clone())
    }
}

/// Which server an endpoint URL names: the URL as given, except that a
/// loopback host — `localhost`, `127.0.0.1` or `[::1]` — reads as
/// `localhost`. Detection names a server on this host
/// `http://localhost:<port>`, so a key or a manual override given for
/// `http://127.0.0.1:<port>` is that server's too. Scheme and port still
/// tell endpoints apart.
fn endpoint_identity(url: &str) -> String {
    let Ok(mut parsed) = reqwest::Url::parse(url) else {
        return url.to_string();
    };
    let loopback = matches!(parsed.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if loopback && parsed.set_host(Some("localhost")).is_ok() {
        parsed.to_string()
    } else {
        url.to_string()
    }
}

// ---------------------------------------------------------------------------
// Adapter factory
// ---------------------------------------------------------------------------

pub fn create_adapter(
    engine_type: EngineType,
    endpoint: String,
    client: reqwest::Client,
    model_hint: Option<String>,
    api_key: Option<String>,
) -> Box<dyn EngineAdapter> {
    match engine_type {
        EngineType::Vllm => Box::new(vllm::VllmAdapter::new(
            client, endpoint, model_hint, api_key,
        )),
        EngineType::Sglang => Box::new(sglang::SglangAdapter::new(
            client, endpoint, model_hint, api_key,
        )),
        // Ollama names no model on its command line; what it has loaded comes
        // from its own API.
        EngineType::Ollama => Box::new(ollama::OllamaAdapter::new(client, endpoint, api_key)),
        EngineType::LlamaCpp => Box::new(llamacpp::LlamaCppAdapter::new(
            client, endpoint, model_hint, api_key,
        )),
        EngineType::Infernix => Box::new(infernix::InfernixAdapter::new(
            client, endpoint, model_hint, api_key,
        )),
        EngineType::Hibana => Box::new(hibana::HibanaAdapter::new(
            client, endpoint, model_hint, api_key,
        )),
        EngineType::Basalt => Box::new(basalt::BasaltAdapter::new(
            client, endpoint, model_hint, api_key,
        )),
        EngineType::TensorRtLlm => Box::new(trtllm::TrtllmAdapter::new(
            client, endpoint, model_hint, api_key,
        )),
        EngineType::TensorFold => Box::new(tensorfold::TensorFoldAdapter::new(
            client, endpoint, model_hint, api_key,
        )),
        EngineType::Dgpp => Box::new(dgpp::DgppAdapter::new(
            client, endpoint, model_hint, api_key,
        )),
        EngineType::NemoChonk => Box::new(nemochonk::NemoChonkAdapter::new(
            client, endpoint, model_hint, api_key,
        )),
    }
}

// ---------------------------------------------------------------------------
// Engine collector loop
// ---------------------------------------------------------------------------

/// Attaches a newly discovered container to an engine that had none, reporting
/// whether it changed anything.
///
/// The engine map assigns `container_id` only for a key it is inserting for the
/// first time, and an engine can exist before its container is known: one
/// configured with `--engine-url` is seeded before any detection has run at
/// all, and a containerized one can be found by its host process before the
/// Docker scan reaches it. Without this back-fill such an engine keeps
/// `container_id: None` for its whole life, and the log viewer — which resolves
/// an endpoint to a container through exactly this field — can never stream it.
///
/// An engine that already has a container keeps it: re-pointing a live log
/// stream at a different container mid-session is not something a detection
/// tick should do quietly.
fn adopt_container(state: &mut EngineState, container_id: Option<&str>) -> bool {
    if state.container_id.is_some() {
        return false;
    }
    let Some(id) = container_id else {
        return false;
    };

    state.container_id = Some(id.to_string());
    // Learning the container also settles where the engine runs — a manual
    // override is seeded as Native because nothing knew any better yet.
    state.deployment_mode = DeploymentMode::Docker;
    true
}

/// The engine-map key a detected engine is tracked under: its own type and
/// endpoint — the engine's identity — unless the map already tracks it
/// under another name for that endpoint (`endpoint_identity`: a manual
/// override at `http://127.0.0.1:<port>` is the server detection finds at
/// `http://localhost:<port>`, and keeps the URL it was configured with), or
/// tracks its container under another of the endpoints it was probed on. A container
/// on several networks answers on each of its addresses there, and one
/// round its first may miss a probe while another answers: it is still the
/// engine the map knows, not a second one beside it. Matched on the
/// container id, the engine type and that endpoint together, so a
/// container that has really moved — its old address no longer among its
/// endpoints — is tracked anew.
fn engine_key(
    engine_map: &HashMap<(EngineType, String), EngineState>,
    detected: &detector::DetectedEngine,
) -> (EngineType, String) {
    let key = (detected.engine_type.clone(), detected.endpoint.clone());
    if engine_map.contains_key(&key) {
        return key;
    }
    let identity = endpoint_identity(&detected.endpoint);
    if let Some(known) = engine_map.keys().find(|(engine_type, endpoint)| {
        *engine_type == detected.engine_type && endpoint_identity(endpoint) == identity
    }) {
        return known.clone();
    }
    let Some(container_id) = detected.container_id.as_deref() else {
        return key;
    };
    engine_map
        .iter()
        .find(|((engine_type, endpoint), state)| {
            *engine_type == detected.engine_type
                && state.container_id.as_deref() == Some(container_id)
                && detected.fallback_endpoints.contains(endpoint)
        })
        .map(|(known, _)| known.clone())
        .unwrap_or(key)
}

/// Fold one detection round into the engine map: an engine not yet tracked
/// is added (`new_state` builds it), one relaunched since (`replaced_by`) is
/// built anew, as its adapter holds the model its launch named, unless it is
/// a manual override (`pinned`), each detected engine's PIDs are
/// refreshed — engines restart and fork workers over their lifetime — as is
/// what its launch loaded, and its container adopted where it had none
/// (`adopt_container`), an engine
/// of another type on a detected engine's endpoint is dropped, and the
/// PIDs of every engine this round did not see are cleared
/// (`clear_stale_pids`).
fn apply_detections(
    engine_map: &mut HashMap<(EngineType, String), EngineState>,
    detected: &[detector::DetectedEngine],
    pinned: &std::collections::HashSet<(EngineType, String)>,
    mut new_state: impl FnMut(&detector::DetectedEngine) -> EngineState,
) {
    let mut detected_keys = std::collections::HashSet::new();
    for d in detected {
        let mut key = engine_key(engine_map, d);
        if !pinned.contains(&key)
            && !detected_keys.contains(&key)
            && engine_map.get(&key).is_some_and(|s| s.replaced_by(d))
        {
            engine_map.remove(&key);
            key = engine_key(engine_map, d);
        }
        let state = engine_map.entry(key.clone()).or_insert_with(|| {
            let mut state = new_state(d);
            state.container_id = d.container_id.clone();
            state
        });
        state.model_source = d.model_source.clone();
        state.pids = d.pids.clone();
        if state.server_pids.is_empty() {
            state.server_pids = d.server_pids.clone();
        }

        if adopt_container(state, d.container_id.as_deref()) {
            tracing::info!(
                "Engine at {} resolved to container {:?}",
                key.1,
                d.container_id,
            );
        }
        detected_keys.insert(key);
    }

    // One endpoint serves one server. An engine of another type tracked
    // where this round found one, and not found itself, is the server that
    // was there before: it goes now, not after the grace period, which it
    // may never enter while its health check passes on its successor's
    // answers (Basalt's on infernix's `/health`). Types found side by side
    // on one endpoint all stay, and so does a manual override (`pinned`),
    // which detection could never add back.
    let found: Vec<_> = detected
        .iter()
        .map(|d| (&d.engine_type, endpoint_identity(&d.endpoint)))
        .collect();
    engine_map.retain(|key, _| {
        if detected_keys.contains(key) || pinned.contains(key) {
            return true;
        }
        let identity = endpoint_identity(&key.1);
        let Some((successor, _)) = found
            .iter()
            .find(|(engine_type, at)| **engine_type != key.0 && *at == identity)
        else {
            return true;
        };
        tracing::info!("{successor} replaced {} at {}", key.0, key.1);
        false
    });

    // Engines absent from this pass (stopped, restarting, probe blip) keep
    // emitting snapshots through the grace period, but their PIDs are stale
    // — the OS may recycle one onto an unrelated GPU process, turning the
    // badge into a confident wrong guess. Clear them: empty = unknown = no
    // badge.
    clear_stale_pids(engine_map, &detected_keys);
}

/// What the collector tracks an engine under: its type and endpoint.
type EngineKey = (EngineType, String);
type EngineMap = HashMap<EngineKey, EngineState>;

/// The engines the collector starts with, all pinned — detection cannot find
/// them, so the grace period must not drop them: the `--engine-url` manual
/// overrides (D-12), or under `--demo` (`demo_start`) the demo engines alone.
/// A demo shows only simulated data, so it ignores the overrides.
fn seed_engines(
    overrides: &[EngineOverride],
    client: &reqwest::Client,
    demo_start: Option<Instant>,
    retention: &Arc<Retention>,
) -> (EngineMap, std::collections::HashSet<EngineKey>) {
    let adapters = match demo_start {
        Some(start) => {
            if !overrides.is_empty() {
                tracing::warn!(
                    "--demo ignores the {} manual engine override(s) (--engine/--engine-url)",
                    overrides.len()
                );
            }
            demo::demo_adapters(start)
        }
        None => overrides
            .iter()
            .map(|ov| {
                tracing::info!(
                    "Manual engine override registered: {} at {}",
                    ov.engine_type,
                    ov.endpoint
                );
                create_adapter(
                    ov.engine_type.clone(),
                    ov.endpoint.clone(),
                    client.clone(),
                    None,
                    ov.api_key.clone(),
                )
            })
            .collect(),
    };

    let mut engine_map = HashMap::new();
    let mut pinned = std::collections::HashSet::new();
    for adapter in adapters {
        let key = (adapter.engine_type(), adapter.endpoint().to_string());
        pinned.insert(key.clone());
        let state = EngineState::new(adapter, DeploymentMode::Native);
        engine_map.insert(key, state.retained_in(Arc::clone(retention)));
    }
    (engine_map, pinned)
}

/// Runs the engine detection and metrics collection loop.
///
/// This function is spawned as a background tokio task. It:
/// 1. Detects engines every 5 seconds via process scan + Docker + API probe
///    — except under `--demo` (`demo_start` set), whose engines are all
///    seeded and which must show nothing real
/// 2. Polls each active engine every `poll_interval` for health + metrics,
///    the cadence the metrics collector samples the hardware at
/// 3. Resolves model info from `/v1/models` only on first success, then reuses
///    the cached value — re-resolving on engine restart or every 10 minutes
///    as a safety net (model identity is static for a running engine)
/// 4. Maintains grace period state (3 failures -> Stopped, 30s -> removed)
/// 5. Writes current snapshots into the shared `Arc<RwLock<Vec<EngineSnapshot>>>`
///
/// What each engine's model counts is kept in `retention`, which outlives
/// every engine here: one dropped after its grace period and detected again
/// picks up where its model left off.
pub async fn engine_collector_loop(
    shared_snapshots: Arc<RwLock<Vec<EngineSnapshot>>>,
    overrides: Vec<EngineOverride>,
    api_keys: ApiKeyResolver,
    demo_start: Option<Instant>,
    retention: Arc<Retention>,
    poll_interval: Duration,
) {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(2))
        .build()
        .unwrap_or_default();

    // Detection probes connect on a short leash of their own: every
    // candidate is on this host, and one that hangs to connect is a
    // container address the dashboard cannot reach.
    let probe_client = detector::probe_client();

    let mut sys = sysinfo::System::new().expect("sysinfo supports this OS");
    let (mut engine_map, pinned) = seed_engines(&overrides, &client, demo_start, &retention);
    let detect = demo_start.is_none();

    let mut detection_interval = tokio::time::interval(Duration::from_secs(5));
    let mut poll_interval = tokio::time::interval(poll_interval);
    // After a stall, resume on schedule instead of firing the missed ticks
    // back to back (rates over millisecond windows).
    detection_interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    poll_interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);

    loop {
        tokio::select! {
            _ = detection_interval.tick(), if detect => {
                // Refresh process list for scanning
                detector::refresh_process_table(&mut sys);

                // Detection shares this loop with the polls; a hung endpoint
                // or dockerd must not freeze every engine's numbers. Budget:
                // a hung dockerd's container listing (3 s client timeout) +
                // the candidates, probed side by side, each capped at 4 s =
                // 7 s, + 1 s margin. Only a dockerd slow on many calls in a
                // row overruns it: the round is skipped, the engine set kept.
                let Ok(detected) = tokio::time::timeout(
                    Duration::from_secs(8),
                    detector::detect_engines(&sys, &probe_client, &api_keys),
                )
                .await
                else {
                    tracing::warn!("Engine detection timed out after 8s; keeping the current engine set");
                    continue;
                };

                apply_detections(&mut engine_map, &detected, &pinned, |d| {
                    let adapter = create_adapter(
                        d.engine_type.clone(),
                        d.endpoint.clone(),
                        client.clone(),
                        d.served_model.clone(),
                        api_keys.resolve(&d.endpoint),
                    );
                    tracing::info!(
                        "Detected engine: {} at {} (model={:?})",
                        d.engine_type,
                        d.endpoint,
                        d.served_model,
                    );
                    EngineState::new(adapter, d.deployment_mode.clone())
                        .retained_in(Arc::clone(&retention))
                });
            }

            _ = poll_interval.tick() => {
                // Poll each active engine for health + metrics
                let sampled_at_ms = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_millis() as u64;
                let snapshots = poll_engines(&mut engine_map, sampled_at_ms).await;

                // Detect before the next poll, which would count a new
                // launch's requests under the old one's model.
                if engine_map.values().any(|state| state.may_be_replaced) {
                    detection_interval.reset_immediately();
                }

                // Remove engines that have exceeded the 30-second grace period
                remove_expired_engines(&mut engine_map, &pinned);

                // Write updated snapshots to shared state
                let mut lock = shared_snapshots.write().await;
                *lock = snapshots;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    /// Minimal adapter so `EngineState` can be constructed in tests. Only the
    /// identity and the declared metric groups are read; the probes are never
    /// exercised — the cache logic under test is pure.
    struct StubAdapter {
        groups: BTreeSet<MetricGroup>,
        /// Whether the adapter reports its metrics endpoint as switched off,
        /// and the flag that would switch it on (`None` = a type without a
        /// toggle, the trait default's shape).
        metrics_off: bool,
        flag: Option<&'static str>,
        /// Why the adapter's metrics endpoint refused the dashboard, as its
        /// last scrape found (`None` = it did not, the trait default's shape).
        metrics_error: Option<MetricsError>,
    }

    #[async_trait]
    impl EngineAdapter for StubAdapter {
        fn engine_type(&self) -> EngineType {
            EngineType::Vllm
        }
        fn endpoint(&self) -> &str {
            "http://stub:8000"
        }
        fn metric_groups(&self) -> BTreeSet<MetricGroup> {
            self.groups.clone()
        }
        async fn health_check(&self) -> EngineStatus {
            EngineStatus::Running
        }
        async fn get_model_info(&self) -> ModelResolution {
            ModelResolution::default()
        }
        async fn get_metrics(&self, _retained: &RetentionScope) -> Option<EngineMetrics> {
            None
        }
        fn metrics_launch_flag(&self) -> Option<&'static str> {
            self.flag
        }
        fn metrics_off(&self) -> bool {
            self.metrics_off
        }
        fn metrics_error(&self) -> Option<MetricsError> {
            self.metrics_error
        }
    }

    fn state() -> EngineState {
        state_reporting(MetricGroup::all())
    }

    /// An engine whose adapter declares exactly `groups`.
    fn state_reporting(groups: BTreeSet<MetricGroup>) -> EngineState {
        EngineState::new(
            Box::new(StubAdapter {
                groups,
                metrics_off: false,
                flag: None,
                metrics_error: None,
            }),
            DeploymentMode::Native,
        )
    }

    /// An adapter reporting metrics off behind a named flag, like SGLang
    /// without `--enable-metrics`.
    fn state_metrics_off() -> EngineState {
        EngineState::new(
            Box::new(StubAdapter {
                groups: MetricGroup::all(),
                metrics_off: true,
                flag: Some("--enable-metrics"),
                metrics_error: None,
            }),
            DeploymentMode::Native,
        )
    }

    /// An adapter whose metrics endpoint refused the dashboard for want of
    /// its API key, like llama-server started with `--api-key` and no key
    /// configured here.
    fn state_metrics_refused() -> EngineState {
        EngineState::new(
            Box::new(StubAdapter {
                groups: MetricGroup::all(),
                metrics_off: false,
                flag: None,
                metrics_error: Some(MetricsError::AuthRequired),
            }),
            DeploymentMode::Native,
        )
    }

    fn model(name: &str) -> ModelInfo {
        ModelInfo::named(name)
    }

    /// A fetch that resolved cleanly from the engine's own endpoint.
    fn resolved(name: &str) -> ModelResolution {
        ModelResolution {
            model: Some(model(name)),
            metadata_error: None,
        }
    }

    /// A fetch that fell back to the command-line hint (or nothing) because
    /// `/v1/models` could not be read.
    fn errored(name: Option<&str>, error: ModelMetadataError) -> ModelResolution {
        ModelResolution {
            model: name.map(model),
            metadata_error: Some(error),
        }
    }

    /// Back-date an instant by `d`; relies on CI monotonic-clock uptime.
    fn ago(d: Duration) -> Instant {
        Instant::now()
            .checked_sub(d)
            .expect("monotonic clock has enough uptime for test")
    }

    #[test]
    fn fresh_state_fetches_model() {
        assert!(state().should_fetch_model());
    }

    #[test]
    fn cached_model_is_not_refetched_within_interval() {
        let mut s = state();
        s.cache_model(resolved("a/b"));
        assert!(!s.should_fetch_model());
    }

    #[test]
    fn cached_model_refetched_after_refresh_interval() {
        let mut s = state();
        s.cache_model(resolved("a/b"));
        s.model_fetched_at = Some(ago(MODEL_REFRESH_INTERVAL + Duration::from_secs(1)));
        assert!(s.should_fetch_model());
    }

    #[test]
    fn unresolved_model_respects_retry_cooldown() {
        let mut s = state();
        s.cache_model(ModelResolution::default());
        assert!(!s.should_fetch_model(), "within cooldown");
        s.model_attempted_at = Some(ago(MODEL_UNRESOLVED_RETRY + Duration::from_secs(1)));
        assert!(s.should_fetch_model(), "cooldown elapsed");
    }

    /// A fallback name that arrived with a metadata error is provisional: it
    /// must retry on the short unresolved cooldown, not sit on the 10-minute
    /// refresh interval — otherwise a fixed API key would leave the auth
    /// warning standing for up to ten minutes.
    #[test]
    fn errored_resolution_retries_on_unresolved_cooldown() {
        let mut s = state();
        s.cache_model(errored(Some("a/b"), ModelMetadataError::AuthRequired));
        assert_eq!(
            s.model_metadata_error,
            Some(ModelMetadataError::AuthRequired)
        );
        assert!(!s.should_fetch_model(), "within cooldown");
        s.model_attempted_at = Some(ago(MODEL_UNRESOLVED_RETRY + Duration::from_secs(1)));
        assert!(
            s.should_fetch_model(),
            "cooldown elapsed despite cached name"
        );
    }

    /// The warning clears as soon as a fetch resolves cleanly — a cached
    /// success must not keep showing a stale auth warning.
    #[test]
    fn clean_fetch_clears_metadata_error() {
        let mut s = state();
        s.cache_model(errored(Some("a/b"), ModelMetadataError::AuthRequired));
        s.cache_model(resolved("a/b"));
        assert_eq!(s.model_metadata_error, None);
        assert!(!s.should_fetch_model(), "clean result trusted again");
    }

    /// An errored fetch that produced no name (no command-line hint) keeps
    /// the last-known model visible; the fresh error explains why it may be
    /// stale.
    #[test]
    fn errored_fetch_without_name_keeps_last_known_model() {
        let mut s = state();
        s.cache_model(resolved("a/b"));
        s.cache_model(errored(None, ModelMetadataError::Unavailable));
        assert_eq!(
            s.cached_model.as_ref().map(|m| m.name.as_str()),
            Some("a/b")
        );
        assert_eq!(
            s.model_metadata_error,
            Some(ModelMetadataError::Unavailable)
        );
    }

    /// A restart invalidation drops the error along with the cached model —
    /// the re-resolved engine starts from a clean slate.
    #[test]
    fn restart_clears_metadata_error() {
        let mut s = state();
        s.cache_model(errored(Some("a/b"), ModelMetadataError::AuthRequired));
        s.record_probe_result(false);
        s.record_probe_result(false);
        s.record_probe_result(false);
        assert_eq!(s.model_metadata_error, None);
    }

    #[test]
    fn restart_invalidates_cached_model() {
        let mut s = state();
        s.cache_model(resolved("a/b"));
        assert!(!s.should_fetch_model());

        // 3 consecutive failures => Stopped => cache cleared once.
        s.record_probe_result(false);
        s.record_probe_result(false);
        s.record_probe_result(false);

        assert_eq!(s.status, EngineStatus::Stopped);
        assert!(s.cached_model.is_none());
        assert!(s.should_fetch_model());
    }

    #[test]
    fn successful_probe_keeps_model_cache() {
        let mut s = state();
        s.cache_model(resolved("a/b"));
        s.record_probe_result(true);
        assert!(s.cached_model.is_some());
        assert!(!s.should_fetch_model());
    }

    /// An adapter whose health the test sets tick by tick, counting how often
    /// `poll` asks it for its model. Asked while it loads, it answers as a
    /// loading engine does — no model, unavailable — and with its model once
    /// it runs.
    struct ScriptedAdapter {
        health: Arc<std::sync::Mutex<EngineStatus>>,
        model_asks: Arc<std::sync::atomic::AtomicUsize>,
    }

    #[async_trait]
    impl EngineAdapter for ScriptedAdapter {
        fn engine_type(&self) -> EngineType {
            EngineType::Vllm
        }
        fn endpoint(&self) -> &str {
            "http://scripted:8000"
        }
        fn metric_groups(&self) -> BTreeSet<MetricGroup> {
            MetricGroup::all()
        }
        async fn health_check(&self) -> EngineStatus {
            self.health.lock().unwrap().clone()
        }
        async fn get_model_info(&self) -> ModelResolution {
            self.model_asks
                .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            match *self.health.lock().unwrap() {
                EngineStatus::Running => resolved("a/b"),
                _ => errored(None, ModelMetadataError::Unavailable),
            }
        }
        async fn get_metrics(&self, _retained: &RetentionScope) -> Option<EngineMetrics> {
            None
        }
    }

    /// (served model, requests its process has counted), set tick by tick.
    type Serving = Arc<std::sync::Mutex<(&'static str, u64)>>;

    struct CountingAdapter {
        serving: Serving,
    }

    impl CountingAdapter {
        const REQUESTS: &'static str = "requests_total";
        const ENDPOINT: &'static str = "http://counting:8000";

        /// An engine on `retention`, and the handle that sets what it serves.
        fn engine(retention: &Arc<Retention>) -> (EngineState, Serving) {
            let serving = Serving::default();
            let adapter = CountingAdapter {
                serving: serving.clone(),
            };
            let state = EngineState::new(Box::new(adapter), DeploymentMode::Native);
            (state.retained_in(retention.clone()), serving)
        }
    }

    #[async_trait]
    impl EngineAdapter for CountingAdapter {
        fn engine_type(&self) -> EngineType {
            EngineType::Vllm
        }
        fn endpoint(&self) -> &str {
            Self::ENDPOINT
        }
        fn metric_groups(&self) -> BTreeSet<MetricGroup> {
            BTreeSet::from([MetricGroup::RequestTotal])
        }
        async fn health_check(&self) -> EngineStatus {
            EngineStatus::Running
        }
        async fn get_model_info(&self) -> ModelResolution {
            resolved(self.serving.lock().unwrap().0)
        }
        async fn get_metrics(&self, retained: &RetentionScope) -> Option<EngineMetrics> {
            let requests = self.serving.lock().unwrap().1;
            let scrape = prometheus::ParsedMetrics {
                counters: [(Self::REQUESTS.to_string(), requests as f64)].into(),
                ..Default::default()
            };
            let warmup = warmup::WarmupTracker::new(0, Self::REQUESTS);
            let retained = retained.observe(&scrape, &warmup).adjusted;
            Some(EngineMetrics {
                total_requests: Some(retained.counters[Self::REQUESTS] as u64),
                ..EngineMetrics::default()
            })
        }
    }

    /// One poll of `state` with its engine serving `model`, its process at
    /// `requests` requests: the model the snapshot names and the requests it
    /// reports.
    async fn poll_serving(
        state: &mut EngineState,
        serving: &Serving,
        model: &'static str,
        requests: u64,
    ) -> (String, u64) {
        *serving.lock().unwrap() = (model, requests);
        let snapshot = state.poll().await;
        (
            snapshot.model.expect("a model").name,
            snapshot.metrics.expect("metrics").total_requests.unwrap(),
        )
    }

    #[tokio::test]
    async fn a_model_swapped_in_keeps_its_own_count_and_the_first_gets_its_back() {
        let (mut state, serving) = CountingAdapter::engine(&Retention::in_memory());
        let a = |requests| ("model-a".to_string(), requests);
        let b = |requests| ("model-b".to_string(), requests);

        assert_eq!(
            poll_serving(&mut state, &serving, "model-a", 40).await,
            a(0)
        );
        assert_eq!(
            poll_serving(&mut state, &serving, "model-a", 45).await,
            a(5)
        );

        // Model b is up at zero; this poll still names model a.
        assert_eq!(poll_serving(&mut state, &serving, "model-b", 0).await, a(5));
        assert_eq!(poll_serving(&mut state, &serving, "model-b", 2).await, b(0));
        assert_eq!(poll_serving(&mut state, &serving, "model-b", 5).await, b(3));

        // Model a returns.
        assert_eq!(poll_serving(&mut state, &serving, "model-a", 0).await, b(3));
        assert_eq!(poll_serving(&mut state, &serving, "model-a", 1).await, a(5));
        assert_eq!(poll_serving(&mut state, &serving, "model-a", 4).await, a(8));
    }

    /// What a test's `tracing` output is written to.
    #[derive(Clone, Default)]
    struct LogBuffer(Arc<std::sync::Mutex<Vec<u8>>>);

    impl LogBuffer {
        fn lines(&self) -> Vec<String> {
            let log = String::from_utf8(self.0.lock().unwrap().clone()).unwrap();
            log.lines()
                .filter(|line| line.contains("metrics poll failed"))
                .map(str::to_string)
                .collect()
        }
    }

    impl std::io::Write for LogBuffer {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(buf);
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    /// Collect this thread's log for as long as the guard lives.
    fn capture_log() -> (LogBuffer, tracing::subscriber::DefaultGuard) {
        let log = LogBuffer::default();
        let writer = log.clone();
        let subscriber = tracing_subscriber::fmt()
            .with_ansi(false)
            .with_writer(move || writer.clone())
            .finish();
        (log, tracing::subscriber::set_default(subscriber))
    }

    /// Poll a vLLM once per entry of `script`, which names the path that
    /// fails on that poll and its status (`""` for none). Its running
    /// requests count its good scrapes; returned is what each poll reported.
    async fn poll_failing(script: &[(&'static str, u16)]) -> Vec<Option<u64>> {
        let failing = Arc::new(std::sync::Mutex::new(("", 0)));
        let current = failing.clone();
        let scrapes = std::sync::atomic::AtomicU64::new(0);
        let server = test_server::TestServer::start(move |request| {
            let (path, status) = *current.lock().unwrap();
            match request.path.as_str() {
                asked if asked == path => (status, "broken".to_string()),
                "/v1/models" => (200, r#"{"data":[{"id":"m"}]}"#.to_string()),
                "/metrics" => {
                    let n = 1 + scrapes.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    let body = format!(
                        "# TYPE vllm:num_requests_running gauge\n\
                         vllm:num_requests_running {n}\n"
                    );
                    (200, body)
                }
                _ => (200, String::new()),
            }
        })
        .await;
        let adapter = create_adapter(
            EngineType::Vllm,
            server.url.clone(),
            reqwest::Client::new(),
            None,
            None,
        );
        let mut state = EngineState::new(adapter, DeploymentMode::Native);
        let mut seen = Vec::new();
        for step in script {
            *failing.lock().unwrap() = *step;
            let snapshot = state.poll().await;
            assert_eq!(snapshot.status, EngineStatus::Running);
            seen.push(snapshot.metrics.and_then(|m| m.active_requests));
        }
        seen
    }

    const FINE: (&str, u16) = ("", 0);

    #[tokio::test]
    async fn one_failed_scrape_keeps_the_last_metrics_and_a_second_empties_them() {
        let (log, _guard) = capture_log();
        let down = ("/metrics", 503);
        assert_eq!(
            poll_failing(&[FINE, down, FINE, down, down, FINE]).await,
            [Some(1), Some(1), Some(2), Some(2), None, Some(3)]
        );
        let lines = log.lines();
        assert_eq!(lines.len(), 1, "once a minute at most: {lines:?}");
        assert!(lines[0].contains("/metrics answered HTTP 503"), "{lines:?}");
    }

    #[tokio::test]
    async fn one_failed_health_check_keeps_the_last_metrics_too() {
        let (log, _guard) = capture_log();
        let down = ("/health", 500);
        assert_eq!(
            poll_failing(&[FINE, down, down]).await,
            [Some(1), Some(1), None]
        );
        let lines = log.lines();
        assert_eq!(lines.len(), 1, "{lines:?}");
        assert!(lines[0].contains("health check: HTTP 500"), "{lines:?}");
    }

    /// `hold_metrics` for a running engine serving model `m`.
    fn hold(
        state: &mut EngineState,
        read: Option<EngineMetrics>,
        failure: Option<&str>,
    ) -> Option<EngineMetrics> {
        let failure = failure.map(str::to_string);
        state.hold_metrics(&EngineStatus::Running, Some("m"), read, failure)
    }

    #[test]
    fn a_lasting_failure_is_logged_again_after_the_interval() {
        let (log, _guard) = capture_log();
        let mut state = state();
        for _ in 0..5 {
            hold(&mut state, None, Some("timed out"));
        }
        assert_eq!(log.lines().len(), 1);
        state.failed_poll_logged_at = Some(ago(FAILED_POLL_LOG_INTERVAL));
        hold(&mut state, None, Some("timed out"));
        assert_eq!(log.lines().len(), 2);
    }

    #[test]
    fn metrics_are_not_held_for_another_model_or_past_a_restart() {
        let mut state = state();
        hold(&mut state, Some(EngineMetrics::default()), None);
        let other = state.hold_metrics(&EngineStatus::Running, Some("n"), None, None);
        assert!(other.is_none());

        hold(&mut state, Some(EngineMetrics::default()), None);
        state.invalidate_model_cache();
        assert!(hold(&mut state, None, None).is_none());
    }

    #[test]
    fn metrics_off_refused_or_not_reported_is_no_failed_poll() {
        let (log, _guard) = capture_log();
        for mut state in [
            state_metrics_off(),
            state_metrics_refused(),
            state_reporting(BTreeSet::new()),
        ] {
            hold(&mut state, Some(EngineMetrics::default()), None);
            assert!(hold(&mut state, None, Some("HTTP 404")).is_none());
        }
        // Nor is an engine that has no metrics to read yet.
        assert!(hold(&mut state(), None, None).is_none());
        assert_eq!(log.lines(), Vec::<String>::new());
    }

    #[tokio::test]
    async fn every_scraping_adapter_says_why_its_scrape_failed() {
        let server = test_server::TestServer::start(|_| (503, String::new())).await;
        for engine_type in [
            EngineType::Vllm,
            EngineType::Sglang,
            EngineType::LlamaCpp,
            EngineType::Infernix,
            EngineType::Hibana,
            EngineType::Basalt,
            EngineType::TensorRtLlm,
            EngineType::TensorFold,
            EngineType::Dgpp,
            EngineType::NemoChonk,
        ] {
            let client = reqwest::Client::new();
            let adapter =
                create_adapter(engine_type.clone(), server.url.clone(), client, None, None);
            let retained = RetentionScope::detached();
            assert!(adapter.get_metrics(&retained).await.is_none());
            let reason = retained.take_failed_scrape().unwrap_or_default();
            assert!(reason.contains("HTTP 503"), "{engine_type}: {reason:?}");
        }
    }

    /// A vLLM whose served model and counters a test sets between polls:
    /// `(model, requests, generated tokens)`. Every request took 100 ms to
    /// its first token.
    async fn scripted_vllm(
        serving: Arc<std::sync::Mutex<(&'static str, u64, u64)>>,
    ) -> test_server::TestServer {
        test_server::TestServer::start(move |request| {
            let (model, requests, tokens) = *serving.lock().unwrap();
            match request.path.as_str() {
                "/v1/models" => (200, format!(r#"{{"data":[{{"id":"{model}"}}]}}"#)),
                "/metrics" => (
                    200,
                    format!(
                        "# TYPE vllm:time_to_first_token_seconds histogram\n\
                         vllm:time_to_first_token_seconds_bucket{{le=\"+Inf\"}} {requests}\n\
                         vllm:time_to_first_token_seconds_sum {sum}\n\
                         vllm:time_to_first_token_seconds_count {requests}\n\
                         # TYPE vllm:generation_tokens counter\n\
                         vllm:generation_tokens_total {tokens}\n",
                        sum = requests as f64 * 0.1,
                    ),
                ),
                _ => (200, String::new()),
            }
        })
        .await
    }

    #[tokio::test]
    async fn a_swapped_model_counts_apart_and_the_first_returns_to_its_numbers() {
        let serving = Arc::new(std::sync::Mutex::new(("a", 5, 500)));
        let server = scripted_vllm(serving.clone()).await;
        let adapter = create_adapter(
            EngineType::Vllm,
            server.url.clone(),
            reqwest::Client::new(),
            None,
            None,
        );
        let mut state =
            EngineState::new(adapter, DeploymentMode::Native).retained_in(Retention::in_memory());
        /// One poll with the engine serving `now`: the model the snapshot
        /// names, its retained requests and generated tokens, when its
        /// retention began, and the snapshot's metrics.
        async fn poll_at(
            state: &mut EngineState,
            serving: &std::sync::Mutex<(&'static str, u64, u64)>,
            now: (&'static str, u64, u64),
        ) -> (
            Option<String>,
            (Option<u64>, Option<u64>),
            Option<u64>,
            EngineMetrics,
        ) {
            *serving.lock().unwrap() = now;
            let s = state.poll().await;
            let m = s.metrics.expect("metrics");
            (
                s.model.map(|model| model.name),
                (m.total_requests, m.total_generation_tokens),
                s.retained_since,
                m,
            )
        }

        let (name, _, a_since, _) = poll_at(&mut state, &serving, ("a", 5, 500)).await;
        assert_eq!(name.as_deref(), Some("a"));
        let a_since = a_since.expect("retention began");
        poll_at(&mut state, &serving, ("a", 6, 600)).await; // the warmup request
        let (_, a, _, _) = poll_at(&mut state, &serving, ("a", 16, 1_600)).await;
        assert_eq!(a, (Some(10), Some(1_000)));

        // The engine restarts serving b; this scrape still runs under a's cached name.
        let (_, stale, _, _) = poll_at(&mut state, &serving, ("b", 0, 0)).await;
        assert_eq!(stale, (Some(10), Some(1_000)));
        // b is named now.
        let (name, b, b_since, _) = poll_at(&mut state, &serving, ("b", 1, 100)).await;
        assert_eq!(name.as_deref(), Some("b"));
        assert_eq!(b, (Some(0), Some(0)), "b starts from zero");
        assert!(b_since.is_some_and(|since| since >= a_since));
        poll_at(&mut state, &serving, ("b", 2, 200)).await; // b's warmup request
        let (_, b, _, _) = poll_at(&mut state, &serving, ("b", 4, 400)).await;
        assert_eq!(b, (Some(2), Some(200)));

        // Back to a, on a new process. Its first scrape runs under b's name.
        let (_, stale, _, _) = poll_at(&mut state, &serving, ("a", 0, 0)).await;
        assert_eq!(stale, (Some(2), Some(200)));
        // a is named again.
        let (name, back, since, m) = poll_at(&mut state, &serving, ("a", 1, 50)).await;
        assert_eq!(name.as_deref(), Some("a"));
        assert!(m.warming_up);
        assert_eq!(back, (Some(10), Some(1_000)));
        assert!(m.ttft_ms.is_some_and(|ms| (ms - 100.0).abs() < 1e-9));
        assert_eq!(since, Some(a_since), "a's retention did not restart");
        poll_at(&mut state, &serving, ("a", 2, 100)).await; // a's warmup request
        let (_, back, since, _) = poll_at(&mut state, &serving, ("a", 5, 400)).await;
        assert_eq!(back, (Some(13), Some(1_300)));
        assert_eq!(since, Some(a_since));
    }

    #[tokio::test]
    async fn an_engine_detected_again_carries_its_models_retention_on() {
        let retention = Retention::in_memory();
        let (mut state, serving) = CountingAdapter::engine(&retention);
        poll_serving(&mut state, &serving, "model-a", 40).await;
        poll_serving(&mut state, &serving, "model-a", 45).await;
        drop(state);

        let (mut again, serving) = CountingAdapter::engine(&retention);
        assert_eq!(
            poll_serving(&mut again, &serving, "model-a", 47).await,
            ("model-a".to_string(), 7)
        );
    }

    /// Every engine of a round carries when the round began, so a client can
    /// tell the next round's readings from a round sent twice.
    #[tokio::test]
    async fn each_round_stamps_its_engines_with_when_it_began() {
        let mut engines = HashMap::from([
            ((EngineType::Vllm, "http://a:8000".to_string()), state()),
            ((EngineType::Vllm, "http://b:8000".to_string()), state()),
        ]);
        for round in [1_000, 1_500] {
            let snapshots = poll_engines(&mut engines, round).await;
            assert_eq!(snapshots.len(), 2);
            for snapshot in &snapshots {
                assert_eq!(serde_json_value(snapshot)["sampled_at_ms"], round);
            }
        }
    }

    #[tokio::test]
    async fn a_snapshot_says_when_its_models_retention_began() {
        let now = || {
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_secs()
        };
        // An engine that reports no metrics retains nothing.
        assert_eq!(state().poll().await.retained_since, None);

        let retention = Retention::in_memory();
        let (mut state, serving) = CountingAdapter::engine(&retention);
        let started = now();
        *serving.lock().unwrap() = ("model-a", 40);
        let began = state.poll().await.retained_since.expect("retained");
        assert!((started..=now()).contains(&began), "{began}");
        assert_eq!(
            serde_json_value(&state.poll().await)["retained_since"],
            serde_json::json!(began)
        );
        poll_serving(&mut state, &serving, "model-a", 45).await;

        retention
            .reset(EngineType::Vllm, CountingAdapter::ENDPOINT, Some("model-a"))
            .await
            .expect("reset");
        *serving.lock().unwrap() = ("model-a", 46);
        let snapshot = state.poll().await;
        assert!(snapshot.retained_since.expect("retained") >= began);
        assert_eq!(snapshot.metrics.expect("metrics").total_requests, Some(1));
    }

    /// The model fetch waits for Running, whichever adapter is behind it: an
    /// engine reporting Loading is healthy, but not asked for its model — the
    /// answer would be "unavailable", held for the retry cooldown — and the
    /// first tick it reports Running, it is.
    #[tokio::test]
    async fn an_engine_still_loading_is_asked_for_its_model_once_it_runs() {
        let health = Arc::new(std::sync::Mutex::new(EngineStatus::Loading));
        let model_asks = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let asks = || model_asks.load(std::sync::atomic::Ordering::SeqCst);
        let mut s = EngineState::new(
            Box::new(ScriptedAdapter {
                health: health.clone(),
                model_asks: model_asks.clone(),
            }),
            DeploymentMode::Native,
        );

        for _ in 0..2 {
            let snapshot = s.poll().await;
            assert_eq!(snapshot.status, EngineStatus::Loading);
            assert!(snapshot.model.is_none());
            assert_eq!(snapshot.model_metadata_error, None);
        }
        assert_eq!(asks(), 0, "not asked while it loads");

        *health.lock().unwrap() = EngineStatus::Running;
        let snapshot = s.poll().await;
        assert_eq!(snapshot.status, EngineStatus::Running);
        assert_eq!(snapshot.model.map(|m| m.name).as_deref(), Some("a/b"));
        assert_eq!(snapshot.model_metadata_error, None);
        assert_eq!(asks(), 1, "asked the first tick it runs");
    }

    /// Engines are polled side by side. An engine that accepts the connection
    /// but never answers costs its first round two 2 s request timeouts (the
    /// health check, then the model fetch while it is still in its grace
    /// period), so two of them polled one after another took 8 s; polled
    /// together they cost one engine's 4 s.
    #[tokio::test]
    async fn a_hung_engine_does_not_delay_the_others_poll() {
        use test_server::TestServer;
        let mut engine_map = HashMap::new();
        for delay in [
            Duration::from_secs(60),
            Duration::from_secs(60),
            Duration::ZERO,
        ] {
            let server = TestServer::start_delayed(move |_| (200, String::new(), delay)).await;
            let adapter = create_adapter(
                EngineType::Vllm,
                server.url.clone(),
                reqwest::Client::new(),
                None,
                None,
            );
            engine_map.insert(
                (EngineType::Vllm, server.url),
                EngineState::new(adapter, DeploymentMode::Native),
            );
        }

        let started = Instant::now();
        let snapshots = poll_engines(&mut engine_map, 0).await;
        let took = started.elapsed();

        assert_eq!(snapshots.len(), 3);
        assert!(
            took >= Duration::from_secs(2),
            "the hung engines did time out: {took:?}"
        );
        assert!(
            took < Duration::from_secs(6),
            "one hung engine's timeouts, not the sum of both: {took:?}"
        );
    }

    /// Hugging Face and the engines in one server. `Qwen/Qwen3-8B` is found
    /// by its name, and through a quantized copy of it.
    fn hugging_face_and_engines(request: &test_server::Request) -> (u16, String) {
        let path = request.path.split('&').next().unwrap_or_default();
        let body = match path {
            "/api/organizations/Qwen/avatar" => r#"{"avatarUrl":"https://cdn/q.png"}"#,
            "/api/version" => r#"{"version":"0.12.0"}"#,
            "/api/ps" => {
                r#"{"models":[{"name":"hf.co/unsloth/Qwen3-8B-GGUF:Q4_K_M"},
                    {"name":"qwen3:8b"},{"name":"bob/qwen3:8b"}]}"#
            }
            "/v1/models" | "/models" => r#"{"data":[{"id":"alias"}]}"#,
            path if path.starts_with("/api/models/unsloth/Qwen3-8B-GGUF?") => {
                r#"{"id":"unsloth/Qwen3-8B-GGUF",
                    "baseModels":{"relation":"quantized","models":[{"id":"Qwen/Qwen3-8B"}]}}"#
            }
            path if path.starts_with("/api/models/Qwen/Qwen3-8B?") => {
                r#"{"id":"Qwen/Qwen3-8B","pipeline_tag":"text-generation",
                    "config":{"model_type":"qwen3"}}"#
            }
            "/api/models?search=Qwen-3-8B" | "/api/models?search=qwen-3-8b" => {
                r#"[{"id":"Qwen/Qwen3-8B","downloads":4000}]"#
            }
            path if path.starts_with("/api/models?") => "[]",
            path if path.starts_with("/api/") => return (404, String::new()),
            _ => "",
        };
        (200, body.into())
    }

    /// Poll `state` until every lookup it started has landed.
    async fn settled(state: &mut EngineState) -> EngineSnapshot {
        for _ in 0..20 {
            state.poll().await;
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        state.poll().await
    }

    /// Every file-sourced engine type gets the published model and its maker's
    /// avatar from one place, although it serves the model as `alias`. NemoChonk
    /// is covered by its `/v1/models` resolver instead.
    #[tokio::test]
    async fn every_file_sourced_engine_types_model_is_identified_by_its_file() {
        let server = test_server::TestServer::start(hugging_face_and_engines).await;
        let hf = Arc::new(model_info::HfCache::new(Some(&server.url)));
        for engine_type in [
            EngineType::Vllm,
            EngineType::Sglang,
            EngineType::LlamaCpp,
            EngineType::Infernix,
            EngineType::Hibana,
            EngineType::Basalt,
            EngineType::TensorRtLlm,
            EngineType::TensorFold,
            EngineType::Dgpp,
        ] {
            let mut map: EngineMap = HashMap::new();
            let found = detector::DetectedEngine {
                engine_type: engine_type.clone(),
                model_source: Some("secret/Qwen3-8B-Q4_K_M.gguf".into()),
                ..detected(&server.url, &[], None)
            };
            apply_detections(&mut map, &[found], &HashSet::new(), |d| {
                let adapter = create_adapter(
                    d.engine_type.clone(),
                    d.endpoint.clone(),
                    reqwest::Client::new(),
                    None,
                    None,
                );
                let mut state = EngineState::new(adapter, DeploymentMode::Native);
                state.hf = hf.clone();
                state
            });
            let state = map.values_mut().next().expect("one engine");
            if engine_type == EngineType::Vllm {
                let first = state.poll().await.model.expect("a model");
                assert_eq!(first.official_name, None);
                assert_eq!(first.hf_org, None);
            }
            let model = settled(state).await.model.expect("a model");
            assert_eq!(model.name, "alias", "{engine_type:?}");
            assert_eq!(model.served_name.as_deref(), Some("alias"));
            assert_eq!(model.official_name.as_deref(), Some("Qwen3-8B"));
            assert_eq!(model.hf_org.as_deref(), Some("Qwen"));
            assert_eq!(model.avatar_url.as_deref(), Some("https://cdn/q.png"));
            assert_eq!(model.model_type.as_deref(), Some("qwen3"));
            assert_eq!(model.pipeline_tag.as_deref(), Some("text-generation"));
            assert_eq!(model.quantization, None, "that of the published weights");
        }
        let asked = server.requests();
        let count = |part: &str| asked.iter().filter(|r| r.path.contains(part)).count();
        assert_eq!(
            count("/avatar"),
            1,
            "one lookup for what every engine shares"
        );
        assert_eq!(count("search="), 1);
        assert_eq!(count("secret"), 0, "only the file's own name is sent");
    }

    /// Each model an Ollama has loaded is identified on its own.
    #[tokio::test]
    async fn every_loaded_model_is_identified() {
        let server = test_server::TestServer::start(hugging_face_and_engines).await;
        let adapter = ollama::OllamaAdapter::new(reqwest::Client::new(), server.url.clone(), None);
        let mut state = EngineState::new(Box::new(adapter), DeploymentMode::Native);
        state.hf = Arc::new(model_info::HfCache::new(Some(&server.url)));
        let models = settled(&mut state).await.loaded_models.expect("a list");
        assert_eq!(models.len(), 3);
        for model in models {
            assert_eq!(model.official_name.as_deref(), Some("Qwen3-8B"));
            assert_eq!(model.hf_org.as_deref(), Some("Qwen"));
            assert_eq!(model.avatar_url.as_deref(), Some("https://cdn/q.png"));
        }
        let bob = server.requests().iter().any(|r| r.path.contains("bob"));
        assert!(!bob, "Ollama's namespaces are not Hugging Face's");
    }

    /// The identity belongs to what is loaded now: once detection reads
    /// another file off the launch, the old one is gone. While a repo cannot
    /// be resolved, its own org stands in, and no official name.
    #[tokio::test]
    async fn an_identity_does_not_outlive_its_clue() {
        let server = test_server::TestServer::start(hugging_face_and_engines).await;
        let adapter = create_adapter(
            EngineType::Infernix,
            server.url.clone(),
            reqwest::Client::new(),
            None,
            None,
        );
        let mut state = EngineState::new(adapter, DeploymentMode::Native);
        state.hf = Arc::new(model_info::HfCache::new(Some(&server.url)));
        for (source, name, org) in [
            ("/m/Qwen3-8B.infernix", Some("Qwen3-8B"), Some("Qwen")),
            ("/m/private-7b.infernix", None, None),
            ("dir/private-7b.gguf", None, None),
            ("acme/private-7b", None, Some("acme")),
        ] {
            state.model_source = Some(source.into());
            let model = settled(&mut state).await.model.expect("a model");
            assert_eq!(model.official_name.as_deref(), name, "{source}");
            assert_eq!(model.hf_org.as_deref(), org, "{source}");
        }
    }

    #[test]
    fn per_endpoint_key_wins_over_global() {
        let r = ApiKeyResolver::from_pairs(
            &["http://a:8000".into(), "http://b:8001".into()],
            &["key-a".into(), "key-b".into()],
            Some("global".into()),
        );
        assert_eq!(r.resolve("http://a:8000"), Some("key-a".into()));
        assert_eq!(r.resolve("http://b:8001"), Some("key-b".into()));
    }

    #[test]
    fn global_key_used_when_endpoint_unpaired() {
        let r = ApiKeyResolver::from_pairs(
            &["http://a:8000".into()],
            &["key-a".into()],
            Some("global".into()),
        );
        assert_eq!(r.resolve("http://detected:9000"), Some("global".into()));
    }

    #[test]
    fn no_key_resolves_to_none() {
        let r = ApiKeyResolver::from_pairs(&[], &[], None);
        assert_eq!(r.resolve("http://a:8000"), None);
    }

    /// Detection names a server on this host `http://localhost:<port>`: a
    /// key given for it by another loopback name is its key all the same.
    /// The scheme and port still tell endpoints apart, and another host is
    /// not this one.
    #[test]
    fn a_key_for_a_loopback_endpoint_holds_for_every_loopback_name() {
        let r = ApiKeyResolver::from_pairs(
            &["http://127.0.0.1:8000".into(), "https://[::1]:9000/".into()],
            &["key-a".into(), "key-b".into()],
            None,
        );
        for endpoint in [
            "http://localhost:8000",
            "http://127.0.0.1:8000",
            "http://[::1]:8000",
            "http://LOCALHOST:8000/",
        ] {
            assert_eq!(r.resolve(endpoint), Some("key-a".into()), "{endpoint}");
        }
        assert_eq!(r.resolve("https://localhost:9000"), Some("key-b".into()));
        assert_eq!(r.resolve("http://localhost:8001"), None, "another port");
        assert_eq!(r.resolve("https://localhost:8000"), None, "another scheme");
        assert_eq!(r.resolve("http://localhost:9000"), None, "another scheme");
        assert_eq!(r.resolve("http://spark:8000"), None, "another host");
        assert_eq!(r.resolve("http://127.0.0.2:8000"), None, "another address");
    }

    #[test]
    fn empty_keys_are_ignored() {
        let r =
            ApiKeyResolver::from_pairs(&["http://a:8000".into()], &["".into()], Some("".into()));
        assert_eq!(r.resolve("http://a:8000"), None);
    }

    #[test]
    fn a_container_is_adopted_by_an_engine_that_had_none() {
        // The manual-override case: an engine configured with --engine-url is
        // seeded before detection has run, so it starts with no container and
        // its logs cannot be resolved until one is attached.
        let mut s = state();
        assert_eq!(s.container_id, None);
        assert_eq!(s.deployment_mode, DeploymentMode::Native);

        assert!(adopt_container(&mut s, Some("abc123")));

        assert_eq!(s.container_id.as_deref(), Some("abc123"));
        // Learning the container settles where the engine runs, too.
        assert_eq!(s.deployment_mode, DeploymentMode::Docker);
    }

    #[test]
    fn an_engine_keeps_the_container_it_already_has() {
        // Re-pointing a live log stream at another container mid-session is not
        // something a detection tick should do quietly.
        let mut s = state();
        adopt_container(&mut s, Some("first"));

        assert!(!adopt_container(&mut s, Some("second")));
        assert_eq!(s.container_id.as_deref(), Some("first"));
    }

    #[test]
    fn a_native_engine_is_left_alone_when_detection_reports_no_container() {
        let mut s = state();

        assert!(!adopt_container(&mut s, None));

        assert_eq!(s.container_id, None);
        assert_eq!(s.deployment_mode, DeploymentMode::Native);
    }

    #[test]
    fn stale_pids_cleared_for_engines_absent_from_detection() {
        let mut map: HashMap<(EngineType, String), EngineState> = HashMap::new();
        let seen_key = (EngineType::Vllm, "http://a:8000".to_string());
        let stale_key = (EngineType::Vllm, "http://b:8001".to_string());
        let mut seen = state();
        seen.pids = vec![100];
        let mut stale = state();
        stale.pids = vec![200];
        map.insert(seen_key.clone(), seen);
        map.insert(stale_key.clone(), stale);

        let detected_keys = std::collections::HashSet::from([seen_key.clone()]);
        clear_stale_pids(&mut map, &detected_keys);

        assert_eq!(map[&seen_key].pids, vec![100], "detected engine keeps PIDs");
        assert!(map[&stale_key].pids.is_empty(), "undetected engine cleared");
    }

    fn detected(
        endpoint: &str,
        others: &[&str],
        container_id: Option<&str>,
    ) -> detector::DetectedEngine {
        detector::DetectedEngine {
            engine_type: EngineType::Vllm,
            endpoint: endpoint.to_string(),
            deployment_mode: DeploymentMode::Docker,
            served_model: None,
            model_source: None,
            pids: vec![42],
            server_pids: vec![42],
            container_id: container_id.map(str::to_string),
            fallback_endpoints: others.iter().map(|e| e.to_string()).collect(),
            container: None,
        }
    }

    /// A container on two networks is verified on its first address; one
    /// round that address misses the probe and its second answers. It is
    /// the engine the map already knows, under the key it was first found
    /// on, not a second engine beside it — and back on its first address it
    /// is still the one.
    #[test]
    fn a_container_answering_on_its_other_address_keeps_its_engine() {
        let (a, b) = ("http://172.20.0.4:8000", "http://172.30.0.2:8000");
        let mut map: HashMap<(EngineType, String), EngineState> = HashMap::new();
        let mut created = 0;
        let mut round = |map: &mut HashMap<_, _>, d: detector::DetectedEngine| {
            apply_detections(map, &[d], &HashSet::new(), |_| {
                created += 1;
                state()
            });
        };
        round(&mut map, detected(a, &[b], Some("c0ffee")));
        round(&mut map, detected(b, &[a], Some("c0ffee")));
        round(&mut map, detected(a, &[b], Some("c0ffee")));
        assert_eq!(map.len(), 1);
        let key = (EngineType::Vllm, a.to_string());
        assert_eq!(map[&key].pids, vec![42], "refreshed under its first key");
        assert_eq!(map[&key].container_id.as_deref(), Some("c0ffee"));
        assert_eq!(created, 1);
    }

    /// An engine relaunched with another model before its entry was dropped is
    /// shown under the new launch's name, whether `/v1/models` refuses the
    /// dashboard or answers a bare slug, and each model keeps its own count.
    /// Its container's first process (`sleep infinity`) outlives the relaunch.
    #[tokio::test]
    async fn a_relaunch_with_another_model_on_the_same_endpoint_shows_the_new_model() {
        for key in [None, Some("k")] {
            // (model, requests)
            let serving = Arc::new(std::sync::Mutex::new(("a", 5)));
            let served = serving.clone();
            let server = test_server::TestServer::start(move |request| {
                let (model, requests) = *served.lock().unwrap();
                match request.path.as_str() {
                    "/v1/models" if request.authorization.is_none() => (401, String::new()),
                    "/v1/models" => (200, format!(r#"{{"data":[{{"id":"{model}"}}]}}"#)),
                    "/metrics" => (
                        200,
                        format!(
                            "# TYPE vllm:time_to_first_token_seconds histogram\n\
                             vllm:time_to_first_token_seconds_bucket{{le=\"+Inf\"}} {requests}\n\
                             vllm:time_to_first_token_seconds_sum {requests}\n\
                             vllm:time_to_first_token_seconds_count {requests}\n"
                        ),
                    ),
                    _ => (200, String::new()),
                }
            })
            .await;
            let retention = Retention::in_memory();
            let mut map: EngineMap = HashMap::new();
            let detect = |map: &mut EngineMap, launched: &str, server_pid| {
                let d = detector::DetectedEngine {
                    served_model: Some(launched.to_string()),
                    pids: vec![1, server_pid],
                    server_pids: vec![server_pid],
                    ..detected(&server.url, &[], Some("c0ffee"))
                };
                apply_detections(map, &[d], &HashSet::new(), |d| {
                    let adapter = create_adapter(
                        d.engine_type.clone(),
                        d.endpoint.clone(),
                        reqwest::Client::new(),
                        d.served_model.clone(),
                        key.map(str::to_string),
                    );
                    EngineState::new(adapter, DeploymentMode::Docker).retained_in(retention.clone())
                });
            };
            async fn poll(map: &mut EngineMap) -> (String, Option<u64>) {
                let [snapshot] = &poll_engines(map, 0).await[..] else {
                    panic!("one engine");
                };
                (
                    snapshot.model.clone().expect("a model").name,
                    snapshot.metrics.as_ref().expect("metrics").total_requests,
                )
            }

            detect(&mut map, "launch-a", 100);
            poll(&mut map).await;
            for requests in [6, 16] {
                *serving.lock().unwrap() = ("a", requests);
                poll(&mut map).await;
            }
            assert_eq!(poll(&mut map).await, ("launch-a".into(), Some(10)));
            assert!(!map.values().any(|state| state.may_be_replaced));

            *serving.lock().unwrap() = ("b", 0);
            assert_eq!(poll(&mut map).await, ("launch-a".into(), Some(10)));
            assert!(
                map.values().any(|state| state.may_be_replaced),
                "the restart asks for a detection round"
            );
            detect(&mut map, "launch-b", 200);
            for requests in [0, 1, 4] {
                *serving.lock().unwrap() = ("b", requests);
                poll(&mut map).await;
            }
            assert_eq!(
                poll(&mut map).await,
                ("launch-b".into(), Some(3)),
                "key {key:?}"
            );

            *serving.lock().unwrap() = ("a", 0);
            poll(&mut map).await;
            detect(&mut map, "launch-a", 300);
            assert_eq!(
                poll(&mut map).await,
                ("launch-a".into(), Some(10)),
                "b's requests were not counted as a's"
            );
        }
    }

    /// One server is one engine through every round, whatever the scan that
    /// found it calls its model, and also after a round that missed it or
    /// could not list its processes. A manual override is never built anew.
    #[test]
    fn a_server_that_did_not_restart_is_never_built_anew() {
        let at = "http://localhost:8000";
        let round = |model: &str, server_pids: &[u32]| {
            vec![detector::DetectedEngine {
                served_model: Some(model.to_string()),
                server_pids: server_pids.to_vec(),
                ..detected(at, &[], Some("c0ffee"))
            }]
        };
        let builds = |rounds: &[Vec<detector::DetectedEngine>], pinned: &HashSet<EngineKey>| {
            let mut map: EngineMap = HashMap::new();
            let mut built = 0;
            for round in rounds {
                apply_detections(&mut map, round, pinned, |_| {
                    built += 1;
                    state()
                });
            }
            built
        };
        let rounds = [
            round("docker-alias", &[100, 101]),
            round("/models/host.gguf", &[101]),
            round("docker-alias", &[]),
            Vec::new(),
            round("/models/host.gguf", &[101]),
            round("docker-alias", &[100, 101]),
        ];
        assert_eq!(builds(&rounds, &HashSet::new()), 1);

        let relaunched = [round("a", &[100]), Vec::new(), round("b", &[200])];
        assert_eq!(builds(&relaunched, &HashSet::new()), 2);
        let pinned = HashSet::from([(EngineType::Vllm, at.to_string())]);
        assert_eq!(builds(&relaunched, &pinned), 1);
    }

    /// Only the same container, as the same engine type, on an endpoint it
    /// was probed on is the engine the map knows: another container on
    /// that address, a native engine there, or a container whose old
    /// address is no longer among its endpoints (it moved) is tracked anew.
    #[test]
    fn only_the_same_container_on_one_of_its_endpoints_keeps_an_engine() {
        let (a, b) = ("http://172.20.0.4:8000", "http://172.30.0.2:8000");
        let known = || {
            let mut map: HashMap<(EngineType, String), EngineState> = HashMap::new();
            apply_detections(
                &mut map,
                &[detected(a, &[b], Some("c0ffee"))],
                &HashSet::new(),
                |_| state(),
            );
            map
        };
        for (d, why) in [
            (detected(b, &[a], Some("beef")), "another container"),
            (detected(b, &[a], None), "a native engine"),
            (
                detected(b, &[], Some("c0ffee")),
                "moved off its old address",
            ),
            (
                detector::DetectedEngine {
                    engine_type: EngineType::Sglang,
                    ..detected(b, &[a], Some("c0ffee"))
                },
                "another engine type",
            ),
        ] {
            let mut map = known();
            assert_eq!(
                engine_key(&map, &d),
                (d.engine_type.clone(), b.to_string()),
                "{why}"
            );
            apply_detections(&mut map, &[d], &HashSet::new(), |_| state());
            assert_eq!(map.len(), 2, "{why}");
            assert!(
                map[&(EngineType::Vllm, a.to_string())].pids.is_empty(),
                "{why}: the first engine was not seen this round"
            );
        }
    }

    /// The Spark's setup: Basalt pinned at `http://127.0.0.1:<port>` with its
    /// key, and detection finding the same server at
    /// `http://localhost:<port>`. It is one engine, shown at the URL it was
    /// configured with, and every request it makes carries the key. Another
    /// port, or a host that is not this one, is another engine.
    #[tokio::test]
    async fn an_override_and_its_detection_by_another_loopback_name_are_one_engine() {
        let server = test_server::TestServer::start(|r| match r.path.as_str() {
            "/health" => (200, include_str!("fixtures/basalt_health.json").into()),
            _ => (404, String::new()),
        })
        .await;
        let port: u16 = server.url.rsplit(':').next().unwrap().parse().unwrap();
        let keys =
            ApiKeyResolver::from_pairs(std::slice::from_ref(&server.url), &["k".into()], None);
        let overrides = [EngineOverride {
            engine_type: EngineType::Basalt,
            endpoint: server.url.clone(),
            api_key: keys.resolve(&server.url),
        }];
        let retention = Retention::in_memory();
        let seeded = || seed_engines(&overrides, &reqwest::Client::new(), None, &retention).0;
        let basalt_at = |endpoint: &str| detector::DetectedEngine {
            engine_type: EngineType::Basalt,
            deployment_mode: DeploymentMode::Native,
            ..detected(endpoint, &[], None)
        };

        let mut map = seeded();
        let found = basalt_at(&format!("http://localhost:{port}"));
        apply_detections(&mut map, &[found], &HashSet::new(), |_| {
            panic!("tracked as a second engine")
        });
        let snapshots = poll_engines(&mut map, 0).await;
        assert_eq!(snapshots.len(), 1);
        assert_eq!(snapshots[0].endpoint, server.url);
        assert_eq!(
            map[&(EngineType::Basalt, server.url.clone())].pids,
            vec![42]
        );
        let requests = server.requests();
        assert!(!requests.is_empty());
        assert!(requests
            .iter()
            .all(|r| r.authorization.as_deref() == Some("Bearer k")));

        for (endpoint, why) in [
            (
                format!("http://localhost:{}", port.wrapping_add(1)),
                "another port",
            ),
            (format!("http://192.168.1.20:{port}"), "another host"),
        ] {
            let mut map = seeded();
            apply_detections(&mut map, &[basalt_at(&endpoint)], &HashSet::new(), |_| {
                state()
            });
            assert_eq!(map.len(), 2, "{why}");
        }
    }

    /// The Spark's swap: Basalt served a port, then infernix took it over.
    /// Basalt's health check passes on infernix's public `/health`, so its
    /// engine never expired, and the panels bound to the endpoint showed
    /// its empty metrics. The round that finds infernix there drops it, by
    /// any loopback name, and the poll shows infernix alone. A manual
    /// override stays, as detection could never add it back, and so does
    /// an engine this round found on the endpoint too.
    #[tokio::test]
    async fn an_engine_of_another_type_taking_over_an_endpoint_replaces_it() {
        let server = test_server::TestServer::start(|r| match r.path.as_str() {
            "/health" => (200, include_str!("fixtures/infernix_health.json").into()),
            "/metrics" => (200, include_str!("fixtures/infernix_metrics.txt").into()),
            _ => (404, String::new()),
        })
        .await;
        let port = server.url.rsplit(':').next().unwrap();
        let localhost = format!("http://localhost:{port}");
        let at = |engine_type: EngineType, endpoint: &str| detector::DetectedEngine {
            engine_type,
            deployment_mode: DeploymentMode::Native,
            ..detected(endpoint, &[], None)
        };
        let real = |d: &detector::DetectedEngine| {
            let adapter = create_adapter(
                d.engine_type.clone(),
                d.endpoint.clone(),
                reqwest::Client::new(),
                None,
                None,
            );
            EngineState::new(adapter, DeploymentMode::Native)
        };

        let mut map = HashMap::new();
        let basalt = at(EngineType::Basalt, &localhost);
        apply_detections(
            &mut map,
            std::slice::from_ref(&basalt),
            &HashSet::new(),
            real,
        );
        let infernix = at(EngineType::Infernix, &server.url);
        apply_detections(
            &mut map,
            std::slice::from_ref(&infernix),
            &HashSet::new(),
            real,
        );
        let snapshots = poll_engines(&mut map, 0).await;
        let engines: Vec<_> = snapshots
            .iter()
            .map(|s| {
                (
                    s.engine_type.clone(),
                    s.endpoint.as_str(),
                    s.metrics.is_some(),
                )
            })
            .collect();
        assert_eq!(engines, [(EngineType::Infernix, server.url.as_str(), true)]);

        let basalt_key = (EngineType::Basalt, localhost.clone());
        for (pinned, round, why) in [
            (
                HashSet::from([basalt_key.clone()]),
                vec![infernix.clone()],
                "a manual override",
            ),
            (
                HashSet::new(),
                vec![basalt.clone(), infernix.clone()],
                "found this round too",
            ),
        ] {
            let mut map = HashMap::new();
            apply_detections(&mut map, std::slice::from_ref(&basalt), &pinned, |_| {
                state()
            });
            apply_detections(&mut map, &round, &pinned, |_| state());
            assert!(map.contains_key(&basalt_key), "{why}");
            assert_eq!(map.len(), 2, "{why}");
        }
    }

    #[test]
    fn manual_override_survives_the_stopped_grace_period() {
        let mut map: HashMap<(EngineType, String), EngineState> = HashMap::new();
        let override_key = (EngineType::Ollama, "http://a:11434".to_string());
        let detected_key = (EngineType::Vllm, "http://b:8000".to_string());
        for key in [&override_key, &detected_key] {
            let mut s = state();
            s.status = EngineStatus::Stopped;
            s.stopped_at = Some(Instant::now() - Duration::from_secs(31));
            map.insert(key.clone(), s);
        }

        let pinned = std::collections::HashSet::from([override_key.clone()]);
        remove_expired_engines(&mut map, &pinned);

        assert!(map.contains_key(&override_key), "override kept");
        assert!(!map.contains_key(&detected_key), "detected engine removed");
    }

    #[test]
    fn create_adapter_accepts_optional_key() {
        let client = reqwest::Client::new();
        let _with = create_adapter(
            EngineType::Vllm,
            "http://a:8000".into(),
            client.clone(),
            None,
            Some("k".into()),
        );
        let _without = create_adapter(EngineType::Vllm, "http://a:8000".into(), client, None, None);
    }

    /// Every engine type builds through the factory and names itself on the
    /// snapshot, so a new type cannot miss its adapter.
    #[test]
    fn create_adapter_builds_an_adapter_for_every_engine_type() {
        let client = reqwest::Client::new();
        for engine_type in [
            EngineType::Vllm,
            EngineType::Sglang,
            EngineType::Ollama,
            EngineType::LlamaCpp,
            EngineType::Infernix,
            EngineType::Hibana,
            EngineType::Basalt,
            EngineType::TensorRtLlm,
            EngineType::TensorFold,
            EngineType::Dgpp,
            EngineType::NemoChonk,
        ] {
            let adapter = create_adapter(
                engine_type.clone(),
                "http://127.0.0.1:1/".into(),
                client.clone(),
                None,
                None,
            );
            let state = EngineState::new(adapter, DeploymentMode::Native);
            let json = serde_json_value(&state.snapshot(EngineStatus::Running, None, None));
            assert_eq!(
                json["engine_type"],
                serde_json::to_value(&engine_type).unwrap(),
                "{engine_type}"
            );
        }
    }

    /// The wire name of each group. Exhaustive on purpose: a new group does not
    /// compile here until it is given the name `METRIC_GROUPS` in
    /// `frontend/src/types/metrics.ts` mirrors.
    fn wire_name(group: MetricGroup) -> &'static str {
        match group {
            MetricGroup::Throughput => "Throughput",
            MetricGroup::BatchSize => "BatchSize",
            MetricGroup::ActiveRequests => "ActiveRequests",
            MetricGroup::RequestTotal => "RequestTotal",
            MetricGroup::Preemptions => "Preemptions",
            MetricGroup::QueueTime => "QueueTime",
            MetricGroup::KvCache => "KvCache",
            MetricGroup::PrefixCache => "PrefixCache",
            MetricGroup::SpeculativeDecoding => "SpeculativeDecoding",
            MetricGroup::TtftMean => "TtftMean",
            MetricGroup::TtftPercentiles => "TtftPercentiles",
            MetricGroup::TtftTail => "TtftTail",
            MetricGroup::E2eMean => "E2eMean",
            MetricGroup::E2ePercentiles => "E2ePercentiles",
            MetricGroup::ItlMean => "ItlMean",
            MetricGroup::ItlPercentiles => "ItlPercentiles",
            MetricGroup::TpotMean => "TpotMean",
            MetricGroup::TpotPercentiles => "TpotPercentiles",
            MetricGroup::RequestSlots => "RequestSlots",
            MetricGroup::ExpertPlacement => "ExpertPlacement",
            MetricGroup::ExpertActivity => "ExpertActivity",
        }
    }

    #[test]
    fn metric_groups_travel_under_the_names_the_frontend_mirrors() {
        for group in MetricGroup::ALL {
            assert_eq!(
                serde_json::to_value(group).unwrap(),
                serde_json::json!(wire_name(group)),
            );
        }
        // All of them, in the wire order `METRIC_GROUPS` mirrors.
        assert_eq!(
            serde_json::to_value(MetricGroup::ALL).unwrap(),
            serde_json::json!([
                "Throughput",
                "BatchSize",
                "ActiveRequests",
                "RequestTotal",
                "Preemptions",
                "QueueTime",
                "KvCache",
                "PrefixCache",
                "SpeculativeDecoding",
                "TtftMean",
                "TtftPercentiles",
                "TtftTail",
                "E2eMean",
                "E2ePercentiles",
                "ItlMean",
                "ItlPercentiles",
                "TpotMean",
                "TpotPercentiles",
                "RequestSlots",
                "ExpertPlacement",
                "ExpertActivity",
            ]),
        );
        assert_eq!(
            MetricGroup::all().len(),
            MetricGroup::ALL.len(),
            "ALL names each group exactly once",
        );
        // A set travels in declaration order, so `ALL` must list the groups
        // in that order too, or the two copies of the wire order disagree.
        assert_eq!(
            MetricGroup::ALL.to_vec(),
            MetricGroup::all().into_iter().collect::<Vec<_>>(),
            "ALL is in declaration order",
        );
    }

    /// The fields of each group as they travel on the wire, written out from
    /// the table in #142 rather than read back from `reported_only`, so the
    /// test pins the table instead of restating it. Exhaustive on purpose: a
    /// new group does not compile here until it is given its fields.
    fn fields_of(group: MetricGroup) -> &'static [&'static str] {
        match group {
            MetricGroup::Throughput => &[
                "tokens_per_sec",
                "avg_tokens_per_sec",
                "prompt_tokens_per_sec",
                "avg_prompt_tokens_per_sec",
                "total_prompt_tokens",
                "total_generation_tokens",
            ],
            MetricGroup::BatchSize => &["avg_batch_size"],
            MetricGroup::ActiveRequests => &["active_requests", "queued_requests"],
            MetricGroup::RequestTotal => &["total_requests"],
            MetricGroup::Preemptions => &["preemptions_total", "swapped_requests"],
            MetricGroup::QueueTime => &["queue_time_ms"],
            MetricGroup::KvCache => &["kv_cache_percent", "kv_cache_is_estimated"],
            MetricGroup::PrefixCache => &["prefix_cache_hit_rate", "prefix_cache_queries_total"],
            MetricGroup::SpeculativeDecoding => &[
                "spec_decode_draft_tokens_total",
                "spec_decode_accepted_tokens_total",
                "spec_decode_drafts_total",
                "spec_decode_acceptance_rate",
                "spec_decode_acceptance_rate_live",
                "spec_decode_mean_acceptance_length",
            ],
            MetricGroup::TtftMean => &["ttft_ms", "per_request_prompt_tps"],
            MetricGroup::TtftPercentiles => &["ttft_percentiles.p50_ms", "ttft_percentiles.p95_ms"],
            MetricGroup::TtftTail => &[
                "ttft_percentiles.p99_ms",
                "ttft_buckets",
                "ttft_goodput_pct",
            ],
            MetricGroup::E2eMean => &["e2e_latency_ms"],
            MetricGroup::E2ePercentiles => &[
                "e2e_percentiles.p50_ms",
                "e2e_percentiles.p95_ms",
                "e2e_percentiles.p99_ms",
                "e2e_buckets",
                "e2e_goodput_pct",
            ],
            MetricGroup::ItlMean => &["inter_token_latency_ms"],
            MetricGroup::ItlPercentiles => &[
                "itl_percentiles.p50_ms",
                "itl_percentiles.p95_ms",
                "itl_percentiles.p99_ms",
                "itl_buckets",
                "itl_goodput_pct",
            ],
            MetricGroup::TpotMean => &["tpot_ms", "per_request_tps"],
            MetricGroup::TpotPercentiles => &[
                "tpot_percentiles.p50_ms",
                "tpot_percentiles.p95_ms",
                "tpot_percentiles.p99_ms",
                "tpot_buckets",
                "tpot_goodput_pct",
            ],
            MetricGroup::RequestSlots => &["request_slots"],
            MetricGroup::ExpertPlacement => &[
                "experts_total",
                "experts_on_gpu",
                "expert_gpu_cache_mib",
                "expert_host_ram_mib",
            ],
            MetricGroup::ExpertActivity => &[
                "expert_activity.total",
                "expert_activity.cells",
                "expert_activity.routed",
                "expert_activity.recent",
            ],
        }
    }

    /// Metrics with every field filled — each `Option` holds a value and each
    /// flag is `true` — so a field that survives `reported_only` differs from
    /// its default and one that is blanked does not.
    fn full_metrics() -> EngineMetrics {
        let percentiles = || {
            Some(LatencyPercentiles {
                p50_ms: Some(10.0),
                p95_ms: Some(20.0),
                p99_ms: Some(30.0),
            })
        };
        let buckets = || {
            Some(vec![HistogramBucket {
                le_seconds: 0.1,
                cumulative_count: 4.0,
            }])
        };
        EngineMetrics {
            tokens_per_sec: Some(30.0),
            avg_tokens_per_sec: Some(25.0),
            per_request_tps: Some(40.0),
            ttft_ms: Some(120.0),
            active_requests: Some(3),
            queued_requests: Some(1),
            kv_cache_percent: Some(42.0),
            kv_cache_is_estimated: true,
            total_requests: Some(100),
            e2e_latency_ms: Some(900.0),
            prompt_tokens_per_sec: Some(300.0),
            avg_prompt_tokens_per_sec: Some(280.0),
            per_request_prompt_tps: Some(500.0),
            swapped_requests: Some(2),
            prefix_cache_hit_rate: Some(60.0),
            queue_time_ms: Some(5.0),
            inter_token_latency_ms: Some(9.0),
            preemptions_total: Some(7),
            total_prompt_tokens: Some(10_000),
            total_generation_tokens: Some(2_000),
            prefix_cache_queries_total: Some(8_000),
            avg_batch_size: Some(12.0),
            ttft_percentiles: percentiles(),
            itl_percentiles: percentiles(),
            e2e_percentiles: percentiles(),
            ttft_goodput_pct: Some(99.0),
            itl_goodput_pct: Some(98.0),
            e2e_goodput_pct: Some(97.0),
            ttft_buckets: buckets(),
            itl_buckets: buckets(),
            e2e_buckets: buckets(),
            tpot_ms: Some(8.0),
            tpot_percentiles: percentiles(),
            tpot_goodput_pct: Some(96.0),
            tpot_buckets: buckets(),
            spec_decode_draft_tokens_total: Some(50),
            spec_decode_accepted_tokens_total: Some(30),
            spec_decode_drafts_total: Some(20),
            spec_decode_acceptance_rate: Some(60.0),
            spec_decode_acceptance_rate_live: Some(55.0),
            spec_decode_mean_acceptance_length: Some(1.5),
            request_slots: Some(8),
            experts_total: Some(10_240),
            experts_on_gpu: Some(8_192),
            expert_gpu_cache_mib: Some(17_282.0),
            expert_host_ram_mib: Some(17_969.0),
            expert_activity: Some(ExpertActivity {
                total: 10_240,
                cells: ExpertCells::Sampled,
                routed: vec![1.9, 0.0],
                recent: vec![10.3, 0.2],
            }),
            warming_up: true,
        }
    }

    fn metrics_json(metrics: &EngineMetrics) -> serde_json::Value {
        serde_json::to_value(metrics).unwrap()
    }

    /// The metric fields of `metrics` as they travel on the wire, each with
    /// its value: an object as its own fields (`ttft_percentiles.p99_ms`), the
    /// grain a group owns them at, and
    /// without `warming_up`, which is engine state rather than a metric.
    fn wire_fields(metrics: &EngineMetrics) -> Vec<(String, serde_json::Value)> {
        let mut fields = Vec::new();
        for (key, value) in metrics_json(metrics).as_object().unwrap() {
            match value {
                serde_json::Value::Object(quantiles) => fields.extend(
                    quantiles
                        .iter()
                        .map(|(quantile, v)| (format!("{key}.{quantile}"), v.clone())),
                ),
                _ if key == "warming_up" => {}
                _ => fields.push((key.clone(), value.clone())),
            }
        }
        fields
    }

    /// The wire names of the metric fields `metrics` still fills: neither
    /// null nor a `false` flag, which is what `EngineMetrics::default()`
    /// holds.
    fn filled_fields(metrics: &EngineMetrics) -> BTreeSet<String> {
        wire_fields(metrics)
            .into_iter()
            .filter(|(_, value)| !value.is_null() && *value != serde_json::json!(false))
            .map(|(name, _)| name)
            .collect()
    }

    #[test]
    fn every_metric_field_belongs_to_exactly_one_group() {
        let every_field: BTreeSet<String> = wire_fields(&full_metrics())
            .into_iter()
            .map(|(name, _)| name)
            .collect();
        assert_eq!(
            filled_fields(&full_metrics()),
            every_field,
            "the fixture fills every field"
        );

        // Each group keeps exactly its own fields…
        for group in MetricGroup::ALL {
            let masked = full_metrics().reported_only(&BTreeSet::from([group]));
            let expected: BTreeSet<String> =
                fields_of(group).iter().map(|f| f.to_string()).collect();
            assert_eq!(filled_fields(&masked), expected, "{group:?}");
            assert!(masked.warming_up, "{group:?} keeps the warmup flag");
        }

        // …and the groups between them name every field, each exactly once:
        // a field added without a group fails here.
        let named: Vec<&str> = MetricGroup::ALL
            .into_iter()
            .flat_map(|group| fields_of(group).iter().copied())
            .collect();
        let union: BTreeSet<String> = named.iter().map(|f| f.to_string()).collect();
        assert_eq!(union.len(), named.len(), "no field is in two groups");
        assert_eq!(union, every_field, "every field is in a group");

        // Every group reported changes nothing; none reported blanks every
        // metric, the estimated flag included, and keeps the warmup flag.
        assert_eq!(
            metrics_json(&full_metrics().reported_only(&MetricGroup::all())),
            metrics_json(&full_metrics()),
        );
        let nothing = full_metrics().reported_only(&BTreeSet::new());
        assert_eq!(
            metrics_json(&nothing),
            metrics_json(&EngineMetrics {
                warming_up: true,
                ..EngineMetrics::default()
            }),
        );
    }

    #[test]
    fn a_snapshot_carries_the_groups_its_adapter_declares() {
        let partial = BTreeSet::from([MetricGroup::ItlMean, MetricGroup::Throughput]);
        let snapshot = state_reporting(partial.clone()).snapshot(EngineStatus::Running, None, None);

        assert_eq!(snapshot.metric_groups, partial);
        // On the wire as a list in declaration order, whatever order the
        // adapter built its set in — the frontend reads it as a set either way.
        let json = serde_json::to_value(&snapshot).unwrap();
        assert_eq!(
            json["metric_groups"],
            serde_json::json!(["Throughput", "ItlMean"])
        );
    }

    #[test]
    fn a_snapshot_blanks_fields_of_groups_its_adapter_does_not_declare() {
        // Whatever the adapter put in a field, a group it does not declare
        // goes on the wire empty — the tile reads "not reported", never a
        // stray value beside a declaration that says otherwise.
        let snapshot = state_reporting(BTreeSet::from([MetricGroup::Throughput])).snapshot(
            EngineStatus::Running,
            None,
            Some(full_metrics()),
        );
        let metrics = &serde_json_value(&snapshot)["metrics"];

        assert_eq!(metrics["tokens_per_sec"], serde_json::json!(30.0));
        assert_eq!(metrics["tpot_ms"], serde_json::Value::Null);
        assert_eq!(metrics["total_requests"], serde_json::Value::Null);
        assert_eq!(metrics["kv_cache_is_estimated"], serde_json::json!(false));
        assert_eq!(metrics["warming_up"], serde_json::json!(true));
    }

    #[test]
    fn a_running_engine_with_metrics_off_carries_the_flag_until_it_stops_running() {
        // The distinct wire state travels through the real snapshot path,
        // naming the flag — the same shape #137 gave `metric_groups`, so a
        // future adapter with a different toggle only supplies its own flag.
        let json =
            serde_json_value(&state_metrics_off().snapshot(EngineStatus::Running, None, None));
        assert_eq!(json["metrics_off"], serde_json::json!("--enable-metrics"));

        // …and the flag does not outlive the engine: once the health check
        // stops succeeding, a down engine reports offline, never "running
        // with metrics off" from a latch of its last live scrape.
        for status in [EngineStatus::Stopped, EngineStatus::Loading] {
            let json = serde_json_value(&state_metrics_off().snapshot(status, None, None));
            assert_eq!(json["metrics_off"], serde_json::Value::Null);
        }

        // An engine whose metrics are on never carries the field at all.
        let json = serde_json_value(&state().snapshot(EngineStatus::Running, None, None));
        assert_eq!(json["metrics_off"], serde_json::Value::Null);
    }

    #[test]
    fn a_running_engine_with_metrics_error_carries_it_until_it_stops_running() {
        // The refusal travels through the real snapshot path in the wire
        // shape `model_metadata_error` already has, so the frontend says the
        // same thing about it: a key is missing, not metrics switched off.
        let json =
            serde_json_value(&state_metrics_refused().snapshot(EngineStatus::Running, None, None));
        assert_eq!(json["metrics_error"], serde_json::json!("AuthRequired"));
        assert_eq!(json["metrics_off"], serde_json::Value::Null);

        // …and, like `metrics_off`, it does not outlive the engine: a down
        // engine reports offline, never "refused the key" from a latch of
        // its last live scrape.
        for status in [EngineStatus::Stopped, EngineStatus::Loading] {
            let json = serde_json_value(&state_metrics_refused().snapshot(status, None, None));
            assert_eq!(json["metrics_error"], serde_json::Value::Null);
        }

        // An engine whose metrics answer carries the field as `null`.
        let json = serde_json_value(&state().snapshot(EngineStatus::Running, None, None));
        assert_eq!(json["metrics_error"], serde_json::Value::Null);
    }

    #[test]
    fn metrics_error_serializes_like_model_metadata_error() {
        // One wire vocabulary for "the dashboard lacks the engine's key",
        // whichever endpoint refused it.
        assert_eq!(
            serde_json::to_value(MetricsError::AuthRequired).unwrap(),
            serde_json::to_value(ModelMetadataError::AuthRequired).unwrap(),
        );
    }

    fn serde_json_value(snapshot: &EngineSnapshot) -> serde_json::Value {
        serde_json::to_value(snapshot).unwrap()
    }

    /// A single-model engine type carries `loaded_models` as `null` — the
    /// field is there, so the frontend can tell "uses `model`" from a backend
    /// that predates the field — and its snapshot is otherwise the shape it
    /// always was, but for the `metrics_error` every engine carries (`null`
    /// for these: none has had its metrics refused). Through the real
    /// adapters, so a type that grows a list shows up here.
    #[test]
    fn single_model_engines_carry_a_null_model_list_and_nothing_else_new() {
        let client = reqwest::Client::new();
        let adapters: [Box<dyn EngineAdapter>; 4] = [
            Box::new(vllm::VllmAdapter::new(
                client.clone(),
                "http://127.0.0.1:8000".into(),
                None,
                None,
            )),
            Box::new(sglang::SglangAdapter::new(
                client.clone(),
                "http://127.0.0.1:30000".into(),
                None,
                None,
            )),
            Box::new(llamacpp::LlamaCppAdapter::new(
                client.clone(),
                "http://127.0.0.1:9931".into(),
                None,
                None,
            )),
            Box::new(infernix::InfernixAdapter::new(
                client,
                "http://127.0.0.1:8080".into(),
                None,
                None,
            )),
        ];
        for adapter in adapters {
            let engine_type = adapter.engine_type();
            let state = EngineState::new(adapter, DeploymentMode::Native);
            let json = serde_json_value(&state.snapshot(EngineStatus::Running, None, None));
            let keys: Vec<&str> = json
                .as_object()
                .unwrap()
                .keys()
                .map(String::as_str)
                .collect();
            assert_eq!(
                keys,
                [
                    "deployment_mode",
                    "endpoint",
                    "engine_type",
                    "gpu_indexes",
                    "loaded_models",
                    "metric_groups",
                    "metrics",
                    "metrics_error",
                    "metrics_off",
                    "model",
                    "model_metadata_error",
                    "recent_requests",
                    "retained_since",
                    "sampled_at_ms",
                    "status",
                ],
                "{engine_type}"
            );
            assert_eq!(
                json["retained_since"],
                serde_json::Value::Null,
                "{engine_type}"
            );
            assert_eq!(
                json["loaded_models"],
                serde_json::Value::Null,
                "{engine_type}"
            );
            assert_eq!(
                json["metrics_error"],
                serde_json::Value::Null,
                "{engine_type}"
            );
        }
    }

    /// An engine that reports no metric group carries no metrics: whatever
    /// its adapter handed in — even a set still flagged as warming up — the
    /// wire says nothing that could read as "warming up" or "no data yet",
    /// and every metric tile reads "not reported".
    #[test]
    fn an_engine_reporting_no_group_carries_no_metrics() {
        let warming = EngineMetrics {
            warming_up: true,
            ..full_metrics()
        };
        let snapshot =
            state_reporting(BTreeSet::new()).snapshot(EngineStatus::Running, None, Some(warming));
        let json = serde_json_value(&snapshot);
        assert_eq!(json["metric_groups"], serde_json::json!([]));
        assert_eq!(json["metrics"], serde_json::Value::Null);
        assert_eq!(json["metrics_off"], serde_json::Value::Null);
    }

    #[test]
    fn an_engine_reporting_nothing_says_so_rather_than_omitting_the_field() {
        // An absent field means "a backend older than metric groups", which the
        // frontend reads as every group; an engine with no metrics at all must
        // not be mistaken for that.
        let snapshot = state_reporting(BTreeSet::new()).snapshot(EngineStatus::Running, None, None);
        let json = serde_json::to_value(&snapshot).unwrap();
        assert_eq!(json["metric_groups"], serde_json::json!([]));
    }

    fn override_at(endpoint: &str) -> EngineOverride {
        EngineOverride {
            engine_type: EngineType::Sglang,
            endpoint: endpoint.into(),
            api_key: None,
        }
    }

    fn sorted_keys<'a>(
        keys: impl Iterator<Item = &'a (EngineType, String)>,
    ) -> Vec<(String, String)> {
        let mut keys: Vec<_> = keys.map(|(t, e)| (t.to_string(), e.clone())).collect();
        keys.sort();
        keys
    }

    fn demo_keys() -> Vec<(String, String)> {
        vec![
            ("Ollama".into(), "http://127.0.0.1:11434".into()),
            ("vLLM".into(), "http://127.0.0.1:8000".into()),
        ]
    }

    #[test]
    fn without_demo_or_overrides_nothing_is_seeded() {
        let retention = Retention::in_memory();
        let (map, pinned) = seed_engines(&[], &reqwest::Client::new(), None, &retention);
        assert!(map.is_empty() && pinned.is_empty());
    }

    #[test]
    fn manual_overrides_are_seeded_and_pinned() {
        let overrides = [override_at("http://10.0.0.5:30000")];
        let retention = Retention::in_memory();
        let (map, pinned) = seed_engines(&overrides, &reqwest::Client::new(), None, &retention);
        let want = vec![("SGLang".to_string(), "http://10.0.0.5:30000".to_string())];
        assert_eq!(sorted_keys(map.keys()), want);
        assert_eq!(sorted_keys(pinned.iter()), want);
    }

    /// A demo shows its two engines alone, pinned like overrides, and the
    /// overrides it was given are left out.
    #[test]
    fn a_demo_seeds_only_its_engines_pinned() {
        for overrides in [vec![], vec![override_at("http://10.0.0.5:30000")]] {
            let (map, pinned) = seed_engines(
                &overrides,
                &reqwest::Client::new(),
                Some(Instant::now()),
                &Retention::in_memory(),
            );
            assert_eq!(sorted_keys(map.keys()), demo_keys());
            assert_eq!(sorted_keys(pinned.iter()), demo_keys());
        }
    }

    /// The collector loop under `--demo` publishes the demo engines and
    /// nothing else, its overrides left out.
    #[tokio::test]
    async fn the_demo_collector_publishes_only_the_demo_engines() {
        let shared = Arc::new(RwLock::new(Vec::new()));
        let task = tokio::spawn(engine_collector_loop(
            shared.clone(),
            vec![override_at("http://127.0.0.1:1")],
            ApiKeyResolver::default(),
            Some(Instant::now()),
            Retention::in_memory(),
            Duration::from_secs(1),
        ));
        let _ = tokio::time::timeout(Duration::from_millis(500), async {
            while shared.read().await.is_empty() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await;
        task.abort();
        let snapshots = shared.read().await;
        let keys: Vec<_> = snapshots
            .iter()
            .map(|s| (s.engine_type.clone(), s.endpoint.clone()))
            .collect();
        assert_eq!(sorted_keys(keys.iter()), demo_keys());
    }

    /// The engines are polled at the interval the loop is given, each round
    /// stamped with when it began.
    #[tokio::test]
    async fn the_engines_are_polled_at_the_given_interval() {
        let shared = Arc::new(RwLock::new(Vec::<EngineSnapshot>::new()));
        let task = tokio::spawn(engine_collector_loop(
            shared.clone(),
            Vec::new(),
            ApiKeyResolver::default(),
            Some(Instant::now()),
            Retention::in_memory(),
            Duration::from_millis(100),
        ));
        let mut rounds: Vec<u64> = Vec::new();
        let _ = tokio::time::timeout(Duration::from_secs(3), async {
            while rounds.len() < 4 {
                let round = shared.read().await.first().map(|s| s.sampled_at_ms);
                if let Some(round) = round.filter(|r| rounds.last() != Some(r)) {
                    rounds.push(round);
                }
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await;
        task.abort();
        assert_eq!(rounds.len(), 4, "{rounds:?}");
        for pair in rounds.windows(2) {
            let gap = pair[1] - pair[0];
            assert!((80..500).contains(&gap), "{rounds:?}");
        }
    }

    #[tokio::test]
    async fn the_demo_engines_retain_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let retention = Retention::open(dir.path(), false).await;
        let shared = Arc::new(RwLock::new(Vec::new()));
        let task = tokio::spawn(engine_collector_loop(
            shared.clone(),
            Vec::new(),
            ApiKeyResolver::default(),
            Some(Instant::now()),
            retention.clone(),
            Duration::from_secs(1),
        ));
        let _ = tokio::time::timeout(Duration::from_millis(500), async {
            while shared.read().await.is_empty() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await;
        task.abort();

        let snapshots = shared.read().await;
        assert!(snapshots.iter().any(|s| s.metrics.is_some()));
        assert!(snapshots.iter().all(|s| s.retained_since.is_none()));
        retention.flush().await.expect("nothing to store");
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
    }
}
