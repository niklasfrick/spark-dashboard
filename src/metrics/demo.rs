//! `--demo`: hardware metrics that never touch the host.
//!
//! Under `--demo` this collector replaces the platform one: no NVML, no
//! sysinfo, no procfs. Every value is a pure function of the milliseconds
//! since the demo started — smooth waves like `gpu_sim`'s, no RNG, no state —
//! and the clock is pinned: snapshots are stamped [`DEMO_EPOCH_MS`] plus the
//! real elapsed time, so a recording always shows the same time of day.
//!
//! The engines come from `engines::demo` through the shared engine state, as
//! real ones do; this module only orders them and says which simulated GPU
//! each runs on.

use super::{
    gpu, gpu_sim, CoreMetrics, CpuMetrics, DiskMetrics, MemoryMetrics, MetricsSnapshot,
    NetworkMetrics,
};
use crate::engines::{EngineSnapshot, EngineType};
use crate::feed::Feeds;
use std::f64::consts::TAU;
use std::time::{Duration, Instant};

/// Simulated GPUs when `--demo` is given without `--simulate-gpus`.
pub const DEFAULT_GPUS: u32 = 2;

/// 2026-01-01T12:00:00Z, the time a demo starts at. A multiple of
/// `gpu_sim`'s five-minute cycle, so every demo opens at the same point of
/// the GPU waves.
pub const DEMO_EPOCH_MS: u64 = 1_767_268_800_000;

const GIB: u64 = 1024 * 1024 * 1024;
const MIB: f64 = 1024.0 * 1024.0;
const CORES: usize = 20;
const MEMORY_TOTAL_BYTES: u64 = 128 * GIB;
const SWAP_TOTAL_BYTES: u64 = 16 * GIB;

/// A sine wave of `period_s` seconds, shifted by `phase` radians.
fn wave(t: f64, period_s: f64, phase: f64) -> f64 {
    (t * TAU / period_s + phase).sin()
}

fn seconds(elapsed_ms: u64) -> f64 {
    elapsed_ms as f64 / 1000.0
}

/// The wall-clock time a demo snapshot is stamped with.
pub fn timestamp_ms(elapsed_ms: u64) -> u64 {
    DEMO_EPOCH_MS + elapsed_ms
}

/// Twenty cores, each on its own pair of waves; the aggregate is their mean,
/// as sysinfo's is.
fn cpu(elapsed_ms: u64) -> CpuMetrics {
    let t = seconds(elapsed_ms);
    let per_core: Vec<CoreMetrics> = (0..CORES)
        .map(|id| {
            let i = id as f64;
            let usage = 38.0 + 24.0 * wave(t, 300.0, i * 0.7) + 12.0 * wave(t, 23.0 + i, i * 1.3);
            CoreMetrics {
                id,
                usage_percent: usage.clamp(0.0, 100.0) as f32,
            }
        })
        .collect();
    let aggregate_percent =
        per_core.iter().map(|c| c.usage_percent).sum::<f32>() / per_core.len() as f32;
    CpuMetrics {
        name: Some("Simulated CPU".into()),
        aggregate_percent,
        per_core,
    }
}

/// A 128 GiB host beside discrete GPUs: the GPU memory fields mirror the
/// primary GPU, as the Linux collector reads them from NVML.
fn memory(elapsed_ms: u64, primary_gpu: &super::GpuMetrics) -> MemoryMetrics {
    let t = seconds(elapsed_ms);
    let used_share = 0.42 + 0.12 * wave(t, 300.0, 1.0) + 0.04 * wave(t, 41.0, 0.0);
    let used_bytes = (MEMORY_TOTAL_BYTES as f64 * used_share) as u64;
    let available_bytes = MEMORY_TOTAL_BYTES - used_bytes;
    MemoryMetrics {
        total_bytes: MEMORY_TOTAL_BYTES,
        display_total_bytes: MEMORY_TOTAL_BYTES,
        used_bytes,
        available_bytes,
        cached_bytes: (available_bytes as f64 * 0.45) as u64,
        swap_total_bytes: SWAP_TOTAL_BYTES,
        swap_used_bytes: (SWAP_TOTAL_BYTES as f64 * (0.12 + 0.08 * wave(t, 240.0, 0.7))) as u64,
        pressure_some_avg10_percent: Some((0.6 + 0.6 * wave(t, 73.0, 1.7)) as f32),
        gpu_estimated_bytes: None,
        gpu_memory_total_bytes: primary_gpu.memory_total_bytes,
        gpu_memory_used_bytes: primary_gpu.memory_used_bytes,
        is_unified: false,
    }
}

fn disk(elapsed_ms: u64) -> DiskMetrics {
    let t = seconds(elapsed_ms);
    DiskMetrics {
        name: Some("nvme0n1".into()),
        read_bytes_per_sec: (MIB * (120.0 + 100.0 * wave(t, 170.0, 0.3))) as u64,
        write_bytes_per_sec: (MIB * (60.0 + 45.0 * wave(t, 97.0, 2.0))) as u64,
    }
}

fn network(elapsed_ms: u64) -> NetworkMetrics {
    let t = seconds(elapsed_ms);
    NetworkMetrics {
        name: Some("eth0".into()),
        rx_bytes_per_sec: (MIB * (40.0 + 30.0 * wave(t, 130.0, 1.1))) as u64,
        tx_bytes_per_sec: (MIB * (12.0 + 9.0 * wave(t, 61.0, 0.4))) as u64,
    }
}

/// The snapshot a demo broadcasts `elapsed_ms` after it started: `gpu_count`
/// simulated GPUs from index 0, and `engines` in a stable order (the engine
/// state lists them in hash-map order), each on the GPUs a real deployment
/// of it would show — vLLM tensor-parallel across all of them, Ollama on the
/// last.
pub fn snapshot(
    elapsed_ms: u64,
    gpu_count: u32,
    mut engines: Vec<EngineSnapshot>,
) -> MetricsSnapshot {
    let timestamp_ms = timestamp_ms(elapsed_ms);
    let gpus = gpu_sim::simulated_gpus(gpu_count, 0, timestamp_ms);
    let gpu = gpus.first().cloned().unwrap_or_else(gpu::empty_gpu_metrics);

    engines.sort_by_cached_key(|e| (e.engine_type.to_string(), e.endpoint.clone()));
    for engine in &mut engines {
        engine.gpu_indexes = match engine.engine_type {
            EngineType::Vllm => (0..gpu_count).collect(),
            EngineType::Ollama => gpu_count.checked_sub(1).into_iter().collect(),
            _ => Vec::new(),
        };
    }

    MetricsSnapshot {
        timestamp_ms,
        memory: memory(elapsed_ms, &gpu),
        gpu,
        gpus,
        cpu: cpu(elapsed_ms),
        disk: disk(elapsed_ms),
        network: network(elapsed_ms),
        engines,
        gpu_events: gpu_sim::simulated_gpu_events(gpu_count, 0, timestamp_ms),
    }
}

/// The demo's metrics loop: one [`snapshot`] per poll interval, published
/// the way the platform collectors publish theirs. `start` is the moment
/// the demo began, shared with the demo engines so both run on one clock.
pub async fn collector(
    feeds: Feeds,
    poll_interval_ms: u64,
    gpu_count: u32,
    engine_state: std::sync::Arc<tokio::sync::RwLock<Vec<EngineSnapshot>>>,
    start: Instant,
) {
    let mut interval = tokio::time::interval(Duration::from_millis(poll_interval_ms));
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    tracing::info!("Demo mode: simulating {gpu_count} GPU(s), CPU, memory, disk and network");

    loop {
        interval.tick().await;
        let elapsed_ms = start.elapsed().as_millis() as u64;
        let engines = engine_state.read().await.clone();
        feeds.publish(snapshot(elapsed_ms, gpu_count, engines));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engines::{DeploymentMode, EngineStatus};
    use std::collections::BTreeSet;

    fn engine(engine_type: EngineType, endpoint: &str) -> EngineSnapshot {
        EngineSnapshot {
            engine_type,
            endpoint: endpoint.into(),
            status: EngineStatus::Running,
            model: None,
            model_metadata_error: None,
            loaded_models: None,
            metric_groups: BTreeSet::new(),
            metrics_off: None,
            metrics_error: None,
            metrics: None,
            retained_since: None,
            sampled_at_ms: 0,
            recent_requests: Vec::new(),
            deployment_mode: DeploymentMode::Native,
            gpu_indexes: Vec::new(),
            pids: Vec::new(),
            container_id: None,
        }
    }

    #[test]
    fn the_clock_starts_at_new_year_noon() {
        assert_eq!(snapshot(0, 2, Vec::new()).timestamp_ms, DEMO_EPOCH_MS);
        assert_eq!(
            snapshot(1234, 2, Vec::new()).timestamp_ms,
            1_767_268_801_234
        );
    }

    /// GPU events carry the demo clock too: the first thermal peak of GPU 0
    /// is 75 s in (see `gpu_sim`), stamped 12:01:15.
    #[test]
    fn gpu_events_are_stamped_with_the_demo_clock() {
        let events = snapshot(75_000, 1, Vec::new()).gpu_events;
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].timestamp_ms, DEMO_EPOCH_MS + 75_000);
    }

    #[test]
    fn only_simulated_gpus_from_index_zero() {
        let snap = snapshot(0, 3, Vec::new());
        let indexes: Vec<_> = snap.gpus.iter().map(|g| g.index).collect();
        assert_eq!(indexes, [Some(0), Some(1), Some(2)]);
        assert!(snap
            .gpus
            .iter()
            .all(|g| g.name.as_deref().unwrap().starts_with("Simulated GPU")));
        assert_eq!(snap.gpu.index, Some(0));
        // No GPU at all still yields the empty primary, not the stub's.
        let none = snapshot(0, 0, Vec::new());
        assert!(none.gpus.is_empty());
        assert_eq!(none.gpu.name, None);
    }

    #[test]
    fn values_stay_in_plausible_ranges() {
        // The last sample is ~30 days in.
        for elapsed_ms in (0..600_000).step_by(1_000).chain([2_592_000_000]) {
            let snap = snapshot(elapsed_ms, 2, Vec::new());
            assert_eq!(snap.cpu.per_core.len(), CORES);
            for core in &snap.cpu.per_core {
                assert!((0.0..=100.0).contains(&core.usage_percent));
            }
            let mean = snap
                .cpu
                .per_core
                .iter()
                .map(|c| c.usage_percent)
                .sum::<f32>()
                / CORES as f32;
            assert!((snap.cpu.aggregate_percent - mean).abs() < 1e-3);

            let mem = &snap.memory;
            assert_eq!(mem.used_bytes + mem.available_bytes, mem.total_bytes);
            assert!(mem.cached_bytes <= mem.available_bytes);
            assert!(mem.used_bytes > 0 && mem.used_bytes < mem.total_bytes);
            assert!(mem.swap_used_bytes > 0 && mem.swap_used_bytes < mem.swap_total_bytes);
            let pressure = mem.pressure_some_avg10_percent.unwrap();
            assert!((0.0..=100.0).contains(&pressure));
            assert_eq!(mem.gpu_memory_used_bytes, snap.gpus[0].memory_used_bytes);

            let ceiling = 8 * GIB;
            for rate in [
                snap.disk.read_bytes_per_sec,
                snap.disk.write_bytes_per_sec,
                snap.network.rx_bytes_per_sec,
                snap.network.tx_bytes_per_sec,
            ] {
                assert!(rate > 0 && rate < ceiling, "rate {rate} at {elapsed_ms}");
            }
        }
    }

    #[test]
    fn the_same_moment_gives_the_same_snapshot() {
        let a = snapshot(123_456, 2, vec![engine(EngineType::Vllm, "http://a")]);
        let b = snapshot(123_456, 2, vec![engine(EngineType::Vllm, "http://a")]);
        assert_eq!(format!("{a:?}"), format!("{b:?}"));
    }

    #[test]
    fn the_values_move() {
        let (a, b) = (snapshot(0, 2, Vec::new()), snapshot(10_000, 2, Vec::new()));
        assert_ne!(a.cpu.aggregate_percent, b.cpu.aggregate_percent);
        assert_ne!(a.memory.used_bytes, b.memory.used_bytes);
        assert_ne!(a.memory.swap_used_bytes, b.memory.swap_used_bytes);
        assert_ne!(
            a.memory.pressure_some_avg10_percent,
            b.memory.pressure_some_avg10_percent
        );
        assert_ne!(a.disk.read_bytes_per_sec, b.disk.read_bytes_per_sec);
        assert_ne!(a.network.rx_bytes_per_sec, b.network.rx_bytes_per_sec);
        assert_ne!(a.gpus[0].utilization_percent, b.gpus[0].utilization_percent);
    }

    #[test]
    fn engines_come_in_a_stable_order() {
        let order = |engines: Vec<EngineSnapshot>| -> Vec<String> {
            snapshot(0, 2, engines)
                .engines
                .into_iter()
                .map(|e| e.endpoint)
                .collect()
        };
        let ollama = || engine(EngineType::Ollama, "http://127.0.0.1:11434");
        let vllm = || engine(EngineType::Vllm, "http://127.0.0.1:8000");
        assert_eq!(order(vec![vllm(), ollama()]), order(vec![ollama(), vllm()]));
    }

    #[test]
    fn engines_run_on_the_simulated_gpus() {
        let engines = vec![
            engine(EngineType::Vllm, "http://127.0.0.1:8000"),
            engine(EngineType::Ollama, "http://127.0.0.1:11434"),
        ];
        let snap = snapshot(0, 3, engines.clone());
        let on = |t: EngineType| {
            snap.engines
                .iter()
                .find(|e| e.engine_type == t)
                .unwrap()
                .gpu_indexes
                .clone()
        };
        assert_eq!(on(EngineType::Vllm), [0, 1, 2]);
        assert_eq!(on(EngineType::Ollama), [2]);
        // Without GPUs neither claims one.
        let bare = snapshot(0, 0, engines);
        assert!(bare.engines.iter().all(|e| e.gpu_indexes.is_empty()));
    }
}
