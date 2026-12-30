//! The public dashboard: a second dashboard on a port of its own
//! (`--public-port`), which visitors look at and nobody can change there.
//!
//! The operator edits it through the private listener, which serves the same
//! document and the same feed next to its own (`server.rs`). The public
//! listener names every route it serves, and none of them writes. Its state,
//! [`PublicDashboard`], leads to nothing private.

mod listener;
mod snapshot;

use crate::config_store::{ConfigStore, Public};
use crate::feed::MetricsFeed;
use crate::metrics::MetricsSnapshot;
use crate::server::{embedded_file, get_document, FrontendAssets, SHELL};
use crate::ws::{ws_handler, Sockets};
use axum::http::header::CONNECTION;
use axum::http::{HeaderValue, StatusCode, Uri};
use axum::middleware::map_response;
use axum::response::{Html, IntoResponse, Response};
use axum::routing::get;
use axum::Router;
use listener::CappedListener;
use std::io;
use std::sync::Arc;
use std::time::Duration;
use tokio::net::TcpListener;

/// How many visitors can watch at once. One more is refused with a 503. At two
/// snapshots of 6 KB a second each, this many take about 10 Mbit/s.
const MAX_VISITORS: usize = 100;

/// How many connections the public port holds open at once. The rest wait. It is
/// one for each of the [`MAX_VISITORS`], and 156 for pages that load, at up to six
/// each. A connection is a file descriptor, and one more while the document is read
/// for it. So these are at most half of the 1024 that systemd allows the process.
/// With none left, the private dashboard could accept nobody.
const MAX_CONNECTIONS: usize = 256;

/// Everything the public listener serves from. It exists only while
/// `--public-port` is set.
#[derive(Clone)]
pub struct PublicDashboard {
    pub port: u16,
    pub feed: PublicFeed,
    pub config: Arc<ConfigStore<Public>>,
}

/// A feed that holds public snapshots only: whatever is published to it is
/// projected first ([`snapshot::public`]).
#[derive(Clone)]
pub struct PublicFeed(Arc<MetricsFeed>);

impl PublicFeed {
    pub fn new(poll_interval: Duration) -> Self {
        Self(Arc::new(MetricsFeed::new(poll_interval)))
    }

    pub fn publish(&self, snapshot: MetricsSnapshot) {
        self.0.publish(&snapshot::public(snapshot));
    }

    pub fn snapshots(&self) -> Arc<MetricsFeed> {
        self.0.clone()
    }
}

/// Serves `dashboard` on `listener`.
pub async fn serve(listener: TcpListener, dashboard: PublicDashboard) -> io::Result<()> {
    let listener = CappedListener::new(listener, MAX_CONNECTIONS);
    axum::serve(listener, create_router(dashboard)).await
}

/// The public listener's routes. A path not named here is a 404, and so is a
/// file that is not embedded: there is no fallback to the app shell.
fn create_router(dashboard: PublicDashboard) -> Router {
    let visitors = Sockets::capped(dashboard.feed.snapshots(), MAX_VISITORS);
    let mut router = Router::new()
        .route("/", get(app_shell))
        .route("/pages/{id}", get(app_shell))
        .route("/pages/{id}/{slug}", get(app_shell))
        .route(
            "/api/dashboard",
            get(get_document).with_state(dashboard.config),
        );
    // A route per file, so that a path has to equal a file's name. A lookup by
    // path would find the private shell at `/./index.html` in a debug build.
    for file in FrontendAssets::iter().filter(|file| file != SHELL) {
        router = router.route(&format!("/{file}"), get(asset));
    }
    router
        .layer(map_response(close_connection))
        .route("/ws", get(ws_handler).with_state(visitors))
}

/// A browser would otherwise keep the five connections it loaded the page on for
/// minutes, and some forty visitors would hold all [`MAX_CONNECTIONS`].
async fn close_connection(mut answer: Response) -> Response {
    let close = HeaderValue::from_static("close");
    answer.headers_mut().insert(CONNECTION, close);
    answer
}

/// The embedded file whose route `uri` matched.
async fn asset(uri: Uri) -> Response {
    embedded_file(uri.path().trim_start_matches('/'))
        .unwrap_or_else(|| StatusCode::NOT_FOUND.into_response())
}

async fn app_shell() -> Response {
    let shell = FrontendAssets::get(SHELL)
        .and_then(|file| public_shell(std::str::from_utf8(&file.data).ok()?));
    match shell {
        Some(shell) => Html(shell).into_response(),
        None => {
            tracing::error!(
                "the embedded {SHELL} has no site marker; the public dashboard cannot be shown"
            );
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        }
    }
}

/// Tells the app which dashboard it is, as `frontend/index.html` has it.
const PRIVATE_SITE: &str = r#"<meta name="spark-dashboard-site" content="private" />"#;
const PUBLIC_SITE: &str = r#"<meta name="spark-dashboard-site" content="public" />"#;

/// The app shell of the public dashboard, made from the private one. `None`
/// when `shell` does not have the site marker exactly once.
fn public_shell(shell: &str) -> Option<String> {
    let (before, after) = shell.split_once(PRIVATE_SITE)?;
    (!after.contains(PRIVATE_SITE)).then(|| [before, PUBLIC_SITE, after].concat())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config_store::Private;
    use crate::engines::demo::vllm_metrics;
    use crate::engines::retention::Retention;
    use crate::engines::{
        DeploymentMode, EngineSnapshot, EngineStatus, EngineType, LoadedModel, MetricGroup,
        ModelInfo,
    };
    use crate::feed::Feeds;
    use crate::metrics::demo;
    use flate2::read::GzDecoder;
    use futures_util::StreamExt;
    use reqwest::Method;
    use std::io::Read;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio_tungstenite::tungstenite::{self, client::IntoClientRequest};

    const PUBLIC_PORT_HEADER: &str = "x-spark-dashboard-public-port";
    const PORT: u16 = 3001;

    /// Both listeners of one instance, over one state directory.
    struct Instance {
        private: String,
        public: String,
        feeds: Feeds,
        state_dir: tempfile::TempDir,
    }

    async fn free_port() -> (TcpListener, String) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap().to_string();
        (listener, addr)
    }

    async fn serve(router: Router) -> String {
        let (listener, addr) = free_port().await;
        tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        addr
    }

    async fn private_router(
        state_dir: &std::path::Path,
        feed: Arc<MetricsFeed>,
        public: Option<PublicDashboard>,
    ) -> Router {
        crate::server::create_router(crate::server::AppState {
            feed,
            config: Arc::new(ConfigStore::<Private>::new(state_dir).await),
            retention: Retention::in_memory(),
            public,
        })
    }

    async fn instance() -> Instance {
        instance_holding(MAX_CONNECTIONS).await
    }

    /// An instance whose public listener holds `connections` open at most.
    async fn instance_holding(connections: usize) -> Instance {
        let state_dir = tempfile::tempdir().unwrap();
        let interval = Duration::from_millis(500);
        let dashboard = PublicDashboard {
            port: PORT,
            feed: PublicFeed::new(interval),
            config: Arc::new(ConfigStore::new(state_dir.path()).await),
        };
        let feeds = Feeds {
            private: Arc::new(MetricsFeed::new(interval)),
            public: Some(dashboard.feed.clone()),
        };
        let private = private_router(
            state_dir.path(),
            feeds.private.clone(),
            Some(dashboard.clone()),
        );
        let (listener, public) = free_port().await;
        let listener = CappedListener::new(listener, connections);
        let router = create_router(dashboard);
        tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        Instance {
            private: serve(private.await).await,
            public,
            feeds,
            state_dir,
        }
    }

    async fn send(method: Method, base: &str, path: &str, body: &str) -> reqwest::Response {
        reqwest::Client::new()
            .request(method, format!("http://{base}{path}"))
            .body(body.to_string())
            .send()
            .await
            .unwrap()
    }

    /// The answer to a request whose `target` goes out as it is written, where
    /// an HTTP client would resolve its dots first.
    async fn raw(base: &str, method: &str, target: &str) -> String {
        let mut stream = tokio::net::TcpStream::connect(base).await.unwrap();
        let request =
            format!("{method} {target} HTTP/1.1\r\nHost: {base}\r\nConnection: close\r\n\r\n");
        stream.write_all(request.as_bytes()).await.unwrap();
        let mut answer = Vec::new();
        stream.read_to_end(&mut answer).await.unwrap();
        String::from_utf8_lossy(&answer).into_owned()
    }

    #[tokio::test]
    async fn the_public_listener_answers_nothing_but_its_own_routes() {
        let on = instance().await;
        send(Method::PUT, &on.private, "/api/dashboard", "private-doc").await;
        send(
            Method::PUT,
            &on.private,
            "/api/public-dashboard",
            "public-doc",
        )
        .await;

        let refused = [
            ("PUT", "/api/dashboard", 405),
            ("DELETE", "/api/dashboard", 405),
            ("POST", "/api/dashboard", 405),
            ("GET", "/api/public-dashboard", 404),
            ("PUT", "/api/public-dashboard", 404),
            ("DELETE", "/api/public-dashboard", 404),
            (
                "DELETE",
                "/api/retention?engine_type=Vllm&endpoint=http://127.0.0.1:8000",
                404,
            ),
            ("GET", "/api/retention", 404),
            ("GET", "/api", 404),
            ("GET", "/api/", 404),
            ("GET", "/api/nope", 404),
            ("GET", "/ws/public", 404),
            ("GET", "/ws/logs", 404),
            ("GET", "/healthz", 404),
            ("GET", "/nope", 404),
            ("GET", "/pages", 404),
            ("GET", "/pages/a/b/c", 404),
            ("POST", "/", 405),
            ("GET", "/index.html", 404),
            ("GET", "//index.html", 404),
            ("GET", "/./index.html", 404),
            ("GET", "/../index.html", 404),
            ("GET", "/assets/../index.html", 404),
            ("GET", "/index%2ehtml", 404),
            ("GET", "/%2e%2e/index.html", 404),
            ("GET", "/assets/..%2findex.html", 404),
            ("GET", "/..%5cindex.html", 404),
            ("GET", "/../../Cargo.toml", 404),
            ("GET", "/..%2f..%2fCargo.toml", 404),
            ("GET", "/../../../../../../../../etc/hostname", 404),
            ("GET", "http://elsewhere/index.html", 404),
        ];
        for (method, target, status) in refused {
            let answer = raw(&on.public, method, target).await;
            assert!(
                answer.starts_with(&format!("HTTP/1.1 {status} ")),
                "{method} {target} should be a {status}: {answer}"
            );
            let (_, body) = answer.split_once("\r\n\r\n").unwrap();
            assert_eq!(body, "", "{method} {target}");
        }

        let kept = send(Method::GET, &on.private, "/api/dashboard", "").await;
        assert_eq!(kept.text().await.unwrap(), "private-doc");
        let kept = send(Method::GET, &on.private, "/api/public-dashboard", "").await;
        assert_eq!(kept.text().await.unwrap(), "public-doc");
    }

    #[tokio::test]
    async fn the_public_listener_serves_the_embedded_files() {
        let on = instance().await;
        for file in FrontendAssets::iter().filter(|file| file != SHELL) {
            let answer = send(Method::GET, &on.public, &format!("/{file}"), "").await;
            assert_eq!(answer.status(), 200, "{file}");
            let embedded = FrontendAssets::get(&file).unwrap().data;
            assert_eq!(answer.bytes().await.unwrap(), embedded[..], "{file}");
        }
    }

    /// The embedded shell can be a stub without the marker: then the pages
    /// are an error, and still not the private shell.
    #[tokio::test]
    async fn the_public_pages_are_the_public_shell_or_an_error() {
        let on = instance().await;
        let embedded = FrontendAssets::get(SHELL).expect("an app shell").data;
        let expected = public_shell(std::str::from_utf8(&embedded).unwrap());
        for page in ["/", "/pages/a1", "/pages/a1/overview"] {
            let answer = send(Method::GET, &on.public, page, "").await;
            let status = if expected.is_some() { 200 } else { 500 };
            assert_eq!(answer.status(), status, "{page}");
            let body = answer.text().await.unwrap();
            assert_eq!(body, expected.clone().unwrap_or_default(), "{page}");
            assert!(!body.contains(PRIVATE_SITE), "{page}");
        }
    }

    #[test]
    fn the_shell_says_public_and_is_otherwise_unchanged() {
        let shell = |marker: &str| format!("<head>\n    {marker}\n  </head><body></body>");
        assert_eq!(public_shell(&shell(PRIVATE_SITE)), Some(shell(PUBLIC_SITE)));
    }

    #[test]
    fn a_shell_without_exactly_one_marker_is_refused() {
        let reworded = r#"<meta name="spark-dashboard-site" content="private">"#;
        for shell in [
            "",
            "<head></head>",
            reworded,
            PUBLIC_SITE,
            &PRIVATE_SITE.repeat(2),
        ] {
            assert_eq!(public_shell(shell), None, "{shell}");
        }
    }

    /// The document at `path`, `None` when the answer is that there is none.
    async fn document(base: &str, path: &str) -> Option<String> {
        let answer = send(Method::GET, base, path, "").await;
        match answer.status().as_u16() {
            200 => Some(answer.text().await.unwrap()),
            204 => None,
            status => panic!("GET {path} answered {status}"),
        }
    }

    #[tokio::test]
    async fn the_public_and_the_private_document_never_mix() {
        let on = instance().await;
        // What the operator reads of each, and what a visitor reads.
        let all = || async {
            [
                document(&on.private, "/api/dashboard").await,
                document(&on.private, "/api/public-dashboard").await,
                document(&on.public, "/api/dashboard").await,
            ]
        };
        let some = |text: &str| Some(text.to_string());
        assert_eq!(all().await, [None, None, None]);

        send(Method::PUT, &on.private, "/api/dashboard", "mine").await;
        assert_eq!(all().await, [some("mine"), None, None]);

        send(Method::PUT, &on.private, "/api/public-dashboard", "theirs").await;
        assert_eq!(all().await, [some("mine"), some("theirs"), some("theirs")]);
        let stored = |file| std::fs::read_to_string(on.state_dir.path().join(file)).unwrap();
        assert_eq!(stored("dashboards.json"), "mine");
        assert_eq!(stored("public-dashboard.json"), "theirs");

        send(Method::DELETE, &on.private, "/api/dashboard", "").await;
        assert_eq!(all().await, [None, some("theirs"), some("theirs")]);

        send(Method::PUT, &on.private, "/api/dashboard", "mine").await;
        send(Method::DELETE, &on.private, "/api/public-dashboard", "").await;
        assert_eq!(all().await, [some("mine"), None, None]);
    }

    #[tokio::test]
    async fn the_operator_is_told_the_public_port_and_a_visitor_is_told_nothing() {
        let on = instance().await;
        for path in ["/api/dashboard", "/api/public-dashboard"] {
            for method in [Method::GET, Method::PUT, Method::DELETE] {
                let answer = send(method.clone(), &on.private, path, "{}").await;
                let port = &answer.headers()[PUBLIC_PORT_HEADER];
                assert_eq!(port, "3001", "{method} {path}");
            }
        }

        let answer = send(Method::GET, &on.public, "/api/dashboard", "").await;
        let ours = |name: &str| name.starts_with("x-spark-dashboard");
        assert!(!answer.headers().keys().any(|name| ours(name.as_str())));
    }

    #[tokio::test]
    async fn without_a_public_dashboard_the_private_listener_has_no_trace_of_it() {
        let state_dir = tempfile::tempdir().unwrap();
        let feed = Arc::new(MetricsFeed::new(Duration::from_millis(500)));
        let off = serve(private_router(state_dir.path(), feed, None).await).await;

        let answer = send(Method::GET, &off, "/api/dashboard", "").await;
        assert_eq!(answer.status(), 204);
        assert!(!answer.headers().contains_key(PUBLIC_PORT_HEADER));
        for method in [Method::GET, Method::PUT, Method::DELETE] {
            let answer = send(method, &off, "/api/public-dashboard", "{}").await;
            assert_eq!(answer.status(), 404);
        }
        let refused = tokio_tungstenite::connect_async(format!("ws://{off}/ws/public")).await;
        assert!(refused.is_err(), "there is no public feed to open");
    }

    /// A snapshot with something to hide in every field that can hold it.
    fn telling_snapshot(at: u64) -> MetricsSnapshot {
        let address = "http://operator:hunter2@10.77.3.9:8000";
        let path = "/home/operator/models/a-model.gguf";
        let engine = EngineSnapshot {
            engine_type: EngineType::LlamaCpp,
            endpoint: address.into(),
            status: EngineStatus::Error(format!("GET {address}/health timed out")),
            model: Some(ModelInfo {
                served_name: Some(path.into()),
                root: Some(path.into()),
                ..ModelInfo::named(path)
            }),
            model_metadata_error: None,
            loaded_models: Some(vec![LoadedModel {
                name: "registry.internal:5000/operator/b-model:7b".into(),
                official_name: None,
                parameter_size: None,
                quantization: None,
                size_bytes: 0,
                vram_bytes: 0,
                context_length: None,
                expires_at: Some("2026-10-16T10:54:20.322299928+02:00".into()),
                hf_org: None,
                avatar_url: None,
            }]),
            metric_groups: MetricGroup::all(),
            metrics_off: None,
            metrics_error: None,
            metrics: Some(vllm_metrics(at)),
            retained_since: None,
            sampled_at_ms: 0,
            recent_requests: Vec::new(),
            deployment_mode: DeploymentMode::Docker,
            gpu_indexes: Vec::new(),
            pids: vec![48_213],
            container_id: Some("c0ffee5ca1ab1e".into()),
        };
        let mut snapshot = demo::snapshot(at, 1, vec![engine]);
        snapshot.disk.name = Some("operator@nas.internal:/srv/models".into());
        snapshot.network.name = Some("enx00e04c680001".into());
        snapshot
    }

    /// The history a client of `url` gets, and the snapshot after it.
    async fn history_and_live(on: &Instance, url: String) -> [String; 2] {
        let (mut ws, _) = tokio_tungstenite::connect_async(format!("{url}?since=0"))
            .await
            .unwrap();
        let gzipped = ws.next().await.unwrap().unwrap().into_data();
        let mut history = String::new();
        GzDecoder::new(&gzipped[..])
            .read_to_string(&mut history)
            .unwrap();
        on.feeds.publish(telling_snapshot(500));
        let live = ws.next().await.unwrap().unwrap();
        [history, live.to_text().unwrap().to_string()]
    }

    #[tokio::test]
    async fn no_address_or_path_is_in_the_public_feed_or_its_history() {
        let on = instance().await;
        on.feeds.publish(telling_snapshot(0));
        let secrets = [
            "10.77.3.9",
            "hunter2",
            "operator",
            "/home",
            "/srv",
            "internal",
            "00e04c680001",
            "48213",
            "c0ffee5ca1ab1e",
            // The host's time zone.
            "+02:00",
        ];

        for url in [
            format!("ws://{}/ws", on.public),
            // The feed the operator arranges the public dashboard over.
            format!("ws://{}/ws/public", on.private),
        ] {
            for text in history_and_live(&on, url).await {
                for secret in secrets {
                    assert!(!text.contains(secret), "{secret} is in {text}");
                }
                for shown in ["engine-d04b438e", "a-model.gguf", "b-model:7b"] {
                    assert!(text.contains(shown), "{shown} is not in {text}");
                }
                assert!(text.contains("\"tokens_per_sec\":"), "the figures stay");
            }
        }

        for text in history_and_live(&on, format!("ws://{}/ws", on.private)).await {
            assert!(text.contains("operator:hunter2@10.77.3.9:8000"));
        }
    }

    #[tokio::test]
    async fn the_public_feed_is_refused_to_a_page_of_another_origin() {
        let on = instance().await;
        let status = |origin: String| {
            let mut request = format!("ws://{}/ws", on.public)
                .into_client_request()
                .unwrap();
            request
                .headers_mut()
                .insert("origin", origin.parse().unwrap());
            async {
                match tokio_tungstenite::connect_async(request).await {
                    Ok((_, answer)) => answer.status().as_u16(),
                    Err(tungstenite::Error::Http(answer)) => answer.status().as_u16(),
                    Err(err) => panic!("{err}"),
                }
            }
        };
        assert_eq!(status("https://evil.example".into()).await, 403);
        assert_eq!(status(format!("http://{}", on.public)).await, 101);
    }

    #[tokio::test]
    async fn one_visitor_too_many_is_refused_until_another_leaves() {
        let on = instance().await;
        let url = format!("ws://{}/ws", on.public);
        let mut visitors = Vec::new();
        for _ in 0..MAX_VISITORS {
            let (visitor, _) = tokio_tungstenite::connect_async(&url).await.unwrap();
            visitors.push(visitor);
        }
        let status = || async {
            match tokio_tungstenite::connect_async(&url).await {
                Ok(_) => 101,
                Err(tungstenite::Error::Http(answer)) => answer.status().as_u16(),
                Err(err) => panic!("{err}"),
            }
        };
        assert_eq!(status().await, 503);
        let operator = format!("ws://{}/ws/public", on.private);
        assert!(tokio_tungstenite::connect_async(operator).await.is_ok());

        visitors.pop();
        // The server notices as it sends: the next snapshots make room.
        let let_in = async {
            while status().await != 101 {
                on.feeds.publish(demo::snapshot(0, 1, Vec::new()));
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        };
        let let_in = tokio::time::timeout(Duration::from_secs(5), let_in).await;
        assert!(
            let_in.is_ok(),
            "the place of the visitor who left stays taken"
        );
    }

    /// Whoever holds every connection there is keeps other visitors out, and
    /// nobody else.
    #[tokio::test]
    async fn open_connections_can_fill_the_public_port_and_not_the_private_one() {
        let on = instance_holding(2).await;
        let idle = tokio::net::TcpStream::connect(&on.public).await.unwrap();
        let feed = format!("ws://{}/ws", on.public);
        let _visitor = tokio_tungstenite::connect_async(feed).await.unwrap();

        let visit = tokio::spawn({
            let public = on.public.clone();
            async move { raw(&public, "GET", "/api/dashboard").await }
        });
        let saved = send(Method::PUT, &on.private, "/api/public-dashboard", "new").await;
        assert_eq!(saved.status(), 204);
        let alive = send(Method::GET, &on.private, "/healthz", "").await;
        assert_eq!(alive.status(), 200);
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert!(!visit.is_finished(), "a third connection was served");

        drop(idle);
        let answer = tokio::time::timeout(Duration::from_secs(5), visit).await;
        let answer = answer.expect("the place that is free").unwrap();
        assert!(answer.ends_with("\r\n\r\nnew"), "{answer}");
    }

    #[tokio::test]
    async fn a_connection_is_closed_after_its_answer() {
        let on = instance().await;
        let file = FrontendAssets::iter().next().expect("an embedded file");
        for path in ["/", "/api/dashboard", "/nope", &format!("/{file}")] {
            let mut stream = tokio::net::TcpStream::connect(&on.public).await.unwrap();
            let request = format!("GET {path} HTTP/1.1\r\nHost: {}\r\n\r\n", on.public);
            stream.write_all(request.as_bytes()).await.unwrap();
            let mut answer = Vec::new();
            let closed = stream.read_to_end(&mut answer);
            let closed = tokio::time::timeout(Duration::from_secs(5), closed).await;
            assert!(closed.is_ok(), "{path} keeps its connection");
            assert!(answer.starts_with(b"HTTP/1.1 "), "{path}");
        }
    }

    /// Under `--demo`, too, the public feed is filled.
    #[tokio::test]
    async fn the_demo_fills_both_feeds() {
        let on = instance().await;
        let public = on.feeds.public.clone().unwrap();
        let private = on.feeds.private.clone();
        let start = std::time::Instant::now();
        let collector = tokio::spawn(demo::collector(on.feeds, 5, 1, Arc::default(), start));
        let filled = async {
            while public.snapshots().history_since(0) == "[]" || private.history_since(0) == "[]" {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        };
        let filled = tokio::time::timeout(Duration::from_secs(5), filled).await;
        collector.abort();
        assert!(filled.is_ok(), "a feed stayed empty");
    }
}
