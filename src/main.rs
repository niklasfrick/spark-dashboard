mod cli;
mod config_store;
/// Test-only: asserts the deployment files agree with [`DEFAULT_STATE_DIR`].
#[cfg(test)]
mod deploy_files;
mod engines;
mod feed;
mod metrics;
mod public;
mod server;
mod ws;

#[cfg(target_os = "linux")]
mod logs;

use clap::{Args, Parser, Subcommand};
use cli::service::ServiceCommand;
use engines::{ApiKeyResolver, EngineOverride, EngineType};
use std::process::ExitCode;
use std::sync::Arc;
use tokio::sync::RwLock;

/// Default directory for mutable state.
///
/// Both deployments are arranged to hand the service exactly this path, so the
/// binary needs no deployment-specific default: the systemd unit's
/// `StateDirectory=spark-dashboard` grant resolves here, and the container image
/// creates it owned by its non-root user for a named volume to be mounted over.
/// `src/deploy_files.rs` holds the tests that keep those files and this constant
/// in agreement.
const DEFAULT_STATE_DIR: &str = "/var/lib/spark-dashboard";

/// Spark Dashboard — Real-time hardware and LLM monitoring for Linux hosts with NVIDIA GPUs.
#[derive(Parser, Debug)]
#[command(name = "spark-dashboard", version, about)]
struct Cli {
    #[command(flatten)]
    run: RunArgs,

    #[command(subcommand)]
    command: Option<Command>,
}

#[derive(Debug, Subcommand)]
enum Command {
    /// Manage the systemd service (install, uninstall, status).
    #[command(subcommand)]
    Service(ServiceCommand),
    /// Probe the local /healthz endpoint and exit 0 (healthy) or 1.
    ///
    /// Used as the container HEALTHCHECK: the distroless runtime has no shell or
    /// `wget`, so the image execs the binary itself to check liveness.
    Healthcheck(HealthcheckArgs),
}

#[derive(Args, Debug)]
struct HealthcheckArgs {
    /// Port the server listens on (probed over 127.0.0.1).
    #[arg(
        short = 'p',
        long,
        env = "SPARK_DASHBOARD_PORT",
        default_value_t = 3000
    )]
    port: u16,
}

#[derive(Args, Debug)]
struct RunArgs {
    /// Port to listen on
    #[arg(
        short = 'p',
        long,
        env = "SPARK_DASHBOARD_PORT",
        default_value_t = 3000
    )]
    port: u16,

    /// Address to bind to
    #[arg(
        short = 'b',
        long,
        env = "SPARK_DASHBOARD_BIND",
        default_value = "0.0.0.0"
    )]
    bind: String,

    /// Port to serve the public dashboard on. Unset, there is no public dashboard
    ///
    /// The public dashboard is a second dashboard for visitors. They can look
    /// at it and change nothing. You edit it from the private dashboard, and it
    /// is kept in `<state-dir>/public-dashboard.json`. Model paths and the log
    /// viewer are not on it. An alias stands for each engine address, but a LAN
    /// address and its port can be worked out from the alias.
    ///
    /// Forward this port to the outside and never --port: the private
    /// dashboard has no login, and whoever reaches it can edit both.
    #[arg(
        long,
        value_name = "PORT",
        env = "SPARK_DASHBOARD_PUBLIC_PORT",
        value_parser = clap::value_parser!(u16).range(1..)
    )]
    public_port: Option<u16>,

    /// Address to bind the public dashboard to (use with --public-port)
    #[arg(
        long,
        value_name = "ADDR",
        env = "SPARK_DASHBOARD_PUBLIC_BIND",
        default_value = "0.0.0.0"
    )]
    public_bind: String,

    /// How often to sample the hardware and poll the engines, in
    /// milliseconds: one snapshot goes out per interval
    #[arg(
        long,
        env = "SPARK_DASHBOARD_POLL_INTERVAL",
        default_value_t = 500,
        // tokio::time::interval panics on a zero period.
        value_parser = clap::value_parser!(u64).range(1..)
    )]
    poll_interval: u64,

    /// Directory holding mutable state: the dashboard configuration document
    /// (`<state-dir>/dashboards.json`), the public dashboard's
    /// (`<state-dir>/public-dashboard.json`) and what each model has retained
    /// (`<state-dir>/retention.json`). The default is the path the
    /// unit's `StateDirectory=` grant yields; the container image points it at
    /// the same path, backed by a named volume.
    /// An unwritable directory is not fatal — the dashboard runs read-only.
    #[arg(
        long,
        value_name = "DIR",
        env = "SPARK_DASHBOARD_STATE_DIR",
        default_value = DEFAULT_STATE_DIR
    )]
    state_dir: String,

    /// Optional NVML GPU index to monitor. By default, all available NVIDIA GPUs
    /// are monitored; set this to keep the dashboard focused on one device.
    /// Out-of-range values log a warning and fall back to empty GPU metrics.
    #[arg(long, env = "SPARK_DASHBOARD_GPU_INDEX")]
    gpu_index: Option<u32>,

    /// Number of fictive GPUs to append after the real ones (development aid).
    /// Each emits plausible oscillating metrics and occasional thermal events
    /// through the normal snapshot pipeline, so multi-GPU UI paths can be
    /// exercised on single-GPU (or GPU-less) hosts.
    #[arg(long, env = "SPARK_DASHBOARD_SIMULATE_GPUS", default_value_t = 0)]
    simulate_gpus: u32,

    /// Run on simulated data only, for demos and screenshots.
    ///
    /// Shows simulated GPUs (two, or --simulate-gpus N; 0 also means two), a
    /// vLLM and an Ollama engine, and simulated CPU, memory, disk and
    /// network. NVML and engine detection are off, --engine/--engine-url are
    /// ignored, and the clock starts at 2026-01-01 12:00 UTC. The
    /// demo models are still looked up on Hugging Face.
    #[arg(
        long,
        env = "SPARK_DASHBOARD_DEMO",
        value_parser = clap::builder::BoolishValueParser::new(),
        num_args = 0..=1,
        default_value_t = false,
        default_missing_value = "true"
    )]
    demo: bool,

    /// Manually specify engine type: vllm, sglang, llamacpp, infernix, hibana,
    /// basalt, tensorrt-llm, tensorfold, dgpp, nemochonk or ollama (use with
    /// --engine-url).
    ///
    /// llama.cpp's llama-server is also accepted as llama.cpp or llama-cpp.
    /// It serves metrics only when started with --metrics; without it the
    /// metric panels say so and name the flag.
    ///
    /// infernix is infernix-serve. Started with an API key, it serves its
    /// metrics and model only to requests carrying it: give the dashboard
    /// that key with --engine-api-key, or with --provider-api-key.
    ///
    /// hibana is `hibana serve`. It reports throughput, active, queued and
    /// finished requests, and a TTFT p50 and p95 over its recent requests —
    /// no TTFT mean or p99, no end-to-end, inter-token or per-token latency,
    /// no KV or prefix cache, batch size, preemptions or speculative
    /// decoding; those panels and tiles say "not reported".
    ///
    /// basalt is `basalt serve`. Started with an API key (--api-key-file),
    /// it serves its metrics only to requests carrying it: give the
    /// dashboard that key with --engine-api-key, or with --provider-api-key.
    /// Its health and model show without one.
    ///
    /// tensorrt-llm is TensorRT-LLM's trtllm-serve, also accepted as
    /// tensorrtllm, trtllm or trt-llm. It serves metrics only when its
    /// --config YAML sets return_perf_metrics: true. Requests running and
    /// waiting, KV cache and request slots need enable_iter_perf_stats: true
    /// as well, and are reported from 1.4 on: 1.3 refreshes them only as a
    /// request finishes.
    ///
    /// tensorfold is TensorFold's tensorfold-native serve. Its metrics are
    /// always on. Started with an API key (--api-key-file, or
    /// TENSORFOLD_API_KEY, which tensorfold start requires), it serves them
    /// only to requests carrying a key: give the dashboard one with
    /// --engine-api-key, or --provider-api-key, or launch it with
    /// --metrics-open. Queue time needs TENSORFOLD_PHASE_METRICS=1. A server
    /// started on --port 0 (the children of the router and of tensorfold
    /// start, chat and benchmark, in a container too), a --unix-socket or a
    /// port set in --config is not detected: name it here.
    ///
    /// dgpp is DGPP's dgpp-serve (rank 0). Its metrics are always on at
    /// /metrics/prometheus. Started with --config and no --port, it is looked
    /// for on 8000, 18080 and 8080; on any other port set only in that file it
    /// is not detected: name it here. Peer ranks (--rank > 0) serve no OpenAI
    /// API and are ignored.
    ///
    /// NemoChonk is its server/http_server.py process on port 8888 by default.
    /// A custom port or host is configured with --engine-url.
    ///
    /// Ollama has no metric panels: it exposes no server-side metrics, so the
    /// dashboard shows only whether its server is up and which models it has
    /// loaded, and every metric panel bound to it says "not reported".
    #[arg(
        long,
        value_name = "TYPE",
        env = "SPARK_DASHBOARD_ENGINE",
        value_delimiter = ','
    )]
    engine: Vec<String>,

    /// Manually specify engine endpoint URL (use with --engine)
    ///
    /// Detection finds an Ollama server where its OLLAMA_HOST binds it when
    /// it can read the server's environment, and otherwise — Ollama usually
    /// runs as its own user — probes Ollama's default, 127.0.0.1:11434. An
    /// Ollama bound elsewhere is configured here: --engine ollama
    /// --engine-url http://<host>:<port>.
    #[arg(
        long,
        value_name = "URL",
        env = "SPARK_DASHBOARD_ENGINE_URL",
        value_delimiter = ','
    )]
    engine_url: Vec<String>,

    /// API key for an engine endpoint, paired by index with --engine-url.
    /// For auth-gated deployments (e.g. vLLM started with --api-key) this
    /// lets the initial /v1/models lookup succeed instead of 401-spamming.
    #[arg(
        long,
        value_name = "KEY",
        env = "SPARK_DASHBOARD_ENGINE_API_KEY",
        value_delimiter = ','
    )]
    engine_api_key: Vec<String>,

    /// Fallback API key applied to any engine endpoint without an explicit
    /// --engine-api-key (also covers auto-detected engines).
    #[arg(long, env = "SPARK_DASHBOARD_PROVIDER_API_KEY")]
    provider_api_key: Option<String>,

    /// Enable the experimental log viewer at /ws/logs (Linux only).
    ///
    /// When set, the dashboard streams container logs from the Docker daemon
    /// using the bollard API. This is opt-in because engine logs can contain
    /// prompts and request payloads; the dashboard binds 0.0.0.0 by default
    /// and /ws/logs is unauthenticated.
    #[cfg(target_os = "linux")]
    #[arg(
        long,
        env = "SPARK_DASHBOARD_ENABLE_LOG_VIEWER",
        // BoolishValueParser accepts 1/0, yes/no, on/off besides true/false,
        // matching the =1 convention of the other SPARK_DASHBOARD_* env vars.
        value_parser = clap::builder::BoolishValueParser::new(),
        num_args = 0..=1,
        default_value_t = false,
        default_missing_value = "true"
    )]
    enable_log_viewer: bool,
}

fn main() -> ExitCode {
    let cli = Cli::parse();

    let result = match cli.command {
        Some(Command::Service(cmd)) => cli::service::dispatch(cmd),
        Some(Command::Healthcheck(args)) => return cli::healthcheck::run(args.port),
        None => run_server(cli.run),
    };

    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            eprintln!("error: {err}");
            ExitCode::FAILURE
        }
    }
}

/// The engines configured by hand: each `--engine` paired by position with
/// its `--engine-url`. An unknown type is logged and left out.
fn engine_overrides(args: &RunArgs, api_keys: &ApiKeyResolver) -> Vec<EngineOverride> {
    args.engine
        .iter()
        .zip(args.engine_url.iter())
        .filter_map(|(engine_str, url)| {
            let engine_type = match engine_str.to_lowercase().as_str() {
                "vllm" => EngineType::Vllm,
                "sglang" => EngineType::Sglang,
                "ollama" => EngineType::Ollama,
                "llamacpp" | "llama.cpp" | "llama-cpp" => EngineType::LlamaCpp,
                "infernix" => EngineType::Infernix,
                "hibana" => EngineType::Hibana,
                "basalt" => EngineType::Basalt,
                "tensorrt-llm" | "tensorrtllm" | "trtllm" | "trt-llm" => EngineType::TensorRtLlm,
                "tensorfold" => EngineType::TensorFold,
                "dgpp" => EngineType::Dgpp,
                "nemochonk" => EngineType::NemoChonk,
                unknown => {
                    tracing::warn!("Unknown engine type '{}', ignoring override", unknown);
                    return None;
                }
            };
            Some(EngineOverride {
                engine_type,
                endpoint: url.clone(),
                api_key: api_keys.resolve(url),
            })
        })
        .collect()
}

/// How many GPUs to simulate: `--simulate-gpus`, except that a demo shows at
/// least [`metrics::demo::DEFAULT_GPUS`] when it is not given (or given 0).
fn simulated_gpu_count(args: &RunArgs) -> u32 {
    if args.demo && args.simulate_gpus == 0 {
        metrics::demo::DEFAULT_GPUS
    } else {
        args.simulate_gpus
    }
}

fn run_server(args: RunArgs) -> Result<(), Box<dyn std::error::Error>> {
    tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()?
        .block_on(async move { run_server_inner(args).await })
}

async fn run_server_inner(args: RunArgs) -> Result<(), Box<dyn std::error::Error>> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .init();

    // Parse manual engine overrides: --engine ollama --engine-url http://localhost:11434
    // Both vectors must have the same length. Each pair creates an EngineOverride.
    let api_keys = ApiKeyResolver::from_pairs(
        &args.engine_url,
        &args.engine_api_key,
        args.provider_api_key.clone(),
    );

    let overrides = engine_overrides(&args, &api_keys);

    if !args.demo && !overrides.is_empty() {
        tracing::info!("Manual engine overrides: {:?}", overrides);
    }

    // Under --demo every figure is a function of the time since this moment.
    let demo_start = args.demo.then(std::time::Instant::now);
    if demo_start.is_some() {
        tracing::info!(
            "Demo mode: simulated GPUs, engines and system metrics; NVML and engine detection are off"
        );
    }

    let poll_interval = std::time::Duration::from_millis(args.poll_interval);
    let feed = Arc::new(feed::MetricsFeed::new(poll_interval));

    // Shared engine state: engine collector writes, metrics collector reads
    let engine_state: Arc<RwLock<Vec<engines::EngineSnapshot>>> = Arc::new(RwLock::new(Vec::new()));

    // Persistence is always on: writing a few small files is not the kind of
    // capability the opt-in flags gate (a Docker socket, an unbounded database).
    let state_dir = std::path::Path::new(&args.state_dir);
    let config = Arc::new(config_store::ConfigStore::new(state_dir).await);
    tracing::info!("Dashboard state directory: {}", args.state_dir);

    let public = match args.public_port {
        Some(port) => Some(public::PublicDashboard {
            port,
            feed: public::PublicFeed::new(poll_interval),
            config: Arc::new(config_store::ConfigStore::new(state_dir).await),
        }),
        None => None,
    };
    let feeds = feed::Feeds {
        private: feed.clone(),
        public: public.as_ref().map(|public| public.feed.clone()),
    };

    let retention = open_retention(args.demo, state_dir, config.is_read_only()).await;
    tokio::spawn(retention.clone().flush_every(RETENTION_FLUSH_PERIOD));

    // Spawn engine collector loop as separate tokio task (Research Pitfall 7:
    // separate task so slow engine API calls don't block hardware metrics)
    let engine_task = tokio::spawn(engines::engine_collector_loop(
        engine_state.clone(),
        overrides,
        api_keys,
        demo_start,
        retention.clone(),
        poll_interval,
    ));

    // Pass engine_state to metrics collector so it includes engines in
    // snapshots. A demo's collector replaces the platform one, so nothing
    // reads the host.
    let gpu_count = simulated_gpu_count(&args);
    let metrics_task = match demo_start {
        Some(start) => tokio::spawn(metrics::demo::collector(
            feeds,
            args.poll_interval,
            gpu_count,
            engine_state.clone(),
            start,
        )),
        None => tokio::spawn(metrics::metrics_collector(
            feeds,
            args.poll_interval,
            args.gpu_index,
            gpu_count,
            engine_state.clone(),
        )),
    };

    // Enable the log viewer if the opt-in flag was passed (Linux only).
    // This registers /ws/logs in the router; nothing is exposed by default.
    #[cfg(target_os = "linux")]
    if args.enable_log_viewer {
        logs::enable_log_viewer(engine_state.clone());
        tracing::info!(
            "Log viewer enabled at /ws/logs - unauthenticated, container logs are exposed"
        );
    }

    let app = server::create_router(server::AppState {
        feed,
        config,
        retention,
        public: public.clone(),
    });
    let listener = bind("port", &args.bind, args.port).await?;
    tracing::info!(
        "Spark Dashboard running at http://{}:{}",
        args.bind,
        args.port
    );

    let public_listener = match public {
        Some(dashboard) => {
            let listener = bind("public port", &args.public_bind, dashboard.port).await?;
            tracing::info!(
                "Public dashboard (view-only) running at http://{}:{}",
                args.public_bind,
                dashboard.port
            );
            Some((listener, dashboard))
        }
        None => None,
    };
    let serve_public = async {
        match public_listener {
            Some((listener, dashboard)) => public::serve(listener, dashboard).await,
            None => std::future::pending().await,
        }
    };

    // A dead collector would leave /healthz green while /ws goes silent or
    // stale, so exit non-zero and let the service manager restart us.
    let (task, result) = tokio::select! {
        served = axum::serve(listener, app) => return Ok(served?),
        served = serve_public => return Ok(served?),
        result = engine_task => ("engine collector", result),
        result = metrics_task => ("metrics collector", result),
    };
    let reason = match result {
        Ok(()) => "returned".to_string(),
        Err(err) => err.to_string(),
    };
    Err(format!("{task} task ended ({reason}), exiting").into())
}

/// Listens on `port` of `address`. `name` says which of the two ports it is in
/// the error, which by itself names neither.
async fn bind(name: &str, address: &str, port: u16) -> Result<tokio::net::TcpListener, String> {
    tokio::net::TcpListener::bind(format!("{address}:{port}"))
        .await
        .map_err(|err| format!("cannot listen on the {name} {port} of {address}: {err}"))
}

/// How often retention is stored.
const RETENTION_FLUSH_PERIOD: std::time::Duration = std::time::Duration::from_secs(10);

async fn open_retention(
    demo: bool,
    state_dir: &std::path::Path,
    read_only: bool,
) -> Arc<engines::retention::Retention> {
    if demo {
        engines::retention::Retention::in_memory()
    } else {
        engines::retention::Retention::open(state_dir, read_only).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    /// Clap reads the environment on every parse, so any test in this module
    /// could observe the SPARK_DASHBOARD_* variables another test set.
    /// Every test takes this lock; env-setting tests clean up before releasing.
    static ENV_LOCK: Mutex<()> = Mutex::new(());

    fn parse(args: &[&str]) -> RunArgs {
        Cli::try_parse_from(std::iter::once("spark-dashboard").chain(args.iter().copied()))
            .expect("args should parse")
            .run
    }

    fn with_env_vars(vars: &[(&str, &str)], f: impl FnOnce()) {
        let _guard = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let saved: Vec<_> = vars
            .iter()
            .map(|(key, value)| {
                let prior = std::env::var_os(key);
                std::env::set_var(key, value);
                (*key, prior)
            })
            .collect();
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(f));
        for (key, prior) in saved {
            match prior {
                Some(value) => std::env::set_var(key, value),
                None => std::env::remove_var(key),
            }
        }
        if let Err(panic) = result {
            std::panic::resume_unwind(panic);
        }
    }

    #[test]
    fn engine_flags_split_on_commas_and_pair_by_position() {
        let _guard = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let args = parse(&[
            "--engine",
            "vllm,vllm",
            "--engine-url",
            "http://127.0.0.1:8000,http://127.0.0.1:8001",
            "--engine-api-key",
            "key-a,key-b",
        ]);
        assert_eq!(args.engine, vec!["vllm", "vllm"]);
        assert_eq!(
            args.engine_url,
            vec!["http://127.0.0.1:8000", "http://127.0.0.1:8001"]
        );
        assert_eq!(args.engine_api_key, vec!["key-a", "key-b"]);
    }

    #[test]
    fn repeated_engine_flags_accumulate_in_order() {
        let _guard = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let args = parse(&[
            "--engine",
            "vllm",
            "--engine-url",
            "http://127.0.0.1:8000",
            "--engine",
            "vllm",
            "--engine-url",
            "http://127.0.0.1:8001",
        ]);
        assert_eq!(args.engine, vec!["vllm", "vllm"]);
        assert_eq!(
            args.engine_url,
            vec!["http://127.0.0.1:8000", "http://127.0.0.1:8001"]
        );
        assert!(args.engine_api_key.is_empty());
    }

    #[test]
    fn engine_env_vars_split_on_commas_and_pair_by_position() {
        with_env_vars(
            &[
                ("SPARK_DASHBOARD_ENGINE", "vllm,vllm"),
                (
                    "SPARK_DASHBOARD_ENGINE_URL",
                    "http://127.0.0.1:8000,http://127.0.0.1:8001",
                ),
                ("SPARK_DASHBOARD_ENGINE_API_KEY", "key-a,key-b"),
            ],
            || {
                let args = parse(&[]);
                assert_eq!(args.engine, vec!["vllm", "vllm"]);
                assert_eq!(
                    args.engine_url,
                    vec!["http://127.0.0.1:8000", "http://127.0.0.1:8001"]
                );
                assert_eq!(args.engine_api_key, vec!["key-a", "key-b"]);
            },
        );
    }

    /// Each engine type is configured by its CLI name, in any case; an
    /// unknown one is left out rather than guessed.
    #[test]
    fn engine_flags_name_each_engine_type() {
        let _guard = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let args = parse(&[
            "--engine",
            "vllm,SGLang,ollama,llamacpp,llama.cpp,Llama-CPP,Infernix,Hibana,Basalt,\
             TensorRT-LLM,tensorrtllm,trtllm,TRT-LLM,TensorFold,DGPP,llamafile,NemoChonk",
            "--engine-url",
            "http://127.0.0.1:8000,http://127.0.0.1:30000,http://127.0.0.1:11434,\
             http://127.0.0.1:9931,http://127.0.0.1:8080,http://127.0.0.1:8081,\
             http://127.0.0.1:8090,http://127.0.0.1:30007,http://127.0.0.1:8070,\
             http://127.0.0.1:8010,http://127.0.0.1:8011,http://127.0.0.1:8012,\
             http://127.0.0.1:8013,http://127.0.0.1:8083,http://127.0.0.1:8084,\
             http://127.0.0.1:8082,http://127.0.0.1:8008",
        ]);
        let overrides: Vec<_> = engine_overrides(&args, &ApiKeyResolver::default())
            .into_iter()
            .map(|o| (o.engine_type, o.endpoint))
            .collect();
        assert_eq!(
            overrides,
            [
                (EngineType::Vllm, "http://127.0.0.1:8000".to_string()),
                (EngineType::Sglang, "http://127.0.0.1:30000".to_string()),
                (EngineType::Ollama, "http://127.0.0.1:11434".to_string()),
                // llama.cpp under each of its three spellings.
                (EngineType::LlamaCpp, "http://127.0.0.1:9931".to_string()),
                (EngineType::LlamaCpp, "http://127.0.0.1:8080".to_string()),
                (EngineType::LlamaCpp, "http://127.0.0.1:8081".to_string()),
                (EngineType::Infernix, "http://127.0.0.1:8090".to_string()),
                (EngineType::Hibana, "http://127.0.0.1:30007".to_string()),
                (EngineType::Basalt, "http://127.0.0.1:8070".to_string()),
                // TensorRT-LLM under each of its four spellings.
                (EngineType::TensorRtLlm, "http://127.0.0.1:8010".to_string()),
                (EngineType::TensorRtLlm, "http://127.0.0.1:8011".to_string()),
                (EngineType::TensorRtLlm, "http://127.0.0.1:8012".to_string()),
                (EngineType::TensorRtLlm, "http://127.0.0.1:8013".to_string()),
                (EngineType::TensorFold, "http://127.0.0.1:8083".to_string()),
                (EngineType::Dgpp, "http://127.0.0.1:8084".to_string()),
                (EngineType::NemoChonk, "http://127.0.0.1:8008".to_string()),
            ]
        );
    }

    /// A zero poll interval would panic the metrics collector, so it is
    /// refused at parse time. Unset, a snapshot goes out every 500 ms.
    #[test]
    fn poll_interval_rejects_zero() {
        let _guard = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        assert!(Cli::try_parse_from(["spark-dashboard", "--poll-interval", "0"]).is_err());
        assert_eq!(parse(&["--poll-interval", "1"]).poll_interval, 1);
        assert_eq!(parse(&[]).poll_interval, 500);
    }

    #[test]
    fn there_is_no_public_dashboard_until_it_has_a_port() {
        let _guard = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let args = parse(&[]);
        assert_eq!(args.public_port, None);
        assert_eq!(args.public_bind, "0.0.0.0");
        assert_eq!(parse(&["--public-port", "3001"]).public_port, Some(3001));
        // The operator is told the port, so it cannot be one the system picks.
        assert!(Cli::try_parse_from(["spark-dashboard", "--public-port", "0"]).is_err());
    }

    #[test]
    fn the_public_port_and_address_read_their_env_vars() {
        with_env_vars(
            &[
                ("SPARK_DASHBOARD_PUBLIC_PORT", "3001"),
                ("SPARK_DASHBOARD_PUBLIC_BIND", "127.0.0.1"),
            ],
            || {
                let args = parse(&[]);
                assert_eq!(args.public_port, Some(3001));
                assert_eq!(args.public_bind, "127.0.0.1");
            },
        );
    }

    #[tokio::test]
    async fn a_port_that_is_taken_is_named_in_the_error() {
        let taken = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = taken.local_addr().unwrap().port();
        let error = bind("public port", "127.0.0.1", port).await.unwrap_err();
        assert!(error.contains(&format!("public port {port}")), "{error}");
    }

    #[tokio::test]
    async fn a_demo_keeps_retention_out_of_the_state_directory() {
        use engines::{prometheus::ParsedMetrics, warmup::WarmupTracker, EngineType};

        for (demo, stored) in [(true, false), (false, true)] {
            let dir = tempfile::tempdir().unwrap();
            let retention = open_retention(demo, dir.path(), false).await;
            let scrape = ParsedMetrics {
                counters: [("requests".to_string(), 7.0)].into(),
                ..ParsedMetrics::default()
            };
            retention
                .scope(EngineType::Vllm, "http://127.0.0.1:8000", Some("a-model"))
                .observe(&scrape, &WarmupTracker::new(0, "requests"));
            retention.flush().await.expect("flushed");

            let written = dir.path().join("retention.json").exists();
            assert_eq!(written, stored, "demo: {demo}");
        }
    }

    #[test]
    fn state_dir_defaults_to_the_systemd_state_directory() {
        let _guard = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        assert_eq!(parse(&[]).state_dir, "/var/lib/spark-dashboard");
    }

    #[test]
    fn state_dir_reads_its_env_var() {
        with_env_vars(&[("SPARK_DASHBOARD_STATE_DIR", "/srv/spark/state")], || {
            assert_eq!(parse(&[]).state_dir, "/srv/spark/state");
        });
    }

    #[test]
    fn state_dir_flag_takes_precedence_over_its_env_var() {
        with_env_vars(&[("SPARK_DASHBOARD_STATE_DIR", "/srv/spark/state")], || {
            let args = parse(&["--state-dir", "/tmp/override"]);
            assert_eq!(args.state_dir, "/tmp/override");
        });
    }

    #[test]
    fn engine_flags_take_precedence_over_env_vars() {
        with_env_vars(
            &[
                ("SPARK_DASHBOARD_ENGINE", "vllm"),
                ("SPARK_DASHBOARD_ENGINE_URL", "http://127.0.0.1:8000"),
            ],
            || {
                let args = parse(&["--engine-url", "http://127.0.0.1:9000"]);
                assert_eq!(args.engine, vec!["vllm"]);
                assert_eq!(args.engine_url, vec!["http://127.0.0.1:9000"]);
            },
        );
    }

    #[test]
    fn demo_is_off_by_default_and_on_with_the_flag() {
        let _guard = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        assert!(!parse(&[]).demo);
        assert!(parse(&["--demo"]).demo);
        assert!(!parse(&["--demo=false"]).demo);
    }

    #[test]
    fn demo_reads_its_env_var() {
        with_env_vars(&[("SPARK_DASHBOARD_DEMO", "1")], || {
            assert!(parse(&[]).demo);
        });
    }

    #[test]
    fn a_demo_simulates_two_gpus_unless_told_otherwise() {
        let _guard = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let count = |args: &[&str]| simulated_gpu_count(&parse(args));
        assert_eq!(count(&["--demo"]), 2);
        assert_eq!(count(&["--demo", "--simulate-gpus", "0"]), 2);
        assert_eq!(count(&["--demo", "--simulate-gpus", "3"]), 3);
        assert_eq!(count(&["--simulate-gpus", "1"]), 1);
        assert_eq!(count(&[]), 0);
    }
}
