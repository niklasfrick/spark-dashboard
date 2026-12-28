//! Docker container log streaming via the bollard API.
//!
//! Instead of shelling out to `docker logs -f` (which fails on distroless
//! runtimes that have no shell or `docker` CLI), this module talks directly to
//! the Docker daemon over its Unix socket via bollard.
//!
//! Stream characteristics:
//! - stdout/stderr are multiplexed in real-time (not drained sequentially).
//! - One Docker log stream per container is shared across all WebSocket
//!   clients watching that container (same fan-out pattern as the metrics
//!   broadcast in `ws.rs`): a background task per container owns the Docker
//!   stream and publishes line-buffered log lines over a `broadcast` channel;
//!   each WS handler subscribes to the channel for its container.
//! - Clients select an engine with `/ws/logs?engine=<endpoint>`. The endpoint
//!   is matched against the shared engine state populated by
//!   `engine_collector_loop`, so only containers the dashboard tracks as
//!   engines can be streamed — a client can never request an arbitrary
//!   container. Without the parameter the first tracked engine container is
//!   used (single-engine hosts don't need to select anything).
//! - stdout, stderr and the console output of a TTY container are each buffered
//!   by lines — a bollard frame can split a log line mid-way or, on a TTY, hold
//!   several lines — so text is accumulated until a newline arrives before
//!   being forwarded. The trailing partial line is flushed when the Docker
//!   stream ends.
//! - When a container's stream ends (container stopped, Docker error, or the
//!   last viewer disconnected), its registry entry is removed, so the next
//!   client connect starts a fresh stream instead of subscribing to a dead
//!   channel. Streams therefore only run while someone is actually watching.

#![cfg(target_os = "linux")]

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::Query;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use bollard::container::LogOutput;
use bollard::query_parameters::LogsOptionsBuilder;
use bollard::Docker;
use futures_util::{Stream, StreamExt};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use tokio::sync::{broadcast, RwLock};
use tracing::{debug, warn};

use crate::engines::EngineSnapshot;

/// Flag set at startup when `--enable-log-viewer` is passed.
/// Read by `server.rs` to decide whether to register the `/ws/logs` route.
static LOG_VIEWER_ENABLED: AtomicBool = AtomicBool::new(false);

/// Shared engine state, set at startup when the log viewer is enabled.
/// WS handlers resolve engine endpoints to container ids against it, so the
/// stream always follows the engine the dashboard is showing.
static ENGINE_STATE: OnceLock<Arc<RwLock<Vec<EngineSnapshot>>>> = OnceLock::new();

/// One shared log stream per container: container id → broadcast sender.
/// An entry exists while the container's background stream task is alive; the
/// task removes its own entry on exit so a later connect restarts the stream.
static STREAMS: OnceLock<Mutex<HashMap<String, broadcast::Sender<String>>>> = OnceLock::new();

/// Capacity of each log broadcast channel. Sized so a slow WS client can fall
/// a few seconds behind (log lines are small) without being dropped; lagged
/// clients simply skip missed lines (see [`handle_logs_socket`]).
const LOG_CHANNEL_CAPACITY: usize = 256;

/// Enable the log viewer feature. Called from `main.rs` when
/// `--enable-log-viewer` is set. Captures the shared engine state so WS
/// handlers can resolve engine endpoints to container ids.
pub fn enable_log_viewer(engine_state: Arc<RwLock<Vec<EngineSnapshot>>>) {
    // Setting the engine state first avoids a race where a client connects and
    // the stream task starts before the state pointer is available.
    let _ = ENGINE_STATE.set(engine_state);
    LOG_VIEWER_ENABLED.store(true, Ordering::Relaxed);
}

/// Returns whether the log viewer was enabled at startup.
pub fn is_log_viewer_enabled() -> bool {
    LOG_VIEWER_ENABLED.load(Ordering::Relaxed)
}

/// Query parameters for `/ws/logs`.
#[derive(serde::Deserialize)]
pub struct LogsQuery {
    /// Engine endpoint (as serialized in `EngineSnapshot.endpoint`) selecting
    /// which engine's container to stream. Absent → first tracked container.
    engine: Option<String>,
}

/// WebSocket upgrade handler for `/ws/logs`.
///
/// A container's Docker log stream is started only when the first client for
/// that container connects (lazy connect — no background resource consumption
/// while the viewer is unused). Subsequent clients subscribe to the same
/// broadcast.
pub async fn ws_logs_handler(
    headers: HeaderMap,
    Query(query): Query<LogsQuery>,
    ws: WebSocketUpgrade,
) -> Response {
    if !crate::ws::same_origin(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    ws.on_upgrade(move |socket| handle_logs_socket(socket, query.engine))
        .into_response()
}

async fn handle_logs_socket(mut socket: WebSocket, engine: Option<String>) {
    debug!("Logs WebSocket client connected (engine: {engine:?})");

    let container_id = match resolve_container_id(engine.as_deref()).await {
        Some(id) => id,
        None => {
            let msg = match engine {
                Some(e) => format!("ERR:No container found for engine {e}"),
                None => "ERR:No engine container found".to_string(),
            };
            let _ = socket.send(Message::Text(msg.into())).await;
            return;
        }
    };

    let mut rx = subscribe_container(&container_id);

    // Replay a marker so the client knows streaming has begun.
    if socket
        .send(Message::Text("LOG:stream attached".into()))
        .await
        .is_err()
    {
        debug!("Logs client disconnected before first message");
        return;
    }

    loop {
        tokio::select! {
            line = rx.recv() => {
                match line {
                    Ok(msg) => {
                        if socket.send(Message::Text(msg.into())).await.is_err() {
                            debug!("Logs client disconnected");
                            return;
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(n)) => {
                        debug!("Logs client lagged, skipped {} lines", n);
                        continue;
                    }
                    Err(broadcast::error::RecvError::Closed) => {
                        debug!("Logs broadcast channel closed");
                        return;
                    }
                }
            }
            ws_msg = socket.recv() => {
                match ws_msg {
                    Some(Ok(Message::Close(_))) | None => {
                        debug!("Logs client disconnected via close frame");
                        return;
                    }
                    Some(Ok(_)) => {}
                    Some(Err(e)) => {
                        debug!("Logs WebSocket error: {e}");
                        return;
                    }
                }
            }
        }
    }
}

/// Subscribe to `container_id`'s log stream, lazily spawning the container's
/// background stream task if it isn't running. The registry lock serializes
/// concurrent first-connects so exactly one task is spawned per container, and
/// the receiver is created before the task starts so the stream never observes
/// zero subscribers while its first client is still attaching.
fn subscribe_container(container_id: &str) -> broadcast::Receiver<String> {
    let streams = STREAMS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut map = streams.lock().expect("log stream registry poisoned");
    if let Some(tx) = map.get(container_id) {
        return tx.subscribe();
    }
    let (tx, rx) = broadcast::channel::<String>(LOG_CHANNEL_CAPACITY);
    map.insert(container_id.to_string(), tx.clone());
    tokio::spawn(log_stream_task(container_id.to_string(), tx));
    rx
}

/// Remove a finished stream's registry entry so the next client connect starts
/// a fresh Docker stream instead of subscribing to a dead channel.
fn remove_stream(container_id: &str) {
    if let Some(streams) = STREAMS.get() {
        streams
            .lock()
            .expect("log stream registry poisoned")
            .remove(container_id);
    }
}

/// Background task that owns the Docker log stream for one container and
/// publishes line-buffered log lines to its subscribers. Deregisters itself on
/// every exit path so the stream can be restarted by a later connect.
async fn log_stream_task(container_id: String, tx: broadcast::Sender<String>) {
    stream_container_logs(&container_id, &tx).await;
    remove_stream(&container_id);
}

async fn stream_container_logs(container_id: &str, tx: &broadcast::Sender<String>) {
    let docker = match Docker::connect_with_local_defaults() {
        Ok(d) => d,
        Err(e) => {
            let _ = tx.send(format!("ERR:Could not connect to Docker daemon: {e}"));
            return;
        }
    };

    debug!("Streaming logs for container: {container_id}");

    let options = LogsOptionsBuilder::new()
        .follow(true)
        .stdout(true)
        .stderr(true)
        .tail("100")
        .build();

    forward_log_frames(docker.logs(container_id, Some(options)), container_id, tx).await;
}

/// Publish the log lines in `stream` to `tx` until the stream ends or the last
/// subscriber leaves.
async fn forward_log_frames(
    mut stream: impl Stream<Item = Result<LogOutput, bollard::errors::Error>> + Unpin,
    container_id: &str,
    tx: &broadcast::Sender<String>,
) {
    let mut stdout_buf = Vec::with_capacity(1024);
    let mut stderr_buf = Vec::with_capacity(1024);
    let mut console_buf = Vec::with_capacity(1024);

    loop {
        let lines = match stream.next().await {
            Some(Ok(LogOutput::StdOut { message })) => {
                buffer_lines(&mut stdout_buf, &message, None)
            }
            Some(Ok(LogOutput::StdErr { message })) => {
                buffer_lines(&mut stderr_buf, &message, Some("[stderr] "))
            }
            // A container with a TTY has one unframed stream, which bollard
            // hands over in whatever chunks the socket delivers.
            Some(Ok(LogOutput::Console { message })) => {
                buffer_lines(&mut console_buf, &message, None)
            }
            // We don't write to stdin, so ignore.
            Some(Ok(LogOutput::StdIn { .. })) => continue,
            Some(Err(e)) => {
                let _ = tx.send(format!("ERR:Log stream error: {e}"));
                return;
            }
            None => {
                // Stream ended (container stopped). Flush any trailing partial
                // lines that never received a newline.
                flush_trailing(&mut stdout_buf, None, tx);
                flush_trailing(&mut stderr_buf, Some("[stderr] "), tx);
                flush_trailing(&mut console_buf, None, tx);
                let _ = tx.send("LOG:Stream ended - container stopped".to_string());
                return;
            }
        };
        for line in lines {
            // Err means no live subscribers: the last viewer left, so stop the
            // Docker stream — a later connect restarts it through the registry.
            if tx.send(line).is_err() {
                debug!("No log subscribers left for {container_id}; stopping stream");
                return;
            }
        }
    }
}

/// Resolve an engine selection to a container id against the shared engine
/// state. Waits up to ~10s for detection to populate container ids, since the
/// log viewer may connect before the first detection sweep completes.
async fn resolve_container_id(engine: Option<&str>) -> Option<String> {
    let state = ENGINE_STATE.get()?;
    for _ in 0..100 {
        {
            let lock = state.read().await;
            if let Some(id) = find_container(&lock, engine) {
                return Some(id);
            }
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    warn!(
        "Log viewer could not resolve a container id from engine state after 10s (engine: {engine:?})"
    );
    None
}

/// Pick the container id for an engine selection from a snapshot list.
/// With `engine` given, only that endpoint's container matches — an unknown
/// endpoint yields `None` rather than falling back to a different engine's
/// logs. Without it, the first snapshot with a container id wins.
fn find_container(snapshots: &[EngineSnapshot], engine: Option<&str>) -> Option<String> {
    match engine {
        Some(endpoint) => snapshots
            .iter()
            .find(|s| s.endpoint == endpoint)
            .and_then(|s| s.container_id.clone()),
        None => snapshots.iter().find_map(|s| s.container_id.clone()),
    }
}

// ---------------------------------------------------------------------------
// Line buffering helpers (pure -- exercised by unit tests)
// ---------------------------------------------------------------------------

/// Accumulate `chunk` into `buffer`, then drain and return every complete line
/// without its `\n` or `\r\n` (a TTY ends lines with the latter). Any trailing
/// partial line (no newline yet) remains in `buffer` for the next chunk.
/// `prefix` is prepended to each line (used to tag stderr lines with
/// `[stderr] `).
///
/// The buffer holds bytes, not text, because a chunk can also end inside a
/// UTF-8 character: only a complete line is decoded.
fn buffer_lines(buffer: &mut Vec<u8>, chunk: &[u8], prefix: Option<&str>) -> Vec<String> {
    buffer.extend_from_slice(chunk);
    let Some(last_newline) = buffer.iter().rposition(|&b| b == b'\n') else {
        return Vec::new();
    };
    let lines = buffer[..last_newline]
        .split(|&b| b == b'\n')
        .map(|line| decode_line(line.strip_suffix(b"\r").unwrap_or(line), prefix))
        .collect();
    buffer.drain(..=last_newline);
    lines
}

/// Emit whatever remains in `buffer` as a single final line (no trailing
/// newline was ever received), then clear it. Called when the Docker stream
/// ends so a partial last line isn't silently dropped.
fn flush_trailing(buffer: &mut Vec<u8>, prefix: Option<&str>, tx: &broadcast::Sender<String>) {
    if buffer.is_empty() {
        return;
    }
    let _ = tx.send(decode_line(&std::mem::take(buffer), prefix));
}

fn decode_line(line: &[u8], prefix: Option<&str>) -> String {
    format!(
        "{}{}",
        prefix.unwrap_or_default(),
        String::from_utf8_lossy(line)
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engines::{DeploymentMode, EngineStatus, EngineType, MetricGroup};

    fn snapshot(endpoint: &str, container_id: Option<&str>) -> EngineSnapshot {
        EngineSnapshot {
            engine_type: EngineType::Vllm,
            endpoint: endpoint.to_string(),
            status: EngineStatus::Running,
            model: None,
            model_metadata_error: None,
            loaded_models: None,
            metric_groups: MetricGroup::all(),
            metrics_off: None,
            metrics_error: None,
            metrics: None,
            retained_since: None,
            sampled_at_ms: 0,
            recent_requests: Vec::new(),
            deployment_mode: match container_id {
                Some(_) => DeploymentMode::Docker,
                None => DeploymentMode::Native,
            },
            gpu_indexes: Vec::new(),
            pids: Vec::new(),
            container_id: container_id.map(str::to_string),
        }
    }

    /// With an engine endpoint given, only that engine's container matches.
    #[test]
    fn find_container_matches_selected_endpoint() {
        let snaps = vec![
            snapshot("http://localhost:8000", Some("aaa")),
            snapshot("http://localhost:8100", Some("bbb")),
        ];
        assert_eq!(
            find_container(&snaps, Some("http://localhost:8100")),
            Some("bbb".to_string())
        );
    }

    /// An unknown endpoint yields None — never another engine's logs.
    #[test]
    fn find_container_unknown_endpoint_yields_none() {
        let snaps = vec![snapshot("http://localhost:8000", Some("aaa"))];
        assert_eq!(find_container(&snaps, Some("http://localhost:9999")), None);
    }

    /// A selected engine without a container (native deployment) yields None
    /// rather than falling back to a different container.
    #[test]
    fn find_container_selected_native_engine_yields_none() {
        let snaps = vec![
            snapshot("http://localhost:8000", None),
            snapshot("http://localhost:8100", Some("bbb")),
        ];
        assert_eq!(find_container(&snaps, Some("http://localhost:8000")), None);
    }

    /// Without a selection, the first snapshot with a container id wins —
    /// native engines (no container) are skipped.
    #[test]
    fn find_container_default_picks_first_with_container() {
        let snaps = vec![
            snapshot("http://localhost:8000", None),
            snapshot("http://localhost:8100", Some("bbb")),
            snapshot("http://localhost:8200", Some("ccc")),
        ];
        assert_eq!(find_container(&snaps, None), Some("bbb".to_string()));
    }

    /// No containers at all → None.
    #[test]
    fn find_container_empty_state_yields_none() {
        assert_eq!(find_container(&[], None), None);
        assert_eq!(
            find_container(&[snapshot("http://localhost:8000", None)], None),
            None
        );
    }

    /// A finished stream deregisters itself, so a later connect gets a fresh
    /// channel instead of the dead one (restart-on-reconnect).
    #[tokio::test]
    async fn finished_stream_is_removed_from_registry() {
        // Bogus container id: the task fails fast (no such container / no
        // daemon), which is exactly the "stream died" path we want to observe.
        let mut rx = subscribe_container("test-nonexistent-container");
        // First message is an ERR from either the daemon connect or the log
        // stream; after that the task deregisters.
        let msg = tokio::time::timeout(std::time::Duration::from_secs(5), rx.recv())
            .await
            .expect("stream task should emit an error quickly")
            .expect("channel closed before error message");
        assert!(msg.starts_with("ERR:"), "expected error line, got: {msg}");
        // Poll until the registry entry is gone (deregistration runs after the
        // error send, so give it a moment).
        for _ in 0..50 {
            let gone = STREAMS
                .get()
                .map(|s| !s.lock().unwrap().contains_key("test-nonexistent-container"))
                .unwrap_or(false);
            if gone {
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        panic!("finished stream task did not deregister itself");
    }

    /// Every message a client receives for a container whose log stream
    /// delivers `frames` and then ends.
    async fn messages_for(frames: Vec<LogOutput>) -> Vec<String> {
        let (tx, mut rx) = broadcast::channel::<String>(16);
        let stream = futures_util::stream::iter(frames.into_iter().map(Ok));
        forward_log_frames(stream, "test", &tx).await;
        drop(tx);
        let mut messages = Vec::new();
        while let Ok(message) = rx.recv().await {
            messages.push(message);
        }
        messages
    }

    /// TTY output arrives in arbitrary chunks: several lines in one, and cuts
    /// inside a line, a character or a `\r\n`. Each line is still one message.
    #[tokio::test]
    async fn console_chunks_are_forwarded_as_whole_lines() {
        let chunks: [&[u8]; 6] = [
            b"one\r\ntwo\r\nthr",
            b"ee\r\nna\xc3",
            b"\xafve\r",
            b"\n\r\n50%\r100%\r\n",
            b"last ",
            b"words",
        ];
        let frames = chunks
            .map(|chunk| LogOutput::Console {
                message: chunk.into(),
            })
            .into();
        assert_eq!(
            messages_for(frames).await,
            [
                "one",
                "two",
                "three",
                "naïve",
                "",
                "50%\r100%",
                "last words",
                "LOG:Stream ended - container stopped",
            ]
        );
    }

    /// A complete line arriving in one frame is emitted immediately, and the
    /// buffer is left empty (no partial line retained).
    #[test]
    fn stdout_single_complete_line_is_emitted() {
        let mut buf = Vec::new();
        let lines = buffer_lines(&mut buf, b"hello world\n", None);
        assert_eq!(lines, vec!["hello world".to_string()]);
        assert!(buf.is_empty(), "no partial line should remain");
    }

    /// A line split across two frames is only emitted once the newline arrives.
    /// The first frame leaves a partial line buffered; the second completes it.
    #[test]
    fn stdout_split_line_is_buffered_until_newline() {
        let mut buf = Vec::new();

        // First frame: no newline yet -- nothing emitted, partial buffered.
        let lines = buffer_lines(&mut buf, b"partial", None);
        assert!(lines.is_empty(), "no complete line yet");
        assert_eq!(buf, b"partial");

        // Second frame: completes the line.
        let lines = buffer_lines(&mut buf, b" line\n", None);
        assert_eq!(lines, vec!["partial line".to_string()]);
        assert!(buf.is_empty());
    }

    /// Multiple complete lines in a single frame are all emitted, in order.
    #[test]
    fn stdout_multiple_lines_in_one_frame() {
        let mut buf = Vec::new();
        let lines = buffer_lines(&mut buf, b"a\nb\nc\n", None);
        assert_eq!(
            lines,
            vec!["a".to_string(), "b".to_string(), "c".to_string()]
        );
        assert!(buf.is_empty());
    }

    /// Stderr is buffered by lines the same way stdout is: a frame without a
    /// newline is retained, and each emitted line is tagged with the prefix.
    #[test]
    fn stderr_is_line_buffered_and_prefixed() {
        let mut buf = Vec::new();

        // Split stderr frame: no newline in the first chunk.
        let lines = buffer_lines(&mut buf, b"err ", Some("[stderr] "));
        assert!(lines.is_empty());
        assert_eq!(buf, b"err ");

        // Completing chunk emits the tagged line.
        let lines = buffer_lines(&mut buf, b"half\n", Some("[stderr] "));
        assert_eq!(lines, vec!["[stderr] err half".to_string()]);
        assert!(buf.is_empty());
    }

    /// A partial stdout line that never receives a trailing newline is flushed
    /// when the stream ends, so it is not silently lost.
    #[tokio::test]
    async fn trailing_partial_stdout_line_is_flushed_on_stream_end() {
        let (tx, mut rx) = broadcast::channel::<String>(16);
        let mut buf = Vec::new();

        // Buffer a partial line with no newline.
        let lines = buffer_lines(&mut buf, b"trailing partial", None);
        assert!(lines.is_empty());

        // Stream ends -> flush the leftover.
        flush_trailing(&mut buf, None, &tx);
        assert!(buf.is_empty());
        assert_eq!(rx.recv().await.unwrap(), "trailing partial");
    }

    /// A trailing partial stderr line is flushed with its prefix on stream end.
    #[tokio::test]
    async fn trailing_partial_stderr_line_is_flushed_with_prefix() {
        let (tx, mut rx) = broadcast::channel::<String>(16);
        let mut buf = Vec::new();

        let _ = buffer_lines(&mut buf, b"leftover stderr", Some("[stderr] "));
        flush_trailing(&mut buf, Some("[stderr] "), &tx);
        assert_eq!(rx.recv().await.unwrap(), "[stderr] leftover stderr");
    }

    /// `flush_trailing` on an empty buffer is a no-op (no spurious empty line).
    #[test]
    fn flush_trailing_empty_buffer_emits_nothing() {
        let (tx, mut rx) = broadcast::channel::<String>(16);
        let mut buf = Vec::new();
        flush_trailing(&mut buf, None, &tx);
        // No message should be available.
        assert!(
            rx.try_recv().is_err(),
            "flush of empty buffer must not emit a line"
        );
    }

    /// Mixed complete-and-partial frame: the complete line is emitted, the
    /// trailing partial is retained for the next chunk.
    #[test]
    fn stdout_complete_line_then_partial_in_same_frame() {
        let mut buf = Vec::new();
        let lines = buffer_lines(&mut buf, b"done\nstart of next", None);
        assert_eq!(lines, vec!["done".to_string()]);
        assert_eq!(buf, b"start of next");
    }
}
