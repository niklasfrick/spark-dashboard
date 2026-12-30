use axum::body::Bytes;
use axum::extract::rejection::QueryRejection;
use axum::extract::{DefaultBodyLimit, FromRef, Query, State};
use axum::http::header::CONTENT_TYPE;
use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode};
use axum::middleware::map_response;
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, MethodRouter};
use axum::Router;
use rust_embed::Embed;
use std::sync::Arc;

use crate::config_store::{ConfigStore, Document, Private, MAX_DOCUMENT_BYTES};
use crate::engines::retention::Retention;
use crate::engines::EngineType;
use crate::feed::MetricsFeed;
use crate::public::PublicDashboard;

#[derive(Embed)]
#[folder = "frontend/dist"]
pub(crate) struct FrontendAssets;

/// The app shell among the [`FrontendAssets`].
pub(crate) const SHELL: &str = "index.html";

/// Reports that the dashboard configuration cannot be saved, so the client can
/// show its read-only banner *before* the operator arranges panels and tries.
/// Sent on every configuration response; the document itself has to come back
/// byte-identical, so the status cannot ride along in the body.
const READ_ONLY_HEADER: &str = "x-spark-dashboard-read-only";

/// The port the public dashboard is served on. On the answers about either
/// document while there is a public dashboard, and absent while there is none.
const PUBLIC_PORT_HEADER: &str = "x-spark-dashboard-public-port";

/// Everything the router's handlers need. The metrics feed is reachable
/// through [`FromRef`], so `/ws` extracts `State<Arc<MetricsFeed>>` alone.
#[derive(Clone)]
pub struct AppState {
    pub feed: Arc<MetricsFeed>,
    pub config: Arc<ConfigStore<Private>>,
    pub retention: Arc<Retention>,
    /// The public dashboard, which the operator edits and previews here.
    pub public: Option<PublicDashboard>,
}

impl FromRef<AppState> for Arc<MetricsFeed> {
    fn from_ref(state: &AppState) -> Self {
        state.feed.clone()
    }
}

pub fn create_router(state: AppState) -> Router {
    let read_only = read_only_header(&state.config);
    let public = state.public.clone();
    let public_port = public.as_ref().map(|public| public.port);
    let mut api = Router::new()
        .route(
            "/dashboard",
            document_routes(state.config.clone(), public_port),
        )
        .route(
            "/retention",
            with_headers(delete(delete_retention), read_only),
        );
    if let Some(public) = &public {
        api = api.route(
            "/public-dashboard",
            document_routes(public.config.clone(), public_port),
        );
    }
    let api = api
        // One cap, enforced twice at the same threshold: the layer stops the
        // server buffering anything larger, and the handler rejects a body that
        // is exactly one byte over so the limit is ours rather than a tower
        // default that could drift.
        .layer(DefaultBodyLimit::max(MAX_DOCUMENT_BYTES + 1))
        // Without this, the SPA fallback below would answer a typo'd or
        // unregistered API path with the app shell and status 200 — a client bug
        // would look like success.
        .fallback(api_not_found);

    let mut router = Router::new()
        .route("/ws", get(crate::ws::ws_handler))
        // Liveness probe for container HEALTHCHECK / orchestrators. Intentionally
        // dependency-free: it reports that the HTTP server is up, not that any
        // engine/GPU is healthy (that's surfaced over /ws).
        .route("/healthz", get(healthz))
        .nest("/api", api)
        .fallback(static_handler)
        .with_state(state);

    if let Some(public) = public {
        let snapshots = get(crate::ws::ws_handler).with_state(public.feed.snapshots());
        router = router.route("/ws/public", snapshots);
    }

    // Conditionally register the experimental log viewer endpoint.
    // Gated behind --enable-log-viewer so deployments can opt out of
    // exposing unauthenticated container logs.
    #[cfg(target_os = "linux")]
    if crate::logs::is_log_viewer_enabled() {
        router = router.route("/ws/logs", get(crate::logs::ws_logs_handler));
    }

    router
}

async fn healthz() -> &'static str {
    "ok"
}

/// The API of one stored document: read, replace, remove. Its answers name
/// `public_port` where there is one.
fn document_routes<D: Document, S: Clone + 'static>(
    store: Arc<ConfigStore<D>>,
    public_port: Option<u16>,
) -> MethodRouter<S> {
    let mut headers = read_only_header(&store);
    if let Some(port) = public_port {
        headers.insert(HeaderName::from_static(PUBLIC_PORT_HEADER), port.into());
    }
    let routes = get(get_document)
        .put(put_document)
        .delete(delete_document)
        .with_state(store);
    with_headers(routes, headers)
}

fn read_only_header<D: Document>(store: &ConfigStore<D>) -> HeaderMap {
    let read_only = if store.is_read_only() {
        "true"
    } else {
        "false"
    };
    HeaderMap::from_iter([(
        HeaderName::from_static(READ_ONLY_HEADER),
        HeaderValue::from_static(read_only),
    )])
}

/// `routes`, with `headers` on every response, a refusal included.
fn with_headers<S: Clone + 'static>(
    routes: MethodRouter<S>,
    headers: HeaderMap,
) -> MethodRouter<S> {
    routes.layer(map_response(move |mut response: Response| {
        let headers = headers.clone();
        async move {
            response.headers_mut().extend(headers);
            response
        }
    }))
}

/// Returns the stored document verbatim, or `204 No Content` when nothing has
/// been stored. Absence is not an error — it is what a fresh install and a reset
/// both look like, and the client renders the default preset for it.
pub(crate) async fn get_document<D: Document>(
    State(store): State<Arc<ConfigStore<D>>>,
) -> Response {
    match store.load().await {
        // The server does not parse the document; the media type is the one
        // the resource is defined to carry, not a claim that these particular
        // bytes were validated.
        Ok(Some(document)) => ([(CONTENT_TYPE, "application/json")], document).into_response(),
        Ok(None) => StatusCode::NO_CONTENT.into_response(),
        Err(err) => {
            tracing::error!("reading {} failed: {err}", D::FILE_NAME);
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                "Failed to read the dashboard configuration",
            )
                .into_response()
        }
    }
}

/// Replaces the document wholesale. The body is stored exactly as received —
/// no parsing, no validation, no schema knowledge on this side of the wire.
async fn put_document<D: Document>(
    State(store): State<Arc<ConfigStore<D>>>,
    body: Bytes,
) -> Response {
    if body.len() > MAX_DOCUMENT_BYTES {
        return (
            StatusCode::PAYLOAD_TOO_LARGE,
            "Dashboard configuration exceeds the size limit",
        )
            .into_response();
    }

    if store.is_read_only() {
        return read_only_response();
    }

    match store.store(&body).await {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(err) => {
            tracing::error!("writing {} failed: {err}", D::FILE_NAME);
            write_failed_response()
        }
    }
}

/// Removes the document, which is how a reset works: "the default preset" *is*
/// "the file does not exist".
async fn delete_document<D: Document>(State(store): State<Arc<ConfigStore<D>>>) -> Response {
    if store.is_read_only() {
        return read_only_response();
    }

    match store.delete().await {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(err) => {
            tracing::error!("deleting {} failed: {err}", D::FILE_NAME);
            write_failed_response()
        }
    }
}

/// The model whose retention a reset zeroes, named the way its engine
/// snapshot names it: the snapshot's `engine_type`, its `endpoint` and its
/// `model.name`. The three are the retention key.
#[derive(serde::Deserialize)]
struct RetentionTarget {
    engine_type: EngineType,
    endpoint: String,
    /// Left out for an engine whose snapshot has no model: what it has
    /// accumulated under no model name.
    model: Option<String>,
}

/// Resets one model's retention: its retained figures restart from zero and
/// its engine snapshot's `retained_since` becomes now. Resetting a model
/// nothing is retained for succeeds.
///
/// A read-only instance refuses, as it refuses a configuration write.
async fn delete_retention(
    State(state): State<AppState>,
    target: Result<Query<RetentionTarget>, QueryRejection>,
) -> Response {
    let Ok(Query(target)) = target else {
        return (
            StatusCode::BAD_REQUEST,
            "A retention reset names engine_type, endpoint and, if the engine has one, model",
        )
            .into_response();
    };

    if state.config.is_read_only() {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            "Retention storage is read-only",
        )
            .into_response();
    }

    let reset = state.retention.reset(
        target.engine_type,
        &target.endpoint,
        target.model.as_deref(),
    );
    match reset.await {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(err) => {
            tracing::error!("storing the retention reset failed: {err}");
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                "Failed to store the retention reset",
            )
                .into_response()
        }
    }
}

async fn api_not_found() -> Response {
    not_found()
}

fn not_found() -> Response {
    (StatusCode::NOT_FOUND, "Not Found").into_response()
}

/// This instance cannot save at all, and no retry will change that.
fn read_only_response() -> Response {
    (
        StatusCode::SERVICE_UNAVAILABLE,
        "Dashboard configuration storage is read-only",
    )
        .into_response()
}

/// The state directory was writable at startup but this write still failed — a
/// full or failing disk, say. Deliberately *not* the read-only response: that
/// one promises a permanent condition the client should surface as a banner,
/// and the read-only header would contradict it.
fn write_failed_response() -> Response {
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        "Failed to save the dashboard configuration",
    )
        .into_response()
}

async fn static_handler(uri: axum::http::Uri) -> Response {
    let path = uri.path().trim_start_matches('/');

    // The nested API router's own fallback catches most unmatched API paths, but
    // not the bare prefix (`/api`, `/api/`), which never routes into the nest.
    // Those must not answer with the app shell either.
    if path == "api" || path.starts_with("api/") {
        return not_found();
    }

    // SPA fallback: any path that is no embedded file is the app shell's.
    embedded_file(path)
        .or_else(|| embedded_file(SHELL))
        .unwrap_or_else(not_found)
}

/// The embedded frontend file at `path`, `None` when there is none.
pub(crate) fn embedded_file(path: &str) -> Option<Response> {
    let file = FrontendAssets::get(path)?;
    let mime = mime_guess::from_path(path).first_or_octet_stream();
    Some(([(CONTENT_TYPE, mime.as_ref())], file.data).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Spawns the server over a fresh state directory and returns its address
    /// alongside the directory guard, which must stay alive for the test.
    async fn spawn(state_dir: &std::path::Path) -> String {
        spawn_retaining(state_dir).await.0
    }

    async fn spawn_retaining(state_dir: &std::path::Path) -> (String, Arc<Retention>) {
        let config = Arc::new(ConfigStore::new(state_dir).await);
        let retention = Retention::open(state_dir, config.is_read_only()).await;
        let state = AppState {
            feed: Arc::new(MetricsFeed::new(std::time::Duration::from_millis(500))),
            config,
            retention: retention.clone(),
            public: None,
        };
        let app = create_router(state);

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });

        (format!("http://{addr}"), retention)
    }

    const ENGINE: &str = "http://127.0.0.1:8000";
    const MODEL: &str = "an-org/a-model";

    /// One more scrape of the vLLM at `ENGINE`, serving `MODEL` with its
    /// process at `requests` requests: the requests the model has retained.
    fn retained_after(retention: &Arc<Retention>, requests: u64) -> u64 {
        use crate::engines::{prometheus::ParsedMetrics, warmup::WarmupTracker};

        let scrape = ParsedMetrics {
            counters: [("requests".to_string(), requests as f64)].into(),
            ..ParsedMetrics::default()
        };
        let folded = retention
            .scope(EngineType::Vllm, ENGINE, Some(MODEL))
            .observe(&scrape, &WarmupTracker::new(0, "requests"));
        folded.adjusted.counters["requests"] as u64
    }

    async fn reset(base: &str, target: &[(&str, &str)]) -> reqwest::Response {
        let url = reqwest::Url::parse_with_params(&format!("{base}/api/retention"), target)
            .expect("a URL");
        reqwest::Client::new().delete(url).send().await.unwrap()
    }

    const TARGET: [(&str, &str); 3] = [
        ("engine_type", "Vllm"),
        ("endpoint", ENGINE),
        ("model", MODEL),
    ];

    #[tokio::test]
    async fn a_reset_zeroes_the_models_retention_and_stores_that() {
        let dir = tempfile::tempdir().unwrap();
        let (base, retention) = spawn_retaining(dir.path()).await;
        retained_after(&retention, 40);
        assert_eq!(retained_after(&retention, 45), 5);

        let answer = reset(&base, &TARGET).await;
        assert_eq!(answer.status(), reqwest::StatusCode::NO_CONTENT);
        assert_eq!(answer.headers().get(READ_ONLY_HEADER).unwrap(), "false");

        assert_eq!(retained_after(&retention, 46), 1);
        let restarted = Retention::open(dir.path(), false).await;
        assert_eq!(retained_after(&restarted, 46), 1);
    }

    #[tokio::test]
    async fn a_reset_of_nothing_retained_succeeds() {
        let dir = tempfile::tempdir().unwrap();
        let (base, retention) = spawn_retaining(dir.path()).await;
        retained_after(&retention, 40);
        retained_after(&retention, 45);

        let never_seen = [
            ("engine_type", "Sglang"),
            ("endpoint", "http://10.0.0.9:30000"),
            ("model", "never-seen"),
        ];
        // An engine with no model name: `model` is left out.
        let unnamed = [("engine_type", "LlamaCpp"), ("endpoint", ENGINE)];
        for target in [&never_seen[..], &unnamed[..]] {
            let answer = reset(&base, target).await;
            assert_eq!(answer.status(), reqwest::StatusCode::NO_CONTENT);
        }
        assert_eq!(retained_after(&retention, 45), 5, "another model's stays");

        for _ in 0..2 {
            let answer = reset(&base, &TARGET).await;
            assert_eq!(answer.status(), reqwest::StatusCode::NO_CONTENT);
        }
        assert_eq!(retained_after(&retention, 45), 0);
    }

    #[tokio::test]
    async fn a_reset_that_does_not_name_its_model_is_a_bad_request() {
        let dir = tempfile::tempdir().unwrap();
        let (base, retention) = spawn_retaining(dir.path()).await;
        retained_after(&retention, 40);
        retained_after(&retention, 45);

        let incomplete: [&[(&str, &str)]; 4] = [
            &[],
            &[("engine_type", "Vllm"), ("model", MODEL)],
            &[("endpoint", ENGINE), ("model", MODEL)],
            &[
                ("engine_type", "no-such-engine"),
                ("endpoint", ENGINE),
                ("model", MODEL),
            ],
        ];
        for target in incomplete {
            let answer = reset(&base, target).await;
            assert_eq!(
                answer.status(),
                reqwest::StatusCode::BAD_REQUEST,
                "{target:?}"
            );
            assert_eq!(answer.headers().get(READ_ONLY_HEADER).unwrap(), "false");
        }
        assert_eq!(retained_after(&retention, 45), 5, "nothing was reset");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_read_only_instance_refuses_a_reset() {
        use std::os::unix::fs::PermissionsExt;
        let lock = |dir: &std::path::Path, mode| {
            std::fs::set_permissions(dir, std::fs::Permissions::from_mode(mode)).unwrap()
        };

        let dir = tempfile::tempdir().unwrap();
        lock(dir.path(), 0o555);
        let (base, retention) = spawn_retaining(dir.path()).await;
        retained_after(&retention, 40);
        retained_after(&retention, 45);

        let answer = reset(&base, &TARGET).await;
        let read_only = answer.headers().get(READ_ONLY_HEADER).unwrap() == "true";
        lock(dir.path(), 0o755);
        if !read_only {
            eprintln!("skipping: running privileged, directory permissions do not apply");
            return;
        }

        assert_eq!(answer.status(), reqwest::StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(retained_after(&retention, 45), 5, "nothing was reset");
    }

    #[tokio::test]
    async fn healthz_returns_ok() {
        let dir = tempfile::tempdir().unwrap();
        let base = spawn(dir.path()).await;

        let resp = reqwest::get(format!("{base}/healthz"))
            .await
            .expect("request to /healthz");
        assert_eq!(resp.status(), reqwest::StatusCode::OK);
        assert_eq!(resp.text().await.unwrap(), "ok");
    }

    #[tokio::test]
    async fn reading_with_no_document_reports_absent() {
        let dir = tempfile::tempdir().unwrap();
        let base = spawn(dir.path()).await;

        let resp = reqwest::get(format!("{base}/api/dashboard")).await.unwrap();

        assert_eq!(resp.status(), reqwest::StatusCode::NO_CONTENT);
        assert_eq!(resp.text().await.unwrap(), "");
    }

    #[tokio::test]
    async fn write_then_read_returns_the_document_byte_identically() {
        let dir = tempfile::tempdir().unwrap();
        let base = spawn(dir.path()).await;
        let document = r#"{"schemaVersion":1,"pages":[{"name":"Overview"}]}"#;

        let put = reqwest::Client::new()
            .put(format!("{base}/api/dashboard"))
            .body(document)
            .send()
            .await
            .unwrap();
        assert_eq!(put.status(), reqwest::StatusCode::NO_CONTENT);

        let resp = reqwest::get(format!("{base}/api/dashboard")).await.unwrap();
        assert_eq!(resp.status(), reqwest::StatusCode::OK);
        assert_eq!(resp.text().await.unwrap(), document);
    }

    #[tokio::test]
    async fn a_document_the_server_cannot_interpret_round_trips_unchanged() {
        let dir = tempfile::tempdir().unwrap();
        let base = spawn(dir.path()).await;
        // Deliberately not JSON: the server must store bytes, not documents.
        let opaque: Vec<u8> = vec![0xff, 0xfe, 0x00, b'{', b'n', b'o', b'p', b'e'];

        let put = reqwest::Client::new()
            .put(format!("{base}/api/dashboard"))
            .body(opaque.clone())
            .send()
            .await
            .unwrap();
        assert_eq!(put.status(), reqwest::StatusCode::NO_CONTENT);

        let resp = reqwest::get(format!("{base}/api/dashboard")).await.unwrap();
        assert_eq!(resp.status(), reqwest::StatusCode::OK);
        assert_eq!(resp.bytes().await.unwrap().to_vec(), opaque);
    }

    #[tokio::test]
    async fn a_write_over_the_size_cap_is_rejected_and_leaves_the_document_alone() {
        let dir = tempfile::tempdir().unwrap();
        let base = spawn(dir.path()).await;
        let client = reqwest::Client::new();

        client
            .put(format!("{base}/api/dashboard"))
            .body("original")
            .send()
            .await
            .unwrap();

        let oversized = vec![b'x'; MAX_DOCUMENT_BYTES + 1];
        let put = client
            .put(format!("{base}/api/dashboard"))
            .body(oversized)
            .send()
            .await
            .unwrap();
        assert_eq!(put.status(), reqwest::StatusCode::PAYLOAD_TOO_LARGE);

        let resp = reqwest::get(format!("{base}/api/dashboard")).await.unwrap();
        assert_eq!(resp.text().await.unwrap(), "original");
    }

    #[tokio::test]
    async fn delete_removes_the_document_and_a_later_read_reports_absent() {
        let dir = tempfile::tempdir().unwrap();
        let base = spawn(dir.path()).await;
        let client = reqwest::Client::new();

        client
            .put(format!("{base}/api/dashboard"))
            .body("{}")
            .send()
            .await
            .unwrap();

        let deleted = client
            .delete(format!("{base}/api/dashboard"))
            .send()
            .await
            .unwrap();
        assert_eq!(deleted.status(), reqwest::StatusCode::NO_CONTENT);

        let resp = reqwest::get(format!("{base}/api/dashboard")).await.unwrap();
        assert_eq!(resp.status(), reqwest::StatusCode::NO_CONTENT);
    }

    #[tokio::test]
    async fn a_writable_instance_reports_that_it_is_not_read_only() {
        let dir = tempfile::tempdir().unwrap();
        let base = spawn(dir.path()).await;

        let resp = reqwest::get(format!("{base}/api/dashboard")).await.unwrap();

        assert_eq!(
            resp.headers().get(READ_ONLY_HEADER).unwrap(),
            "false",
            "read-only status must be discoverable from the read"
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn an_unwritable_state_directory_serves_reads_and_refuses_writes() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().unwrap();
        let state_dir = dir.path().join("state");
        tokio::fs::create_dir(&state_dir).await.unwrap();
        tokio::fs::write(state_dir.join("dashboards.json"), b"{\"seeded\":true}")
            .await
            .unwrap();
        tokio::fs::set_permissions(&state_dir, std::fs::Permissions::from_mode(0o555))
            .await
            .unwrap();

        // Root ignores directory permissions; CI runs unprivileged, where this
        // exercises the real read-only path.
        let probe = state_dir.join(".privilege-check");
        if tokio::fs::write(&probe, b"").await.is_ok() {
            let _ = tokio::fs::remove_file(&probe).await;
            tokio::fs::set_permissions(&state_dir, std::fs::Permissions::from_mode(0o755))
                .await
                .unwrap();
            eprintln!("skipping: running privileged, directory permissions do not apply");
            return;
        }

        let base = spawn(&state_dir).await;

        // The server came up rather than refusing to start.
        let health = reqwest::get(format!("{base}/healthz")).await.unwrap();
        assert_eq!(health.status(), reqwest::StatusCode::OK);

        let read = reqwest::get(format!("{base}/api/dashboard")).await.unwrap();
        assert_eq!(read.status(), reqwest::StatusCode::OK);
        assert_eq!(read.headers().get(READ_ONLY_HEADER).unwrap(), "true");
        assert_eq!(read.text().await.unwrap(), "{\"seeded\":true}");

        let client = reqwest::Client::new();
        let write = client
            .put(format!("{base}/api/dashboard"))
            .body("{}")
            .send()
            .await
            .unwrap();
        assert_eq!(write.status(), reqwest::StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(
            write.headers().get(READ_ONLY_HEADER).unwrap(),
            "true",
            "the refusal must agree with the read-only header it carries"
        );

        let deleted = client
            .delete(format!("{base}/api/dashboard"))
            .send()
            .await
            .unwrap();
        assert_eq!(deleted.status(), reqwest::StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(deleted.headers().get(READ_ONLY_HEADER).unwrap(), "true");

        tokio::fs::set_permissions(&state_dir, std::fs::Permissions::from_mode(0o755))
            .await
            .unwrap();
    }

    /// A directory that was writable at startup but is not any more. This is a
    /// plain failure, not the permanent read-only condition — reporting it as
    /// read-only would contradict the header, which still says `false`.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_write_that_fails_after_startup_is_not_reported_as_read_only() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().unwrap();
        let state_dir = dir.path().join("state");
        tokio::fs::create_dir(&state_dir).await.unwrap();

        let base = spawn(&state_dir).await;
        let client = reqwest::Client::new();

        // Writable at startup, so the store probed clean.
        let first = client
            .put(format!("{base}/api/dashboard"))
            .body("original")
            .send()
            .await
            .unwrap();
        assert_eq!(first.status(), reqwest::StatusCode::NO_CONTENT);

        tokio::fs::set_permissions(&state_dir, std::fs::Permissions::from_mode(0o555))
            .await
            .unwrap();

        let probe = state_dir.join(".privilege-check");
        if tokio::fs::write(&probe, b"").await.is_ok() {
            let _ = tokio::fs::remove_file(&probe).await;
            tokio::fs::set_permissions(&state_dir, std::fs::Permissions::from_mode(0o755))
                .await
                .unwrap();
            eprintln!("skipping: running privileged, directory permissions do not apply");
            return;
        }

        let failed = client
            .put(format!("{base}/api/dashboard"))
            .body("replacement")
            .send()
            .await
            .unwrap();
        assert_eq!(failed.status(), reqwest::StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(
            failed.headers().get(READ_ONLY_HEADER).unwrap(),
            "false",
            "the instance is not read-only; this write just failed"
        );

        tokio::fs::set_permissions(&state_dir, std::fs::Permissions::from_mode(0o755))
            .await
            .unwrap();

        // The failed write left the previous document untouched.
        let resp = reqwest::get(format!("{base}/api/dashboard")).await.unwrap();
        assert_eq!(resp.text().await.unwrap(), "original");
    }

    #[tokio::test]
    async fn an_unmatched_api_path_returns_404_rather_than_the_app_shell() {
        let dir = tempfile::tempdir().unwrap();
        let base = spawn(dir.path()).await;

        for path in ["/api/nope", "/api/dashboard/extra", "/api/", "/api"] {
            let resp = reqwest::get(format!("{base}{path}")).await.unwrap();
            assert_eq!(
                resp.status(),
                reqwest::StatusCode::NOT_FOUND,
                "{path} should 404"
            );
        }
    }

    #[tokio::test]
    async fn an_unsupported_method_on_the_config_route_is_not_the_app_shell() {
        let dir = tempfile::tempdir().unwrap();
        let base = spawn(dir.path()).await;

        let resp = reqwest::Client::new()
            .post(format!("{base}/api/dashboard"))
            .body("{}")
            .send()
            .await
            .unwrap();

        assert_eq!(resp.status(), reqwest::StatusCode::METHOD_NOT_ALLOWED);
    }

    /// The API has no auth (ADR-0003); without CORS headers a browser will not
    /// send another site's PUT/DELETE, nor let it read a response.
    #[tokio::test]
    async fn a_foreign_origin_preflight_is_not_granted_cors() {
        let dir = tempfile::tempdir().unwrap();
        let base = spawn(dir.path()).await;

        let resp = reqwest::Client::new()
            .request(reqwest::Method::OPTIONS, format!("{base}/api/dashboard"))
            .header("origin", "http://evil.example")
            .header("access-control-request-method", "DELETE")
            .send()
            .await
            .unwrap();

        assert!(resp.headers().get("access-control-allow-origin").is_none());
    }

    /// Sends a raw WebSocket handshake to `/ws` and returns the status code.
    async fn ws_handshake_status(base: &str, origin: &str) -> String {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let addr = base.trim_start_matches("http://");
        let mut stream = tokio::net::TcpStream::connect(addr).await.unwrap();
        let request = format!(
            "GET /ws HTTP/1.1\r\nHost: {addr}\r\nOrigin: {origin}\r\n\
             Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\n\
             Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n"
        );
        stream.write_all(request.as_bytes()).await.unwrap();

        let mut buf = vec![0u8; 1024];
        let n = stream.read(&mut buf).await.unwrap();
        let response = String::from_utf8_lossy(&buf[..n]);
        response.split(' ').nth(1).unwrap_or_default().to_string()
    }

    #[tokio::test]
    async fn a_websocket_upgrade_is_refused_from_a_foreign_origin_only() {
        let dir = tempfile::tempdir().unwrap();
        let base = spawn(dir.path()).await;

        assert_eq!(
            ws_handshake_status(&base, "http://evil.example").await,
            "403"
        );
        // `base` is the page's own origin: what the dashboard itself sends.
        assert_eq!(ws_handshake_status(&base, &base).await, "101");
    }

    #[test]
    fn same_origin_compares_the_origin_host_and_port_with_the_host_header() {
        fn check(origin: Option<&str>, host: &str) -> bool {
            let mut headers = axum::http::HeaderMap::new();
            headers.insert("host", host.parse().unwrap());
            if let Some(origin) = origin {
                headers.insert("origin", origin.parse().unwrap());
            }
            crate::ws::same_origin(&headers)
        }

        assert!(check(Some("http://spark:3000"), "spark:3000"));
        assert!(check(Some("https://Spark:3000"), "spark:3000"));
        assert!(check(None, "spark:3000"));
        assert!(!check(Some("http://evil.example:3000"), "spark:3000"));
        assert!(!check(Some("http://spark:3001"), "spark:3000"));
        assert!(!check(Some("null"), "spark:3000"));
        assert!(!check(Some("not a url"), "spark:3000"));
        assert!(!check(Some("spark:3000"), "spark:3000"));
    }
}
