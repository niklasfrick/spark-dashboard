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
use std::time::Duration;
use tokio::sync::{broadcast, Semaphore};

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

/// How long a client may take over each [`SEND_STEP`] bytes of a message. One
/// that takes nothing would otherwise keep its socket, and a visitor's place, for
/// as long as it likes.
const SEND_TIME: Duration = Duration::from_secs(30);

/// A long message gets more time, because a slow client is not a gone one. A
/// history of 350 KB may take three minutes. With 30 s for all of it, a page on a
/// link below 100 kbit/s would be cut off, reconnect and be cut off again. What is
/// asked for is 17 kbit/s, where one live snapshot takes 3 s.
const SEND_STEP: usize = 64 * 1024;

/// The longest message a client may send. None is of use here, and each is held in
/// memory until it is whole.
const MAX_RECEIVED: usize = 1024;

/// The feed a WebSocket route streams, and how many sockets it streams it to.
#[derive(Clone)]
pub struct Sockets {
    feed: Arc<MetricsFeed>,
    /// A permit per open socket.
    open: Arc<Semaphore>,
    /// A permit per history being gzipped.
    histories: Arc<Semaphore>,
}

impl Sockets {
    /// To as many clients as connect.
    pub fn unlimited(feed: Arc<MetricsFeed>) -> Self {
        Self::new(feed, Semaphore::MAX_PERMITS, Semaphore::MAX_PERMITS)
    }

    /// To at most `open` clients at once, and gzipping one history at a time,
    /// for clients that are strangers and can reconnect in a loop.
    pub fn capped(feed: Arc<MetricsFeed>, open: usize) -> Self {
        Self::new(feed, open, 1)
    }

    fn new(feed: Arc<MetricsFeed>, open: usize, histories: usize) -> Self {
        Self {
            feed,
            open: Arc::new(Semaphore::new(open)),
            histories: Arc::new(Semaphore::new(histories)),
        }
    }
}

pub async fn ws_handler(
    headers: HeaderMap,
    Query(params): Query<WsParams>,
    ws: WebSocketUpgrade,
    State(sockets): State<Sockets>,
) -> Response {
    if !same_origin(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let Ok(open) = sockets.open.clone().try_acquire_owned() else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    ws.max_message_size(MAX_RECEIVED)
        .max_frame_size(MAX_RECEIVED)
        .on_upgrade(move |socket| async move {
            handle_socket(socket, sockets, params.since).await;
            drop(open);
        })
        .into_response()
}

async fn handle_socket(mut socket: WebSocket, sockets: Sockets, since: Option<u64>) {
    let Sockets {
        feed, histories, ..
    } = sockets;
    // Subscribed before the history is read, so no snapshot falls between
    // them; one in both is the client's to drop, by its timestamp.
    let mut rx = feed.subscribe();
    tracing::debug!("WebSocket client connected");
    if let Some(since) = since {
        // Compressing fifteen minutes takes tens of milliseconds.
        let turn = tokio::select! {
            // Where there is no queue, a client is not read from at all.
            biased;
            turn = histories.acquire() => turn,
            () = closed(&mut socket) => return,
        };
        let history =
            tokio::task::spawn_blocking(move || gzip(feed.history_since(since).as_bytes())).await;
        // Before the send, which a client can make last minutes.
        drop(turn);
        let Ok(history) = history else { return };
        if !send(&mut socket, Message::Binary(history.into())).await {
            return;
        }
    }

    loop {
        match rx.recv().await {
            Ok(msg) => {
                if !send(&mut socket, Message::Text(msg.into())).await {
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

/// Sends `message`. `false` when the client is gone, or did not take it in time.
async fn send(socket: &mut WebSocket, message: Message) -> bool {
    let steps = 1 + message.clone().into_data().len() / SEND_STEP;
    let sending = tokio::time::timeout(SEND_TIME * steps as u32, socket.send(message));
    matches!(sending.await, Ok(Ok(())))
}

/// Returns once the client has closed `socket`. What it sends is dropped.
async fn closed(socket: &mut WebSocket) {
    while let Some(Ok(_)) = socket.recv().await {}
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
    use futures_util::{SinkExt, Stream, StreamExt};
    use std::io::Read;
    use tokio::io::{AsyncReadExt, AsyncWriteExt, DuplexStream};
    use tokio::sync::mpsc;
    use tokio_tungstenite::tungstenite;

    /// `/ws` streaming to `sockets`, served on a free port; its URL.
    async fn serve(sockets: Sockets) -> String {
        let app = axum::Router::new()
            .route("/ws", axum::routing::get(ws_handler))
            .with_state(sockets);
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
        let url = serve(Sockets::unlimited(feed.clone())).await;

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
        let url = serve(Sockets::unlimited(feed.clone())).await;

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

    /// A client that waits for its history has a socket open, and counts. The
    /// test takes the one turn there is at gzipping, so the client waits.
    #[tokio::test]
    async fn a_capped_route_counts_a_client_from_before_its_history_is_sent() {
        let feed = Arc::new(MetricsFeed::new(Duration::from_millis(500)));
        publish(&feed, 0);
        let sockets = Sockets::capped(feed, 1);
        let turn = sockets.histories.clone().try_acquire_owned().unwrap();
        let url = serve(sockets).await;

        let (mut first, _) = tokio_tungstenite::connect_async(format!("{url}?since=0"))
            .await
            .unwrap();
        assert!(next_frame(&mut first, Duration::from_millis(100))
            .await
            .is_none());
        let refused = tokio_tungstenite::connect_async(&url).await;
        let Err(tungstenite::Error::Http(answer)) = refused else {
            panic!("a second client was let in");
        };
        assert_eq!(answer.status(), 503);

        drop(turn);
        let frame = next_frame(&mut first, Duration::from_secs(5)).await;
        assert!(matches!(frame, Some(tungstenite::Message::Binary(_))));
    }

    /// Connections that never leave the process. The kernel's buffers and timers
    /// have no part in them, so a test can pause the clock and wait minutes.
    struct Pipes(mpsc::UnboundedReceiver<DuplexStream>);

    impl axum::serve::Listener for Pipes {
        type Io = DuplexStream;
        type Addr = ();

        async fn accept(&mut self) -> (DuplexStream, ()) {
            match self.0.recv().await {
                Some(pipe) => (pipe, ()),
                None => std::future::pending().await,
            }
        }

        fn local_addr(&self) -> std::io::Result<()> {
            Ok(())
        }
    }

    struct PipedServer(mpsc::UnboundedSender<DuplexStream>);

    impl PipedServer {
        fn new(sockets: Sockets) -> Self {
            let app = axum::Router::new()
                .route("/ws", axum::routing::get(ws_handler))
                .with_state(sockets);
            let (dial, dialed) = mpsc::unbounded_channel();
            tokio::spawn(async move { axum::serve(Pipes(dialed), app).await.unwrap() });
            Self(dial)
        }

        /// One end of a connection that holds 4 KB on its way in each direction.
        fn dial(&self) -> DuplexStream {
            let (ours, theirs) = tokio::io::duplex(4096);
            self.0.send(theirs).unwrap();
            ours
        }

        /// The WebSocket at `path`, or the status of the refusal.
        async fn connect(
            &self,
            path: &str,
        ) -> Result<tokio_tungstenite::WebSocketStream<DuplexStream>, u16> {
            open(self.dial(), path).await
        }
    }

    async fn open(
        pipe: DuplexStream,
        path: &str,
    ) -> Result<tokio_tungstenite::WebSocketStream<DuplexStream>, u16> {
        match tokio_tungstenite::client_async(format!("ws://piped{path}"), pipe).await {
            Ok((ws, _)) => Ok(ws),
            Err(tungstenite::Error::Http(answer)) => Err(answer.status().as_u16()),
            Err(err) => panic!("{err}"),
        }
    }

    /// `server`'s end of a link that carries 4 KB a second to the client.
    fn slow_link(server: DuplexStream) -> DuplexStream {
        let (client, end) = tokio::io::duplex(4096);
        let (mut from_server, mut to_server) = tokio::io::split(server);
        let (mut from_client, mut to_client) = tokio::io::split(end);
        tokio::spawn(async move { tokio::io::copy(&mut from_client, &mut to_server).await });
        tokio::spawn(async move {
            let mut carried = [0; 4096];
            while let Ok(n @ 1..) = from_server.read(&mut carried).await {
                if to_client.write_all(&carried[..n]).await.is_err() {
                    return;
                }
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
        });
        client
    }

    #[tokio::test(start_paused = true)]
    async fn a_client_that_reads_nothing_loses_its_place() {
        let feed = Arc::new(MetricsFeed::new(Duration::from_millis(500)));
        let server = PipedServer::new(Sockets::capped(feed.clone(), 1));
        let _idle = server.connect("/ws?since=0").await.unwrap();
        assert_eq!(server.connect("/ws").await.err(), Some(503));

        for at in 0..120 {
            publish(&feed, at * 500);
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
        assert_eq!(server.connect("/ws").await.err(), None);
    }

    /// Fifteen minutes are about 350 KB, which this link takes a minute and a
    /// half to carry. The client is slow and still there.
    #[tokio::test(start_paused = true)]
    async fn a_client_on_a_slow_link_gets_its_whole_history_and_stays() {
        let feed = Arc::new(MetricsFeed::new(Duration::from_millis(500)));
        let mut snapshot = demo::snapshot(0, 1, Vec::new());
        snapshot.disk.name = Some(noise(700_000));
        feed.publish(&snapshot);
        let history = feed.history_since(0);
        let server = PipedServer::new(Sockets::unlimited(feed.clone()));

        let mut ws = open(slow_link(server.dial()), "/ws?since=0").await.unwrap();
        let frame = next_frame(&mut ws, Duration::from_secs(600)).await;
        let Some(tungstenite::Message::Binary(gzipped)) = frame else {
            panic!("the history is one binary frame, got {frame:?}");
        };
        assert!(gzipped.len() > 340_000, "{} bytes", gzipped.len());
        let mut json = String::new();
        GzDecoder::new(&gzipped[..])
            .read_to_string(&mut json)
            .expect("gzip");
        assert!(json == history, "the history came whole");

        let live = publish(&feed, 500);
        let next = next_json(&mut ws, Duration::from_secs(60)).await.unwrap();
        assert_eq!(next["timestamp_ms"], live);
    }

    /// `length` hexadecimal digits, which gzip makes half as long.
    fn noise(length: usize) -> String {
        let mut state = 1_u64;
        let digit = |_| {
            state = state
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1);
            char::from_digit((state >> 60) as u32, 16).unwrap()
        };
        (0..length).map(digit).collect()
    }

    /// The test keeps the one turn there is at gzipping, so nothing but the
    /// client's own end can give the place back.
    #[tokio::test(start_paused = true)]
    async fn a_client_that_leaves_before_its_history_gives_its_place_back() {
        let feed = Arc::new(MetricsFeed::new(Duration::from_millis(500)));
        let sockets = Sockets::capped(feed, 1);
        let _turn = sockets.histories.clone().try_acquire_owned().unwrap();
        let server = PipedServer::new(sockets);

        let gone = server.connect("/ws?since=0").await.unwrap();
        drop(gone);
        tokio::time::sleep(Duration::from_secs(1)).await;
        let mut closing = server.connect("/ws?since=0").await.expect("a free place");
        closing.close(None).await.unwrap();
        tokio::time::sleep(Duration::from_secs(1)).await;
        assert_eq!(server.connect("/ws").await.err(), None);
    }

    /// What a client sends while it waits would be kept in memory, for every
    /// client that waits.
    #[tokio::test(start_paused = true)]
    async fn a_client_that_waits_and_sends_much_is_let_go() {
        let feed = Arc::new(MetricsFeed::new(Duration::from_millis(500)));
        let sockets = Sockets::capped(feed, 1);
        let _turn = sockets.histories.clone().try_acquire_owned().unwrap();
        let server = PipedServer::new(sockets);

        let mut talker = server.connect("/ws?since=0").await.unwrap();
        let _ = talker.send(tungstenite::Message::Ping("ping".into())).await;
        tokio::time::sleep(Duration::from_secs(1)).await;
        assert_eq!(server.connect("/ws").await.err(), Some(503));

        let much = tungstenite::Message::Binary(vec![0; 1024 * 1024].into());
        let sent = tokio::time::timeout(Duration::from_secs(1), talker.send(much)).await;
        assert!(!matches!(sent, Ok(Ok(()))), "the server took it all");
        assert_eq!(server.connect("/ws").await.err(), None);
    }
}
