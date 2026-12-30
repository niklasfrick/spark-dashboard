//! Where every snapshot the metrics collector takes goes: out to the clients
//! connected now, and into a history of the last fifteen minutes that a
//! client connecting later can ask for first (`/ws?since=`), so its charts
//! open full rather than empty.

use crate::engines::EngineMetrics;
use crate::metrics::MetricsSnapshot;
use crate::public::PublicFeed;
use std::collections::VecDeque;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;
use tokio::sync::broadcast;

/// How far back the history reaches: the widest panel window, plus the 10 s
/// the charts read past it so that a line runs off the left edge.
const HISTORY_SPAN: Duration = Duration::from_secs(15 * 60 + 10);

/// The most snapshots the history keeps, whatever the poll interval: the
/// span at 250 ms. A snapshot is a few kilobytes of JSON (6.3 KB on the
/// Spark with one engine serving, its expert activity left out: see
/// [`without_expert_activity`]), so this caps the history at a few tens of
/// megabytes.
const MAX_HISTORY: usize = 3640;

/// Snapshots a client may fall behind by before it skips some: half a minute
/// at the default interval, time enough to send it the whole history first.
const LIVE_BACKLOG: usize = 64;

/// One snapshot of the history.
struct Kept {
    /// Its `timestamp_ms`.
    at: u64,
    json: String,
    /// The JSON to keep once a newer snapshot is there, where that is smaller:
    /// see [`without_expert_activity`].
    aged: Option<String>,
}

pub struct Feeds {
    pub private: Arc<MetricsFeed>,
    /// `None` without a public dashboard: no snapshot is then projected.
    pub public: Option<PublicFeed>,
}

impl Feeds {
    pub fn publish(&self, snapshot: MetricsSnapshot) {
        self.private.publish(&snapshot);
        if let Some(public) = &self.public {
            public.publish(snapshot);
        }
    }
}

pub struct MetricsFeed {
    live: broadcast::Sender<String>,
    /// Oldest first.
    history: Mutex<VecDeque<Kept>>,
    capacity: usize,
}

/// `snapshot` as JSON without its engines' expert activity, or `None` when it
/// has none. A map of the experts is about 5 KB, nearly as much as the rest of
/// a snapshot, and only the newest map is of use: the history keeps that one,
/// for a client to open with, and drops it from every older snapshot.
fn without_expert_activity(snapshot: &MetricsSnapshot) -> Option<String> {
    let has_activity = |metrics: &EngineMetrics| metrics.expert_activity.is_some();
    if !snapshot
        .engines
        .iter()
        .any(|engine| engine.metrics.as_ref().is_some_and(has_activity))
    {
        return None;
    }
    let mut lighter = snapshot.clone();
    for metrics in lighter
        .engines
        .iter_mut()
        .filter_map(|e| e.metrics.as_mut())
    {
        metrics.expert_activity = None;
    }
    serde_json::to_string(&lighter).ok()
}

impl MetricsFeed {
    /// A feed whose history covers [`HISTORY_SPAN`] of snapshots taken every
    /// `poll_interval`, up to [`MAX_HISTORY`] of them.
    pub fn new(poll_interval: Duration) -> Self {
        let per_span = HISTORY_SPAN
            .as_millis()
            .div_ceil(poll_interval.as_millis().max(1));
        let capacity = usize::try_from(per_span).map_or(MAX_HISTORY, |n| n.min(MAX_HISTORY));
        Self {
            live: broadcast::channel(LIVE_BACKLOG).0,
            history: Mutex::new(VecDeque::with_capacity(capacity)),
            capacity,
        }
    }

    /// Send `snapshot` to every connected client and keep it for later ones.
    pub fn publish(&self, snapshot: &MetricsSnapshot) {
        let json = match serde_json::to_string(snapshot) {
            Ok(json) => json,
            Err(e) => {
                tracing::error!("Failed to serialize metrics: {}", e);
                return;
            }
        };
        let kept = Kept {
            at: snapshot.timestamp_ms,
            json: json.clone(),
            aged: without_expert_activity(snapshot),
        };
        {
            let mut history = self.history.lock().unwrap_or_else(PoisonError::into_inner);
            if history.len() == self.capacity {
                history.pop_front();
            }
            if let Some(last) = history.back_mut() {
                if let Some(aged) = last.aged.take() {
                    last.json = aged;
                }
            }
            history.push_back(kept);
        }
        // No client connected is normal.
        let _ = self.live.send(json);
    }

    /// Every snapshot published from now on. Subscribe before reading
    /// [`history_since`](Self::history_since), so that no snapshot falls
    /// between the two.
    pub fn subscribe(&self) -> broadcast::Receiver<String> {
        self.live.subscribe()
    }

    /// The kept snapshots stamped after `since` (milliseconds since the Unix
    /// epoch), oldest first, as one JSON array.
    pub fn history_since(&self, since: u64) -> String {
        let history = self.history.lock().unwrap_or_else(PoisonError::into_inner);
        let newer = || history.iter().filter(|kept| kept.at > since);
        let mut array =
            String::with_capacity(2 + newer().map(|kept| kept.json.len() + 1).sum::<usize>());
        array.push('[');
        for (i, kept) in newer().enumerate() {
            if i > 0 {
                array.push(',');
            }
            array.push_str(&kept.json);
        }
        array.push(']');
        array
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engines::demo::vllm_metrics;
    use crate::engines::{
        DeploymentMode, EngineSnapshot, EngineStatus, EngineType, ExpertActivity, ExpertCells,
        MetricGroup,
    };
    use crate::metrics::demo;

    /// The demo's snapshot `at` milliseconds into a demo: a real snapshot
    /// with a known timestamp.
    fn snapshot(at: u64) -> MetricsSnapshot {
        demo::snapshot(at, 1, Vec::new())
    }

    fn timestamps(array: &str) -> Vec<u64> {
        let parsed: Vec<serde_json::Value> = serde_json::from_str(array).expect("a JSON array");
        parsed
            .iter()
            .map(|s| s["timestamp_ms"].as_u64().expect("a timestamp"))
            .collect()
    }

    #[test]
    fn the_history_covers_fifteen_minutes_and_ten_seconds_at_any_interval_it_can() {
        assert_eq!(MetricsFeed::new(Duration::from_millis(500)).capacity, 1820);
        assert_eq!(MetricsFeed::new(Duration::from_millis(1000)).capacity, 910);
        assert_eq!(MetricsFeed::new(Duration::from_millis(400)).capacity, 2275);
        assert_eq!(
            MetricsFeed::new(Duration::from_millis(1)).capacity,
            MAX_HISTORY
        );
    }

    #[test]
    fn the_history_keeps_the_newest_snapshots_oldest_first() {
        let feed = MetricsFeed::new(Duration::from_secs(300)); // keeps 4
        for at in [0, 1_000, 2_000, 3_000, 4_000, 5_000] {
            feed.publish(&snapshot(at));
        }
        let kept = timestamps(&feed.history_since(0));
        let epoch = demo::DEMO_EPOCH_MS;
        assert_eq!(kept, [2_000, 3_000, 4_000, 5_000].map(|at| epoch + at));
    }

    #[test]
    fn a_client_gets_only_the_snapshots_after_the_newest_it_holds() {
        let feed = MetricsFeed::new(Duration::from_millis(500));
        assert_eq!(feed.history_since(0), "[]");
        for at in [0, 500, 1_000] {
            feed.publish(&snapshot(at));
        }
        let epoch = demo::DEMO_EPOCH_MS;
        assert_eq!(
            timestamps(&feed.history_since(epoch + 500)),
            [epoch + 1_000]
        );
        assert_eq!(feed.history_since(epoch + 1_000), "[]");
    }

    #[tokio::test]
    async fn a_published_snapshot_goes_live_as_it_is_kept() {
        let feed = MetricsFeed::new(Duration::from_millis(500));
        let mut live = feed.subscribe();
        feed.publish(&snapshot(0));
        let sent = live.recv().await.expect("a snapshot");
        assert_eq!(feed.history_since(0), format!("[{sent}]"));
    }

    /// The demo's snapshot with an engine that maps its experts' activity.
    fn snapshot_with_experts(at: u64) -> MetricsSnapshot {
        let mut metrics = vllm_metrics(at);
        metrics.expert_activity = Some(ExpertActivity {
            total: 10_240,
            cells: ExpertCells::Summed,
            routed: vec![4.0, 0.5],
            recent: vec![9.0, 1.5],
        });
        let engine = EngineSnapshot {
            engine_type: EngineType::Basalt,
            endpoint: "http://127.0.0.1:8080".to_string(),
            status: EngineStatus::Running,
            model: None,
            model_metadata_error: None,
            loaded_models: None,
            metric_groups: MetricGroup::all(),
            metrics_off: None,
            metrics_error: None,
            metrics: Some(metrics),
            retained_since: None,
            sampled_at_ms: 0,
            recent_requests: Vec::new(),
            deployment_mode: DeploymentMode::Native,
            gpu_indexes: Vec::new(),
            pids: Vec::new(),
            container_id: None,
        };
        demo::snapshot(at, 1, vec![engine])
    }

    /// Every client sees the experts move, and one that connects later opens
    /// on the newest map: fifteen minutes of maps are not kept for it.
    #[tokio::test]
    async fn expert_activity_goes_live_and_only_the_newest_stays_in_the_history() {
        let feed = MetricsFeed::new(Duration::from_millis(500));
        let mut live = feed.subscribe();
        let activity = |snapshot: &serde_json::Value| {
            snapshot["engines"][0]["metrics"]["expert_activity"].clone()
        };
        let map = serde_json::json!({
            "total": 10_240, "cells": "Summed", "routed": [4.0, 0.5], "recent": [9.0, 1.5],
        });
        for at in [0, 500, 1_000] {
            feed.publish(&snapshot_with_experts(at));
            let sent = live.recv().await.expect("a snapshot");
            assert_eq!(activity(&serde_json::from_str(&sent).unwrap()), map);
        }
        let kept: Vec<serde_json::Value> =
            serde_json::from_str(&feed.history_since(0)).expect("a JSON array");
        assert_eq!(
            kept.iter().map(activity).collect::<Vec<_>>(),
            [serde_json::Value::Null, serde_json::Value::Null, map]
        );
        // The rest of an older snapshot stays: its charts are drawn from it.
        assert!(kept[0]["engines"][0]["metrics"]["tokens_per_sec"].is_number());
    }
}
