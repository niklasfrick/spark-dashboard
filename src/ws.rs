use crate::feed::MetricsFeed;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Query, State};
use axum::http::header::{HOST, ORIGIN};
use axum::http::{HeaderMap, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use flate2::write::GzEncoder;
use flate2::Compression;
use std::io::Write;
use std::sync::Arc;
use tokio::sync::broadcast;

/// Browsers send `Origin` on a WebSocket handshake but apply no CORS to it, so
/// without this check any page open on a LAN machine could read the stream.
/// Clients that send no `Origin` (curl, native tools) are not browsers and pass.
/// Only host and port are compared: a TLS-terminating proxy changes the scheme.
pub fn same_origin(headers: &HeaderMap) -> bool {
    let Some(origin) = headers.get(ORIGIN) else {
        return true;
    };
    let origin_authority = origin
        .to_str()
        .ok()
        .and_then(|o| o.parse::<Uri>().ok())
        .filter(|uri| uri.scheme().is_some())
        .and_then(|uri| uri.authority().map(|a| a.as_str().to_owned()));
    let host = headers.get(HOST).and_then(|h| h.to_str().ok());
    matches!((origin_authority, host), (Some(o), Some(h)) if o.eq_ignore_ascii_case(h))
}

/// `/ws?since=<ms>` asks for the history first: one binary frame holding the
/// gzip of a JSON array of the kept snapshots stamped after `since`, oldest
/// first (`0` for all of them), then the live snapshots one text frame each.
/// Without `since` only the live snapshots come, as they always have.
#[derive(serde::Deserialize)]
pub struct WsParams {
    since: Option<u64>,
}

pub async fn ws_handler(
    headers: HeaderMap,
    Query(params): Query<WsParams>,
    ws: WebSocketUpgrade,
    State(feed): State<Arc<MetricsFeed>>,
) -> Response {
    if !same_origin(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    ws.on_upgrade(move |socket| handle_socket(socket, feed, params.since))
        .into_response()
}

async fn handle_socket(mut socket: WebSocket, feed: Arc<MetricsFeed>, since: Option<u64>) {
    // Subscribed before the history is read, so no snapshot falls between
    // them; one in both is the client's to drop, by its timestamp.
    let mut rx = feed.subscribe();
    tracing::debug!("WebSocket client connected");
    if let Some(since) = since {
        // Compressing fifteen minutes takes tens of milliseconds.
        let kept = feed.clone();
        let history =
            tokio::task::spawn_blocking(move || gzip(kept.history_since(since).as_bytes())).await;
        let Ok(history) = history else { return };
        if socket.send(Message::Binary(history.into())).await.is_err() {
            return;
        }
    }

    loop {
        match rx.recv().await {
            Ok(msg) => {
                if socket.send(Message::Text(msg.into())).await.is_err() {
                    tracing::debug!("WebSocket client disconnected");
                    break;
                }
            }
            Err(broadcast::error::RecvError::Lagged(n)) => {
                tracing::warn!("WebSocket client lagged, skipped {} messages", n);
                continue;
            }
            Err(broadcast::error::RecvError::Closed) => {
                tracing::info!("Broadcast channel closed, shutting down WebSocket");
                break;
            }
        }
    }
}

/// `bytes`, gzipped. Fifteen minutes of snapshots differ little from one to
/// the next, so they shrink about 35 times: 12 MB to a third of a megabyte,
/// which is what a page on a slow link waits for before its charts appear.
fn gzip(bytes: &[u8]) -> Vec<u8> {
    let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
    encoder
        .write_all(bytes)
        .expect("writing to a Vec cannot fail");
    encoder.finish().expect("writing to a Vec cannot fail")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::metrics::demo;
    use flate2::read::GzDecoder;
    use futures_util::{Stream, StreamExt};
    use std::io::Read;
    use std::time::Duration;
    use tokio_tungstenite::tungstenite;

    /// `/ws` on `feed`, served on a free port; its URL.
    async fn serve(feed: Arc<MetricsFeed>) -> String {
        let app = axum::Router::new()
            .route("/ws", axum::routing::get(ws_handler))
            .with_state(feed);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        format!("ws://{addr}/ws")
    }

    type Client = dyn Stream<Item = Result<tungstenite::Message, tungstenite::Error>> + Unpin;

    /// The next frame, or `None` if none comes within `wait`.
    async fn next_frame(ws: &mut Client, wait: Duration) -> Option<tungstenite::Message> {
        Some(tokio::time::timeout(wait, ws.next()).await.ok()??.unwrap())
    }

    /// The next text frame, parsed, or `None` if none comes within `wait`.
    async fn next_json(ws: &mut Client, wait: Duration) -> Option<serde_json::Value> {
        let frame = next_frame(ws, wait).await?;
        Some(serde_json::from_str(frame.to_text().expect("a text frame")).unwrap())
    }

    /// The demo snapshot `at` ms in, published on `feed`; its timestamp.
    fn publish(feed: &MetricsFeed, at: u64) -> u64 {
        feed.publish(&demo::snapshot(at, 1, Vec::new()));
        demo::DEMO_EPOCH_MS + at
    }

    #[tokio::test]
    async fn a_client_that_asks_gets_the_history_after_its_newest_first_then_live() {
        let feed = Arc::new(MetricsFeed::new(Duration::from_millis(500)));
        let kept: Vec<u64> = [0, 500, 1_000].map(|at| publish(&feed, at)).into();
        let url = serve(feed.clone()).await;

        let (mut ws, _) = tokio_tungstenite::connect_async(format!("{url}?since={}", kept[0]))
            .await
            .unwrap();
        let frame = next_frame(&mut ws, Duration::from_secs(5)).await.unwrap();
        let tungstenite::Message::Binary(gzipped) = frame else {
            panic!("the history is one binary frame, got {frame:?}");
        };
        let mut json = String::new();
        GzDecoder::new(&gzipped[..])
            .read_to_string(&mut json)
            .expect("gzip");
        let history: serde_json::Value = serde_json::from_str(&json).unwrap();
        let stamps: Vec<u64> = history
            .as_array()
            .expect("the history is one array")
            .iter()
            .map(|s| s["timestamp_ms"].as_u64().unwrap())
            .collect();
        assert_eq!(stamps, kept[1..]);

        let live = publish(&feed, 1_500);
        let next = next_json(&mut ws, Duration::from_secs(5)).await.unwrap();
        assert_eq!(next["timestamp_ms"], live);
    }

    /// A client that predates the history, or does not want it, sees the
    /// live snapshots only, as before.
    #[tokio::test]
    async fn a_client_that_does_not_ask_gets_the_live_snapshots_only() {
        let feed = Arc::new(MetricsFeed::new(Duration::from_millis(500)));
        let kept = publish(&feed, 0);
        let url = serve(feed.clone()).await;

        let (mut ws, _) = tokio_tungstenite::connect_async(url).await.unwrap();
        // The socket may open before it is subscribed: publish until a
        // snapshot comes through.
        let mut at = 500;
        let first = loop {
            publish(&feed, at);
            if let Some(frame) = next_json(&mut ws, Duration::from_millis(100)).await {
                break frame;
            }
            at += 500;
        };
        assert!(first.is_object(), "a snapshot, not the history");
        assert!(first["timestamp_ms"].as_u64().unwrap() > kept);
    }
}
