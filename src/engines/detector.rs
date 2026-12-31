use super::common::EngineHttp;
use super::llamacpp;
use super::ollama::OllamaHost;
use super::{ApiKeyResolver, DeploymentMode, EngineType};
use std::collections::{HashMap, HashSet};
use std::ffi::OsString;

/// A candidate engine discovered by the detection layers.
#[derive(Clone, Debug)]
pub struct DetectedEngine {
    pub engine_type: EngineType,
    pub endpoint: String,
    pub deployment_mode: DeploymentMode,
    /// Model identity recovered from the launch command line (e.g. `vllm serve
    /// unsloth/Llama-3.2-1B-Instruct` or `--model Qwen/Qwen2.5-3B`). Used as a
    /// fallback when `/v1/models` returns a bare slug without the HF-style
    /// `Provider/` prefix that the operator actually started the server with.
    pub served_model: Option<String>,
    /// What the launch loaded, as its command line spells it and whatever it
    /// serves it as: a repo id, a hub-cache path, or a local file or
    /// directory. Never a served name (`--served-model-name`, `--alias`). The
    /// best clue to which published model it is (`identity::clues`); the
    /// display name stays `served_model`'s.
    pub model_source: Option<String>,
    /// Host-namespace PIDs belonging to this engine: the detected process and
    /// its descendants (native scan), or every process `docker top` reports
    /// for the container. Matched against NVML's per-device compute-process
    /// lists to attribute the engine to the GPU(s) it runs on.
    pub pids: Vec<u32>,
    /// The `pids` whose own command line runs the engine's server, without
    /// its workers and whatever else its container runs: all of a container's
    /// when none is recognized. A round that finds none of the ones found
    /// before has found another launch (`engines::EngineState::replaced_by`).
    pub server_pids: Vec<u32>,
    /// Docker container id (full) when discovered via the Docker scan layer;
    /// `None` for natively-detected engines. Used by the log viewer to stream
    /// the same container the dashboard is showing metrics for, rather than
    /// re-scanning and potentially picking a different one.
    pub container_id: Option<String>,
    /// Where else to probe, in order, when `endpoint` does not answer as
    /// this engine type: a llama-server whose launch names no port is on
    /// one of llama.cpp's default ports (`llamacpp::default_ports`), and
    /// only the probe can tell which; a container is on each published port
    /// and each of its addresses on its networks (`container_addresses`).
    /// Empty for every other candidate. Once verified, `endpoint` is the one
    /// that answered and these are the others it was probed on: a container
    /// that answers on another of its addresses one round is still the engine
    /// the engine map knows on the first (`engines::engine_key`).
    pub fallback_endpoints: Vec<String>,
    /// The container a Docker candidate was found in, as the Docker scan saw
    /// it: what a candidate that answers on none of its endpoints is
    /// reported by (`note_unverified_container`). `None` for native
    /// candidates.
    pub container: Option<ContainerInfo>,
}

/// What the Docker scan saw of the container a candidate was found in.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct ContainerInfo {
    /// Its name, without Docker's leading `/`.
    pub name: String,
    pub image: String,
    /// Its network mode (`host`, `bridge`, a user network, `container:<id>`),
    /// when the Docker API reported one.
    pub network_mode: Option<String>,
}

/// The port vLLM serves on when it is not told otherwise. Used wherever a
/// candidate is found but its port cannot be read off the command line.
const VLLM_DEFAULT_PORT: u16 = 8000;

/// SGLang's default HTTP port (`--port` unset), same role as above.
const SGLANG_DEFAULT_PORT: u16 = 30000;

/// The port an engine type serves on when it is not told otherwise. A
/// llama-server has two, by release, which its candidates carry whole
/// (`llamacpp::default_ports`); this is only the first a native one is
/// tried on.
fn default_port(engine_type: &EngineType) -> u16 {
    match engine_type {
        EngineType::Vllm => VLLM_DEFAULT_PORT,
        EngineType::Sglang => SGLANG_DEFAULT_PORT,
        EngineType::Ollama => super::ollama::DEFAULT_PORT,
        EngineType::LlamaCpp => llamacpp::default_ports(&DeploymentMode::Native)[0],
        EngineType::Infernix => super::infernix::DEFAULT_PORT,
        EngineType::Hibana => super::hibana::DEFAULT_PORT,
        EngineType::Basalt => super::basalt::DEFAULT_PORT,
        EngineType::TensorRtLlm => super::trtllm::DEFAULT_PORT,
        EngineType::TensorFold => super::tensorfold::DEFAULT_PORT,
        EngineType::Dgpp => super::dgpp::DEFAULT_PORT,
        EngineType::NemoChonk => super::nemochonk::DEFAULT_PORT,
    }
}

// ---------------------------------------------------------------------------
// Public detection entry point
// ---------------------------------------------------------------------------

/// Run three-layer detection: process scan, Docker query, API health probe.
///
/// Returns only engines whose API health probe succeeded (ready to serve).
pub async fn detect_engines(
    sys: &sysinfo::System,
    client: &reqwest::Client,
    api_keys: &ApiKeyResolver,
) -> Vec<DetectedEngine> {
    // Layer 1: process scan
    let mut candidates = detect_by_process(sys);

    // Layer 2: Docker scan (Linux-only)
    let docker_candidates = detect_docker_engines().await;
    merge_docker_candidates(&mut candidates, docker_candidates);

    // Layer 3: API health probe -- verify each candidate is actually reachable
    verify_candidates(candidates, client, api_keys).await
}

/// The candidates whose API answers as their engine type, each on the first
/// of its endpoints that does (`endpoint`, then `fallback_endpoints`).
///
/// Two candidates verified on one endpoint are one server, and become one
/// engine (`join_on_endpoint`) on the container's view of it — its model
/// too, where it names one. The host scan's guess at a llama-server's
/// default port and a container whose processes could not be listed can
/// meet there, though they had no endpoint in common before the probe.
async fn verify_candidates(
    candidates: Vec<DetectedEngine>,
    client: &reqwest::Client,
    api_keys: &ApiKeyResolver,
) -> Vec<DetectedEngine> {
    // Candidates are probed side by side, each capped, so a round costs the
    // slowest candidate (at most CANDIDATE_PROBE_BUDGET), not the sum.
    let probes = candidates.into_iter().map(|mut candidate| async move {
        let fallbacks = std::mem::take(&mut candidate.fallback_endpoints);
        let endpoints: Vec<String> = std::iter::once(candidate.endpoint.clone())
            .chain(fallbacks)
            .collect();
        // How many of `endpoints` the probe got to: one cut off by the
        // budget has not tried the rest.
        let reached = std::sync::atomic::AtomicUsize::new(0);
        let probe = async {
            for endpoint in &endpoints {
                reached.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                let http =
                    EngineHttp::new(client.clone(), endpoint.clone(), api_keys.resolve(endpoint));
                if probe_engine(&http, &candidate.engine_type).await {
                    return Some(endpoint.clone());
                }
            }
            None
        };
        let Some(endpoint) = tokio::time::timeout(CANDIDATE_PROBE_BUDGET, probe)
            .await
            .ok()
            .flatten()
        else {
            if let Some(container) = &candidate.container {
                note_unverified_container(&candidate, container, &endpoints, reached.into_inner());
            }
            return None;
        };
        if let Some(container) = &candidate.container {
            forget_unverified_container(&candidate, container);
        }
        if endpoint != candidate.endpoint {
            tracing::debug!(
                "{} candidate is not on {}; it answers on {endpoint}",
                candidate.engine_type,
                candidate.endpoint,
            );
        }
        candidate.fallback_endpoints = endpoints.into_iter().filter(|e| *e != endpoint).collect();
        candidate.endpoint = endpoint;
        Some(candidate)
    });
    let mut verified = Vec::new();
    for candidate in futures_util::future::join_all(probes)
        .await
        .into_iter()
        .flatten()
    {
        join_on_endpoint(&mut verified, candidate);
    }
    verified
}

/// The most one candidate's verification may take: two sequential requests
/// at the 2 s engine timeout (SGLang's `/ready` then `/model_info`, Ollama's
/// and llama.cpp's two routes). A longer chain — fallback endpoints that hang
/// — drops that candidate for the round instead of the whole round.
const CANDIDATE_PROBE_BUDGET: std::time::Duration = std::time::Duration::from_secs(4);

/// How long a detection probe waits for its TCP connection. Every candidate
/// is on this host — its loopback, its interfaces, or a container's address
/// on one of its Docker networks — where a connection is made or refused in
/// well under a millisecond. Only an address nothing answers at all hangs
/// instead: a container's address on a network the dashboard is not
/// attached to (a bridge-networked dashboard's view of another network),
/// which would otherwise hold its candidate for the whole 2 s request
/// timeout on every endpoint, every detection round.
const PROBE_CONNECT_TIMEOUT: std::time::Duration = std::time::Duration::from_millis(400);

/// The HTTP client detection probes candidates with (`detect_engines`): the
/// engines' own 2 s request timeout, and `PROBE_CONNECT_TIMEOUT` to connect.
/// It keeps no idle connections: probes run every 5 s, and vLLM's uvicorn
/// closes a keep-alive connection after exactly 5 s idle, so a pooled one is
/// often reused just as the server drops it and the probe fails at once.
pub fn probe_client() -> reqwest::Client {
    reqwest::Client::builder()
        .pool_max_idle_per_host(0)
        .timeout(std::time::Duration::from_secs(2))
        .connect_timeout(PROBE_CONNECT_TIMEOUT)
        .build()
        .unwrap_or_default()
}

/// Say at info that a container classified as an engine answered on none of
/// the endpoints it was probed on — `endpoints`, of which the probe reached
/// the first `reached` before its budget ran out — and so is not shown: a
/// dropped container was otherwise silent below debug, and the dashboard
/// simply showed no engine. Once per container and endpoints, not every
/// detection tick — a container that stays unreachable would repeat it
/// forever — but again when the endpoints change (a restart on another
/// network or port), or once it has been verified since
/// (`forget_unverified_container`).
fn note_unverified_container(
    candidate: &DetectedEngine,
    container: &ContainerInfo,
    endpoints: &[String],
    reached: usize,
) {
    let (noticed, key) = notice_key(candidate, container, endpoints);
    if !first_notice(&UNVERIFIED_NOTICES, noticed, key) {
        return;
    }
    let (tried, untried) = endpoints.split_at(reached.min(endpoints.len()));
    let untried = if untried.is_empty() {
        String::new()
    } else {
        format!(
            " (the probe ran out of time before trying {})",
            untried.join(", ")
        )
    };
    tracing::info!(
        "{} container {} (image {}, network {}) did not answer as {} on {}{untried} this \
         round; it is retried every detection round. If it is not still starting, the dashboard cannot reach it \
         there: publish its port, or configure it with --engine-url <url>. A dashboard in a \
         bridge-networked container reaches neither a container's IP on another network nor \
         a port published on the host's localhost: publish the port and point --engine-url \
         at http://host.docker.internal:<port>, or attach the dashboard to the engine's \
         network.",
        candidate.engine_type,
        if container.name.is_empty() {
            "?"
        } else {
            &container.name
        },
        container.image,
        container.network_mode.as_deref().unwrap_or("unknown"),
        candidate.engine_type,
        tried.join(", "),
    );
}

/// Forget that a container was noted as unverified, now that it has been
/// verified: should it stop answering later, that is news again.
fn forget_unverified_container(candidate: &DetectedEngine, container: &ContainerInfo) {
    forget_notice(
        &UNVERIFIED_NOTICES,
        &noticed_container(candidate, container),
    );
}

/// What `note_unverified_container` has said, per container: the endpoints
/// it was noted on.
static UNVERIFIED_NOTICES: std::sync::Mutex<std::collections::BTreeMap<String, String>> =
    std::sync::Mutex::new(std::collections::BTreeMap::new());

/// The container a note is about, as `UNVERIFIED_NOTICES` remembers it: its
/// id, else its name.
fn noticed_container(candidate: &DetectedEngine, container: &ContainerInfo) -> String {
    candidate
        .container_id
        .clone()
        .unwrap_or_else(|| container.name.clone())
}

/// A note's container (`noticed_container`) and its endpoints, sorted: the
/// same endpoints in another order are the same note.
fn notice_key(
    candidate: &DetectedEngine,
    container: &ContainerInfo,
    endpoints: &[String],
) -> (String, String) {
    let mut endpoints = endpoints.to_vec();
    endpoints.sort_unstable();
    endpoints.dedup();
    (noticed_container(candidate, container), endpoints.join(","))
}

/// The most containers `first_notice` remembers: past it, it forgets them
/// all and each is noted once more — containers come and go under new ids,
/// and a long-lived dashboard should not keep every one it ever saw.
const NOTICE_MEMORY: usize = 256;

/// Whether `container` is not yet noted on `endpoints`, remembering that it
/// now is.
fn first_notice(
    seen: &std::sync::Mutex<std::collections::BTreeMap<String, String>>,
    container: String,
    endpoints: String,
) -> bool {
    let mut seen = seen
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if seen.get(&container) == Some(&endpoints) {
        return false;
    }
    if !seen.contains_key(&container) && seen.len() >= NOTICE_MEMORY {
        seen.clear();
    }
    seen.insert(container, endpoints);
    true
}

/// Forget what `first_notice` remembers of `container`.
fn forget_notice(
    seen: &std::sync::Mutex<std::collections::BTreeMap<String, String>>,
    container: &str,
) {
    seen.lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .remove(container);
}

/// Merge Docker results into the process-scan candidates.
///
/// First, every container claims its own processes
/// (`absorb_container_processes`): a process that belongs to a container is
/// never a native engine of its own, the container is the engine.
///
/// Then key by (engine_type, endpoint) so multiple instances of the same
/// engine on different ports are preserved as distinct entries: a Docker
/// candidate on an endpoint the process scan has too joins that entry
/// (`join_on_endpoint`). This is also what still joins a container whose
/// processes could not be listed to the host scan's view of it.
fn merge_docker_candidates(
    candidates: &mut Vec<DetectedEngine>,
    mut docker_candidates: Vec<DetectedEngine>,
) {
    for container in &mut docker_candidates {
        absorb_container_processes(candidates, container);
    }
    for dc in docker_candidates {
        join_on_endpoint(candidates, dc);
    }
}

/// Add `candidate`, or fold it into the candidate of its engine type already
/// on its endpoint: one server is one engine.
///
/// The PID sets are united — `docker top` and the host process scan may each
/// see processes the other missed — and a container's view wins: Docker
/// detection is authoritative for the deployment mode and container
/// identity, and for the served model when it names one. The host scan
/// reads a containerized server's command line but not its environment (it
/// runs as root), so a llama.cpp container that names its model by
/// `LLAMA_ARG_ALIAS` is, to the host scan, only its `-m` path. Otherwise a
/// served-model hint fills in where there was none: Docker discovery often
/// sees the `--model` arg the operator launched with, while native process
/// scanning may not (e.g. when vLLM is launched inside a container with host
/// networking).
fn join_on_endpoint(candidates: &mut Vec<DetectedEngine>, candidate: DetectedEngine) {
    let Some(existing) = candidates
        .iter_mut()
        .find(|c| c.engine_type == candidate.engine_type && c.endpoint == candidate.endpoint)
    else {
        candidates.push(candidate);
        return;
    };
    let container_names_model =
        candidate.deployment_mode == DeploymentMode::Docker && candidate.served_model.is_some();
    if container_names_model || existing.served_model.is_none() {
        existing.served_model = candidate.served_model;
    }
    // One server, one model: either view's will do.
    if existing.model_source.is_none() {
        existing.model_source = candidate.model_source;
    }
    if candidate.deployment_mode == DeploymentMode::Docker {
        existing.deployment_mode = DeploymentMode::Docker;
    }
    for pid in candidate.pids {
        if !existing.pids.contains(&pid) {
            existing.pids.push(pid);
        }
    }
    existing.pids.sort_unstable();
    for pid in candidate.server_pids {
        if !existing.server_pids.contains(&pid) {
            existing.server_pids.push(pid);
        }
    }
    if existing.container_id.is_none() {
        existing.container_id = candidate.container_id;
    }
    if existing.container.is_none() {
        existing.container = candidate.container;
    }
    for endpoint in candidate.fallback_endpoints {
        if endpoint != existing.endpoint && !existing.fallback_endpoints.contains(&endpoint) {
            existing.fallback_endpoints.push(endpoint);
        }
    }
}

/// Take a container's processes out of the host-scan candidates: whatever
/// engine type and endpoint the host scan made of them, they are the
/// container's engine.
///
/// The host scan sees a container's processes like any other's — on the
/// host network and in `ps` alike — and reads an endpoint off their command
/// line, which need not be the string the Docker scan builds for the same
/// server: `--host 127.0.0.1 --port 8000` where the Docker scan says
/// `localhost:8000`, or the port inside the container where Docker publishes
/// another. Matched on the endpoint alone, one containerized engine was two,
/// a native one beside the container's. The container's `docker top` PIDs
/// (host-namespace, as the host scan's are) say which processes are its.
///
/// An Ollama server's address the host scan reads from its environment
/// instead, which it usually cannot read for a containerized server (it
/// runs as root), so it takes Ollama's default address: on a host that
/// also runs Ollama natively, the native server's, and the container's
/// server and runners would join the native engine and its GPU
/// association. The Docker scan reads the container's own `OLLAMA_HOST`
/// and published ports, so its endpoint stands, and the native engine
/// keeps only its own processes.
///
/// A candidate made only of the container's processes is absorbed, not
/// kept beside it: its PIDs are the container's already, so GPU association
/// loses none, and the model it read off the command line fills in where
/// the container's own command showed none (only for the same engine type;
/// the Docker scan's view of the container stands). A candidate that keeps
/// some processes stays native with them: a native server the host scan
/// grouped with a container's on one endpoint. A container whose processes
/// could not be listed claims none, and is joined by endpoint as before.
fn absorb_container_processes(
    candidates: &mut Vec<DetectedEngine>,
    container: &mut DetectedEngine,
) {
    candidates.retain_mut(|c| {
        if !c.pids.iter().any(|pid| container.pids.contains(pid)) {
            return true;
        }
        c.pids.retain(|pid| !container.pids.contains(pid));
        c.server_pids.retain(|pid| !container.pids.contains(pid));
        if !c.pids.is_empty() {
            return true;
        }
        if c.engine_type == container.engine_type {
            if container.served_model.is_none() {
                container.served_model = c.served_model.take();
            }
            if container.model_source.is_none() {
                container.model_source = c.model_source.take();
            }
        }
        false
    });
}

/// Which engine's server an argument names, if any. The launch forms:
///   * vLLM: the `vllm` CLI (`vllm serve ...`, also by path), and
///     `python -m vllm.entrypoints.openai.api_server ...`;
///   * SGLang: the `sglang` CLI (`sglang serve ...`, also by path), and
///     `python -m sglang.launch_server ...` (the documented one) or a
///     `sglang.srt` module.
///
/// Deliberately token-precise: a proxy named "sglang-sidecar" runs nothing
/// until a command line proves otherwise, and an argument that merely
/// contains an engine's name (a log file, a config file) is not the server
/// itself.
fn server_named_by(arg: &str) -> Option<EngineType> {
    if arg == "vllm" || arg.ends_with("/vllm") || arg.contains("vllm.entrypoints") {
        Some(EngineType::Vllm)
    } else if arg == "sglang"
        || arg.ends_with("/sglang")
        || arg.contains("sglang.launch_server")
        || arg.contains("sglang.srt")
    {
        Some(EngineType::Sglang)
    } else {
        None
    }
}

/// Whether a command line is `ollama serve`, Ollama's server: the program
/// `ollama` (by any path; `ollama.exe` harmlessly too) with `serve` as its
/// subcommand. Token-exact on both counts: `serve` is a substring of
/// `llama-server`, the child Ollama runs each GGUF model in from v0.35, and
/// `ollama runner` — each model's child up to v0.19, and an MLX model's on
/// v0.40 — is the same program with another subcommand. No model appears on
/// the command line; Ollama loads them on demand.
fn is_ollama_server(args: &[&str]) -> bool {
    let program = args
        .first()
        .map(|arg| arg.rsplit(&['/', '\\'][..]).next().unwrap_or(arg));
    matches!(program, Some("ollama" | "ollama.exe")) && args.get(1) == Some(&"serve")
}

/// Whether a command line runs llama.cpp's server: the program `llama-server`
/// by any path (the official images' `/app/llama-server`, a release
/// tarball's, Ollama's own child from v0.35). Only the program counts —
/// nothing runs llama-server as a module or a subcommand — so a process that
/// names it among its arguments (`journalctl -u llama-server`, `tmux new -s
/// llama-server`) is not one. That matters more than for vLLM or SGLang: a
/// llama-server's descendants are its own (`engines_from_processes`), and a
/// tmux session named after it would otherwise hide every server started
/// inside it. Docker Desktop's renamed `com.docker.llama-server` serves its
/// model runner on a Unix socket and is not one either.
fn is_llama_server(args: &[&str]) -> bool {
    let program = args
        .first()
        .map(|arg| arg.rsplit(&['/', '\\'][..]).next().unwrap_or(arg));
    matches!(program, Some("llama-server" | "llama-server.exe"))
}

/// Whether `arg` is the program `infernix-serve`, by any path (a build
/// tree's `build/apps/infernix-serve`, a container's
/// `/src/build-native/apps/infernix-serve`; Windows' `infernix-serve.exe`).
/// Token-exact: `infernix-serve-wrapper` is not it.
fn is_infernix_serve_program(arg: &str) -> bool {
    matches!(
        arg.rsplit(&['/', '\\'][..]).next(),
        Some("infernix-serve" | "infernix-serve.exe")
    )
}

/// Whether a command line runs infernix's server: the program
/// `infernix-serve` (`is_infernix_serve_program`). Only the program counts,
/// as for llama-server — nothing runs it as a module or a subcommand — so
/// `journalctl -u infernix-serve` or a tmux session named after it is not
/// one.
fn is_infernix_serve(args: &[&str]) -> bool {
    args.first()
        .is_some_and(|program| is_infernix_serve_program(program))
}

/// Whether `arg` is Hibana's command-line program by any path: `hibana`, or
/// `sharar`, its former name, which v0.3.0 still installs. Token-exact.
fn is_hibana_program(arg: &str) -> bool {
    matches!(
        arg.rsplit(&['/', '\\'][..]).next(),
        Some("hibana" | "sharar")
    )
}

/// Where Hibana's server is among a command's words: the first
/// `hibana serve` (or `sharar serve`), the program by any path with `serve`
/// right after it. `hibana engine`, which `hibana serve --tp 2` starts once
/// per rank, is not it: a tensor-parallel rank is out of scope.
fn hibana_serve_position<S: AsRef<str>>(args: &[S]) -> Option<usize> {
    args.windows(2)
        .position(|pair| is_hibana_program(pair[0].as_ref()) && pair[1].as_ref() == "serve")
}

/// Whether a command line runs Hibana's server: `hibana serve` as the
/// program itself, or behind a launcher that runs it on this host — its
/// venv's interpreter (the console script's own shebang, `python -m
/// hibana`) or `uv run` — and either of those behind `sudo`. Behind anything
/// else it is not, `sudo` or not: `ssh spark hibana serve` serves on another
/// host, `docker exec c hibana serve` in a container the Docker scan reads,
/// and a shell script's argument runs only when the script starts it, as a
/// process of its own.
fn is_hibana_server(args: &[&str]) -> bool {
    let program = args
        .first()
        .map(|arg| arg.rsplit('/').next().unwrap_or(arg));
    match program {
        Some("sudo") => is_hibana_server(sudo_command(args)),
        Some(program) if program.starts_with("python") || program == "uv" => {
            hibana_serve_position(args).is_some()
        }
        _ => hibana_serve_position(args) == Some(0),
    }
}

/// Whether `arg` is Basalt's program by any path: `bin/basalt` of a
/// release, `basalt` on the `PATH` of its image (`basalt.exe` on Windows).
/// Token-exact.
fn is_basalt_program(arg: &str) -> bool {
    matches!(
        arg.rsplit(&['/', '\\'][..]).next(),
        Some("basalt" | "basalt.exe")
    )
}

/// Where Basalt's launcher is among a command's words: the first
/// `basalt serve`, the program by any path with `serve` right after it. The
/// engine the server runs, `basalt --serve`, is not it.
fn basalt_serve_position<S: AsRef<str>>(args: &[S]) -> Option<usize> {
    args.windows(2)
        .position(|pair| is_basalt_program(pair[0].as_ref()) && pair[1].as_ref() == "serve")
}

/// Whether a command names Basalt's binary as its `--engine-bin`, either as
/// `--engine-bin <path>` or `--engine-bin=<path>`.
fn names_basalt_engine(args: &[&str]) -> bool {
    args.iter()
        .enumerate()
        .any(|(i, arg)| match arg.strip_prefix("--engine-bin") {
            Some("") => args.get(i + 1).is_some_and(|bin| is_basalt_program(bin)),
            Some(inline) => inline.strip_prefix('=').is_some_and(is_basalt_program),
            None => false,
        })
}

/// Whether a command line runs Basalt's server: the Python process that
/// owns its port, `python -m serve.server` with `--engine-bin` naming the
/// `basalt` binary — what `basalt serve` execs, and the only form a running
/// server has — or the launcher `basalt serve` itself, the form a
/// container's entrypoint names. Either behind `sudo` too. The engine the
/// server runs as its child, `basalt --serve`, opens no port and is not a
/// server; `serve.server` without Basalt's engine is some other program's
/// module.
fn is_basalt_server(args: &[&str]) -> bool {
    let program = args
        .first()
        .map(|arg| arg.rsplit('/').next().unwrap_or(arg));
    match program {
        Some("sudo") => is_basalt_server(sudo_command(args)),
        Some(program) if program.starts_with("python") => {
            args.windows(2).any(|pair| pair == ["-m", "serve.server"]) && names_basalt_engine(args)
        }
        _ => basalt_serve_position(args) == Some(0),
    }
}

/// Whether `arg` is TensorRT-LLM's server program, `trtllm-serve`, by any
/// path (`/usr/local/bin/trtllm-serve`, the console script its images
/// install). Token-exact: `trtllm-bench` and `trtllm-eval` are other
/// programs.
fn is_trtllm_serve_program(arg: &str) -> bool {
    arg.rsplit(&['/', '\\'][..]).next() == Some("trtllm-serve")
}

/// `trtllm-serve`'s subcommands other than its OpenAI server (`serve`, the
/// default): a disaggregated router and its workers, a multimodal encoder,
/// an embeddings server.
const TRTLLM_OTHER_SUBCOMMANDS: [&str; 4] = [
    "disaggregated",
    "disaggregated_mpi_worker",
    "mm_embedding_serve",
    "embeddings",
];

/// Whether the words after `trtllm-serve` run its OpenAI server over HTTP:
/// no other subcommand, and no `--grpc`, which serves no HTTP API.
fn trtllm_serves_http<S: AsRef<str>>(rest: &[S]) -> bool {
    let other_subcommand = rest
        .first()
        .is_some_and(|word| TRTLLM_OTHER_SUBCOMMANDS.contains(&word.as_ref()));
    let grpc = rest.iter().any(|word| {
        let word = word.as_ref();
        word == "--grpc" || word.starts_with("--grpc=")
    });
    !other_subcommand && !grpc
}

/// Where TensorRT-LLM's server starts among a command's words: the word
/// after the first `trtllm-serve` by any path, or after `-m
/// tensorrt_llm.commands.serve`, when the words from there run the OpenAI
/// server (`trtllm_serves_http`).
fn trtllm_serve_args<S: AsRef<str>>(args: &[S]) -> Option<usize> {
    let start = args
        .iter()
        .position(|arg| is_trtllm_serve_program(arg.as_ref()))
        .map(|i| i + 1)
        .or_else(|| {
            args.windows(2)
                .position(|pair| {
                    pair[0].as_ref() == "-m" && pair[1].as_ref() == "tensorrt_llm.commands.serve"
                })
                .map(|i| i + 2)
        })?;
    trtllm_serves_http(&args[start..]).then_some(start)
}

/// Whether a command line runs TensorRT-LLM's OpenAI server: `trtllm-serve`
/// as the program, or as the script of a Python interpreter — the console
/// script's own form, `python3 /usr/local/bin/trtllm-serve` — or `python -m
/// tensorrt_llm.commands.serve`; each behind `sudo` too. Behind any other
/// launcher it is not (`mpirun`, `srun`, `trtllm-llmapi-launch`, `ssh`,
/// `docker exec`): the server it starts is a process of its own.
fn is_trtllm_server(args: &[&str]) -> bool {
    let program = args
        .first()
        .map(|arg| arg.rsplit(&['/', '\\'][..]).next().unwrap_or(arg));
    match program {
        Some("sudo") => is_trtllm_server(sudo_command(args)),
        Some(program) if program.starts_with("python") => {
            let script = args.get(1).is_some_and(|arg| is_trtllm_serve_program(arg));
            let module = args.get(1..3) == Some(&["-m", "tensorrt_llm.commands.serve"][..]);
            (script || module) && trtllm_serve_args(args).is_some()
        }
        _ => {
            args.first().is_some_and(|arg| is_trtllm_serve_program(arg))
                && trtllm_serve_args(args).is_some()
        }
    }
}

/// Whether `arg` is TensorFold's program by any path: `tensorfold-native`,
/// the release archive's and the official image's; `tensorfold`, the name
/// Homebrew links to the same binary too; or a family build,
/// `tensorfold-<family>` (`tensorfold-dsv41`, `tensorfold-xpu`); `.exe` on
/// Windows. Another program named so is no TensorFold the probe finds
/// (`tensorfold::identify`).
fn is_tensorfold_program(arg: &str) -> bool {
    let name = arg.rsplit(&['/', '\\'][..]).next().unwrap_or(arg);
    let name = name.strip_suffix(".exe").unwrap_or(name);
    name == "tensorfold"
        || name
            .strip_prefix("tensorfold-")
            .is_some_and(|family| !family.is_empty())
}

/// Where TensorFold's server starts among a command's words: the word after
/// `serve`, right after the first TensorFold program by any path or
/// `python -m tensorfold`. Nothing goes between: the server refuses a flag
/// before its subcommand. Every other subcommand (`start`, `chat`,
/// `benchmark`, `pull`, `models`, ...) is not the server, nor is `serve
/// --router`, which fronts servers of its own.
fn tensorfold_serve_args<S: AsRef<str>>(args: &[S]) -> Option<usize> {
    let program = args
        .iter()
        .position(|arg| is_tensorfold_program(arg.as_ref()))?;
    let start = program + 2;
    let serves = args.get(program + 1).map(AsRef::as_ref) == Some("serve")
        && !args[start..].iter().any(|arg| arg.as_ref() == "--router");
    serves.then_some(start)
}

/// Whether a command line runs TensorFold's server: `tensorfold-native
/// serve`, `tensorfold serve` or a family build's by any path, or the
/// Python server's `python -m tensorfold serve` and its `tensorfold` script
/// as its interpreter runs it; each behind `sudo` too.
fn is_tensorfold_server(args: &[&str]) -> bool {
    let program = args
        .first()
        .map(|arg| arg.rsplit(&['/', '\\'][..]).next().unwrap_or(arg));
    match program {
        Some("sudo") => is_tensorfold_server(sudo_command(args)),
        Some(program) if program.starts_with("python") => {
            let module = args.get(1..3) == Some(&["-m", "tensorfold"][..]);
            let script = args.get(1).is_some_and(|arg| is_tensorfold_program(arg));
            (module || script) && tensorfold_serve_args(args).is_some()
        }
        _ => {
            args.first().is_some_and(|arg| is_tensorfold_program(arg))
                && tensorfold_serve_args(args).is_some()
        }
    }
}

/// Whether `arg` is DGPP's server program, `dgpp-serve`, by any path
/// (`build-release/dgpp-serve`, `/usr/local/bin/dgpp-serve`, etc.).
fn is_dgpp_serve_program(arg: &str) -> bool {
    matches!(
        arg.rsplit(&['/', '\\'][..]).next(),
        Some("dgpp-serve" | "dgpp-serve.exe")
    )
}

/// Position of `dgpp-serve` among a command's words, when launched directly
/// or behind an entrypoint wrapper.
#[cfg(any(target_os = "linux", test))]
fn dgpp_serve_position<S: AsRef<str>>(args: &[S]) -> Option<usize> {
    args.iter()
        .position(|arg| is_dgpp_serve_program(arg.as_ref()))
}

/// Whether a command line runs DGPP's server (`dgpp-serve`), including behind
/// `sudo`.
fn is_dgpp_serve(args: &[&str]) -> bool {
    let program = args
        .first()
        .map(|arg| arg.rsplit('/').next().unwrap_or(arg));
    match program {
        Some("sudo") => is_dgpp_serve(sudo_command(args)),
        _ => args.first().is_some_and(|arg| is_dgpp_serve_program(arg)),
    }
}

/// The command a `sudo` command line runs: its words after `sudo`'s own
/// options (`-u hibana`, `--user=hibana`, `-E`) and the `NAME=value`
/// settings it passes on.
fn sudo_command<'a, 'b>(args: &'a [&'b str]) -> &'a [&'b str] {
    /// `sudo`'s options that take the next word as their value.
    const VALUED: [&str; 18] = [
        "-u",
        "--user",
        "-g",
        "--group",
        "-C",
        "--close-from",
        "-D",
        "--chdir",
        "-p",
        "--prompt",
        "-r",
        "--role",
        "-t",
        "--type",
        "-T",
        "--command-timeout",
        "-U",
        "--other-user",
    ];
    let setting = |arg: &str| {
        arg.split_once('=').is_some_and(|(name, _)| {
            !name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
        })
    };
    let mut i = 1;
    while let Some(&arg) = args.get(i) {
        if arg == "--" {
            i += 1;
            break;
        }
        if VALUED.contains(&arg) {
            i += 2;
        } else if arg.starts_with('-') || setting(arg) {
            i += 1;
        } else {
            break;
        }
    }
    args.get(i..).unwrap_or_default()
}

/// Whether `arg` names NemoChonk's HTTP server script or module.
#[cfg(any(target_os = "linux", test))]
fn nemo_chonk_server_arg<S: AsRef<str>>(arg: &S) -> bool {
    let arg = arg.as_ref();
    let script = arg.rsplit(&['/', '\\'][..]).next();
    let from_server_dir = arg
        .split(['/', '\\'])
        .rev()
        .nth(1)
        .is_some_and(|dir| dir.eq_ignore_ascii_case("server"));
    (script == Some("http_server.py") && from_server_dir) || arg == "server.http_server"
}

/// Position of NemoChonk's Python HTTP server in a command line. A Python
/// interpreter must actually run the script or `server.http_server` module;
/// merely mentioning either in another program's arguments is not evidence.
/// Python's common no-value options may precede the script.
#[cfg(any(target_os = "linux", test))]
fn nemo_chonk_server_position<S: AsRef<str>>(args: &[S]) -> Option<usize> {
    if args.first().is_some_and(nemo_chonk_server_arg) {
        return Some(0);
    }
    args.iter().enumerate().find_map(|(i, arg)| {
        let program = arg
            .as_ref()
            .rsplit(&['/', '\\'][..])
            .next()
            .unwrap_or(arg.as_ref());
        if !program.starts_with("python") {
            return None;
        }
        let mut next = i + 1;
        while args.get(next).is_some_and(|option| {
            matches!(
                option.as_ref(),
                "-B" | "-d" | "-E" | "-I" | "-O" | "-OO" | "-q" | "-R" | "-S" | "-s" | "-u" | "-v"
            )
        }) {
            next += 1;
        }
        if args.get(next).map(AsRef::as_ref) == Some("-m") {
            (args.get(next + 1).is_some_and(nemo_chonk_server_arg)).then_some(next + 1)
        } else {
            args.get(next)
                .is_some_and(nemo_chonk_server_arg)
                .then_some(next)
        }
    })
}

/// Whether a command line runs NemoChonk's HTTP server, including behind
/// `sudo` and `env`.
fn is_nemo_chonk_server(args: &[&str]) -> bool {
    match args.first() {
        Some(&"sudo") => is_nemo_chonk_server(sudo_command(args)),
        Some(&"env") => nemo_chonk_server_position(args).is_some(),
        Some(program)
            if program
                .rsplit('/')
                .next()
                .is_some_and(|name| name.starts_with("python"))
                || nemo_chonk_server_arg(&program) =>
        {
            nemo_chonk_server_position(args).is_some()
        }
        _ => false,
    }
}

/// NemoChonk's HTTP launch arguments: where it listens and which model it
/// exposes. `/v1/models` remains the primary source of model identity.
#[cfg(any(target_os = "linux", test))]
#[derive(Debug, Default, PartialEq)]
struct NemoChonkLaunch {
    served_model: Option<String>,
    model_source: Option<String>,
    host: Option<String>,
    port: Option<u16>,
}

#[cfg(any(target_os = "linux", test))]
impl NemoChonkLaunch {
    fn endpoint(&self) -> Option<String> {
        self.endpoints().into_iter().next()
    }

    fn endpoints(&self) -> Vec<String> {
        let Some(port) = self.port else {
            return vec![format!(
                "http://localhost:{}",
                super::nemochonk::DEFAULT_PORT
            )];
        };
        if port == 0 {
            return Vec::new();
        }
        match self.host.as_deref() {
            None | Some("localhost" | "127.0.0.1" | "::1") => {
                vec![format!("http://localhost:{port}")]
            }
            Some(host) => {
                let host = host.trim_matches(['[', ']']);
                let host = match host.parse::<std::net::IpAddr>() {
                    Ok(ip) if ip.is_unspecified() => "localhost".to_string(),
                    Ok(std::net::IpAddr::V6(ip)) => format!("[{ip}]"),
                    _ => host.to_string(),
                };
                vec![format!("http://{host}:{port}")]
            }
        }
    }
}

#[cfg(any(target_os = "linux", test))]
fn nemo_chonk_launch<S: AsRef<str>>(args: &[S]) -> Option<NemoChonkLaunch> {
    let position = nemo_chonk_server_position(args)?;
    let args: Vec<&str> = args.iter().map(AsRef::as_ref).collect();
    let mut launch = NemoChonkLaunch::default();
    let mut i = position + 1;
    while i < args.len() {
        let arg = args[i];
        let (flag, inline) = arg
            .split_once('=')
            .map_or((arg, None), |(flag, value)| (flag, Some(value)));
        let value = inline.or_else(|| args.get(i + 1).copied());
        match flag {
            "--model-name" | "--served-model-name" => {
                launch.served_model = value.map(str::to_string)
            }
            "--model-dir" => launch.model_source = value.map(str::to_string),
            "--host" => launch.host = value.map(str::to_string),
            "--port" => launch.port = value.and_then(|port| port.parse().ok()),
            _ => {}
        }
        let takes_value = inline.is_none()
            && matches!(
                flag,
                "--socket"
                    | "--model-dir"
                    | "--model-name"
                    | "--served-model-name"
                    | "--max-output-tokens"
                    | "--host"
                    | "--port"
                    | "--workers"
            );
        i += if takes_value { 2 } else { 1 };
    }
    Some(launch)
}

/// The engine a command line's program is, when the program alone says:
/// `ollama serve` (`is_ollama_server`), `llama-server` (`is_llama_server`),
/// `infernix-serve` (`is_infernix_serve`), `hibana serve`
/// (`is_hibana_server`), Basalt's server (`is_basalt_server`),
/// `trtllm-serve` (`is_trtllm_server`) or `tensorfold-native serve`
/// (`is_tensorfold_server`).
fn engine_of_program(args: &[&str]) -> Option<EngineType> {
    if is_ollama_server(args) {
        Some(EngineType::Ollama)
    } else if is_llama_server(args) {
        Some(EngineType::LlamaCpp)
    } else if is_infernix_serve(args) {
        Some(EngineType::Infernix)
    } else if is_hibana_server(args) {
        Some(EngineType::Hibana)
    } else if is_basalt_server(args) {
        Some(EngineType::Basalt)
    } else if is_trtllm_server(args) {
        Some(EngineType::TensorRtLlm)
    } else if is_tensorfold_server(args) {
        Some(EngineType::TensorFold)
    } else if is_dgpp_serve(args) {
        Some(EngineType::Dgpp)
    } else if is_nemo_chonk_server(args) {
        Some(EngineType::NemoChonk)
    } else {
        None
    }
}

/// Which engine a command line runs, if any. Ollama's server is told by its
/// program and subcommand together (`is_ollama_server`), llama.cpp's and
/// infernix's by their program (`is_llama_server`, `is_infernix_serve`),
/// Hibana's by its program and `serve` (`is_hibana_server`);
/// otherwise the first argument that names an engine's server decides. The
/// program comes before its arguments, so a path or flag value that happens
/// to name the other engine — `python3 -m sglang.launch_server
/// --download-dir /data/vllm` — cannot turn the process into that engine
/// too. A process is at most one engine.
fn engine_of_command<'a>(args: impl IntoIterator<Item = &'a str>) -> Option<EngineType> {
    let args: Vec<&str> = args.into_iter().collect();
    engine_of_program(&args).or_else(|| args.into_iter().find_map(server_named_by))
}

/// The argv form of [`engine_of_command`], for the host process scan: each
/// argument is intact, so a model path with spaces cannot split into a false
/// match.
fn engine_of_process(cmd: &[OsString]) -> Option<EngineType> {
    engine_of_command(cmd.iter().filter_map(|arg| arg.to_str()))
}

/// Whether a whole command line (a `docker top` row) runs the given engine's
/// server rather than something that merely mentions it — the same evidence
/// a host process is judged by: the binary being run, not a name somebody
/// chose.
///
/// Like everything the container classification uses, only reachable from the
/// Linux Docker path in normal builds, but the unit tests exercise it on every
/// platform — hence the `test` cfg.
#[cfg(any(target_os = "linux", test))]
fn runs_engine(command: &str, engine_type: &EngineType) -> bool {
    engine_of_command(command.split_whitespace()).as_ref() == Some(engine_type)
}

/// The served model named on a pre-joined command line, read the way the
/// engine type's own launcher spells it.
#[cfg(any(target_os = "linux", test))]
fn parse_model_for(engine_type: &EngineType, cmd: &str) -> Option<String> {
    match engine_type {
        EngineType::Vllm => parse_model_from_command_str(cmd),
        EngineType::Sglang => parse_sglang_model_from_command_str(cmd),
        // Ollama loads models on demand; none is named at launch.
        EngineType::Ollama => None,
        // The command line alone: the Docker scan reads a llama.cpp
        // container with its environment too (`llamacpp_launch`).
        EngineType::LlamaCpp => {
            llamacpp_launch(&cmd.split_whitespace().collect::<Vec<_>>(), |_| None).served_model()
        }
        EngineType::Infernix => {
            infernix_launch(&cmd.split_whitespace().collect::<Vec<_>>()).model_id
        }
        // `hibana serve inkling` names a target, not a model; `/v1/models`
        // lists the model.
        EngineType::Hibana => None,
        EngineType::Basalt => basalt_launch(&cmd.split_whitespace().collect::<Vec<_>>()).alias,
        EngineType::TensorRtLlm => {
            trtllm_launch(&cmd.split_whitespace().collect::<Vec<_>>()).served_model()
        }
        EngineType::TensorFold => {
            tensorfold_launch(&cmd.split_whitespace().collect::<Vec<_>>())?.served_model()
        }
        EngineType::Dgpp => dgpp_launch(&cmd.split_whitespace().collect::<Vec<_>>())
            .filter(DgppLaunch::serves_http)?
            .served_model(),
        EngineType::NemoChonk => {
            nemo_chonk_launch(&cmd.split_whitespace().collect::<Vec<_>>())?.served_model
        }
    }
}

/// What a pre-joined command line loaded (`DetectedEngine::model_source`).
#[cfg(any(target_os = "linux", test))]
fn parse_source_for(engine_type: &EngineType, cmd: &str) -> Option<String> {
    match engine_type {
        EngineType::Vllm => parse_model_from_command_str(cmd),
        EngineType::Sglang => sglang_model_arg(
            &cmd.split_whitespace().collect::<Vec<_>>(),
            &SGLANG_SOURCE_FLAGS,
        ),
        EngineType::Ollama => None,
        EngineType::LlamaCpp => {
            llamacpp_launch(&cmd.split_whitespace().collect::<Vec<_>>(), |_| None).model_source()
        }
        EngineType::Infernix => {
            infernix_launch(&cmd.split_whitespace().collect::<Vec<_>>()).artifact
        }
        EngineType::Hibana => None,
        EngineType::Basalt => basalt_launch(&cmd.split_whitespace().collect::<Vec<_>>()).model,
        EngineType::TensorRtLlm => trtllm_launch(&cmd.split_whitespace().collect::<Vec<_>>()).model,
        EngineType::TensorFold => tensorfold_launch(&cmd.split_whitespace().collect::<Vec<_>>())?
            .model()
            .map(str::to_string),
        EngineType::Dgpp => dgpp_launch(&cmd.split_whitespace().collect::<Vec<_>>())
            .filter(DgppLaunch::serves_http)?
            .model_source(),
        EngineType::NemoChonk => {
            nemo_chonk_launch(&cmd.split_whitespace().collect::<Vec<_>>())?.model_source
        }
    }
}

/// What a container's declared name, image and command say about which
/// engine (if any) it runs, and how far to trust that.
#[cfg(any(target_os = "linux", test))]
#[derive(Debug, PartialEq)]
struct ContainerClass {
    engine_type: EngineType,
    /// The image or command named this engine type — trusted as-is. A
    /// name-only match is not: an operator can name anything, so such a
    /// container must additionally be seen *running* the engine process.
    strong_signal: bool,
}

/// Whether an image is Ollama's own, `ollama/ollama`, from any registry and
/// under any tag or digest: `docker.io/ollama/ollama:0.40.5`,
/// `ollama/ollama:rocm`, `registry.local:5000/ollama/ollama@sha256:…`.
#[cfg(any(target_os = "linux", test))]
fn is_ollama_image(image: &str) -> bool {
    let repository = image_repository(image);
    repository == "ollama/ollama" || repository.ends_with("/ollama/ollama")
}

/// An image reference without its tag and digest:
/// `registry.local:5000/ollama/ollama:0.40.5@sha256:…` is
/// `registry.local:5000/ollama/ollama`.
#[cfg(any(target_os = "linux", test))]
fn image_repository(image: &str) -> &str {
    let name = image.split('@').next().unwrap_or(image);
    // A tag is a `:` after the last `/`; one before it is a registry port.
    match name.rfind(':') {
        Some(colon) if !name[colon..].contains('/') => &name[..colon],
        _ => name,
    }
}

/// How llama.cpp is spelled where people name things after it.
#[cfg(any(target_os = "linux", test))]
const LLAMACPP_SPELLINGS: [&str; 3] = ["llama.cpp", "llama-cpp", "llamacpp"];

/// Whether an image is a llama.cpp build: its repository — not its tag —
/// names llama.cpp, as the official `ghcr.io/ggml-org/llama.cpp` does, in
/// any of its spellings. Neither Ollama's image, which runs llama.cpp inside
/// but serves Ollama's API, nor `docker/model-runner`, which serves its
/// bundled llama-server on a Unix socket, names it.
#[cfg(any(target_os = "linux", test))]
fn is_llamacpp_image(image: &str) -> bool {
    let repository = image_repository(image);
    LLAMACPP_SPELLINGS
        .iter()
        .any(|spelling| repository.contains(spelling))
}

/// How TensorRT-LLM is spelled where people name things after it. A
/// container name may also say `trtllm`, after its programs.
#[cfg(any(target_os = "linux", test))]
const TRTLLM_SPELLINGS: [&str; 2] = ["tensorrt-llm", "tensorrt_llm"];

/// Whether an image is a TensorRT-LLM build: its repository — not its tag —
/// names TensorRT-LLM, as NVIDIA's `nvcr.io/nvidia/tensorrt-llm/release`
/// does. Triton's `tritonserver:<x>-trtllm-python-py3` names it only in its
/// tag.
#[cfg(any(target_os = "linux", test))]
fn is_trtllm_image(image: &str) -> bool {
    let repository = image_repository(image);
    TRTLLM_SPELLINGS
        .iter()
        .any(|spelling| repository.contains(spelling))
}

/// Rank the signals by how much they say:
///   1. the **image** is what was pulled to run here — Ollama's own image is
///      Ollama, one whose repository names llama.cpp is llama.cpp, and an
///      image that names exactly one of vLLM and SGLang is that engine. An
///      `lmsysorg/sglang` image whose command mentions vLLM (an env var, a
///      model path) is SGLang.
///   2. the **command** is what the entrypoint runs — its launch form, read
///      like a host process's (`ollama serve`, `llama-server` or
///      `infernix-serve` by any path, or the first argument naming a
///      server), so `python3 -m sglang.launch_server --model-path
///      /models/x-vllm-awq` is SGLang. `infernix-serve` counts behind an
///      entrypoint wrapper too (`/opt/nvidia/nvidia_entrypoint.sh
///      /src/build-native/apps/infernix-serve ...`, the CUDA images'), as
///      one more word naming a server: the first of them decides, so
///      `vllm serve ... --served-model-name infernix-serve` stays vLLM.
///      `hibana serve` counts behind a wrapper the same way, and so does
///      `trtllm-serve` (`/opt/nvidia/nvidia_entrypoint.sh trtllm-serve ...`).
///      Failing a launch form, a
///      command that mentions exactly one engine anywhere (a shell wrapper's
///      quoted `"vllm serve ..."`) still names it.
///   3. the **name** is what somebody typed — a weak signal the container's
///      processes must confirm. "llama" alone is no llama.cpp name: it is in
///      "ollama". An image is never infernix's: it is built locally
///      (`infernix-deps:local`) and names nothing. Nor Hibana's: it
///      publishes none, and a locally built one is named as its builder
///      likes. TensorRT-LLM's image (`nvcr.io/nvidia/tensorrt-llm/release`)
///      is as weak as a name: it runs benchmarks, builds and shells as much
///      as servers, so a `trtllm-serve` process must confirm it. So is
///      TensorFold's (`ghcr.io/ashhart/tensorfold`), whose entrypoint is
///      `tensorfold-native` for every subcommand: its command says
///      whether it serves (`tensorfold-native serve ...`), else a
///      `tensorfold-native serve` process must.
///
/// What stays tied — both engines named and no launch form to decide — goes
/// to vLLM: no one builds a "vllm-sglang" image on purpose, and the
/// mismatched container is more plausibly a vLLM deployment with sglang in a
/// sidecar name than the reverse.
///
/// Only reachable from the Linux Docker path in normal builds, but the unit
/// tests exercise it on every platform, hence the `test` cfg.
#[cfg(any(target_os = "linux", test))]
fn classify_container(names: &[String], image: &str, command: &str) -> Option<ContainerClass> {
    let mentions = |text: &str| (text.contains("vllm"), text.contains("sglang"));
    let class = |engine_type, strong_signal| {
        Some(ContainerClass {
            engine_type,
            strong_signal,
        })
    };

    if is_ollama_image(image) {
        return class(EngineType::Ollama, true);
    }
    if is_llamacpp_image(image) {
        return class(EngineType::LlamaCpp, true);
    }
    match mentions(image) {
        (true, false) => return class(EngineType::Vllm, true),
        (false, true) => return class(EngineType::Sglang, true),
        _ => {}
    }
    let words: Vec<&str> = command.split_whitespace().collect();
    if let Some(engine_type) = engine_of_program(&words) {
        return class(engine_type, true);
    }
    // The first word that names a server decides: infernix-serve or
    // `hibana serve` behind an entrypoint wrapper is that engine, and a later
    // argument that names another server cannot make it that one — nor can
    // an argument that names infernix-serve (a served model name, a model
    // path) make vLLM's or SGLang's launch infernix.
    let hibana = hibana_serve_position(&words);
    let basalt = basalt_serve_position(&words);
    let trtllm = trtllm_serve_args(&words).map(|start| start - 1);
    let tensorfold = tensorfold_serve_args(&words).map(|start| start - 2);
    let dgpp = dgpp_serve_position(&words);
    let nemo_chonk = nemo_chonk_server_position(&words);
    if let Some(engine_type) = words.iter().enumerate().find_map(|(i, word)| {
        if is_infernix_serve_program(word) {
            Some(EngineType::Infernix)
        } else if hibana == Some(i) {
            Some(EngineType::Hibana)
        } else if basalt == Some(i) {
            Some(EngineType::Basalt)
        } else if trtllm == Some(i) {
            Some(EngineType::TensorRtLlm)
        } else if tensorfold == Some(i) {
            Some(EngineType::TensorFold)
        } else if dgpp == Some(i) {
            Some(EngineType::Dgpp)
        } else if nemo_chonk == Some(i) {
            Some(EngineType::NemoChonk)
        } else {
            server_named_by(word)
        }
    }) {
        return class(engine_type, true);
    }
    match mentions(command) {
        (false, true) => return class(EngineType::Sglang, true),
        (true, _) => return class(EngineType::Vllm, true),
        (false, false) => {}
    }
    // An image naming both engines, with a command naming neither: the tie.
    if image.contains("vllm") {
        return class(EngineType::Vllm, true);
    }
    if image_repository(image).contains("nemochonk") {
        return class(EngineType::NemoChonk, false);
    }
    if is_trtllm_image(image) {
        return class(EngineType::TensorRtLlm, false);
    }
    if image_repository(image).contains("tensorfold") {
        return class(EngineType::TensorFold, false);
    }
    if image_repository(image).contains("dgpp") {
        return class(EngineType::Dgpp, false);
    }

    let named = |needle: &str| names.iter().any(|n| n.to_lowercase().contains(needle));
    if named("vllm") {
        class(EngineType::Vllm, false)
    } else if named("sglang") {
        class(EngineType::Sglang, false)
    } else if named("ollama") {
        class(EngineType::Ollama, false)
    } else if LLAMACPP_SPELLINGS
        .iter()
        .chain(&["llama-server"])
        .any(|spelling| named(spelling))
    {
        class(EngineType::LlamaCpp, false)
    } else if named("infernix") {
        class(EngineType::Infernix, false)
    } else if named("hibana") {
        class(EngineType::Hibana, false)
    } else if named("basalt") {
        class(EngineType::Basalt, false)
    } else if TRTLLM_SPELLINGS
        .iter()
        .chain(&["trtllm"])
        .any(|spelling| named(spelling))
    {
        class(EngineType::TensorRtLlm, false)
    } else if named("tensorfold") {
        class(EngineType::TensorFold, false)
    } else if named("dgpp") {
        class(EngineType::Dgpp, false)
    } else if named("nemochonk") {
        class(EngineType::NemoChonk, false)
    } else {
        None
    }
}

/// The endpoints a containerized vLLM or SGLang server answers on from the
/// host, in the order to probe them, given the port it listens on inside the
/// container (`listen_port`, else the engine's default), its network mode,
/// its published ports and its addresses on its networks
/// (`container_addresses`):
///
/// - on the host network it is on the host's own ports, probed on
///   localhost;
/// - otherwise first the host port that publishes the listening port, then
///   any other published port: a port set where no command line shows it (a
///   config file's) can still be published, and the probe rejects what is
///   not the engine — each on localhost when published on every interface
///   or on a loopback address (`vllm_published_endpoint`);
/// - after those, on a bridge or other network of its own, the listening
///   port on each of the container's addresses, which a host-networked or
///   native dashboard reaches directly;
/// - with none of those to try — the network mode unreported, another
///   container's, or no address — the listening port on localhost, as on the
///   host network;
/// - on no network at all (`none`), nothing: nothing outside reaches it, and
///   its port guessed on localhost would be whatever else is there.
///
/// Guessing is safe and dropping the container is not: the health probe
/// rejects a candidate that does not answer, so a wrong guess costs one
/// request, while a container dropped here would be invisible to the
/// dashboard for good — engine, metrics and logs alike.
#[cfg(any(target_os = "linux", test))]
fn vllm_container_endpoints(
    port: u16,
    network_mode: Option<&str>,
    published: &[PublishedPort<'_>],
    addresses: &[&str],
) -> Vec<String> {
    match network_mode {
        Some("host") => return vec![format!("http://localhost:{port}")],
        Some("none") => return Vec::new(),
        _ => {}
    }
    let mut bindings: Vec<(u16, u16, Option<&str>)> = published
        .iter()
        .filter(|p| p.tcp)
        .filter_map(|p| Some((p.container, p.host?, p.host_ip)))
        .collect();
    // The listening port's first, the rest in the order Docker lists them.
    bindings.sort_by_key(|&(container, _, _)| container != port);
    let mut endpoints: Vec<String> = Vec::new();
    for (_, host_port, host_ip) in bindings {
        let endpoint = vllm_published_endpoint(host_ip, host_port);
        if !endpoints.contains(&endpoint) {
            endpoints.push(endpoint);
        }
    }
    if network_mode.is_some_and(|mode| !mode.starts_with("container:")) {
        endpoints.extend(container_address_endpoints(addresses, &[port]));
    }
    if endpoints.is_empty() {
        endpoints.push(format!("http://localhost:{port}"));
    }
    endpoints
}

/// The endpoint a vLLM or SGLang container's published port is probed on:
/// localhost when it is published on every interface (`0.0.0.0`, `::`, or
/// no address named) or on a loopback address (`127.0.0.1`, `::1`) — the
/// endpoint every published port was probed on before, which is the
/// engine's identity (its key, saved panel bindings, per-endpoint API keys)
/// — else the one address it is bound to, the only one it answers on.
#[cfg(any(target_os = "linux", test))]
fn vllm_published_endpoint(host_ip: Option<&str>, port: u16) -> String {
    let bound = host_ip
        .unwrap_or_default()
        .trim_matches(['[', ']'])
        .parse::<std::net::IpAddr>();
    match bound {
        Ok(ip) if !ip.is_unspecified() && !ip.is_loopback() => llamacpp_endpoint(host_ip, port),
        _ => format!("http://localhost:{port}"),
    }
}

/// The port a containerized vLLM or SGLang server listens on inside its
/// container, as its `--port` says: on the container's own command line,
/// else on a process of the container's (`docker top`) that runs the engine
/// (`runs_engine`), else on any of its processes. `None` when no command
/// line names one: the engine's default, or a port set in a config file.
///
/// The container's command is only its entrypoint, and often a wrapper's,
/// so the engine's own process comes before the others: a sidecar of the
/// container's — a metrics exporter, a proxy — listed first with a
/// `--port` of its own is not where the engine listens.
#[cfg(any(target_os = "linux", test))]
fn listen_port(
    engine_type: &EngineType,
    container_command: &str,
    commands: &[String],
) -> Option<u16> {
    let port_of = |command: &str| match engine_type {
        // infernix-serve, possibly behind an entrypoint wrapper, takes its
        // last `--port`.
        EngineType::Infernix => {
            infernix_launch(&command.split_whitespace().collect::<Vec<_>>()).port
        }
        // Basalt's server takes its last `--port`, of either spelling.
        EngineType::Basalt => basalt_launch(&command.split_whitespace().collect::<Vec<_>>()).port,
        // trtllm-serve takes its last `--port`, possibly behind an
        // entrypoint wrapper.
        EngineType::TensorRtLlm => {
            trtllm_launch(&command.split_whitespace().collect::<Vec<_>>()).port
        }
        EngineType::NemoChonk => nemo_chonk_launch(&command.split_whitespace().collect::<Vec<_>>())
            .and_then(|launch| launch.port),
        _ => parse_port_from_command_str(command),
    };
    port_of(container_command)
        .or_else(|| {
            commands
                .iter()
                .filter(|c| runs_engine(c, engine_type))
                .find_map(|c| port_of(c))
        })
        .or_else(|| commands.iter().find_map(|c| parse_port_from_command_str(c)))
}

/// A container's addresses on the networks it is attached to, from the
/// Docker API's `(network name, IPv4 address)` pairs: ordered by network
/// name — the API's map has no order of its own, and the first is the one
/// probed first — without an empty address (a network being joined, or a
/// network mode that gives the container none) or a repeat.
///
/// IPv4 only: a network's `GlobalIPv6Address` is not read, so a container
/// on an IPv6-only network has no address here.
#[cfg(any(target_os = "linux", test))]
fn container_addresses<'a>(mut networks: Vec<(&'a str, &'a str)>) -> Vec<&'a str> {
    networks.sort_unstable();
    let mut addresses: Vec<&str> = Vec::new();
    for (_, address) in networks {
        let address = address.trim();
        if !address.is_empty() && !addresses.contains(&address) {
            addresses.push(address);
        }
    }
    addresses
}

/// The endpoints on a container's own addresses: each address with each of
/// `ports` in order, the first address first.
#[cfg(any(target_os = "linux", test))]
fn container_address_endpoints(addresses: &[&str], ports: &[u16]) -> Vec<String> {
    addresses
        .iter()
        .flat_map(|&address| {
            ports
                .iter()
                .map(move |&port| llamacpp_endpoint(Some(address), port))
        })
        .collect()
}

/// A port a container publishes, as the Docker API lists it.
#[cfg(any(target_os = "linux", test))]
#[derive(Clone, Copy, Debug)]
struct PublishedPort<'a> {
    /// The port inside the container.
    container: u16,
    /// The host port it is published on; `None` for an exposed port that is
    /// not published.
    host: Option<u16>,
    /// The host address it is published on; empty, `0.0.0.0` or `::` for
    /// every interface.
    host_ip: Option<&'a str>,
    tcp: bool,
}

/// The endpoint a containerized Ollama answers on from the host, given the
/// address it listens on inside the container (its `OLLAMA_HOST`, the image
/// sets `0.0.0.0:11434`), its network mode, its published ports and its
/// addresses on its networks (`container_addresses`) — the first endpoint
/// the one to probe first, the rest its fallbacks:
///
/// - on the host network it listens on the host's own interfaces, read
///   like a native server's;
/// - otherwise the host port that publishes the listening port, on
///   127.0.0.1 when published on every interface;
/// - with nothing published there and a network mode the Docker API did
///   not report, or one shared with another container, the listening
///   address is assumed reachable as on the host network — the probe
///   rejects a wrong guess;
/// - on a bridge or other network with nothing published, the listening
///   port on each of the container's addresses, which a host-networked or
///   native dashboard reaches directly;
/// - with no address either, none: the server is unreachable from the
///   host, and assuming its port on localhost would point at whatever else
///   is there, typically a native Ollama on the default port.
#[cfg(any(target_os = "linux", test))]
fn ollama_container_endpoints(
    listen: &OllamaHost,
    network_mode: Option<&str>,
    published: &[PublishedPort<'_>],
    addresses: &[&str],
) -> Vec<String> {
    if network_mode == Some("host") {
        return vec![listen.endpoint()];
    }
    let binding = published
        .iter()
        .filter(|p| p.tcp && p.container == listen.port)
        .find_map(|p| Some((p.host?, p.host_ip.unwrap_or_default())));
    if let Some((port, ip)) = binding {
        let host = match ip.parse::<std::net::IpAddr>() {
            Ok(ip) if !ip.is_unspecified() => ip.to_string(),
            Ok(_) => String::new(),
            Err(_) if ip.is_empty() => String::new(),
            Err(_) => ip.to_string(),
        };
        let published = OllamaHost {
            host,
            port,
            ..OllamaHost::from_env(None)
        };
        return vec![published.endpoint()];
    }
    match network_mode {
        None => vec![listen.endpoint()],
        Some(mode) if mode.starts_with("container:") => vec![listen.endpoint()],
        Some(_) => container_address_endpoints(addresses, &[listen.port]),
    }
}

/// A setting of a llama-server's launch that detection reads
/// (`llamacpp_launch`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
enum LlamaCppSetting {
    Host,
    Port,
    Alias,
    HfRepo,
    DockerRepo,
    Model,
}

impl LlamaCppSetting {
    const ALL: [Self; 6] = [
        Self::Host,
        Self::Port,
        Self::Alias,
        Self::HfRepo,
        Self::DockerRepo,
        Self::Model,
    ];

    /// The launch flags that set it.
    fn flags(self) -> &'static [&'static str] {
        match self {
            Self::Host => &["--host"],
            Self::Port => &["--port"],
            Self::Alias => &["-a", "--alias"],
            Self::HfRepo => &["-hf", "-hfr", "--hf-repo"],
            Self::DockerRepo => &["-dr", "--docker-repo"],
            Self::Model => &["-m", "--model"],
        }
    }

    /// The environment variable that sets it when no flag does.
    fn env_var(self) -> &'static str {
        match self {
            Self::Host => "LLAMA_ARG_HOST",
            Self::Port => "LLAMA_ARG_PORT",
            Self::Alias => "LLAMA_ARG_ALIAS",
            Self::HfRepo => "LLAMA_ARG_HF_REPO",
            Self::DockerRepo => "LLAMA_ARG_DOCKER_REPO",
            Self::Model => "LLAMA_ARG_MODEL",
        }
    }
}

/// What a llama-server's launch says about where it listens and which model
/// it serves (`llamacpp_launch`).
#[derive(Debug, Default, PartialEq)]
struct LlamaCppLaunch {
    /// `--host`: an address, a comma-separated list of them, or Unix socket
    /// paths (`….sock`).
    host: Option<String>,
    /// `--port`, when it is a port number.
    port: Option<u16>,
    /// `-a`/`--alias`: comma-separated names for the model.
    alias: Option<String>,
    /// `-hf`/`-hfr`/`--hf-repo`: `<user>/<model>[:quant]`.
    hf_repo: Option<String>,
    /// `-dr`/`--docker-repo`.
    docker_repo: Option<String>,
    /// `-m`/`--model`: the GGUF path.
    model: Option<String>,
}

/// Read a llama-server's launch as llama-server reads it: each setting from
/// its flag, else from its `LLAMA_ARG_*` variable (`env`), else left to
/// llama-server's default — the official image's `LLAMA_ARG_PORT=8080` with
/// `--port 18091` listens on 18091. A flag given twice counts its last
/// value, and a long flag may be spelled with `_` for `-` (`--hf_repo`), as
/// llama-server allows; `--flag=value` is read too. Arguments that are not
/// these flags or their values are passed over, the program among them, so
/// a wrapper's command line (`/app/tools.sh --server -m …`) reads the same.
fn llamacpp_launch<S: AsRef<str>>(
    args: &[S],
    env: impl Fn(&str) -> Option<String>,
) -> LlamaCppLaunch {
    let mut flags: HashMap<LlamaCppSetting, String> = HashMap::new();
    let mut args = args.iter().map(AsRef::as_ref);
    while let Some(arg) = args.next() {
        let (flag, inline) = match arg.split_once('=') {
            Some((flag, value)) if flag.starts_with("--") => (flag, Some(value)),
            _ => (arg, None),
        };
        let flag = if flag.starts_with("--") {
            flag.replace('_', "-")
        } else {
            flag.to_string()
        };
        let Some(setting) = LlamaCppSetting::ALL
            .into_iter()
            .find(|setting| setting.flags().contains(&flag.as_str()))
        else {
            continue;
        };
        if let Some(value) = inline.or_else(|| args.next()) {
            flags.insert(setting, value.to_string());
        }
    }
    let read = |setting: LlamaCppSetting| {
        flags
            .get(&setting)
            .cloned()
            .or_else(|| env(setting.env_var()))
            .filter(|value| !value.trim().is_empty())
    };
    LlamaCppLaunch {
        host: read(LlamaCppSetting::Host),
        port: read(LlamaCppSetting::Port).and_then(|port| port.trim().parse().ok()),
        alias: read(LlamaCppSetting::Alias),
        hf_repo: read(LlamaCppSetting::HfRepo),
        docker_repo: read(LlamaCppSetting::DockerRepo),
        model: read(LlamaCppSetting::Model),
    }
}

impl LlamaCppLaunch {
    /// The name llama-server serves its model under, which `/models`
    /// reports: the alias that sorts first (it keeps its aliases in a sorted
    /// set), else the Hugging Face repository, else the Docker one, else the
    /// model path, as given. `None` for a router, which has no model of its
    /// own.
    fn served_model(&self) -> Option<String> {
        let alias = self.alias.as_deref().and_then(|aliases| {
            aliases
                .split(',')
                .map(str::trim)
                .filter(|alias| !alias.is_empty())
                .min()
        });
        alias
            .or(self.hf_repo.as_deref())
            .or(self.docker_repo.as_deref())
            .or(self.model.as_deref())
            .map(str::to_string)
    }

    /// What it loaded: the `-hf` repo, else the `-m` path. A `-dr` repo is
    /// Docker Hub's, not Hugging Face's.
    fn model_source(&self) -> Option<String> {
        self.hf_repo.clone().or_else(|| self.model.clone())
    }

    /// Where it listens over TCP: the first TCP address of its `--host`,
    /// and its `--port` — or, naming none, `default_ports`, to be tried in
    /// order. `None` when the launch names no TCP port to reach: a server
    /// bound only to Unix sockets (docker-model-runner's child, `--host
    /// <path>.sock`), or to `--port 0`, a port picked when it binds.
    fn listen(&self, default_ports: [u16; 2]) -> Option<LlamaCppListen<'_>> {
        let host = match self.host.as_deref() {
            None => None,
            Some(hosts) => Some(hosts.split(',').map(str::trim).find(|h| is_tcp_host(h))?),
        };
        let (port, fallback_ports) = match self.port {
            Some(0) => return None,
            Some(port) => (port, Vec::new()),
            None => {
                let [first, others @ ..] = default_ports;
                (first, others.to_vec())
            }
        };
        Some(LlamaCppListen {
            host,
            port,
            fallback_ports,
        })
    }
}

/// Whether a `--host` entry is a TCP address rather than a Unix socket path,
/// which llama-server tells by the `.sock` ending; nothing with a `/` in it
/// is an address either.
fn is_tcp_host(host: &str) -> bool {
    !host.is_empty() && !host.ends_with(".sock") && !host.contains('/')
}

/// Where a llama-server listens over TCP, as its launch says: on the port it
/// names, or — naming none — on one of llama.cpp's defaults, so there is
/// always a port to try first.
#[derive(Debug, PartialEq)]
struct LlamaCppListen<'a> {
    /// The address; `None` for llama-server's own default, the loopback.
    host: Option<&'a str>,
    /// The port to try first: the one its launch names, else the likelier
    /// of llama.cpp's defaults.
    port: u16,
    /// The ports to try after `port`, in order: the other defaults when its
    /// launch names no port, else none.
    fallback_ports: Vec<u16>,
}

impl LlamaCppListen<'_> {
    /// Every port it may be on, in the order to try them, `port` first.
    #[cfg(any(target_os = "linux", test))]
    fn ports(&self) -> impl Iterator<Item = u16> + '_ {
        std::iter::once(self.port).chain(self.fallback_ports.iter().copied())
    }

    /// The endpoint on its address to probe first, on `port`, and those to
    /// fall back on, one for each of `fallback_ports` in order.
    fn endpoints(&self) -> (String, Vec<String>) {
        let on = |port| llamacpp_endpoint(self.host, port);
        (
            on(self.port),
            self.fallback_ports.iter().copied().map(on).collect(),
        )
    }
}

/// The endpoint for a llama-server on `host`: one bound to every interface
/// (`0.0.0.0`, `::`), or to the default, is probed on localhost, as the
/// other engines' are; an IPv6 address goes in brackets.
fn llamacpp_endpoint(host: Option<&str>, port: u16) -> String {
    let host = host.unwrap_or_default().trim_matches(['[', ']']);
    let host = match host.parse::<std::net::IpAddr>() {
        Ok(ip) if ip.is_unspecified() => "localhost".to_string(),
        Ok(std::net::IpAddr::V6(ip)) => format!("[{ip}]"),
        Ok(ip) => ip.to_string(),
        Err(_) if host.is_empty() => "localhost".to_string(),
        Err(_) => host.to_string(),
    };
    format!("http://{host}:{port}")
}

/// The endpoints a containerized llama-server answers on from the host, in
/// the order to probe them, given where it listens inside the container,
/// its network mode, its published ports and its addresses on its networks
/// (`container_addresses`):
///
/// - on the host network it listens on the host's own interfaces, read
///   like a native server's;
/// - otherwise the host ports that publish the ports it may listen on, in
///   their order, then any other published port: a port set where neither
///   its command nor its environment shows it (a wrapper script's) can
///   still be published, and the probe rejects what is not llama-server;
/// - with nothing published there and a network mode the Docker API did not
///   report, or one shared with another container, the listening ports are
///   assumed reachable as on the host network;
/// - on a bridge or other network with nothing published, the ports it may
///   listen on, in order, on each of the container's addresses, which a
///   host-networked or native dashboard reaches directly;
/// - with no address either, none: the server is unreachable from the
///   host, and assuming its port on localhost would point at whatever else
///   is there — a native llama-server on 8080, say, whose engine would then
///   take this container for its own.
#[cfg(any(target_os = "linux", test))]
fn llamacpp_container_endpoints(
    listen: &LlamaCppListen<'_>,
    network_mode: Option<&str>,
    published: &[PublishedPort<'_>],
    addresses: &[&str],
) -> Vec<String> {
    let listening = || {
        let (endpoint, fallbacks) = listen.endpoints();
        std::iter::once(endpoint).chain(fallbacks).collect()
    };
    if network_mode == Some("host") {
        return listening();
    }
    let mut bindings: Vec<(u16, u16, Option<&str>)> = published
        .iter()
        .filter(|p| p.tcp)
        .filter_map(|p| Some((p.container, p.host?, p.host_ip)))
        .collect();
    bindings.sort_by_key(|&(container, _, _)| {
        listen
            .ports()
            .position(|port| port == container)
            .unwrap_or(usize::MAX)
    });
    let mut endpoints: Vec<String> = Vec::new();
    for (_, host_port, host_ip) in bindings {
        let endpoint = llamacpp_endpoint(host_ip, host_port);
        if !endpoints.contains(&endpoint) {
            endpoints.push(endpoint);
        }
    }
    if !endpoints.is_empty() {
        return endpoints;
    }
    match network_mode {
        None => listening(),
        Some(mode) if mode.starts_with("container:") => listening(),
        Some(_) => container_address_endpoints(addresses, &listen.ports().collect::<Vec<_>>()),
    }
}

/// The command line a llama.cpp container's server was launched with: the
/// container's own command when it runs llama-server (the official images'
/// entrypoint is `/app/llama-server`), else the first llama-server among its
/// processes — a wrapper entrypoint's child (`/app/tools.sh --server`).
/// A router's children come after it, with the random ports it gave them.
/// Failing both, the container's command, for whatever it shows.
#[cfg(any(target_os = "linux", test))]
fn llamacpp_container_command<'a>(command: &'a str, processes: &'a [String]) -> &'a str {
    if runs_engine(command, &EngineType::LlamaCpp) {
        return command;
    }
    processes
        .iter()
        .find(|process| runs_engine(process, &EngineType::LlamaCpp))
        .map_or(command, String::as_str)
}

/// What an infernix-serve launch says, from its arguments
/// (`src/serve/serve_options.cpp`): the artifact path first, then options,
/// each taking its value as the next argument (there is no `--flag=value`
/// form), the last of a repeated one counting.
#[derive(Debug, Default, PartialEq)]
struct InfernixLaunch {
    /// The artifact path, the first argument — absent when a `--config`
    /// file names it instead.
    artifact: Option<String>,
    /// `--host`; infernix's default is the loopback.
    host: Option<String>,
    /// `--port`; infernix's default is `infernix::DEFAULT_PORT`.
    port: Option<u16>,
    /// `--model-id`: the name `/v1/models` lists the model under, when the
    /// launch overrides the artifact's own.
    model_id: Option<String>,
}

impl InfernixLaunch {
    /// Where it listens, probed on localhost when bound to every interface
    /// or the default loopback. `None` for `--port 0`, a port picked when it
    /// binds.
    fn endpoint(&self) -> Option<String> {
        let port = self.port.unwrap_or(super::infernix::DEFAULT_PORT);
        (port != 0).then(|| llamacpp_endpoint(self.host.as_deref(), port))
    }
}

/// Where `infernix-serve` is among a command's words: the program itself
/// (0), or behind an entrypoint wrapper — the first word that is the
/// program by any path (`is_infernix_serve_program`).
fn infernix_serve_position<S: AsRef<str>>(args: &[S]) -> Option<usize> {
    args.iter()
        .position(|arg| is_infernix_serve_program(arg.as_ref()))
}

/// Read an infernix-serve launch off its words: the program's own argv,
/// or a container command that runs it behind a wrapper.
fn infernix_launch<S: AsRef<str>>(args: &[S]) -> InfernixLaunch {
    let args: Vec<&str> = args.iter().map(AsRef::as_ref).collect();
    let program = infernix_serve_position(&args);
    let args = match program {
        Some(program) => &args[program + 1..],
        None => &args[..],
    };
    let mut launch = InfernixLaunch {
        artifact: args
            .first()
            .filter(|arg| program.is_some() && !arg.starts_with('-'))
            .map(|arg| arg.to_string()),
        ..InfernixLaunch::default()
    };
    let mut i = 0;
    while i < args.len() {
        let value = args.get(i + 1).map(|v| v.to_string());
        match args[i] {
            "--host" => launch.host = value,
            "--port" => launch.port = value.and_then(|v| v.parse().ok()),
            "--model-id" => launch.model_id = value,
            _ => {
                i += 1;
                continue;
            }
        }
        i += 2;
    }
    launch
}

/// What a Basalt server's launch says, from its arguments
/// (`serve/config.py`): `--host`, `--port`, `--alias` and `--model`, each
/// either as `--port N` or `--port=N`, the last of a repeated one counting,
/// as argparse reads them. A `--config` file can set them instead, which no
/// scan reads: the defaults then stand.
#[derive(Debug, Default, PartialEq)]
struct BasaltLaunch {
    /// `--host`; Basalt's default is the loopback.
    host: Option<String>,
    /// `--port`.
    port: Option<u16>,
    /// `--alias`: the name the API reports the model under, when the launch
    /// overrides the one stored in the model file.
    alias: Option<String>,
    /// The `.basalt` model file: the launcher's first argument, `--model` on
    /// the server it execs.
    model: Option<String>,
}

impl BasaltLaunch {
    /// Where it listens, probed on localhost when bound to every interface
    /// or the default loopback.
    fn endpoint(&self) -> String {
        llamacpp_endpoint(
            self.host.as_deref(),
            self.port.unwrap_or(super::basalt::DEFAULT_PORT),
        )
    }
}

/// Read a Basalt server's launch off a command's words: the Python
/// server's argv, or the `basalt serve` launcher's, which passes its
/// options on.
fn basalt_launch<S: AsRef<str>>(args: &[S]) -> BasaltLaunch {
    let mut launch = BasaltLaunch {
        model: basalt_serve_position(args)
            .and_then(|launcher| args.get(launcher + 2))
            .map(AsRef::as_ref)
            .filter(|word| !word.starts_with('-'))
            .map(str::to_string),
        ..BasaltLaunch::default()
    };
    let mut i = 0;
    while i < args.len() {
        let (flag, inline) = match args[i].as_ref().split_once('=') {
            Some((flag, value)) => (flag, Some(value)),
            None => (args[i].as_ref(), None),
        };
        let value = inline.or_else(|| args.get(i + 1).map(AsRef::as_ref));
        match flag {
            "--host" => launch.host = value.map(str::to_string),
            "--port" => launch.port = value.and_then(|v| v.parse().ok()),
            "--alias" => launch.alias = value.map(str::to_string),
            "--model" => launch.model = value.map(str::to_string),
            _ => {
                i += 1;
                continue;
            }
        }
        i += if inline.is_some() { 1 } else { 2 };
    }
    launch
}

/// What a `trtllm-serve` launch says, from its arguments: the model, the
/// one positional argument, before or after the options, and `--host`,
/// `--port` and `--served_model_name`, each either as `--port N` or
/// `--port=N`, the last of a repeated one counting.
#[derive(Debug, Default, PartialEq)]
struct TrtllmLaunch {
    /// The model: an HF repo id or a local directory.
    model: Option<String>,
    /// `--host`; TensorRT-LLM's default is `localhost`.
    host: Option<String>,
    /// `--port`.
    port: Option<u16>,
    /// `--served_model_name`: the name the API reports the model under.
    served_model_name: Option<String>,
}

impl TrtllmLaunch {
    /// Where it listens, probed on localhost when bound to every interface
    /// or the default `localhost`.
    fn endpoint(&self) -> String {
        llamacpp_endpoint(
            self.host.as_deref(),
            self.port.unwrap_or(super::trtllm::DEFAULT_PORT),
        )
    }

    /// The name the API reports the model under: `--served_model_name`,
    /// else the repo id, else a local directory's own name.
    fn served_model(&self) -> Option<String> {
        if self.served_model_name.is_some() {
            return self.served_model_name.clone();
        }
        let model = self.model.as_deref()?;
        if !model.starts_with(['/', '.', '~']) {
            return Some(model.to_string());
        }
        let directory = model.trim_end_matches('/');
        directory.rsplit('/').next().map(str::to_string)
    }
}

/// The `trtllm-serve` options that take no value (`serve` in
/// `tensorrt_llm/commands/serve.py`, 1.3.0 and 1.4.0rc6), so the word after
/// one can be the model. Every other option takes the next word.
const TRTLLM_FLAGS: [&str; 12] = [
    "--trust_remote_code",
    "--telemetry",
    "--no-telemetry",
    "--enable_chunked_prefill",
    "--enable_attention_dp",
    "--enable_locality_domains",
    "--allow_request_chat_template",
    "--openengine-enable-load-metrics",
    "--enable_visual_gen",
    "--enable_checkpoint_mode",
    "--enable_sleep_mode",
    "--grpc",
];

/// Read a `trtllm-serve` launch off a command's words, from the first
/// `trtllm-serve` on (`trtllm_serve_args`): `trtllm-serve <model>` and
/// `trtllm-serve serve <model>` are the same command. The model is the
/// first word that is neither an option nor an option's value. A word
/// starting with `-` is never taken for a value, so a flag `TRTLLM_FLAGS`
/// misses costs at most the model, never `--host` or `--port`.
fn trtllm_launch<S: AsRef<str>>(args: &[S]) -> TrtllmLaunch {
    let mut launch = TrtllmLaunch::default();
    let Some(start) = trtllm_serve_args(args) else {
        return launch;
    };
    let args = &args[start..];
    let args = match args.first().map(AsRef::as_ref) {
        Some("serve") => &args[1..],
        _ => args,
    };
    let mut i = 0;
    while i < args.len() {
        let word = args[i].as_ref();
        if !word.starts_with('-') {
            launch.model.get_or_insert_with(|| word.to_string());
            i += 1;
            continue;
        }
        let (flag, inline) = match word.split_once('=') {
            Some((flag, value)) => (flag, Some(value)),
            None => (word, None),
        };
        let next = args.get(i + 1).map(AsRef::as_ref);
        let value = inline.or(next);
        match flag {
            "--host" => launch.host = value.map(str::to_string),
            "--port" => launch.port = value.and_then(|v| v.parse().ok()),
            "--served_model_name" => launch.served_model_name = value.map(str::to_string),
            _ => {}
        }
        let takes_next = inline.is_none()
            && !TRTLLM_FLAGS.contains(&flag)
            && next.is_some_and(|next| !next.starts_with('-'));
        i += if takes_next { 2 } else { 1 };
    }
    launch
}

/// What a `tensorfold serve` launch says, from its arguments: the model,
/// `--host`, `--port` and `--name`, each either as `--port N` or
/// `--port=N`, the last of a repeated one counting, and whether it listens
/// on a Unix socket or an inherited descriptor instead.
#[derive(Debug, Default, PartialEq)]
struct TensorFoldLaunch {
    /// The model: a directory, or an HF repo id, possibly `@revision`.
    model: Option<String>,
    /// `--host`; TensorFold's default is the loopback.
    host: Option<String>,
    /// `--port`; 0 is a port the kernel picks.
    port: Option<u16>,
    /// `--name`: the name the API serves the model under.
    name: Option<String>,
    /// `--unix-socket` or `--listen-fd`.
    off_tcp: bool,
}

impl TensorFoldLaunch {
    /// The TCP port it listens on: its `--port`, else TensorFold's default.
    /// `None` on a port no command line shows: `--port 0` (what the router,
    /// `tensorfold start`, `chat` and `benchmark` give the servers they
    /// spawn), a Unix socket or an inherited descriptor.
    fn port(&self) -> Option<u16> {
        match self.port {
            _ if self.off_tcp => None,
            Some(0) => None,
            port => Some(port.unwrap_or(super::tensorfold::DEFAULT_PORT)),
        }
    }

    /// Where it listens, probed on localhost when bound to every interface
    /// or the default loopback; `None` on no port (`port`).
    fn endpoint(&self) -> Option<String> {
        Some(llamacpp_endpoint(self.host.as_deref(), self.port()?))
    }

    /// The model without a repo's `@revision`.
    fn model(&self) -> Option<&str> {
        let model = self.model.as_deref()?;
        Some(model.split_once('@').map_or(model, |(model, _)| model))
    }

    /// The name the API serves the model under: `--name`, else the model's
    /// own name, the last part of its directory or repo id.
    fn served_model(&self) -> Option<String> {
        if self.name.is_some() {
            return self.name.clone();
        }
        let model = self.model()?.trim_end_matches('/');
        model.rsplit('/').next().map(str::to_string)
    }
}

/// Read a `tensorfold serve` launch off a command's words, from `serve` on
/// (`tensorfold_serve_args`); `None` for a command that runs no server.
/// The model is the word right after `serve`, where every launcher of
/// TensorFold's puts it. A word starting with `-` is never taken for a
/// value, so a flag that takes none costs nothing.
fn tensorfold_launch<S: AsRef<str>>(args: &[S]) -> Option<TensorFoldLaunch> {
    let mut launch = TensorFoldLaunch::default();
    let args = &args[tensorfold_serve_args(args)?..];
    launch.model = args
        .first()
        .map(AsRef::as_ref)
        .filter(|word| !word.starts_with('-'))
        .map(str::to_string);
    for (i, word) in args.iter().enumerate() {
        let (flag, inline) = match word.as_ref().split_once('=') {
            Some((flag, value)) => (flag, Some(value)),
            None => (word.as_ref(), None),
        };
        let value = inline.or_else(|| {
            args.get(i + 1)
                .map(AsRef::as_ref)
                .filter(|next| !next.starts_with('-'))
        });
        match flag {
            "--host" => launch.host = value.map(str::to_string),
            "--port" => launch.port = value.and_then(|v| v.parse().ok()),
            "--name" => launch.name = value.map(str::to_string),
            "--unix-socket" | "--listen-fd" => launch.off_tcp = true,
            _ => {}
        }
    }
    Some(launch)
}

/// What a `dgpp-serve` launch says on its command line. Its `--config` file
/// is never opened: the path is another process's to choose.
#[derive(Debug, Default, PartialEq)]
struct DgppLaunch {
    rank: Option<i64>,
    memory_plan: bool,
    has_config: bool,
    /// `--bind-host`; DGPP accepts an IPv4 address and nothing else.
    host: Option<std::net::Ipv4Addr>,
    port: Option<u16>,
    model: Option<String>,
    model_alias: Option<String>,
    checkpoint_dir: Option<String>,
}

impl DgppLaunch {
    /// Only rank 0 (default when `--rank` is omitted) serves the OpenAI HTTP
    /// API and `/metrics/prometheus`; `--memory-plan` exits after planning.
    fn serves_http(&self) -> bool {
        !self.memory_plan && self.rank.unwrap_or(0) == 0
    }

    /// The ports to probe, in order: `--port`, else DGPP's default, 8080. A
    /// `--config` sets a port no scan reads, so the one its templates ship
    /// (8000) and the one of its `.env.example` (18080) come before the
    /// default. None for a launch that serves no HTTP API, or on `--port 0`,
    /// a port the kernel picks.
    fn ports(&self) -> Vec<u16> {
        match self.port {
            _ if !self.serves_http() => Vec::new(),
            Some(0) => Vec::new(),
            Some(port) => vec![port],
            None if self.has_config => vec![8000, 18080, super::dgpp::DEFAULT_PORT],
            None => vec![super::dgpp::DEFAULT_PORT],
        }
    }

    /// Where it may listen, one endpoint per port (`ports`), on localhost
    /// when bound to every interface or to no IPv4 address: a name there
    /// would send the probe, and the dashboard's API key, wherever it points.
    fn endpoints(&self) -> Vec<String> {
        let host = self.host.map(|ip| ip.to_string());
        self.ports()
            .into_iter()
            .map(|port| llamacpp_endpoint(host.as_deref(), port))
            .collect()
    }

    fn served_model(&self) -> Option<String> {
        if let Some(alias) = self.model_alias.as_deref().filter(|s| !s.is_empty()) {
            return Some(alias.to_string());
        }
        if let Some(model) = self.model.as_deref().filter(|s| !s.is_empty()) {
            return Some(model.to_string());
        }
        let dir = self.checkpoint_dir.as_deref()?.trim_end_matches('/');
        dir.rsplit('/').next().map(str::to_string)
    }

    /// What it loaded: `--model`, else the checkpoint directory.
    fn model_source(&self) -> Option<String> {
        self.model.clone().or_else(|| self.checkpoint_dir.clone())
    }
}

/// Read a `dgpp-serve` launch off a command's words. Returns `None` if `args`
/// does not name `dgpp-serve`.
fn dgpp_launch<S: AsRef<str>>(args: &[S]) -> Option<DgppLaunch> {
    let args: Vec<&str> = args.iter().map(AsRef::as_ref).collect();
    let pos = args.iter().position(|arg| is_dgpp_serve_program(arg))?;
    let args = &args[pos + 1..];

    let mut launch = DgppLaunch::default();
    let mut i = 0;
    while i < args.len() {
        let (flag, inline) = match args[i].split_once('=') {
            Some((flag, value)) => (flag, Some(value)),
            None => (args[i], None),
        };
        let next = args.get(i + 1).copied();
        let value = inline.or(next);
        match flag {
            "--memory-plan" => {
                launch.memory_plan = true;
                i += 1;
                continue;
            }
            "--config" => launch.has_config = true,
            "--rank" => launch.rank = value.and_then(|v| v.parse().ok()),
            "--port" => launch.port = value.and_then(|v| v.parse().ok()),
            "--bind-host" => launch.host = value.and_then(|v| v.parse().ok()),
            "--model" => launch.model = value.map(str::to_string),
            "--model-alias" => launch.model_alias = value.map(str::to_string),
            "--checkpoint-dir" => launch.checkpoint_dir = value.map(str::to_string),
            _ => {
                i += 1;
                continue;
            }
        }
        i += if inline.is_some() { 1 } else { 2 };
    }

    Some(launch)
}

/// The ports a containerized DGPP server may listen on inside its container
/// (`DgppLaunch::ports`): those of the first of its processes that runs
/// `dgpp-serve` and serves HTTP, else of the container's command. Empty when
/// none does (a peer rank, `--memory-plan`, `--port 0`), so the container
/// has no endpoint to probe.
#[cfg(any(target_os = "linux", test))]
fn dgpp_container_ports(container_command: &str, commands: &[String]) -> Vec<u16> {
    commands
        .iter()
        .map(String::as_str)
        .filter(|command| runs_engine(command, &EngineType::Dgpp))
        .chain(std::iter::once(container_command))
        .filter_map(|command| dgpp_launch(&command.split_whitespace().collect::<Vec<_>>()))
        .map(|launch| launch.ports())
        .find(|ports| !ports.is_empty())
        .unwrap_or_default()
}

/// The port a containerized TensorFold server listens on inside its
/// container: that of the serve launch on the container's command, else of
/// the first of its processes that serves on a port its launch names
/// (`TensorFoldLaunch::port`). `None` when no server in it names one: the
/// router's children and those `tensorfold start`, `chat` and `benchmark`
/// spawn listen on `--port 0`, so the container has no endpoint to probe.
#[cfg(any(target_os = "linux", test))]
fn tensorfold_container_port(container_command: &str, commands: &[String]) -> Option<u16> {
    std::iter::once(container_command)
        .chain(commands.iter().map(String::as_str))
        .filter_map(|command| tensorfold_launch(&command.split_whitespace().collect::<Vec<_>>()))
        .find_map(|launch| launch.port())
}

/// What a `hibana serve` launch says, from its arguments (`hibana/cli.py`):
/// the target, the one positional argument, and `--host` and `--port`,
/// either as `--port N` or `--port=N`, the last of a repeated one counting.
#[derive(Debug, Default, PartialEq)]
struct HibanaLaunch {
    /// The target served (`inkling`), by any of its spellings.
    target: Option<String>,
    /// `--host`; Hibana's default is the loopback.
    host: Option<String>,
    /// `--port`.
    port: Option<u16>,
}

/// The `hibana serve` options that take the next word as their value
/// (`build_parser` in `hibana/cli.py`), so that word is no target.
const HIBANA_VALUED_FLAGS: [&str; 12] = [
    "--tp",
    "--port",
    "--host",
    "--context-length",
    "--max-batch",
    "--draft",
    "--proposer",
    "--spec",
    "--draft-precision",
    "--spec-depths",
    "--accept-default",
    "--service",
];

/// A Hibana setting from a server's environment: `HIBANA_<name>`, else its
/// former name `SHARAR_<name>` (`legacy_names` in
/// `hibana/launch/settings.py`); an empty value is unset, as Hibana reads it.
fn hibana_setting(env: &impl Fn(&str) -> Option<String>, name: &str) -> Option<String> {
    env(&format!("HIBANA_{name}"))
        .or_else(|| env(&format!("SHARAR_{name}")))
        .filter(|value| !value.is_empty())
}

impl HibanaLaunch {
    /// The port it listens on, as Hibana settles it (`resolve` in
    /// `hibana/launch/settings.py`): `--port`, else `HIBANA_PORT` in its
    /// environment, else its target's own port — the target from the
    /// command line, else `HIBANA_TARGET` — else the default target's. Each
    /// setting is read by its former `SHARAR_` name too. A Hibana config
    /// file can set either, which no scan reads.
    fn port(&self, env: impl Fn(&str) -> Option<String>) -> u16 {
        let target = || {
            self.target
                .clone()
                .or_else(|| hibana_setting(&env, "TARGET"))
        };
        self.port
            .or_else(|| hibana_setting(&env, "PORT")?.trim().parse().ok())
            .or_else(|| super::hibana::target_port(&target()?))
            .unwrap_or(super::hibana::DEFAULT_PORT)
    }

    /// Where it listens: its `--host`, else `HIBANA_HOST`, probed on
    /// localhost when bound to every interface or the default loopback.
    fn endpoint(&self, env: impl Fn(&str) -> Option<String>) -> String {
        let host = self.host.clone().or_else(|| hibana_setting(&env, "HOST"));
        llamacpp_endpoint(host.as_deref(), self.port(env))
    }
}

/// Read a `hibana serve` launch off a command's words: the arguments after
/// `serve` (`hibana_serve_position`), whatever runs it. The target is the
/// first target spelled among the words that are neither an option nor an
/// option's value: `--draft bolt inkling` serves Inkling with a draft
/// directory named `bolt`.
fn hibana_launch<S: AsRef<str>>(args: &[S]) -> HibanaLaunch {
    let args: Vec<&str> = args.iter().map(AsRef::as_ref).collect();
    let args = match hibana_serve_position(&args) {
        Some(program) => &args[program + 2..],
        None => &[][..],
    };
    let mut launch = HibanaLaunch::default();
    let mut i = 0;
    while i < args.len() {
        let (flag, inline) = match args[i].split_once('=') {
            Some((flag, value)) => (flag, Some(value)),
            None => (args[i], None),
        };
        let value = inline.or_else(|| args.get(i + 1).copied());
        match flag {
            "--host" => launch.host = value.map(str::to_string),
            "--port" => launch.port = value.and_then(|v| v.parse().ok()),
            word if !word.starts_with('-')
                && launch.target.is_none()
                && super::hibana::target_port(word).is_some() =>
            {
                launch.target = Some(word.to_string());
            }
            _ => {}
        }
        let valued = inline.is_none() && HIBANA_VALUED_FLAGS.contains(&flag);
        i += if valued { 2 } else { 1 };
    }
    launch
}

/// The `hibana serve` launch of a container: its own command when that runs
/// it, else the first of its processes (`docker top`) that does.
#[cfg(any(target_os = "linux", test))]
fn hibana_container_launch(command: &str, processes: &[String]) -> HibanaLaunch {
    std::iter::once(command)
        .chain(processes.iter().map(String::as_str))
        .map(|command| command.split_whitespace().collect::<Vec<_>>())
        .find(|words| hibana_serve_position(words).is_some())
        .map(|words| hibana_launch(&words))
        .unwrap_or_default()
}

// ---------------------------------------------------------------------------
// Layer 1: Process scan
// ---------------------------------------------------------------------------

/// Refresh the host process table the process scan reads: every process's
/// command line, and (always read, from `stat`) its parent — processes
/// only, not their threads.
///
/// The scan judges a process by its command line alone, and sysinfo's plain
/// `refresh_processes` reads memory, CPU, disk and executable figures but no
/// `cmdline` — which left every process looking like it ran nothing, so no
/// native engine was ever detected. The command line is re-read on every
/// refresh rather than once: a process can `exec` into a server under the
/// same PID (`sh -c "exec vllm serve ..."`), and SGLang's children rewrite
/// theirs with `setproctitle` after they start.
///
/// Threads are left out explicitly: sysinfo lists every thread as a process
/// of its own unless told not to — `ProcessRefreshKind::nothing()` keeps
/// `tasks` on, as `refresh_processes` does. A thread shares its process's
/// command line, so the scan would read a server once per thread and count
/// every thread ID among the engine's PIDs, which nothing else names: NVML
/// attributes GPU memory to processes, and `docker top` lists processes. A
/// containerized server's threads then stayed behind when the container
/// claimed its processes, and the host scan's view of the same server
/// lived on as a second, native engine.
pub fn refresh_process_table(sys: &mut sysinfo::System) {
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, UpdateKind};
    sys.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing()
            .without_tasks()
            .with_cmd(UpdateKind::Always),
    );
}

fn detect_by_process(sys: &sysinfo::System) -> Vec<DetectedEngine> {
    // Every process is judged by its command line alone — not by its name:
    // SGLang's child processes rename themselves (`setproctitle` →
    // `sglang::scheduler`, `sglang::detokenizer`) and carry neither the
    // launch flags nor the serving `--port`, while the server itself is often
    // named `python3`. Sorted by PID so the candidates come out in a stable
    // order.
    let mut processes: Vec<HostProcess<'_>> = sys
        .processes()
        .iter()
        .map(|(pid, p)| (pid.as_u32(), p.parent().map(|pp| pp.as_u32()), p.cmd()))
        .collect();
    processes.sort_unstable_by_key(|&(pid, _, _)| pid);
    engines_from_processes(&processes, process_env_var)
}

/// One host process as the scan reads it: its PID, its parent's PID, and
/// its command line.
type HostProcess<'a> = (u32, Option<u32>, &'a [OsString]);

/// One candidate per engine endpoint from a host's process table.
///
/// Each process is at most one engine — the one its command line launches
/// (`engine_of_process`) — so a process is never polled as both: an SGLang
/// server with `/data/vllm` among its arguments is not also a vLLM candidate
/// whose `/health` probe would run a generation on SGLang every second. One
/// candidate per distinct endpoint, too: multi-instance native setups (three
/// `vllm serve --port 8000/8001/8002` processes) surface each port as its
/// own engine rather than collapsing to the first.
///
/// A server's own processes are never engines, whatever matcher would claim
/// them: every descendant of a server whose engine type runs servers of its
/// own (`owns_its_descendants`) is left out before any matcher sees it.
/// Their PIDs belong to that server's engine instead, with every other
/// candidate's descendants: the GPU sees a server's children, not the
/// server.
///
/// `env_of` reads a variable of a process's environment, which decides
/// where Ollama, llama.cpp and Hibana servers listen and, for llama.cpp, the
/// model: unset, or an environment that cannot be read, leaves the default.
fn engines_from_processes(
    processes: &[HostProcess<'_>],
    env_of: impl Fn(u32, &str) -> std::io::Result<Option<String>>,
) -> Vec<DetectedEngine> {
    let tree: Vec<(u32, Option<u32>)> = processes
        .iter()
        .map(|&(pid, parent, _)| (pid, parent))
        .collect();
    let engines: Vec<Option<EngineType>> = processes
        .iter()
        .map(|(_, _, cmd)| engine_of_process(cmd))
        .collect();
    let owners: HashSet<u32> = processes
        .iter()
        .zip(&engines)
        .filter(|(_, engine)| engine.as_ref().is_some_and(owns_its_descendants))
        .map(|(&(pid, _, _), _)| pid)
        .collect();
    let owners_children: Vec<u32> = processes
        .iter()
        .filter(|(_, parent, _)| parent.is_some_and(|parent| owners.contains(&parent)))
        .map(|&(pid, _, _)| pid)
        .collect();
    let owned: HashSet<u32> = expand_pid_tree(&owners_children, &tree)
        .into_iter()
        .collect();

    let mut detected: Vec<DetectedEngine> = Vec::new();
    let mut seen_endpoints: HashMap<(EngineType, String), usize> = HashMap::new();
    for (&(pid, _, cmd), engine_type) in processes.iter().zip(engines) {
        // The dashboard's own `--engine vllm --port N` is not an engine.
        if owned.contains(&pid) || pid == std::process::id() {
            continue;
        }
        let Some(engine_type) = engine_type else {
            continue;
        };
        let (endpoint, fallback_endpoints, served_model, model_source) = match engine_type {
            EngineType::Ollama => {
                let value = env_of(pid, "OLLAMA_HOST");
                if value.is_err() {
                    note_unreadable_ollama_host(pid);
                }
                let host = OllamaHost::from_env(value.ok().flatten().as_deref());
                tracing::debug!(
                    "ollama serve (pid {pid}) binds {}; probing {}",
                    host.url(),
                    host.endpoint()
                );
                // Ollama loads models on demand; none is named at launch.
                (host.endpoint(), Vec::new(), None, None)
            }
            EngineType::LlamaCpp => {
                let args: Vec<_> = cmd.iter().map(|arg| arg.to_string_lossy()).collect();
                let launch = llamacpp_launch(&args, |name| env_of(pid, name).ok().flatten());
                let Some(listen) = launch.listen(llamacpp::default_ports(&DeploymentMode::Native))
                else {
                    tracing::debug!(
                        "llama-server (pid {pid}) listens on no TCP port its launch names \
                         (a Unix socket, or --port 0); not an endpoint"
                    );
                    continue;
                };
                let (endpoint, fallback_endpoints) = listen.endpoints();
                (
                    endpoint,
                    fallback_endpoints,
                    launch.served_model(),
                    launch.model_source(),
                )
            }
            EngineType::Infernix => {
                let args: Vec<_> = cmd.iter().map(|arg| arg.to_string_lossy()).collect();
                let launch = infernix_launch(&args);
                let Some(endpoint) = launch.endpoint() else {
                    tracing::debug!(
                        "infernix-serve (pid {pid}) listens on --port 0; not an endpoint"
                    );
                    continue;
                };
                (endpoint, Vec::new(), launch.model_id, launch.artifact)
            }
            EngineType::Hibana => {
                let args: Vec<_> = cmd.iter().map(|arg| arg.to_string_lossy()).collect();
                let endpoint =
                    hibana_launch(&args).endpoint(|name| env_of(pid, name).ok().flatten());
                // `serve inkling` names a target; `/v1/models` names the model.
                (endpoint, Vec::new(), None, None)
            }
            EngineType::Basalt => {
                let args: Vec<_> = cmd.iter().map(|arg| arg.to_string_lossy()).collect();
                let launch = basalt_launch(&args);
                (launch.endpoint(), Vec::new(), launch.alias, launch.model)
            }
            EngineType::TensorRtLlm => {
                let args: Vec<_> = cmd.iter().map(|arg| arg.to_string_lossy()).collect();
                let launch = trtllm_launch(&args);
                (
                    launch.endpoint(),
                    Vec::new(),
                    launch.served_model(),
                    launch.model,
                )
            }
            EngineType::TensorFold => {
                let args: Vec<_> = cmd.iter().map(|arg| arg.to_string_lossy()).collect();
                let launch = tensorfold_launch(&args).unwrap_or_default();
                let Some(endpoint) = launch.endpoint() else {
                    tracing::debug!(
                        "tensorfold serve (pid {pid}) listens on no TCP port its launch names \
                         (--port 0, a Unix socket or an inherited descriptor); not an endpoint"
                    );
                    continue;
                };
                (
                    endpoint,
                    Vec::new(),
                    launch.served_model(),
                    launch.model().map(str::to_string),
                )
            }
            EngineType::Dgpp => {
                let args: Vec<_> = cmd.iter().map(|arg| arg.to_string_lossy()).collect();
                let launch = dgpp_launch(&args).unwrap_or_default();
                let mut endpoints = launch.endpoints().into_iter();
                let Some(endpoint) = endpoints.next() else {
                    tracing::debug!(
                        "dgpp-serve (pid {pid}) serves no HTTP API on a port its launch names \
                         (a peer rank, --memory-plan or --port 0); not an endpoint"
                    );
                    continue;
                };
                (
                    endpoint,
                    endpoints.collect(),
                    launch.served_model(),
                    launch.model_source(),
                )
            }
            EngineType::NemoChonk => {
                let args: Vec<_> = cmd.iter().map(|arg| arg.to_string_lossy()).collect();
                let Some(launch) = nemo_chonk_launch(&args) else {
                    continue;
                };
                let Some(endpoint) = launch.endpoint() else {
                    continue;
                };
                (
                    endpoint,
                    Vec::new(),
                    launch.served_model,
                    launch.model_source,
                )
            }
            EngineType::Vllm | EngineType::Sglang => {
                let default_endpoint = format!("http://localhost:{}", default_port(&engine_type));
                let endpoint =
                    parse_endpoint_from_args(cmd, &default_endpoint).unwrap_or(default_endpoint);
                let (served_model, model_source) = if engine_type == EngineType::Vllm {
                    let model = parse_model_from_args(cmd);
                    (model.clone(), model)
                } else {
                    let args: Vec<_> = cmd.iter().map(|arg| arg.to_string_lossy()).collect();
                    (
                        parse_sglang_model_from_args(cmd),
                        sglang_model_arg(&args, &SGLANG_SOURCE_FLAGS),
                    )
                };
                (endpoint, Vec::new(), served_model, model_source)
            }
        };
        match seen_endpoints.get(&(engine_type.clone(), endpoint.clone())) {
            Some(&slot) => detected[slot].pids.push(pid),
            None => {
                seen_endpoints.insert((engine_type.clone(), endpoint.clone()), detected.len());
                detected.push(DetectedEngine {
                    engine_type,
                    endpoint,
                    deployment_mode: DeploymentMode::Native,
                    served_model,
                    model_source,
                    pids: vec![pid],
                    server_pids: Vec::new(),
                    container_id: None,
                    fallback_endpoints,
                    container: None,
                });
            }
        }
    }

    // vLLM's API-server process rarely holds the CUDA context itself — the
    // engine-core / tensor-parallel worker child processes do, as Ollama's
    // runners do for each model it loads — so NVML's compute-process list
    // must be matched against the whole process tree, not just the detected
    // root PID. Re-read every detection tick, so a newly loaded model's
    // runner joins its engine.
    for d in &mut detected {
        d.server_pids = std::mem::take(&mut d.pids);
        d.pids = expand_pid_tree(&d.server_pids, &tree);
    }
    detected
}

/// Whether an engine type's server runs servers of its own, which are its
/// and never engines themselves:
///
/// - Ollama starts a runner per loaded model — `ollama runner ...` up to
///   v0.19 and for MLX models, `llama-server ...` from v0.35 — serving
///   Ollama on a random loopback port, an interface Ollama does not promise.
///   llama.cpp's engine type recognizes that `llama-server`, so it is left
///   out by its ancestry.
/// - A llama.cpp router (started with no model) spawns one child per model
///   it loads: an ordinary-looking `llama-server --host 127.0.0.1 --port
///   <random> --alias <id> --model <path>`, whose environment carries
///   `LLAMA_SERVER_ROUTER_PORT`. The router is the engine.
///
/// vLLM and SGLang do not: their children are workers no matcher claims.
/// Neither does infernix: `infernix-serve` is one process — its sources
/// (`apps/serve/main.cpp`, `src/serve/`) start no other program — so there
/// is nothing below it to keep from the matchers.
fn owns_its_descendants(engine_type: &EngineType) -> bool {
    matches!(engine_type, EngineType::Ollama | EngineType::LlamaCpp)
}

/// `name` among `NAME=value` entries, as `/proc/<pid>/environ` and Docker's
/// `Env` list them; `None` when it is not set.
#[cfg(any(target_os = "linux", test))]
fn env_var_in<'a>(entries: impl IntoIterator<Item = &'a [u8]>, name: &str) -> Option<String> {
    entries
        .into_iter()
        .find_map(|entry| entry.strip_prefix(name.as_bytes())?.strip_prefix(b"="))
        .map(|value| String::from_utf8_lossy(value).into_owned())
}

/// A variable of a host process's environment, from `/proc/<pid>/environ`:
/// `Ok(None)` when it is not set, an error when the environment cannot be
/// read — it belongs to the process's own user, and Ollama typically runs
/// as `ollama`, a container's llama-server as root, while the dashboard
/// does not.
#[cfg(target_os = "linux")]
fn process_env_var(pid: u32, name: &str) -> std::io::Result<Option<String>> {
    let environ = std::fs::read(format!("/proc/{pid}/environ"))?;
    Ok(env_var_in(environ.split(|&b| b == 0), name))
}

/// Outside Linux there is no `/proc` to read another process's environment
/// from; the server is taken to be on its default address.
#[cfg(not(target_os = "linux"))]
fn process_env_var(_pid: u32, _name: &str) -> std::io::Result<Option<String>> {
    Err(std::io::ErrorKind::Unsupported.into())
}

/// Say once, at info, that an Ollama server's `OLLAMA_HOST` could not be
/// read, and what covers a server bound elsewhere than the default. Once,
/// not every detection tick: a dashboard that runs as another user than
/// Ollama meets this on every scan.
fn note_unreadable_ollama_host(pid: u32) {
    use std::sync::atomic::{AtomicBool, Ordering};
    static NOTED: AtomicBool = AtomicBool::new(false);
    if !NOTED.swap(true, Ordering::Relaxed) {
        tracing::info!(
            "The environment of `ollama serve` (pid {pid}) is not readable — it runs as \
             another user — so its OLLAMA_HOST is unknown; probing Ollama's default {}. \
             If it binds elsewhere, configure it with --engine ollama --engine-url <url>.",
            OllamaHost::from_env(None).endpoint()
        );
    }
}

/// Expand root PIDs to the full set including every descendant process,
/// given `(pid, parent_pid)` pairs for all processes on the host. Returned
/// sorted and deduplicated; cycles in the parent data are tolerated.
fn expand_pid_tree(roots: &[u32], processes: &[(u32, Option<u32>)]) -> Vec<u32> {
    let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
    for &(pid, parent) in processes {
        if let Some(parent) = parent {
            children.entry(parent).or_default().push(pid);
        }
    }

    let mut seen: HashSet<u32> = HashSet::new();
    let mut queue: Vec<u32> = roots.iter().copied().filter(|&p| seen.insert(p)).collect();
    let mut result = queue.clone();
    while let Some(pid) = queue.pop() {
        for &child in children.get(&pid).map(Vec::as_slice).unwrap_or_default() {
            if seen.insert(child) {
                result.push(child);
                queue.push(child);
            }
        }
    }
    result.sort_unstable();
    result
}

/// Parse `--port` and `--host` from a process's command-line arguments.
/// Returns a constructed endpoint if at least `--port` is found, otherwise
/// falls back to the default.
fn parse_endpoint_from_args(args: &[OsString], default_endpoint: &str) -> Option<String> {
    let args: Vec<String> = args
        .iter()
        .filter_map(|a| a.to_str().map(String::from))
        .collect();

    let mut host: Option<&str> = None;
    let mut port: Option<&str> = None;

    let mut i = 0;
    while i < args.len() {
        if args[i] == "--port" {
            if let Some(val) = args.get(i + 1) {
                port = Some(val.as_str());
                i += 2;
                continue;
            }
        } else if let Some(val) = args[i].strip_prefix("--port=") {
            port = Some(val);
        } else if args[i] == "--host" {
            if let Some(val) = args.get(i + 1) {
                host = Some(val.as_str());
                i += 2;
                continue;
            }
        } else if let Some(val) = args[i].strip_prefix("--host=") {
            host = Some(val);
        }
        i += 1;
    }

    // Only build a custom endpoint if we found at least one flag
    if port.is_some() || host.is_some() {
        let h = host.unwrap_or("localhost");
        // Treat 0.0.0.0 as localhost for probing purposes
        let h = if h == "0.0.0.0" { "localhost" } else { h };
        // A `--host` without a `--port` still means the engine's own default
        // port — taken from the per-type default endpoint, not hardcoded, so
        // SGLang does not get probed on vLLM's port.
        let p = port.unwrap_or_else(|| {
            default_endpoint
                .rsplit_once(':')
                .map(|(_, port)| port)
                .unwrap_or("8000")
        });
        Some(format!("http://{}:{}", h, p))
    } else {
        Some(default_endpoint.to_string())
    }
}

/// Parse the served model id from a vLLM process's command-line arguments.
///
/// Recognizes:
///   * `--model <id>` / `--model=<id>` (canonical vLLM flag)
///   * Positional `serve <id>` (matches `vllm serve unsloth/Llama-3.2-1B-Instruct`
///     and `python -m vllm.entrypoints.openai.api_server serve <id>`)
///
/// The `--model` flag is preferred when both forms appear — it is what vLLM
/// itself treats as authoritative.
fn parse_model_from_args(args: &[OsString]) -> Option<String> {
    let args: Vec<String> = args
        .iter()
        .filter_map(|a| a.to_str().map(String::from))
        .collect();

    // First pass: explicit --model flag.
    let mut i = 0;
    while i < args.len() {
        if args[i] == "--model" {
            if let Some(val) = args.get(i + 1) {
                if !val.is_empty() && !val.starts_with('-') {
                    return Some(val.clone());
                }
            }
        } else if let Some(val) = args[i].strip_prefix("--model=") {
            if !val.is_empty() {
                return Some(val.to_string());
            }
        }
        i += 1;
    }

    // Second pass: positional `serve <id>` after a vllm entrypoint token.
    for (idx, arg) in args.iter().enumerate() {
        let is_vllm_entry =
            arg == "vllm" || arg.ends_with("/vllm") || arg.contains("vllm.entrypoints");
        if !is_vllm_entry {
            continue;
        }
        // Find the `serve` subcommand after the entrypoint token.
        if let Some(serve_idx) = args.iter().enumerate().skip(idx + 1).find_map(|(j, a)| {
            if a == "serve" {
                Some(j)
            } else {
                None
            }
        }) {
            if let Some(val) = args.get(serve_idx + 1) {
                if !val.is_empty() && !val.starts_with('-') {
                    return Some(val.clone());
                }
            }
        }
    }

    None
}

/// Parse the served model id from a pre-joined command string (used by Docker
/// `container.command` and `docker top` output rows). Accepts the same shapes
/// as [`parse_model_from_args`].
///
/// Only reachable from the Linux Docker path in normal builds, but the unit
/// tests exercise it on every platform — hence the `test` cfg.
#[cfg(any(target_os = "linux", test))]
fn parse_model_from_command_str(cmd: &str) -> Option<String> {
    let parts: Vec<&str> = cmd.split_whitespace().collect();

    // First pass: explicit --model flag.
    for (i, part) in parts.iter().enumerate() {
        if *part == "--model" {
            if let Some(val) = parts.get(i + 1) {
                if !val.is_empty() && !val.starts_with('-') {
                    return Some((*val).to_string());
                }
            }
        } else if let Some(val) = part.strip_prefix("--model=") {
            if !val.is_empty() {
                return Some(val.to_string());
            }
        }
    }

    // Second pass: positional `serve <id>` after a vllm entrypoint token.
    for (idx, part) in parts.iter().enumerate() {
        let is_vllm_entry =
            *part == "vllm" || part.ends_with("/vllm") || part.contains("vllm.entrypoints");
        if !is_vllm_entry {
            continue;
        }
        if let Some(serve_idx) = parts.iter().enumerate().skip(idx + 1).find_map(|(j, a)| {
            if *a == "serve" {
                Some(j)
            } else {
                None
            }
        }) {
            if let Some(val) = parts.get(serve_idx + 1) {
                if !val.is_empty() && !val.starts_with('-') {
                    return Some((*val).to_string());
                }
            }
        }
    }

    None
}

/// Parse the served model from an SGLang launch command line.
///
/// SGLang names the model with `--model-path` (`--model` is its alias) and
/// may rename what `/v1/models` reports with `--served-model-name`. The hint
/// wants the HuggingFace id — what enrichment can resolve — so `--model-path`
/// wins over the alias, and both win over the serve-name (which is often a
/// bare alias exactly when the HF id would help most).
fn parse_sglang_model_from_args(args: &[OsString]) -> Option<String> {
    let args: Vec<String> = args
        .iter()
        .filter_map(|a| a.to_str().map(String::from))
        .collect();
    parse_sglang_model_parts(&args)
}

/// The flags SGLang names its model by, in the order the served-model hint
/// prefers them.
const SGLANG_MODEL_FLAGS: [&str; 3] = ["--model-path", "--model", "--served-model-name"];

/// The flags naming what SGLang loads: never `--served-model-name`.
const SGLANG_SOURCE_FLAGS: [&str; 2] = ["--model-path", "--model"];

/// Shared by the OsString and pre-joined-string forms.
fn parse_sglang_model_parts<S: AsRef<str>>(args: &[S]) -> Option<String> {
    sglang_model_arg(args, &SGLANG_MODEL_FLAGS)
}

/// The value of the first of `flags` the launch gives, else its positional
/// `serve <model>`.
fn sglang_model_arg<S: AsRef<str>>(args: &[S], flags: &[&str]) -> Option<String> {
    for &flag in flags {
        for (i, arg) in args.iter().enumerate() {
            let arg = arg.as_ref();
            if arg == flag {
                if let Some(val) = args.get(i + 1) {
                    let val = val.as_ref();
                    if !val.is_empty() && !val.starts_with('-') {
                        return Some(val.to_string());
                    }
                }
            } else if let Some(val) = arg.strip_prefix(&format!("{flag}=")) {
                if !val.is_empty() {
                    return Some(val.to_string());
                }
            }
        }
    }
    // `sglang serve <model>` takes the model as a positional argument, like
    // `vllm serve`; the CLI has no other positional, so the token after the
    // subcommand can only be it.
    if let Some(pos) = args.iter().position(|a| a.as_ref() == "serve") {
        if let Some(val) = args.get(pos + 1) {
            let val = val.as_ref();
            if !val.is_empty() && !val.starts_with('-') {
                return Some(val.to_string());
            }
        }
    }
    None
}

/// Pre-joined-command-string form of [`parse_sglang_model_from_args`] (Docker
/// `container.command` and `docker top` rows).
#[cfg(any(target_os = "linux", test))]
fn parse_sglang_model_from_command_str(cmd: &str) -> Option<String> {
    parse_sglang_model_parts(&cmd.split_whitespace().collect::<Vec<_>>())
}

// ---------------------------------------------------------------------------
// Layer 2: Docker scan
// ---------------------------------------------------------------------------

#[cfg(target_os = "linux")]
pub async fn detect_docker_engines() -> Vec<DetectedEngine> {
    use bollard::models::PortSummaryTypeEnum;
    use bollard::query_parameters::{ListContainersOptions, TopOptionsBuilder};
    use bollard::Docker;

    let docker = match Docker::connect_with_local_defaults() {
        // bollard's default is 120 s; a hung dockerd must not stall detection.
        // 3 s, not 2: a call that times out loses this round's Docker view
        // (container PIDs cleared, its processes unclaimed), so a merely
        // loaded dockerd should not trip it. Fits the 8 s detection budget.
        Ok(d) => d.with_timeout(std::time::Duration::from_secs(3)),
        Err(e) => {
            // Elevated to info: if multi-instance containerized vLLM isn't being
            // picked up, the operator needs to know Docker discovery failed.
            // Common cause: spark-dashboard user not in `docker` group, or the
            // service was started before that group change took effect
            // (`sudo systemctl restart spark-dashboard` usually fixes it).
            tracing::info!(
                "Docker detection unavailable (is spark-dashboard in the `docker` group \
                 and is the socket at /var/run/docker.sock?): {}",
                e
            );
            return vec![];
        }
    };

    let opts = ListContainersOptions {
        all: false, // only running containers
        ..Default::default()
    };

    let containers = match docker.list_containers(Some(opts)).await {
        Ok(c) => c,
        Err(e) => {
            tracing::info!(
                "Failed to list Docker containers (permission/socket issue?): {}",
                e
            );
            return vec![];
        }
    };

    let mut detected = Vec::new();

    for container in &containers {
        let image = container
            .image
            .as_deref()
            .unwrap_or_default()
            .to_lowercase();
        let command = container
            .command
            .as_deref()
            .unwrap_or_default()
            .to_lowercase();

        // The image and the container's entrypoint are trustworthy signals on
        // their own. A container *name* is not: names are operator-chosen and
        // commonly include "vllm" for unrelated sidecars (an OpenResty reverse
        // proxy called "vllm-proxy"), so a name match is only a candidate —
        // confirmed below by finding an actual vLLM process inside it.
        //
        // The name has to count for something, though: a container built from a
        // private image, started with `sleep infinity` and given vLLM by hand is
        // otherwise invisible to the dashboard entirely, however plainly it is
        // named.
        let Some(class) = classify_container(
            container.names.as_deref().unwrap_or_default(),
            &image,
            &command,
        ) else {
            continue;
        };
        let ContainerClass {
            engine_type,
            strong_signal,
        } = class;

        let container_id = container.id.as_deref().unwrap_or_default();

        // The processes running inside the container, via `docker top`. Its
        // rows carry the *host-namespace* PIDs (the namespace NVML reports)
        // used for GPU association — an Ollama container's per-model runners
        // among them, re-listed every detection tick — prove that a
        // container matched only by name runs the engine, and are the
        // fallback source for a vLLM or SGLang port and model (host
        // networking + `sleep infinity` containers), since
        // `container.command` is just the container's *entrypoint* and often
        // omits the child vllm-serve args.
        let mut pids: Vec<u32> = Vec::new();
        let mut server_pids: Vec<u32> = Vec::new();
        let mut commands: Vec<String> = Vec::new();
        if !container_id.is_empty() {
            let top_opts = TopOptionsBuilder::default().ps_args("-eo pid,args").build();
            match docker.top_processes(container_id, Some(top_opts)).await {
                Ok(top) => {
                    for row in top.processes.iter().flatten() {
                        let pid = parse_pid_from_top_row(row);
                        let command = top_row_command(row);
                        if runs_engine(&command, &engine_type) {
                            server_pids.extend(pid);
                        }
                        pids.extend(pid);
                        commands.push(command);
                    }
                }
                Err(e) => tracing::debug!("docker top failed for {}: {}", container_id, e),
            }
        }
        pids.sort_unstable();
        pids.dedup();
        if server_pids.is_empty() {
            server_pids.clone_from(&pids);
        }

        // A container that only matched by name has to prove itself. Nothing
        // that merely calls itself an engine becomes an engine.
        if !strong_signal && !commands.iter().any(|c| runs_engine(c, &engine_type)) {
            tracing::debug!(
                "Container named like an engine (image={}) runs no engine process; skipping",
                container.image.as_deref().unwrap_or("?"),
            );
            continue;
        }

        // Where the host reaches the container: its published ports, its
        // network mode and its addresses on its networks (a compose
        // project's network, say, with nothing published — reachable from a
        // host-networked dashboard). Ollama and llama.cpp read where they
        // listen inside it from the container's environment (`docker
        // inspect`'s Config.Env, the image's merged with the run's): its
        // server runs as root, so the host cannot read that process's
        // environment.
        let published: Vec<PublishedPort<'_>> = container
            .ports
            .iter()
            .flatten()
            .map(|p| PublishedPort {
                container: p.private_port,
                host: p.public_port,
                host_ip: p.ip.as_deref(),
                tcp: !matches!(
                    p.typ,
                    Some(PortSummaryTypeEnum::UDP | PortSummaryTypeEnum::SCTP)
                ),
            })
            .collect();
        let network_mode = container
            .host_config
            .as_ref()
            .and_then(|h| h.network_mode.as_deref());
        let addresses = container_addresses(
            container
                .network_settings
                .iter()
                .flat_map(|settings| settings.networks.iter().flatten())
                .map(|(name, network)| {
                    (
                        name.as_str(),
                        network.ip_address.as_deref().unwrap_or_default(),
                    )
                })
                .collect(),
        );
        let env = match engine_type {
            EngineType::Ollama | EngineType::LlamaCpp | EngineType::Hibana => {
                container_env(&docker, container_id).await
            }
            EngineType::Vllm
            | EngineType::Sglang
            | EngineType::Infernix
            | EngineType::Basalt
            | EngineType::TensorRtLlm
            | EngineType::TensorFold
            | EngineType::Dgpp
            | EngineType::NemoChonk => Vec::new(),
        };
        let env_var = |name: &str| env_var_in(env.iter().map(|e| e.as_bytes()), name);

        let (endpoint, fallback_endpoints, served_model, model_source) = if engine_type
            == EngineType::Ollama
        {
            // Ollama listens where the container's OLLAMA_HOST says — the
            // image sets 0.0.0.0:11434 — and names no model at launch. Its
            // process list holds each loaded model's runner, `--port` and
            // all, which is not where Ollama serves, so no port is read off
            // it.
            let listen = OllamaHost::from_env(env_var("OLLAMA_HOST").as_deref());
            let mut endpoints =
                ollama_container_endpoints(&listen, network_mode, &published, &addresses)
                    .into_iter();
            let Some(endpoint) = endpoints.next() else {
                tracing::debug!(
                    "Ollama container (image={}) is not on the host network, publishes \
                     no port for {} and has no address on its network; unreachable from \
                     the host. Publish the port, or configure it with --engine ollama \
                     --engine-url <url>.",
                    container.image.as_deref().unwrap_or("?"),
                    listen.port,
                );
                continue;
            };
            (endpoint, endpoints.collect(), None, None)
        } else if engine_type == EngineType::LlamaCpp {
            // llama-server listens where its command line says, else its
            // LLAMA_ARG_* environment — the official images set
            // LLAMA_ARG_PORT=8080 and LLAMA_ARG_HOST=0.0.0.0 — else on
            // llama.cpp's own defaults for a container. A router's children
            // in its process list carry the random ports it gave them, which
            // is not where it serves.
            let launch_command = llamacpp_container_command(
                container.command.as_deref().unwrap_or_default(),
                &commands,
            );
            let args: Vec<&str> = launch_command.split_whitespace().collect();
            let launch = llamacpp_launch(&args, env_var);
            let Some(listen) = launch.listen(llamacpp::default_ports(&DeploymentMode::Docker))
            else {
                tracing::debug!(
                    "llama.cpp container (image={}) listens on no TCP port its launch names \
                     (a Unix socket, or --port 0); skipping",
                    container.image.as_deref().unwrap_or("?"),
                );
                continue;
            };
            let mut endpoints =
                llamacpp_container_endpoints(&listen, network_mode, &published, &addresses)
                    .into_iter();
            let Some(endpoint) = endpoints.next() else {
                tracing::debug!(
                    "llama.cpp container (image={}) is not on the host network, publishes \
                     no port for {:?} and has no address on its network; unreachable from \
                     the host. Publish the port, or configure it with --engine llamacpp \
                     --engine-url <url>.",
                    container.image.as_deref().unwrap_or("?"),
                    listen.ports().collect::<Vec<_>>(),
                );
                continue;
            };
            (
                endpoint,
                endpoints.collect(),
                launch.served_model(),
                launch.model_source(),
            )
        } else {
            // The port it listens on inside the container from its own
            // command string, else its process list (`listen_port`), else
            // the engine's default; the model from the command string, else
            // the process list. Where the host reaches that port is the
            // network's say (`vllm_container_endpoints`): the port that
            // publishes it first, then any other published port.
            let container_cmd = container.command.as_deref().unwrap_or_default();
            // The further ports a DGPP server may be on (`DgppLaunch::ports`).
            let mut fallback_ports: Vec<u16> = Vec::new();
            let port = match engine_type {
                // Hibana's `--port`, else the container's HIBANA_PORT, else
                // its target's port (`HibanaLaunch::port`).
                EngineType::Hibana => {
                    Some(hibana_container_launch(container_cmd, &commands).port(env_var))
                }
                // TensorFold's server on its command or among its processes
                // (`tensorfold_container_port`): none on a port its launch
                // names, and there is no endpoint.
                EngineType::TensorFold => {
                    let Some(port) = tensorfold_container_port(container_cmd, &commands) else {
                        tracing::debug!(
                            "TensorFold container (image={}) serves on no TCP port its launch \
                             names (the router's children, or those of tensorfold start, chat \
                             or benchmark, on --port 0); not an endpoint",
                            container.image.as_deref().unwrap_or("?"),
                        );
                        continue;
                    };
                    Some(port)
                }
                EngineType::Dgpp => {
                    let mut ports = dgpp_container_ports(container_cmd, &commands).into_iter();
                    let Some(port) = ports.next() else {
                        tracing::debug!(
                            "DGPP container (image={}) serves no HTTP API on a port its launch \
                             names (a peer rank, --memory-plan or --port 0); not an endpoint",
                            container.image.as_deref().unwrap_or("?"),
                        );
                        continue;
                    };
                    fallback_ports.extend(ports);
                    Some(port)
                }
                _ => listen_port(&engine_type, container_cmd, &commands),
            };
            let served_model = parse_model_for(&engine_type, container_cmd).or_else(|| {
                commands
                    .iter()
                    .find_map(|c| parse_model_for(&engine_type, c))
            });
            let model_source = parse_source_for(&engine_type, container_cmd).or_else(|| {
                commands
                    .iter()
                    .find_map(|c| parse_source_for(&engine_type, c))
            });

            // No `--port` in the command or the container's process list
            // means the engine is on its own default — the normal shape of
            // a container started without one.
            let port = port.unwrap_or_else(|| {
                tracing::debug!(
                    "Docker engine (image={}): no --port found, assuming the default",
                    container.image.as_deref().unwrap_or("?"),
                );
                default_port(&engine_type)
            });
            let mut endpoints =
                vllm_container_endpoints(port, network_mode, &published, &addresses);
            for port in fallback_ports {
                for endpoint in vllm_container_endpoints(port, network_mode, &published, &addresses)
                {
                    if !endpoints.contains(&endpoint) {
                        endpoints.push(endpoint);
                    }
                }
            }
            let mut endpoints = endpoints.into_iter();
            let Some(endpoint) = endpoints.next() else {
                tracing::debug!(
                    "{engine_type} container (image={}) has no network (network mode none); \
                     unreachable from the host. Configure it with --engine-url <url>.",
                    container.image.as_deref().unwrap_or("?"),
                );
                continue;
            };
            (endpoint, endpoints.collect(), served_model, model_source)
        };
        tracing::debug!(
            "Docker engine candidate: image={}, endpoint={}, then {:?}, model={:?}",
            container.image.as_deref().unwrap_or("?"),
            endpoint,
            fallback_endpoints,
            served_model,
        );
        detected.push(DetectedEngine {
            engine_type,
            endpoint,
            deployment_mode: DeploymentMode::Docker,
            served_model,
            model_source,
            pids,
            server_pids,
            container_id: container.id.clone(),
            fallback_endpoints,
            container: Some(ContainerInfo {
                name: container
                    .names
                    .iter()
                    .flatten()
                    .next()
                    .map(|name| name.trim_start_matches('/').to_string())
                    .unwrap_or_default(),
                image: container.image.clone().unwrap_or_default(),
                network_mode: network_mode.map(str::to_string),
            }),
        });
    }

    detected
}

/// A container's environment as `docker inspect` reports it (Config.Env:
/// the image's variables merged with the run's), or none when it cannot be
/// inspected.
#[cfg(target_os = "linux")]
async fn container_env(docker: &bollard::Docker, container_id: &str) -> Vec<String> {
    if container_id.is_empty() {
        return Vec::new();
    }
    match docker.inspect_container(container_id, None).await {
        Ok(info) => info.config.and_then(|c| c.env).unwrap_or_default(),
        Err(e) => {
            tracing::debug!("docker inspect failed for {}: {}", container_id, e);
            Vec::new()
        }
    }
}

/// The command line of a `docker top` row produced with
/// `ps_args("-eo pid,args")`: every column after the PID. Without the PID
/// in front, the program is the first token, as in a host process's argv —
/// which `ollama serve` is recognized by.
#[cfg(any(target_os = "linux", test))]
fn top_row_command(row: &[String]) -> String {
    row.get(1..).unwrap_or_default().join(" ")
}

/// Parse the host-namespace PID from a `docker top` row produced with
/// `ps_args("-eo pid,args")` — the PID is the first column. Returns `None`
/// for the header row ("PID") or malformed rows.
///
/// Only reachable from the Linux Docker path in normal builds, but the unit
/// tests exercise it on every platform — hence the `test` cfg.
#[cfg(any(target_os = "linux", test))]
fn parse_pid_from_top_row(row: &[String]) -> Option<u32> {
    row.first().and_then(|cell| cell.trim().parse::<u32>().ok())
}

/// The `--port` (or `--port=`) a command string (space-separated) names,
/// when it is a port number.
#[cfg(any(target_os = "linux", test))]
fn parse_port_from_command_str(cmd: &str) -> Option<u16> {
    let parts: Vec<&str> = cmd.split_whitespace().collect();
    parts
        .iter()
        .enumerate()
        .find_map(|(i, part)| match part.strip_prefix("--port") {
            Some("") => parts.get(i + 1)?.parse().ok(),
            Some(inline) => inline.strip_prefix('=')?.parse().ok(),
            None => None,
        })
}

#[cfg(not(target_os = "linux"))]
pub async fn detect_docker_engines() -> Vec<DetectedEngine> {
    tracing::debug!("Docker engine detection stubbed on non-Linux");
    vec![]
}

// ---------------------------------------------------------------------------
// Layer 3: API health probe
// ---------------------------------------------------------------------------

/// Verify that a candidate engine's API is actually responding, and is the
/// engine type it was detected as. Every request carries the endpoint's
/// configured API key, as the adapter's own requests do.
async fn probe_engine(http: &EngineHttp, engine_type: &EngineType) -> bool {
    let answers = |path: &'static str| async move { http.get(path).send().await.ok() };
    match engine_type {
        // GET /health -- 200 = healthy, and not Basalt's or DGPP's, whose
        // public `/health` answers 200 too, often on vLLM's port 8000.
        // vLLM's own has no body, so it is never asked anything further.
        EngineType::Vllm => match answers("/health").await {
            Some(r) if r.status().is_success() => match r.text().await {
                Ok(body) => {
                    !super::basalt::is_basalt_health(&body)
                        && (body.is_empty() || !super::dgpp::identify(http).await)
                }
                Err(_) => false,
            },
            _ => false,
        },
        EngineType::Sglang => {
            // SGLang answers Ollama-compatible routes too, so "a route
            // exists" proves little — but `/model_info` is SGLang's own
            // (vLLM serves no such route), and so is `/ready` (vLLM's only
            // `/ready` is the data-parallel supervisor's, which has no
            // `/model_info`). Both are answered by the tokenizer manager
            // without a round trip through the scheduler, so probing every
            // detection tick costs the engine nothing — unlike
            // `/server_info`, which collects every scheduler's internal
            // state, or `/health`, which runs a generation.
            // `/ready` only exists from v0.5.20; a release without it (404)
            // is identified by `/model_info` answering 200 alone. Where
            // `/ready` exists it must say ready, and `/model_info` must
            // exist — a 200, or a 401 when the engine has an API key the
            // dashboard lacks (the route is there); only a 404 says this is
            // not SGLang.
            let model_info = || async { answers("/model_info").await.map(|r| r.status()) };
            match answers("/ready").await.map(|r| r.status()) {
                Some(ready) if ready.is_success() => model_info()
                    .await
                    .is_some_and(|s| s != reqwest::StatusCode::NOT_FOUND),
                Some(reqwest::StatusCode::NOT_FOUND) => {
                    model_info().await.is_some_and(|s| s.is_success())
                }
                _ => false,
            }
        }
        // By `/api/version` and `/api/ps`, the two routes only Ollama serves
        // — SGLang answers Ollama-compatible routes too (`ollama::identify`).
        EngineType::Ollama => super::ollama::identify(http).await,
        // By the `Server: llama.cpp` header every llama-server answer carries
        // (`llamacpp::identify`).
        EngineType::LlamaCpp => super::llamacpp::identify(http).await,
        // By a `/health` with a JSON `status` and a `/metrics` that is
        // infernix's own (`infernix::identify`).
        EngineType::Infernix => super::infernix::identify(http).await,
        // By a `/health` that says `ok` and a model `/v1/models` lists as
        // owned by `hibana` (`hibana::identify`).
        EngineType::Hibana => super::hibana::identify(http).await,
        // By the public `/health`, which names the service `basalt`
        // (`basalt::identify`).
        EngineType::Basalt => super::basalt::identify(http).await,
        // By a model `/v1/models` lists as owned by `tensorrt_llm`
        // (`trtllm::identify`).
        EngineType::TensorRtLlm => super::trtllm::identify(http).await,
        // By the `Server: TensorFold` header every answer carries, a parked
        // engine's 503 too (`tensorfold::identify`).
        EngineType::TensorFold => super::tensorfold::identify(http).await,
        // By a `/health` that says `ok` and a model `/v1/models` lists as
        // owned by `dgpp` (`dgpp::identify`).
        EngineType::Dgpp => super::dgpp::identify(http).await,
        // NemoChonk names neither itself in `/health` nor its model in
        // `/v1/models`; its own readiness gauge identifies the endpoint.
        EngineType::NemoChonk => super::nemochonk::identify(http).await,
    }
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    /// Every probe opens its own connection: a keep-alive server must see
    /// one connection per request, never a pooled one reused after the
    /// server's idle timeout (vLLM closes at 5 s, detection runs every 5 s).
    #[tokio::test]
    async fn probe_client_opens_a_fresh_connection_per_request() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/health", listener.local_addr().unwrap());
        let accepted = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let count = accepted.clone();
        tokio::spawn(async move {
            while let Ok((mut sock, _)) = listener.accept().await {
                count.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                tokio::spawn(async move {
                    let mut buf = [0u8; 1024];
                    // Keep-alive: answer every request, never close.
                    while let Ok(n) = sock.read(&mut buf).await {
                        if n == 0 {
                            break;
                        }
                        let _ = sock
                            .write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\nok")
                            .await;
                    }
                });
            }
        });

        let client = probe_client();
        for _ in 0..3 {
            assert!(client.get(&url).send().await.unwrap().status().is_success());
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        assert_eq!(accepted.load(std::sync::atomic::Ordering::SeqCst), 3);
    }

    fn to_args(parts: &[&str]) -> Vec<OsString> {
        parts.iter().map(OsString::from).collect()
    }

    /// The SGLang probe identifies the engine through its own cheap
    /// routes, `/ready` then `/model_info` — each asked with exactly one
    /// slash (a doubled one was answered 404, which rejected every real
    /// SGLang server) and with the endpoint's API key.
    #[tokio::test]
    async fn the_sglang_probe_asks_its_cheap_routes_with_the_api_key() {
        use super::super::test_server::TestServer;
        let server = TestServer::start(|_| (200, String::new())).await;
        let http = EngineHttp::new(reqwest::Client::new(), server.url.clone(), Some("k".into()));
        assert!(probe_engine(&http, &EngineType::Sglang).await);

        let asked = server.requests();
        let paths: Vec<_> = asked.iter().map(|r| r.path.as_str()).collect();
        assert_eq!(paths, vec!["/ready", "/model_info"]);
        assert!(asked
            .iter()
            .all(|r| r.authorization.as_deref() == Some("Bearer k")));
    }

    /// `/model_info` answering 401 is SGLang with an API key the dashboard
    /// does not hold — the route exists; a 404 is some other server.
    #[tokio::test]
    async fn the_sglang_probe_rejects_a_server_without_its_routes() {
        use super::super::test_server::TestServer;
        for (model_info, is_sglang) in [(401, true), (404, false)] {
            let server = TestServer::start(move |r| match r.path.as_str() {
                "/ready" => (200, String::new()),
                _ => (model_info, String::new()),
            })
            .await;
            let http = EngineHttp::new(reqwest::Client::new(), server.url.clone(), None);
            assert_eq!(
                probe_engine(&http, &EngineType::Sglang).await,
                is_sglang,
                "/model_info answering {model_info}"
            );
        }
    }

    /// A release without `/ready` (it arrived in v0.5.20) is still SGLang
    /// when `/model_info` answers 200 — and only then: a 401 there could be
    /// any server's auth wall, and a server serving neither route is not
    /// SGLang. A `/ready` that exists but is not ready (503) is a starting
    /// engine, not a fallback case.
    #[tokio::test]
    async fn the_sglang_probe_falls_back_to_model_info_without_ready() {
        use super::super::test_server::TestServer;
        for (ready, model_info, is_sglang) in [
            (404, 200, true),
            (404, 401, false),
            (404, 404, false),
            (503, 200, false),
        ] {
            let server = TestServer::start(move |r| match r.path.as_str() {
                "/ready" => (ready, String::new()),
                _ => (model_info, String::new()),
            })
            .await;
            let http =
                EngineHttp::new(reqwest::Client::new(), server.url.clone(), Some("k".into()));
            assert_eq!(
                probe_engine(&http, &EngineType::Sglang).await,
                is_sglang,
                "/ready {ready}, /model_info {model_info}"
            );
            assert!(server
                .requests()
                .iter()
                .all(|r| r.authorization.as_deref() == Some("Bearer k")));
        }
    }

    /// A vLLM-shaped server — `/health` and `/v1/models`, no SGLang route —
    /// is not SGLang, whether or not it has a `/ready` (the data-parallel
    /// supervisor's).
    #[tokio::test]
    async fn a_vllm_shaped_server_is_not_identified_as_sglang() {
        use super::super::test_server::TestServer;
        for ready in [404, 200] {
            let server = TestServer::start(move |r| match r.path.as_str() {
                "/health" | "/v1/models" => (200, String::new()),
                "/ready" => (ready, String::new()),
                _ => (404, String::new()),
            })
            .await;
            let http = EngineHttp::new(reqwest::Client::new(), server.url.clone(), None);
            assert!(
                !probe_engine(&http, &EngineType::Sglang).await,
                "/ready {ready}"
            );
            assert!(probe_engine(&http, &EngineType::Vllm).await);
        }
    }

    /// An Ollama server is neither vLLM nor SGLang: it serves no `/health`,
    /// `/ready` or `/model_info` — whatever process or container pointed a
    /// candidate of either type at it.
    #[tokio::test]
    async fn an_ollama_server_is_not_identified_as_vllm_or_sglang() {
        use super::super::test_server::TestServer;
        let server = TestServer::start(|r| match r.path.as_str() {
            "/" => (200, include_str!("fixtures/ollama_root.txt").into()),
            "/api/version" => (200, include_str!("fixtures/ollama_version.json").into()),
            "/api/ps" => (200, include_str!("fixtures/ollama_ps_loaded.json").into()),
            _ => (404, "404 page not found".into()),
        })
        .await;
        let http = EngineHttp::new(reqwest::Client::new(), server.url.clone(), None);
        assert!(!probe_engine(&http, &EngineType::Vllm).await);
        assert!(!probe_engine(&http, &EngineType::Sglang).await);
        assert!(probe_engine(&http, &EngineType::Ollama).await);
    }

    /// The vLLM probe carries the key too, like every request its adapter
    /// makes.
    #[tokio::test]
    async fn the_vllm_probe_sends_the_api_key() {
        use super::super::test_server::TestServer;
        let server = TestServer::start(|_| (200, String::new())).await;
        let http = EngineHttp::new(reqwest::Client::new(), server.url.clone(), Some("k".into()));
        assert!(probe_engine(&http, &EngineType::Vllm).await);
        let asked = server.requests();
        assert_eq!(asked.len(), 1);
        assert_eq!(asked[0].path, "/health");
        assert_eq!(asked[0].authorization.as_deref(), Some("Bearer k"));
    }

    /// The scan reads nothing but command lines, so the refresh that feeds
    /// it has to read them — the plain `refresh_processes` does not.
    #[test]
    fn the_process_table_carries_command_lines() {
        let mut sys = sysinfo::System::new().unwrap();
        refresh_process_table(&mut sys);
        let me = sys
            .process(sysinfo::Pid::from_u32(std::process::id()))
            .expect("the test process is listed");
        assert!(!me.cmd().is_empty(), "no command line read");
    }

    /// sysinfo lists every thread as a process of its own unless told not
    /// to. The scan must not see them: a thread shares its process's
    /// command line and would be counted among the engine's PIDs, which
    /// neither NVML nor `docker top` ever names — so a containerized
    /// server's threads stayed behind when the container claimed its
    /// processes, and the host scan's view of it lived on as a second,
    /// native engine. Linux only: that is where sysinfo lists threads and
    /// where `/proc/self/task` says which they are.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_processs_threads_are_not_processes_in_the_table() {
        // One thread of this process that is certainly alive throughout.
        let (ready_tx, ready_rx) = std::sync::mpsc::channel::<()>();
        let (stop_tx, stop_rx) = std::sync::mpsc::channel::<()>();
        let worker = std::thread::spawn(move || {
            ready_tx.send(()).expect("the test is waiting");
            let _ = stop_rx.recv();
        });
        ready_rx.recv().expect("the worker started");

        let me = std::process::id();
        let threads: Vec<u32> = std::fs::read_dir("/proc/self/task")
            .expect("/proc/self/task is readable")
            .filter_map(|entry| entry.ok()?.file_name().to_str()?.parse().ok())
            .filter(|&tid| tid != me)
            .collect();
        assert!(!threads.is_empty(), "the test process has no other thread");

        let mut sys = sysinfo::System::new().unwrap();
        refresh_process_table(&mut sys);

        let listed: Vec<u32> = threads
            .iter()
            .copied()
            .filter(|&tid| sys.process(sysinfo::Pid::from_u32(tid)).is_some())
            .collect();
        assert!(listed.is_empty(), "threads listed as processes: {listed:?}");
        assert!(
            sys.process(sysinfo::Pid::from_u32(me)).is_some(),
            "the test process itself is listed"
        );

        stop_tx.send(()).expect("the worker is waiting");
        worker.join().expect("the worker exits");
    }

    #[test]
    fn parses_positional_serve_arg() {
        let args = to_args(&["vllm", "serve", "unsloth/Llama-3.2-1B-Instruct"]);
        assert_eq!(
            parse_model_from_args(&args).as_deref(),
            Some("unsloth/Llama-3.2-1B-Instruct"),
        );
    }

    #[test]
    fn parses_explicit_model_flag() {
        let args = to_args(&[
            "python",
            "-m",
            "vllm.entrypoints.openai.api_server",
            "--model",
            "Qwen/Qwen2.5-3B-Instruct",
        ]);
        assert_eq!(
            parse_model_from_args(&args).as_deref(),
            Some("Qwen/Qwen2.5-3B-Instruct"),
        );
    }

    #[test]
    fn prefers_model_flag_over_positional_and_handles_equals_form() {
        // `--model=` wins and the trailing `--port` is not misread as a value.
        let args = to_args(&[
            "vllm",
            "serve",
            "--model=mistralai/Mistral-7B",
            "--port",
            "8001",
        ]);
        assert_eq!(
            parse_model_from_args(&args).as_deref(),
            Some("mistralai/Mistral-7B"),
        );
    }

    #[test]
    fn returns_none_when_serve_has_no_positional() {
        let args = to_args(&["vllm", "serve"]);
        assert_eq!(parse_model_from_args(&args), None);
    }

    #[test]
    fn command_str_parses_positional_serve() {
        assert_eq!(
            parse_model_from_command_str("vllm serve google/gemma-2-2b-it --port 8002").as_deref(),
            Some("google/gemma-2-2b-it"),
        );
    }

    #[test]
    fn command_str_parses_explicit_model_equals_flag() {
        assert_eq!(
            parse_model_from_command_str(
                "python -m vllm.entrypoints.openai.api_server --model=meta-llama/Llama-3.1-8B-Instruct",
            )
            .as_deref(),
            Some("meta-llama/Llama-3.1-8B-Instruct"),
        );
    }

    #[test]
    fn command_str_returns_none_for_unrelated_command() {
        assert_eq!(parse_model_from_command_str("sleep infinity"), None);
    }

    fn to_row(parts: &[&str]) -> Vec<String> {
        parts.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn top_row_pid_is_parsed_from_first_column() {
        assert_eq!(
            parse_pid_from_top_row(&to_row(&["4242", "vllm serve --port 8000"])),
            Some(4242),
        );
    }

    #[test]
    fn top_row_header_and_malformed_rows_yield_none() {
        assert_eq!(parse_pid_from_top_row(&to_row(&["PID", "COMMAND"])), None);
        assert_eq!(parse_pid_from_top_row(&[]), None);
    }

    #[test]
    fn pid_tree_includes_children_and_grandchildren() {
        // 100 (root) -> 101 -> 102, plus unrelated 200 -> 201.
        let processes = vec![
            (100, Some(1)),
            (101, Some(100)),
            (102, Some(101)),
            (200, Some(1)),
            (201, Some(200)),
        ];
        assert_eq!(expand_pid_tree(&[100], &processes), vec![100, 101, 102]);
    }

    #[test]
    fn pid_tree_without_children_returns_only_roots() {
        let processes = vec![(100, Some(1)), (200, Some(1))];
        assert_eq!(expand_pid_tree(&[100], &processes), vec![100]);
    }

    #[test]
    fn pid_tree_tolerates_parent_cycles() {
        // Degenerate parent data forming a cycle must not loop forever.
        let processes = vec![(100, Some(101)), (101, Some(100))];
        assert_eq!(expand_pid_tree(&[100], &processes), vec![100, 101]);
    }

    fn candidate(endpoint: &str, mode: DeploymentMode, pids: &[u32]) -> DetectedEngine {
        DetectedEngine {
            engine_type: EngineType::Vllm,
            endpoint: endpoint.to_string(),
            deployment_mode: mode,
            served_model: None,
            model_source: None,
            pids: pids.to_vec(),
            server_pids: pids.to_vec(),
            container_id: None,
            fallback_endpoints: Vec::new(),
            container: None,
        }
    }

    #[test]
    fn a_vllm_server_process_is_recognized_in_its_several_launch_forms() {
        assert!(runs_engine(
            "/usr/bin/python3 /usr/local/bin/vllm serve Qwen/Qwen3-8B",
            &EngineType::Vllm
        ));
        assert!(runs_engine(
            "vllm serve mistralai/Mistral-7B",
            &EngineType::Vllm
        ));
        assert!(runs_engine(
            "python -m vllm.entrypoints.openai.api_server --port 8001",
            &EngineType::Vllm
        ));
    }

    #[test]
    fn a_process_that_merely_mentions_vllm_is_not_a_server() {
        // What the container-name signal has to be protected against: a proxy
        // or a shell that has the word in its arguments but serves nothing.
        assert!(!runs_engine(
            "nginx: master process /usr/sbin/nginx",
            &EngineType::Vllm
        ));
        assert!(!runs_engine("sleep infinity", &EngineType::Vllm));
        assert!(!runs_engine(
            "/bin/sh -c echo starting vllm-proxy",
            &EngineType::Vllm
        ));
        assert!(!runs_engine("tail -f /var/log/vllm.log", &EngineType::Vllm));
    }

    /// The live shape this was found on: a vLLM container on a compose
    /// project's network (`reda_default`), publishing nothing, serving on
    /// `--port 8000` inside it. Nothing listens on the host's 8000, so
    /// localhost was the wrong place to look and the container was dropped;
    /// its address on its network is where a host-networked dashboard
    /// reaches it.
    #[test]
    fn a_vllm_container_on_a_network_of_its_own_is_probed_on_its_address() {
        assert_eq!(
            vllm_container_endpoints(8000, Some("reda_default"), &[], &["172.21.0.5"]),
            strings(&["http://172.21.0.5:8000"])
        );
        assert_eq!(
            vllm_container_endpoints(30000, Some("bridge"), &[], &["172.17.0.3"]),
            strings(&["http://172.17.0.3:30000"])
        );
        // On several networks, each address is tried, in network-name order
        // whatever order the Docker API's map listed them in.
        for networks in [
            vec![("zeta", "172.30.0.2"), ("alpha", "172.20.0.4")],
            vec![("alpha", "172.20.0.4"), ("zeta", "172.30.0.2")],
        ] {
            let addresses = container_addresses(networks);
            assert_eq!(
                vllm_container_endpoints(8000, Some("alpha"), &[], &addresses),
                strings(&["http://172.20.0.4:8000", "http://172.30.0.2:8000"])
            );
        }
    }

    /// Host networking, and a published port, are as before: localhost, on
    /// the host port that publishes the server's own port first. The first
    /// published port was taken whatever it published, so a container
    /// publishing a sidecar's port beside vLLM's was probed on the
    /// sidecar's; it is still tried, after vLLM's, and the container's own
    /// address after that.
    #[test]
    fn a_vllm_container_is_probed_where_the_host_reaches_its_port() {
        let address = ["172.17.0.3"];
        assert_eq!(
            vllm_container_endpoints(8000, Some("host"), &[], &[]),
            strings(&["http://localhost:8000"])
        );
        assert_eq!(
            vllm_container_endpoints(8001, Some("host"), &[], &address),
            strings(&["http://localhost:8001"])
        );
        // `-p 9000:8000`, listed once per address family.
        let both = [
            published(8000, Some(9000), "0.0.0.0"),
            published(8000, Some(9000), "::"),
        ];
        assert_eq!(
            vllm_container_endpoints(8000, Some("bridge"), &both, &address),
            strings(&["http://localhost:9000", "http://172.17.0.3:8000"])
        );
        // A sidecar's port published first is not vLLM's: vLLM's comes
        // first, the sidecar's after it.
        let sidecar_first = [
            published(9090, Some(19090), "0.0.0.0"),
            published(8000, Some(18000), "0.0.0.0"),
        ];
        assert_eq!(
            vllm_container_endpoints(8000, Some("bridge"), &sidecar_first, &address),
            strings(&[
                "http://localhost:18000",
                "http://localhost:19090",
                "http://172.17.0.3:8000",
            ])
        );
        // Only another port published: tried before its address, as a port
        // set where no command line shows it can still be published there.
        assert_eq!(
            vllm_container_endpoints(
                8000,
                Some("bridge"),
                &[published(9090, Some(19090), "0.0.0.0")],
                &address
            ),
            strings(&["http://localhost:19090", "http://172.17.0.3:8000"])
        );
        // A UDP binding, or an exposed port not published: not where the
        // host reaches vLLM, so its address is.
        let udp = PublishedPort {
            tcp: false,
            ..published(8000, Some(8000), "0.0.0.0")
        };
        for ports in [vec![udp], vec![published(8000, None, "")]] {
            assert_eq!(
                vllm_container_endpoints(8000, Some("bridge"), &ports, &address),
                strings(&["http://172.17.0.3:8000"]),
                "{ports:?}"
            );
        }
    }

    /// A vLLM whose port is set in a config file, not on any command line,
    /// is assumed on its default, 8000; published on 8001 (`-p 8001:8001`),
    /// that is tried first, as the first published port was before, and the
    /// default on its address only after.
    #[test]
    fn a_vllm_container_listening_where_no_command_line_says_is_probed_on_its_published_port() {
        assert_eq!(
            listen_port(&EngineType::Vllm, "vllm serve --config /etc/vllm.yaml", &[]),
            None
        );
        assert_eq!(
            vllm_container_endpoints(
                VLLM_DEFAULT_PORT,
                Some("bridge"),
                &[
                    published(8001, Some(8001), "0.0.0.0"),
                    published(8001, Some(8001), "::"),
                ],
                &["172.17.0.3"]
            ),
            strings(&["http://localhost:8001", "http://172.17.0.3:8000"])
        );
    }

    /// A port published on every interface, or on a loopback address, is
    /// probed on localhost — the endpoint it had before, which is the
    /// engine's identity: its key, saved panel bindings and per-endpoint API
    /// keys. Only a port bound to one other address is probed there, the
    /// one place it answers.
    #[test]
    fn a_vllm_containers_published_port_keeps_its_localhost_endpoint() {
        for host_ip in [
            Some("0.0.0.0"),
            Some("::"),
            Some(""),
            None,
            Some("127.0.0.1"),
            Some("127.0.0.53"),
            Some("::1"),
            Some("[::1]"),
        ] {
            let binding = PublishedPort {
                host_ip,
                ..published(8000, Some(8000), "")
            };
            assert_eq!(
                vllm_container_endpoints(8000, Some("bridge"), &[binding], &[]),
                strings(&["http://localhost:8000"]),
                "{host_ip:?}"
            );
        }
        assert_eq!(
            vllm_container_endpoints(
                8000,
                Some("bridge"),
                &[published(8000, Some(9000), "192.168.1.20")],
                &[]
            ),
            strings(&["http://192.168.1.20:9000"])
        );
        assert_eq!(
            vllm_published_endpoint(Some("fd00::20"), 9000),
            "http://[fd00::20]:9000"
        );
    }

    /// With no address to try — the network mode unreported, another
    /// container's network, or a network that gave it none — the listening
    /// port is guessed on localhost, as before: the probe rejects a wrong
    /// guess, while a dropped container is invisible for good. Docker's
    /// `default` network mode is the default bridge, read like any other
    /// network. On no network at all (`none`) there is nothing to probe, as
    /// for Ollama and llama.cpp: its port guessed on localhost would be
    /// whatever else is there.
    #[test]
    fn a_vllm_container_with_no_address_keeps_the_localhost_guess() {
        for mode in [
            None,
            Some("container:abc123"),
            Some("bridge"),
            Some("default"),
        ] {
            assert_eq!(
                vllm_container_endpoints(8000, mode, &[], &[]),
                strings(&["http://localhost:8000"]),
                "{mode:?}"
            );
        }
        // Another container's network: its addresses are not this one's.
        assert_eq!(
            vllm_container_endpoints(8000, Some("container:abc123"), &[], &["172.17.0.9"]),
            strings(&["http://localhost:8000"])
        );
        assert_eq!(
            vllm_container_endpoints(8000, Some("default"), &[], &["172.17.0.9"]),
            strings(&["http://172.17.0.9:8000"])
        );
        assert!(vllm_container_endpoints(8000, Some("none"), &[], &[]).is_empty());
        assert!(vllm_container_endpoints(30000, Some("none"), &[], &["172.17.0.9"]).is_empty());
    }

    /// vLLM's port is read off the container's own command first, then off
    /// the process of the container's that runs vLLM, and only then off any
    /// other: a sidecar listed first in `docker top`, with a `--port` of its
    /// own, is not where vLLM listens.
    #[test]
    fn a_vllm_containers_port_is_its_engine_processes() {
        let sidecar_first = strings(&[
            "/usr/bin/metrics-exporter --port 9100",
            "python3 -m vllm.entrypoints.openai.api_server --model m --port 8001",
        ]);
        assert_eq!(
            listen_port(&EngineType::Vllm, "/entrypoint.sh", &sidecar_first),
            Some(8001)
        );
        assert_eq!(
            listen_port(
                &EngineType::Vllm,
                "vllm serve m --port 8002",
                &sidecar_first
            ),
            Some(8002)
        );
        // No engine process names one: any other process's, as before.
        assert_eq!(
            listen_port(
                &EngineType::Vllm,
                "/entrypoint.sh",
                &strings(&["/usr/bin/metrics-exporter --port=9100", "vllm serve m"])
            ),
            Some(9100)
        );
        assert_eq!(
            listen_port(
                &EngineType::Sglang,
                "",
                &strings(&["python3 -m sglang.launch_server --model-path m --port 30001"])
            ),
            Some(30001)
        );
        assert_eq!(listen_port(&EngineType::Vllm, "vllm serve m", &[]), None);
    }

    #[test]
    fn a_port_is_read_off_a_command_string() {
        assert_eq!(
            parse_port_from_command_str("vllm serve m --port 8001"),
            Some(8001)
        );
        assert_eq!(
            parse_port_from_command_str("vllm serve m --port=8002"),
            Some(8002)
        );
        assert_eq!(
            parse_port_from_command_str("x --port abc --port 8003"),
            Some(8003)
        );
        assert_eq!(parse_port_from_command_str("x --port 70000"), None);
        assert_eq!(parse_port_from_command_str("x --ports 8000 --port="), None);
        assert_eq!(parse_port_from_command_str("x --port"), None);
    }

    /// A container's addresses, from the Docker API's per-network map: in
    /// network-name order, without the empty address of a network that gave
    /// it none, or a repeat.
    #[test]
    fn a_containers_addresses_are_read_in_network_order() {
        assert_eq!(
            container_addresses(vec![
                ("web", "172.22.0.2"),
                ("none", ""),
                ("backend", " 172.21.0.5 "),
                ("again", "172.22.0.2"),
            ]),
            vec!["172.22.0.2", "172.21.0.5"]
        );
        assert!(container_addresses(vec![("host", "")]).is_empty());
        assert_eq!(
            container_address_endpoints(&["172.21.0.5", "172.22.0.2"], &[8080, 9931]),
            strings(&[
                "http://172.21.0.5:8080",
                "http://172.21.0.5:9931",
                "http://172.22.0.2:8080",
                "http://172.22.0.2:9931",
            ])
        );
    }

    fn argv(line: &str) -> Vec<std::ffi::OsString> {
        line.split(' ').map(std::ffi::OsString::from).collect()
    }

    /// A variable of a process's environment, as `env` reads it: unset, set,
    /// or unreadable.
    type EnvRead = std::io::Result<Option<String>>;

    /// The process scan over `(pid, parent, argv)` rows, with each process's
    /// environment variables read by `env`.
    fn scan_argvs(
        rows: &[(u32, Option<u32>, Vec<OsString>)],
        env: impl Fn(u32, &str) -> EnvRead,
    ) -> Vec<DetectedEngine> {
        let processes: Vec<HostProcess<'_>> = rows
            .iter()
            .map(|(pid, parent, cmd)| (*pid, *parent, cmd.as_slice()))
            .collect();
        engines_from_processes(&processes, env)
    }

    /// The process scan over `(pid, parent, command line)` rows, with each
    /// process's environment variables read by `env`.
    fn scan_with(
        rows: &[(u32, Option<u32>, &str)],
        env: impl Fn(u32, &str) -> EnvRead,
    ) -> Vec<DetectedEngine> {
        let rows: Vec<_> = rows
            .iter()
            .map(|&(pid, parent, line)| (pid, parent, argv(line)))
            .collect();
        scan_argvs(&rows, env)
    }

    /// An environment that cannot be read — the dashboard running as another
    /// user than the engine.
    fn unreadable(_pid: u32, _name: &str) -> EnvRead {
        Err(std::io::ErrorKind::PermissionDenied.into())
    }

    /// The process scan where no environment can be read.
    fn scan(rows: &[(u32, Option<u32>, &str)]) -> Vec<DetectedEngine> {
        scan_with(rows, unreadable)
    }

    /// The dashboard's own command line names `vllm` and a `--port` too: the
    /// scan skips its own pid, and still reads the same line under another.
    #[test]
    fn scan_skips_the_dashboards_own_process() {
        let line = "spark-dashboard --port 39420 --engine vllm --engine-url http://127.0.0.1:39500";
        let own = std::process::id();
        assert!(scan(&[(own, None, line)]).is_empty());
        assert_eq!(scan(&[(own + 1, None, line)]).len(), 1);
    }

    #[test]
    fn container_classification_follows_image_then_command_then_name() {
        // The image is the strongest claim about what runs in a container:
        // an `lmsysorg/sglang` image whose command string mentions vLLM (an
        // env var, a mounted path) is SGLang, not vLLM.
        let class = classify_container(
            &["app".to_string()],
            "lmsysorg/sglang:latest",
            "python3 -m sglang.launch_server --load-prefix /vllm-cache",
        )
        .expect("classified");
        assert!(matches!(class.engine_type, EngineType::Sglang));
        assert!(class.strong_signal);

        // Without image evidence, vLLM still wins a mixed command.
        let class = classify_container(&[], "", "vllm serve --env SGLANG_MODE=1").expect("vllm");
        assert!(matches!(class.engine_type, EngineType::Vllm));

        // A launch form with no command string at all (`sleep infinity`) is
        // only a name — not a strong signal; `docker top` decides.
        let named = classify_container(&["sglang-lane".to_string()], "", "sleep infinity")
            .expect("name still classifies");
        assert!(matches!(named.engine_type, EngineType::Sglang));
        assert!(!named.strong_signal);

        assert!(classify_container(&["sidecar".to_string()], "", "nginx").is_none());
    }

    /// Without image evidence, an SGLang launch command wins: a vLLM-ish
    /// container name or a model path that merely contains "vllm" does not
    /// turn it into vLLM — which would make a weak vLLM candidate dropped by
    /// `docker top`, or a strong one polled on the wrong engine's routes.
    #[test]
    fn an_sglang_launch_command_beats_a_vllm_name_or_path() {
        let sglang = Some(ContainerClass {
            engine_type: EngineType::Sglang,
            strong_signal: true,
        });
        assert_eq!(
            classify_container(
                &["qwen-vllm-compat".to_string()],
                "my/inference",
                "python3 -m sglang.launch_server --port 30000",
            ),
            sglang
        );
        assert_eq!(
            classify_container(
                &[],
                "my/inference",
                "python3 -m sglang.launch_server --model-path /models/x-vllm-awq",
            ),
            sglang
        );
        // And the reverse: a vLLM launch with an SGLang path stays vLLM.
        assert_eq!(
            classify_container(&[], "", "vllm serve /models/sglang-distill"),
            Some(ContainerClass {
                engine_type: EngineType::Vllm,
                strong_signal: true,
            })
        );
    }

    #[test]
    fn a_renamed_sglang_child_is_not_mistaken_for_the_server() {
        // `setproctitle` children name themselves `sglang::scheduler` and
        // `sglang::detokenizer`; their argv proves no server and carries no
        // `--port`. Only the launching process may set the endpoint.
        let sglang = Some(EngineType::Sglang);
        assert_eq!(
            engine_of_process(&argv("python3 -m sglang.launch_server --port 30001")),
            sglang
        );
        assert_eq!(
            engine_of_process(&argv("/usr/local/bin/sglang serve Qwen/Qwen2.5-0.5B")),
            sglang
        );
        assert_eq!(engine_of_process(&argv("sglang::scheduler")), None);
        assert_eq!(engine_of_process(&argv("sglang::detokenizer")), None);
        // The same for vLLM children, and a model path containing the word
        // must not match (single-argument precision).
        assert_eq!(
            engine_of_process(&argv("vllm serve google/gemma-3-4b --port 8001")),
            Some(EngineType::Vllm)
        );
        assert_eq!(engine_of_process(&argv("tail -f /var/log/vllm.log")), None);
        // One argument holding the string whole: per-argument precision
        // means a path containing the word is not the binary being run.
        let whole_arg = ["python3", "serve", "/models/my vllm model"].map(std::ffi::OsString::from);
        assert_eq!(engine_of_process(&whole_arg), None);
    }

    /// A process is at most one engine. An SGLang server with a vLLM path
    /// among its arguments used to match both scans and become two
    /// candidates on its port — and the vLLM one polled SGLang's `/health`,
    /// a one-token generation, every second.
    #[test]
    fn a_process_is_detected_as_one_engine_only() {
        let detected = scan(&[
            (
                10,
                None,
                "python3 -m sglang.launch_server --download-dir /data/vllm --port 30000",
            ),
            (20, None, "vllm serve /models/sglang-distill --port 8001"),
        ]);
        let found: Vec<_> = detected
            .iter()
            .map(|d| (d.engine_type.clone(), d.endpoint.as_str(), d.pids.clone()))
            .collect();
        assert_eq!(
            found,
            vec![
                (EngineType::Sglang, "http://localhost:30000", vec![10]),
                (EngineType::Vllm, "http://localhost:8001", vec![20]),
            ]
        );
    }

    /// `--host` without `--port` still serves on the engine's own default
    /// port: SGLang's 30000, never vLLM's 8000.
    #[test]
    fn a_host_without_a_port_keeps_the_engines_default_port() {
        let endpoints: Vec<_> = scan(&[
            (1, None, "python3 -m sglang.launch_server --host 0.0.0.0"),
            (2, None, "vllm serve Qwen/Qwen3-8B --host 0.0.0.0"),
        ])
        .into_iter()
        .map(|d| d.endpoint)
        .collect();
        assert_eq!(
            endpoints,
            vec!["http://localhost:30000", "http://localhost:8000"]
        );
    }

    /// Several processes of one server on one endpoint (workers forked with
    /// the launch argv) are one engine, holding every PID.
    #[test]
    fn processes_on_one_endpoint_are_one_engine() {
        let detected = scan(&[
            (1, None, "vllm serve m --port 8000"),
            (2, None, "vllm serve m --port 8000"),
            (3, None, "vllm serve m --port 8001"),
        ]);
        assert_eq!(detected.len(), 2);
        assert_eq!(detected[0].pids, vec![1, 2]);
        assert_eq!(detected[1].pids, vec![3]);
    }

    #[test]
    fn a_sglang_server_process_is_recognized_in_its_launch_forms() {
        assert!(runs_engine(
            "python3 -m sglang.launch_server --model-path meta-llama/Llama-3.1-8B --port 30001",
            &EngineType::Sglang
        ));
        assert!(runs_engine(
            "sglang serve --model Qwen/Qwen2.5-3B-Instruct",
            &EngineType::Sglang
        ));
        assert!(runs_engine(
            "/usr/local/bin/sglang serve --model-path=google/gemma-3-4b",
            &EngineType::Sglang
        ));
        assert!(runs_engine(
            "python -m sglang.srt.server --host 127.0.0.1 --port 30000",
            &EngineType::Sglang
        ));
    }

    #[test]
    fn a_process_that_merely_mentions_sglang_is_not_a_server() {
        assert!(!runs_engine(
            "nginx: master process /usr/sbin/nginx",
            &EngineType::Sglang
        ));
        assert!(!runs_engine(
            "tail -f /var/log/sglang.log",
            &EngineType::Sglang
        ));
        assert!(!runs_engine(
            "/bin/sh -c echo starting sglang-proxy",
            &EngineType::Sglang
        ));
        assert!(!runs_engine("sleep infinity", &EngineType::Sglang));
    }

    /// A container's command is read with its engine's own model flags:
    /// `--model-path` for SGLang, `--model` or `serve <id>` for vLLM.
    #[test]
    fn a_container_command_is_read_with_its_engines_model_flags() {
        let cmd = "python3 -m sglang.launch_server --model-path Qwen/Qwen3-8B --port 30000";
        assert_eq!(
            parse_model_for(&EngineType::Sglang, cmd).as_deref(),
            Some("Qwen/Qwen3-8B")
        );
        assert_eq!(
            parse_model_for(&EngineType::Vllm, "vllm serve Qwen/Qwen3-8B").as_deref(),
            Some("Qwen/Qwen3-8B")
        );
    }

    /// A model's source is what the launch loaded, never the name it serves
    /// it under: SGLang's `--served-model-name` alone names none, and
    /// llama.cpp's alias does not hide its `-hf` repo or its `-m` path.
    #[test]
    fn the_model_source_is_what_the_launch_loaded_not_what_it_serves() {
        let repo = |engine: EngineType, cmd: &str| parse_source_for(&engine, cmd);
        assert_eq!(
            repo(
                EngineType::Vllm,
                "vllm serve Qwen/Qwen3-8B --served-model-name team/alias"
            )
            .as_deref(),
            Some("Qwen/Qwen3-8B")
        );
        assert_eq!(
            repo(
                EngineType::Sglang,
                "sglang serve --served-model-name team/alias --model-path meta-llama/Llama-3.1-8B"
            )
            .as_deref(),
            Some("meta-llama/Llama-3.1-8B")
        );
        assert_eq!(
            repo(
                EngineType::Sglang,
                "sglang serve --served-model-name team/alias"
            ),
            None
        );
        assert_eq!(
            repo(EngineType::Sglang, "sglang serve Qwen/Qwen3-8B").as_deref(),
            Some("Qwen/Qwen3-8B")
        );

        let alias = "llama-server -hf org/repo:Q4_K_M -a alias";
        assert_eq!(
            parse_model_for(&EngineType::LlamaCpp, alias).as_deref(),
            Some("alias")
        );
        assert_eq!(
            repo(EngineType::LlamaCpp, alias).as_deref(),
            Some("org/repo:Q4_K_M")
        );
        assert_eq!(
            repo(EngineType::LlamaCpp, "llama-server -m /models/q.gguf -a q").as_deref(),
            Some("/models/q.gguf")
        );
        assert_eq!(
            repo(EngineType::LlamaCpp, "llama-server -dr ai/qwen3"),
            None,
            "Docker Hub's, not Hugging Face's"
        );
        assert_eq!(repo(EngineType::Ollama, "ollama serve"), None);
    }

    #[test]
    fn sglang_model_parses_its_flags_with_the_right_precedence() {
        // --model-path is the HF id enrichment can resolve, so it wins over
        // the alias flag and over the serve-name flag.
        assert_eq!(
            parse_sglang_model_from_command_str(
                "sglang serve --model-path meta-llama/Llama-3.1-8B --served-model-name llama8b --port 30000",
            )
            .as_deref(),
            Some("meta-llama/Llama-3.1-8B"),
        );
        assert_eq!(
            parse_sglang_model_from_command_str(
                "python -m sglang.launch_server --model=Qwen/Qwen2.5-3B-Instruct"
            )
            .as_deref(),
            Some("Qwen/Qwen2.5-3B-Instruct"),
        );
        // Only an alias present: still better than nothing.
        assert_eq!(
            parse_sglang_model_from_command_str("sglang serve --served-model-name my-model")
                .as_deref(),
            Some("my-model"),
        );
        // `sglang serve <model>` — positional, no flag at all.
        assert_eq!(
            parse_sglang_model_from_command_str(
                "sglang serve Qwen/Qwen2.5-0.5B-Instruct --port 30000",
            )
            .as_deref(),
            Some("Qwen/Qwen2.5-0.5B-Instruct"),
        );
        assert_eq!(parse_sglang_model_from_command_str("sleep infinity"), None);
    }

    /// A host-networked vLLM container, `vllm serve ... --host 127.0.0.1
    /// --port 8000`, as it runs on the Spark. The host scan reads its
    /// endpoint off the command line, `127.0.0.1:8000`, and the Docker scan
    /// says `localhost:8000`: one server under two names, which made two
    /// engines once the host scan could read command lines. The container's
    /// processes are its engine's whatever endpoint the host scan read: one
    /// engine, the container's, carrying the PID for GPU association and
    /// the model the host scan read where the container's command showed
    /// none.
    #[test]
    fn a_containers_processes_are_its_engine_whatever_endpoint_the_host_read() {
        let mut candidates = scan(&[(
            500,
            None,
            "vllm serve Qwen/Qwen3-8B --host 127.0.0.1 --port 8000",
        )]);
        assert_eq!(candidates[0].endpoint, "http://127.0.0.1:8000");
        let container = DetectedEngine {
            container_id: Some("c0ffee".into()),
            ..candidate(
                "http://localhost:8000",
                DeploymentMode::Docker,
                &[480, 500, 501],
            )
        };
        merge_docker_candidates(&mut candidates, vec![container]);

        assert_eq!(candidates.len(), 1, "one engine");
        let engine = &candidates[0];
        assert_eq!(engine.endpoint, "http://localhost:8000");
        assert_eq!(engine.deployment_mode, DeploymentMode::Docker);
        assert_eq!(engine.container_id.as_deref(), Some("c0ffee"));
        assert!(engine.pids.contains(&500), "{:?}", engine.pids);
        assert_eq!(engine.served_model.as_deref(), Some("Qwen/Qwen3-8B"));
    }

    /// The container says what engine its processes are, as the Docker scan
    /// always has: one the host scan took for another engine type is no
    /// native engine either, and lends the container no model.
    #[test]
    fn a_containers_process_is_no_native_engine_of_any_type() {
        let mut candidates = scan(&[(
            500,
            None,
            "python3 -m sglang.launch_server --model-path m --port 30000",
        )]);
        merge_docker_candidates(
            &mut candidates,
            vec![candidate(
                "http://localhost:8000",
                DeploymentMode::Docker,
                &[480, 500],
            )],
        );
        assert_eq!(candidates.len(), 1);
        assert_eq!(candidates[0].engine_type, EngineType::Vllm);
        assert_eq!(candidates[0].deployment_mode, DeploymentMode::Docker);
        assert_eq!(candidates[0].served_model, None);
    }

    /// Only a container's own processes leave the host scan. A native server
    /// stays native beside a container, and keeps its processes where the
    /// host scan put a container's on its endpoint too: `vllm serve --port
    /// 8000` natively, and a bridge container's `vllm serve --port 8000`
    /// published on 8001 (`-p 8001:8000`), which the host scan reads as
    /// port 8000.
    #[test]
    fn a_process_in_no_container_stays_native() {
        let mut candidates = scan(&[
            (100, None, "vllm serve m --port 8000"),
            (401, None, "vllm serve m --port 8000"),
        ]);
        assert_eq!(candidates.len(), 1, "one endpoint to the host scan");
        merge_docker_candidates(
            &mut candidates,
            vec![candidate(
                "http://localhost:8001",
                DeploymentMode::Docker,
                &[400, 401],
            )],
        );
        let found: Vec<_> = candidates
            .iter()
            .map(|c| {
                (
                    c.endpoint.as_str(),
                    c.deployment_mode.clone(),
                    c.pids.clone(),
                )
            })
            .collect();
        assert_eq!(
            found,
            vec![
                ("http://localhost:8000", DeploymentMode::Native, vec![100]),
                (
                    "http://localhost:8001",
                    DeploymentMode::Docker,
                    vec![400, 401]
                ),
            ]
        );
    }

    /// A container whose processes could not be listed (`docker top`
    /// failed) has no PIDs to claim a host-scan candidate by. An equal
    /// endpoint still makes the two one engine, the container's.
    #[test]
    fn a_container_whose_processes_are_unknown_merges_by_endpoint() {
        let mut candidates = scan(&[(500, None, "vllm serve m --port 8000")]);
        let container = DetectedEngine {
            container_id: Some("c0ffee".into()),
            ..candidate("http://localhost:8000", DeploymentMode::Docker, &[])
        };
        merge_docker_candidates(&mut candidates, vec![container]);

        assert_eq!(candidates.len(), 1);
        assert_eq!(candidates[0].deployment_mode, DeploymentMode::Docker);
        assert_eq!(candidates[0].container_id.as_deref(), Some("c0ffee"));
        assert_eq!(candidates[0].pids, vec![500]);
    }

    #[test]
    fn docker_merge_unions_pids_and_upgrades_mode() {
        let mut candidates = vec![candidate(
            "http://localhost:8000",
            DeploymentMode::Native,
            &[100, 101],
        )];
        let docker = vec![candidate(
            "http://localhost:8000",
            DeploymentMode::Docker,
            &[101, 102],
        )];
        merge_docker_candidates(&mut candidates, docker);

        assert_eq!(candidates.len(), 1);
        assert_eq!(candidates[0].deployment_mode, DeploymentMode::Docker);
        assert_eq!(candidates[0].pids, vec![100, 101, 102]);
        assert_eq!(candidates[0].server_pids, vec![100, 101, 102]);
    }

    #[test]
    fn docker_merge_keeps_distinct_endpoints_separate() {
        let mut candidates = vec![candidate(
            "http://localhost:8000",
            DeploymentMode::Native,
            &[100],
        )];
        let docker = vec![candidate(
            "http://localhost:8001",
            DeploymentMode::Docker,
            &[200],
        )];
        merge_docker_candidates(&mut candidates, docker);

        assert_eq!(candidates.len(), 2);
        assert_eq!(candidates[0].pids, vec![100]);
        assert_eq!(candidates[1].pids, vec![200]);
    }

    // -----------------------------------------------------------------------
    // Ollama
    // -----------------------------------------------------------------------

    /// The runner child of Ollama 0.19.0 on the Spark, verbatim from the
    /// live capture, and v0.40.5's `llama-server` child as its source builds
    /// the command line.
    const OLLAMA_RUNNER: &str = "/usr/local/bin/ollama runner --model /usr/share/ollama/.ollama/models/blobs/sha256-2af3b81862c6be03c769683af18efdadb2c33f60ff32ab6f83e42c043d6c7816 --port 45983";
    const LLAMA_SERVER: &str = "/usr/lib/ollama/llama-server --model /root/.ollama/models/blobs/sha256-2af3b81862c6be03c769683af18efdadb2c33f60ff32ab6f83e42c043d6c7816 --port 41234 --host 127.0.0.1 --no-webui --offline -c 4096";

    fn ollama_candidate(endpoint: &str, mode: DeploymentMode, pids: &[u32]) -> DetectedEngine {
        DetectedEngine {
            engine_type: EngineType::Ollama,
            ..candidate(endpoint, mode, pids)
        }
    }

    /// A `/proc/<pid>/cmdline` fixture as sysinfo reads it: one argument per
    /// NUL-terminated piece.
    fn cmdline(bytes: &[u8]) -> Vec<OsString> {
        bytes
            .strip_suffix(b"\0")
            .unwrap_or(bytes)
            .split(|&b| b == 0)
            .map(|arg| OsString::from(String::from_utf8_lossy(arg).into_owned()))
            .collect()
    }

    /// `ollama serve` by every path it is launched from: systemd's
    /// `/usr/local/bin/ollama`, the image's `/bin/ollama`, through `PATH`,
    /// Homebrew's, and Windows' `ollama.exe`.
    #[test]
    fn ollama_serve_is_recognized_in_its_launch_forms() {
        for line in [
            "/usr/local/bin/ollama serve",
            "/bin/ollama serve",
            "ollama serve",
            "/opt/homebrew/bin/ollama serve",
            "C:\\Ollama\\ollama.exe serve",
        ] {
            assert_eq!(
                engine_of_process(&argv(line)),
                Some(EngineType::Ollama),
                "{line}"
            );
            assert!(runs_engine(line, &EngineType::Ollama), "{line}");
        }
    }

    /// Only the server is: not Ollama's clients, not its per-model runners
    /// (`ollama runner` up to v0.19, `llama-server` from v0.35 — `serve` is a
    /// substring of it), not a program that is merely named like it. (A
    /// `llama-server` is llama.cpp's, which is why Ollama's own are kept out
    /// by their ancestry.)
    #[test]
    fn nothing_else_named_ollama_or_serve_is_the_server() {
        for line in [
            OLLAMA_RUNNER,
            LLAMA_SERVER,
            "ollama run tinyllama",
            "ollama run serve",
            "ollama ps",
            "ollama",
            "/usr/local/bin/ollama-serve",
            "my-ollama serve",
            "llama-server serve",
            "sh -c ollama serve",
            "tail -f /var/log/ollama serve",
        ] {
            assert_ne!(
                engine_of_process(&argv(line)),
                Some(EngineType::Ollama),
                "{line}"
            );
            assert!(!runs_engine(line, &EngineType::Ollama), "{line}");
        }
        assert_eq!(
            engine_of_process(&cmdline(include_bytes!(
                "fixtures/ollama_proc_runner.cmdline"
            ))),
            None
        );
    }

    /// A native server is probed where its `OLLAMA_HOST` says it listens, and
    /// on Ollama's default when the variable is unset or the environment
    /// cannot be read (Ollama runs as `ollama`, the dashboard does not).
    #[test]
    fn a_native_ollama_is_probed_where_its_ollama_host_says() {
        let endpoint = |env: EnvRead| {
            let env = std::sync::Mutex::new(Some(env));
            let detected = scan_with(
                &[(100, Some(1), "/usr/local/bin/ollama serve")],
                |pid, name| {
                    assert_eq!((pid, name), (100, "OLLAMA_HOST"));
                    env.lock().unwrap().take().expect("read once")
                },
            );
            assert_eq!(detected.len(), 1);
            assert_eq!(detected[0].engine_type, EngineType::Ollama);
            assert_eq!(detected[0].deployment_mode, DeploymentMode::Native);
            assert_eq!(detected[0].served_model, None);
            detected[0].endpoint.clone()
        };
        assert_eq!(endpoint(Ok(None)), "http://127.0.0.1:11434");
        assert_eq!(
            endpoint(Err(std::io::ErrorKind::PermissionDenied.into())),
            "http://127.0.0.1:11434"
        );
        assert_eq!(
            endpoint(Ok(Some("0.0.0.0:8080".into()))),
            "http://127.0.0.1:8080"
        );
        assert_eq!(
            endpoint(Ok(Some("http://10.0.0.5".into()))),
            "http://10.0.0.5:80"
        );
        assert_eq!(endpoint(Ok(Some("[::]".into()))), "http://127.0.0.1:11434");
    }

    #[test]
    fn ollama_host_is_read_from_an_environment_listing() {
        let environ = b"HOME=/usr/share/ollama\0OLLAMA_HOSTNAME=x\0OLLAMA_HOST=0.0.0.0:11434\0PATH=/usr/bin\0";
        let entries = environ.split(|&b| b == 0);
        assert_eq!(
            env_var_in(entries, "OLLAMA_HOST").as_deref(),
            Some("0.0.0.0:11434")
        );
        // Docker's `Env`, as the image's Dockerfile sets it.
        let docker = [
            "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
            "NVIDIA_VISIBLE_DEVICES=all",
            "OLLAMA_HOST=0.0.0.0:11434",
        ];
        assert_eq!(
            env_var_in(docker.iter().map(|e| e.as_bytes()), "OLLAMA_HOST").as_deref(),
            Some("0.0.0.0:11434")
        );
        assert_eq!(
            env_var_in(b"OLLAMA_HOSTNAME=x\0".split(|&b| b == 0), "OLLAMA_HOST"),
            None
        );
    }

    /// One Ollama server is one engine, its runners inside it: a loaded
    /// model's runner neither becomes an engine nor gets its own endpoint,
    /// and its PID joins the server's — the GPU sees the runner, not the
    /// server. Before a load, after it and after the unload, the engine is
    /// the same `(type, endpoint)`; only its PIDs follow the runners.
    #[test]
    fn an_ollama_server_is_one_engine_with_its_runners_inside_it() {
        let serve = (100, Some(1), "/usr/local/bin/ollama serve");
        let identity = |d: &[DetectedEngine]| -> Vec<(EngineType, String, Vec<u32>)> {
            d.iter()
                .map(|d| (d.engine_type.clone(), d.endpoint.clone(), d.pids.clone()))
                .collect()
        };
        let engine = |pids: Vec<u32>| {
            vec![(
                EngineType::Ollama,
                "http://127.0.0.1:11434".to_string(),
                pids,
            )]
        };

        assert_eq!(identity(&scan(&[serve])), engine(vec![100]), "idle");
        assert_eq!(
            identity(&scan(&[
                serve,
                (101, Some(100), OLLAMA_RUNNER),
                (102, Some(100), LLAMA_SERVER),
                (103, Some(102), "/usr/lib/ollama/llama-server --worker"),
            ])),
            engine(vec![100, 101, 102, 103]),
            "two models loaded"
        );
        assert_eq!(identity(&scan(&[serve])), engine(vec![100]), "unloaded");
    }

    /// Whatever matcher claims a process, one that an Ollama server started
    /// is Ollama's and not an engine of its own: the `llama-server` child
    /// each GGUF model runs in from v0.35 (as its source builds the command
    /// line), which llama.cpp's engine type recognizes; 0.19.0's `ollama
    /// runner` child (verbatim from the Spark), which no type does; and
    /// anything further down. The same `llama-server` outside Ollama is an
    /// engine.
    #[test]
    fn a_process_ollama_started_is_never_an_engine_of_its_own() {
        let runner = cmdline(include_bytes!("fixtures/ollama_proc_runner.cmdline"));
        let detected = scan_argvs(
            &[
                (100, Some(1), argv("/usr/local/bin/ollama serve")),
                (101, Some(100), runner),
                (102, Some(100), argv(LLAMA_SERVER)),
                (
                    103,
                    Some(102),
                    argv("python3 -m sglang.launch_server --port 46000"),
                ),
                (104, Some(100), argv("vllm serve /models/x --port 45999")),
                (
                    200,
                    Some(1),
                    argv("/opt/llama.cpp/llama-server -m /models/x.gguf --port 8001"),
                ),
            ],
            unreadable,
        );
        let found: Vec<_> = detected
            .iter()
            .map(|d| (d.engine_type.clone(), d.endpoint.as_str(), d.pids.clone()))
            .collect();
        assert_eq!(
            found,
            vec![
                (
                    EngineType::Ollama,
                    "http://127.0.0.1:11434",
                    vec![100, 101, 102, 103, 104]
                ),
                (EngineType::LlamaCpp, "http://localhost:8001", vec![200]),
            ]
        );
    }

    /// Two servers bound to different addresses are two engines.
    #[test]
    fn ollama_servers_on_different_addresses_are_different_engines() {
        let detected = scan_with(
            &[
                (100, Some(1), "/usr/local/bin/ollama serve"),
                (200, Some(1), "/usr/local/bin/ollama serve"),
            ],
            |pid, _| Ok((pid == 200).then(|| "127.0.0.1:11500".to_string())),
        );
        let endpoints: Vec<_> = detected.iter().map(|d| d.endpoint.as_str()).collect();
        assert_eq!(
            endpoints,
            ["http://127.0.0.1:11434", "http://127.0.0.1:11500"]
        );
    }

    #[test]
    fn ollamas_image_is_recognized_from_any_registry_and_tag() {
        for image in [
            "ollama/ollama",
            "ollama/ollama:latest",
            "ollama/ollama:0.40.5",
            "ollama/ollama:rocm",
            "docker.io/ollama/ollama:0.19.0",
            "registry.local:5000/ollama/ollama@sha256:0123abcd",
            "registry.local:5000/ollama/ollama:0.40.5@sha256:0123abcd",
        ] {
            assert!(is_ollama_image(image), "{image}");
        }
        for image in [
            "ghcr.io/open-webui/open-webui:ollama",
            "ollama/ollama-webui",
            "myorg/ollama",
            "registry.local:5000/ollama",
            "vllm/vllm-openai:latest",
            "",
        ] {
            assert!(!is_ollama_image(image), "{image}");
        }
    }

    /// Image, then command, then name — as for the other engines. Ollama's
    /// image is enough; a private image running `ollama serve` is too; a
    /// container that is only named like Ollama must show the server in
    /// its process list.
    #[test]
    fn an_ollama_container_is_classified_by_image_command_then_name() {
        let ollama = |strong_signal| {
            Some(ContainerClass {
                engine_type: EngineType::Ollama,
                strong_signal,
            })
        };
        assert_eq!(
            classify_container(&[], "ollama/ollama:0.40.5", "/bin/ollama serve"),
            ollama(true)
        );
        // The image wins over a command that mentions another engine.
        assert_eq!(
            classify_container(&[], "docker.io/ollama/ollama", "/bin/ollama serve --vllm"),
            ollama(true)
        );
        assert_eq!(
            classify_container(&["llm".into()], "myorg/llm:1", "/usr/bin/ollama serve"),
            ollama(true)
        );
        assert_eq!(
            classify_container(&["/ollama".into()], "myorg/base", "sleep infinity"),
            ollama(false)
        );
        // Open WebUI is not an Ollama server, whatever its tag says.
        assert_eq!(
            classify_container(
                &["/open-webui".into()],
                "ghcr.io/open-webui/open-webui:ollama",
                "bash start.sh"
            ),
            None
        );
    }

    /// `docker top` rows lead with the PID; the command line after it is
    /// read like a host process's argv, so `ollama serve` is recognized in
    /// it and the runners are not.
    #[test]
    fn a_top_row_is_read_without_its_pid() {
        let row = to_row(&["4242", "/bin/ollama serve"]);
        assert_eq!(top_row_command(&row), "/bin/ollama serve");
        assert!(runs_engine(&top_row_command(&row), &EngineType::Ollama));
        let runner = to_row(&["4243", LLAMA_SERVER]);
        assert!(!runs_engine(&top_row_command(&runner), &EngineType::Ollama));
        assert_eq!(top_row_command(&to_row(&["PID"])), "");
    }

    fn published(container: u16, host: Option<u16>, host_ip: &str) -> PublishedPort<'_> {
        PublishedPort {
            container,
            host,
            host_ip: Some(host_ip),
            tcp: true,
        }
    }

    /// Where a container's Ollama answers from the host, for each way it can
    /// be run: published (`-p`), on the host network, or neither.
    #[test]
    fn an_ollama_container_is_probed_where_the_host_reaches_it() {
        let image = OllamaHost::from_env(Some("0.0.0.0:11434"));
        let resolve = |listen: &OllamaHost, mode: Option<&str>, ports: &[PublishedPort<'_>]| {
            let endpoints = ollama_container_endpoints(listen, mode, ports, &[]);
            assert!(endpoints.len() <= 1, "{endpoints:?}");
            endpoints.into_iter().next()
        };

        // `docker run -p 11434:11434 ollama/ollama` — Docker lists the
        // binding once per address family.
        let both = [
            published(11434, Some(11434), "0.0.0.0"),
            published(11434, Some(11434), "::"),
        ];
        assert_eq!(
            resolve(&image, Some("bridge"), &both).as_deref(),
            Some("http://127.0.0.1:11434")
        );
        // Published elsewhere, or on one address only.
        assert_eq!(
            resolve(
                &image,
                Some("default"),
                &[published(11434, Some(11500), "")]
            )
            .as_deref(),
            Some("http://127.0.0.1:11500")
        );
        assert_eq!(
            resolve(
                &image,
                Some("bridge"),
                &[published(11434, Some(11500), "192.168.1.5")]
            )
            .as_deref(),
            Some("http://192.168.1.5:11500")
        );
        assert_eq!(
            resolve(
                &image,
                Some("bridge"),
                &[published(11434, Some(11500), "127.0.0.1")]
            )
            .as_deref(),
            Some("http://127.0.0.1:11500")
        );
        // A UDP binding of the port, or an exposed port that is not
        // published, does not reach the server.
        let udp = PublishedPort {
            tcp: false,
            ..published(11434, Some(11434), "0.0.0.0")
        };
        assert_eq!(resolve(&image, Some("bridge"), &[udp]), None);
        assert_eq!(
            resolve(&image, Some("bridge"), &[published(11434, None, "")]),
            None
        );

        // The container's own OLLAMA_HOST moves the port that has to be
        // published: `-e OLLAMA_HOST=0.0.0.0:8080 -p 9000:8080`.
        let moved = OllamaHost::from_env(Some("0.0.0.0:8080"));
        assert_eq!(
            resolve(
                &moved,
                Some("bridge"),
                &[published(8080, Some(9000), "0.0.0.0")]
            )
            .as_deref(),
            Some("http://127.0.0.1:9000")
        );
        assert_eq!(
            resolve(
                &moved,
                Some("bridge"),
                &[published(11434, Some(11434), "0.0.0.0")]
            ),
            None
        );

        // `--network host` publishes nothing: the server is on the host's
        // interfaces, where its OLLAMA_HOST binds it — the image's, a
        // custom one, or none (a private image).
        assert_eq!(
            resolve(&image, Some("host"), &[]).as_deref(),
            Some("http://127.0.0.1:11434")
        );
        assert_eq!(
            resolve(
                &OllamaHost::from_env(Some("127.0.0.1:12000")),
                Some("host"),
                &[]
            )
            .as_deref(),
            Some("http://127.0.0.1:12000")
        );
        assert_eq!(
            resolve(&OllamaHost::from_env(None), Some("host"), &[]).as_deref(),
            Some("http://127.0.0.1:11434")
        );

        // On a bridge with nothing published it is unreachable from the
        // host; with the network unknown, or another container's, the
        // listening port is assumed and the probe decides.
        assert_eq!(resolve(&image, Some("bridge"), &[]), None);
        assert_eq!(resolve(&image, Some("my-network"), &[]), None);
        assert_eq!(
            resolve(&image, None, &[]).as_deref(),
            Some("http://127.0.0.1:11434")
        );
        assert_eq!(
            resolve(&image, Some("container:abc123"), &[]).as_deref(),
            Some("http://127.0.0.1:11434")
        );
    }

    /// On a bridge or other network with nothing published, a container's
    /// Ollama is probed on its addresses there: reachable from a
    /// host-networked dashboard, and never the localhost guess that would
    /// find a native Ollama instead. A published port, or the host network,
    /// still comes first.
    #[test]
    fn an_ollama_container_on_a_network_of_its_own_is_probed_on_its_address() {
        let image = OllamaHost::from_env(Some("0.0.0.0:11434"));
        let address = ["172.21.0.7"];
        assert_eq!(
            ollama_container_endpoints(&image, Some("bridge"), &[], &address),
            strings(&["http://172.21.0.7:11434"])
        );
        let moved = OllamaHost::from_env(Some("0.0.0.0:8080"));
        assert_eq!(
            ollama_container_endpoints(
                &moved,
                Some("bridge"),
                &[published(11434, Some(11434), "0.0.0.0")],
                &address
            ),
            strings(&["http://172.21.0.7:8080"])
        );
        assert_eq!(
            ollama_container_endpoints(
                &image,
                Some("ai_net"),
                &[],
                &container_addresses(vec![("zz", "172.30.0.2"), ("ai_net", "172.21.0.7")])
            ),
            strings(&["http://172.21.0.7:11434", "http://172.30.0.2:11434"])
        );
        assert_eq!(
            ollama_container_endpoints(
                &image,
                Some("bridge"),
                &[published(11434, Some(11500), "0.0.0.0")],
                &address
            ),
            strings(&["http://127.0.0.1:11500"])
        );
        assert_eq!(
            ollama_container_endpoints(&image, Some("host"), &[], &address),
            strings(&["http://127.0.0.1:11434"])
        );
        assert!(ollama_container_endpoints(&image, Some("bridge"), &[], &[]).is_empty());
        // Docker's `default` mode is the default bridge; `none` is no
        // network, and so no address.
        assert_eq!(
            ollama_container_endpoints(&image, Some("default"), &[], &address),
            strings(&["http://172.21.0.7:11434"])
        );
        assert!(ollama_container_endpoints(&image, Some("none"), &[], &[]).is_empty());
    }

    /// The host scan sees a containerized server too, and — unable to read a
    /// root process's environment — puts it on Ollama's default address.
    /// Published there, it is the same engine as the container's and the
    /// two merge. Published elsewhere, its processes are the container's:
    /// they leave a native engine on the default address (here a native
    /// Ollama's, whose runner they must not join), and a host-scan
    /// candidate made only of them is dropped.
    #[test]
    fn an_ollama_containers_processes_belong_to_its_container() {
        // `-p 11434:11434`: one engine, from the container.
        let mut candidates = vec![ollama_candidate(
            "http://127.0.0.1:11434",
            DeploymentMode::Native,
            &[300, 301],
        )];
        merge_docker_candidates(
            &mut candidates,
            vec![ollama_candidate(
                "http://127.0.0.1:11434",
                DeploymentMode::Docker,
                &[300, 301],
            )],
        );
        assert_eq!(candidates.len(), 1);
        assert_eq!(candidates[0].deployment_mode, DeploymentMode::Docker);
        assert_eq!(candidates[0].pids, vec![300, 301]);

        // A native Ollama on the default port, and a container published on
        // 11500 whose server the host scan also put on the default port.
        let mut candidates = vec![ollama_candidate(
            "http://127.0.0.1:11434",
            DeploymentMode::Native,
            &[100, 101, 300, 301],
        )];
        merge_docker_candidates(
            &mut candidates,
            vec![ollama_candidate(
                "http://127.0.0.1:11500",
                DeploymentMode::Docker,
                &[300, 301],
            )],
        );
        let found: Vec<_> = candidates
            .iter()
            .map(|c| {
                (
                    c.endpoint.as_str(),
                    c.deployment_mode.clone(),
                    c.pids.clone(),
                )
            })
            .collect();
        assert_eq!(
            found,
            vec![
                (
                    "http://127.0.0.1:11434",
                    DeploymentMode::Native,
                    vec![100, 101]
                ),
                (
                    "http://127.0.0.1:11500",
                    DeploymentMode::Docker,
                    vec![300, 301]
                ),
            ]
        );

        // The container alone: the host scan's guess has nothing left.
        let mut candidates = vec![ollama_candidate(
            "http://127.0.0.1:11434",
            DeploymentMode::Native,
            &[300, 301],
        )];
        merge_docker_candidates(
            &mut candidates,
            vec![ollama_candidate(
                "http://127.0.0.1:11500",
                DeploymentMode::Docker,
                &[300, 301],
            )],
        );
        assert_eq!(candidates.len(), 1);
        assert_eq!(candidates[0].endpoint, "http://127.0.0.1:11500");
    }

    // -----------------------------------------------------------------------
    // llama.cpp
    // -----------------------------------------------------------------------

    /// The models the capture served, by their absolute paths on the Spark.
    const M15: &str = "/home/niklas/llamacpp-capture/models/qwen2.5-1.5b-instruct-q4_k_m.gguf";
    const M05: &str = "/home/niklas/llamacpp-capture/models/qwen2.5-0.5b-instruct-q4_k_m.gguf";
    /// The same 0.5B model mounted into the captured containers.
    const IN_CONTAINER: &str = "/models/qwen2.5-0.5b-instruct-q4_k_m.gguf";

    /// Every `llama-server` command line the capture recorded, verbatim
    /// from `/proc/<pid>/cmdline` (llama.cpp v0.7.0, build b11669, on the
    /// Spark): natively, as a router and its child, and the containers' as
    /// the host sees them.
    const LLAMACPP_CMDLINES: [(&str, &[u8]); 13] = [
        (
            "m_port_metrics",
            include_bytes!("fixtures/llamacpp_proc_m_port_metrics.cmdline"),
        ),
        (
            "model_host_port",
            include_bytes!("fixtures/llamacpp_proc_model_host_port.cmdline"),
        ),
        (
            "api_key",
            include_bytes!("fixtures/llamacpp_proc_api_key.cmdline"),
        ),
        (
            "api_key_file",
            include_bytes!("fixtures/llamacpp_proc_api_key_file.cmdline"),
        ),
        (
            "hf_alias",
            include_bytes!("fixtures/llamacpp_proc_hf_alias.cmdline"),
        ),
        ("env", include_bytes!("fixtures/llamacpp_proc_env.cmdline")),
        (
            "spec_draft",
            include_bytes!("fixtures/llamacpp_proc_spec_draft.cmdline"),
        ),
        (
            "sleep_idle",
            include_bytes!("fixtures/llamacpp_proc_sleep_idle.cmdline"),
        ),
        (
            "router",
            include_bytes!("fixtures/llamacpp_proc_router.cmdline"),
        ),
        (
            "router_child",
            include_bytes!("fixtures/llamacpp_proc_router_child.cmdline"),
        ),
        (
            "docker_published",
            include_bytes!("fixtures/llamacpp_proc_docker_published.cmdline"),
        ),
        (
            "docker_host",
            include_bytes!("fixtures/llamacpp_proc_docker_host.cmdline"),
        ),
        (
            "docker_env",
            include_bytes!("fixtures/llamacpp_proc_docker_env.cmdline"),
        ),
    ];

    fn llamacpp_cmdline(name: &str) -> Vec<OsString> {
        let (_, bytes) = LLAMACPP_CMDLINES
            .iter()
            .find(|(fixture, _)| *fixture == name)
            .expect("a captured command line");
        cmdline(bytes)
    }

    /// An environment read from a `/proc/<pid>/environ` fixture.
    fn environ(bytes: &'static [u8]) -> impl Fn(u32, &str) -> EnvRead {
        move |_: u32, name: &str| Ok(env_var_in(bytes.split(|&b| b == 0), name))
    }

    /// Every endpoint a candidate is to be probed on, in order.
    fn endpoints_of(engine: &DetectedEngine) -> Vec<String> {
        std::iter::once(engine.endpoint.clone())
            .chain(engine.fallback_endpoints.iter().cloned())
            .collect()
    }

    fn strings(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| s.to_string()).collect()
    }

    /// llama-server by its binary, whichever path it was started from.
    #[test]
    fn every_captured_llama_server_is_llamacpp() {
        for (name, bytes) in LLAMACPP_CMDLINES {
            assert_eq!(
                engine_of_process(&cmdline(bytes)),
                Some(EngineType::LlamaCpp),
                "{name}"
            );
        }
        for line in [
            "llama-server -m /models/x.gguf",
            "/app/llama-server -m /models/x.gguf --metrics",
            "./llama-server --port 8000",
        ] {
            assert!(runs_engine(line, &EngineType::LlamaCpp), "{line}");
        }
    }

    /// Only the program counts. A process that names llama-server among its
    /// arguments serves nothing — and since a llama-server's descendants
    /// are its own, a tmux session named after it would otherwise hide the
    /// server started inside it.
    #[test]
    fn a_process_that_merely_mentions_llama_server_is_not_a_server() {
        for line in [
            "tail -f /var/log/llama-server.log",
            "journalctl -fu llama-server",
            "tmux new -s llama-server",
            "pgrep -f /opt/llama.cpp/llama-server",
            "/opt/llama-server.sh --port 8080",
            "/usr/local/bin/llama-server-proxy --port 8080",
            "my-llama-server --port 8080",
            "/app/model-runner",
        ] {
            assert_eq!(engine_of_process(&argv(line)), None, "{line}");
            assert!(!runs_engine(line, &EngineType::LlamaCpp), "{line}");
        }

        let detected = scan(&[
            (10, Some(1), "tmux new -s llama-server"),
            (11, Some(10), "-bash"),
            (
                12,
                Some(11),
                "/opt/llama.cpp/llama-server -m /models/x.gguf --port 18080",
            ),
        ]);
        assert_eq!(detected.len(), 1);
        assert_eq!(detected[0].endpoint, "http://localhost:18080");
        assert_eq!(detected[0].pids, vec![12]);
    }

    /// Each captured launch, as the native scan reads it: the endpoint from
    /// `--host`/`--port`, else its environment, else the default ports in
    /// the order a native server is tried on (9931 from v0.7.0, 8080
    /// before); and the model by the name llama-server serves it under.
    /// The containers' processes are read here as the host sees them — their
    /// environment is root's, unreadable — which the container's own
    /// engine then absorbs.
    #[test]
    fn each_captured_launch_is_probed_where_it_listens_and_named_by_what_it_serves() {
        let defaults = ["http://localhost:9931", "http://localhost:8080"];
        let env_launch = environ(include_bytes!("fixtures/llamacpp_proc_env.environ"));
        type Env = Box<dyn Fn(u32, &str) -> EnvRead>;
        let cases: Vec<(&str, Env, Vec<&str>, Option<&str>)> = vec![
            (
                "m_port_metrics",
                Box::new(unreadable),
                vec!["http://localhost:18080"],
                Some(M15),
            ),
            (
                "model_host_port",
                Box::new(unreadable),
                vec!["http://127.0.0.1:18081"],
                Some(M05),
            ),
            (
                "api_key",
                Box::new(unreadable),
                vec!["http://localhost:18082"],
                Some(M05),
            ),
            (
                "api_key_file",
                Box::new(unreadable),
                vec!["http://localhost:18083"],
                Some(M05),
            ),
            (
                "hf_alias",
                Box::new(unreadable),
                vec!["http://127.0.0.1:18084"],
                Some("qwen-small"),
            ),
            (
                "env",
                Box::new(env_launch),
                vec!["http://localhost:18085"],
                Some("env-alias"),
            ),
            ("env", Box::new(unreadable), defaults.to_vec(), None),
            (
                "spec_draft",
                Box::new(unreadable),
                vec!["http://localhost:18086"],
                Some(M15),
            ),
            (
                "sleep_idle",
                Box::new(unreadable),
                vec!["http://localhost:18089"],
                Some(M05),
            ),
            (
                "router",
                Box::new(unreadable),
                vec!["http://localhost:18088"],
                None,
            ),
            (
                "router_child",
                Box::new(unreadable),
                vec!["http://127.0.0.1:52649"],
                Some("qwen2.5-0.5b-instruct-q4_k_m"),
            ),
            (
                "docker_host",
                Box::new(unreadable),
                vec!["http://localhost:18091"],
                Some(IN_CONTAINER),
            ),
            (
                "docker_published",
                Box::new(unreadable),
                defaults.to_vec(),
                Some(IN_CONTAINER),
            ),
            ("docker_env", Box::new(unreadable), defaults.to_vec(), None),
        ];
        for (name, env, endpoints, model) in cases {
            let detected = scan_argvs(&[(42, Some(1), llamacpp_cmdline(name))], env);
            assert_eq!(detected.len(), 1, "{name}");
            let engine = &detected[0];
            assert_eq!(engine.engine_type, EngineType::LlamaCpp, "{name}");
            assert_eq!(engine.deployment_mode, DeploymentMode::Native, "{name}");
            assert_eq!(endpoints_of(engine), strings(&endpoints), "{name}");
            assert_eq!(engine.served_model.as_deref(), model, "{name}");
            assert_eq!(engine.pids, vec![42], "{name}");
        }
    }

    /// Each setting comes from its flag, else its `LLAMA_ARG_*` variable,
    /// else llama-server's default — as llama-server applies them: the
    /// environment first, the command line over it, a repeated flag's last
    /// value, `_` for `-` in a long flag.
    #[test]
    fn launch_settings_take_the_flag_then_the_environment_then_the_default() {
        let env = |vars: &'static [(&'static str, &'static str)]| {
            move |name: &str| {
                vars.iter()
                    .find(|(var, _)| *var == name)
                    .map(|(_, value)| value.to_string())
            }
        };
        let listen = |args: &[&str], vars: &'static [(&'static str, &'static str)]| {
            let launch = llamacpp_launch(args, env(vars));
            launch.listen(llamacpp::NATIVE_DEFAULT_PORTS).map(|listen| {
                let (endpoint, fallbacks) = listen.endpoints();
                std::iter::once(endpoint)
                    .chain(fallbacks)
                    .collect::<Vec<_>>()
            })
        };
        let one = |endpoint: &str| Some(vec![endpoint.to_string()]);

        assert_eq!(
            listen(&["llama-server"], &[("LLAMA_ARG_PORT", "18085")]),
            one("http://localhost:18085")
        );
        assert_eq!(
            listen(
                &["llama-server", "--port", "18091"],
                &[("LLAMA_ARG_PORT", "8080"), ("LLAMA_ARG_HOST", "0.0.0.0")]
            ),
            one("http://localhost:18091")
        );
        assert_eq!(
            listen(
                &["llama-server", "--host", "127.0.0.1"],
                &[("LLAMA_ARG_HOST", "0.0.0.0"), ("LLAMA_ARG_PORT", "18092")]
            ),
            one("http://127.0.0.1:18092")
        );
        assert_eq!(
            listen(&["llama-server", "--port=18093", "--host=10.0.0.5"], &[]),
            one("http://10.0.0.5:18093")
        );
        assert_eq!(
            listen(&["llama-server", "--port", "18080", "--port", "18081"], &[]),
            one("http://localhost:18081")
        );
        assert_eq!(
            listen(
                &["llama-server", "--host", "0.0.0.0", "--port", "8081"],
                &[]
            ),
            one("http://localhost:8081")
        );
        // An empty variable or a port that is not one says nothing.
        assert_eq!(
            listen(&["llama-server"], &[("LLAMA_ARG_PORT", "")]),
            Some(strings(&["http://localhost:9931", "http://localhost:8080"]))
        );
        assert_eq!(
            listen(&["llama-server", "--port", "auto"], &[]),
            Some(strings(&["http://localhost:9931", "http://localhost:8080"]))
        );
        assert_eq!(
            llamacpp_launch(&["llama-server", "--hf_repo", "ggml-org/x-GGUF"], |_| None)
                .served_model()
                .as_deref(),
            Some("ggml-org/x-GGUF")
        );
    }

    /// The model hint is what `/models` would call the model: the alias
    /// that sorts first (llama-server keeps its aliases in a sorted set),
    /// else the Hugging Face repository, else the Docker one, else the
    /// model path — each setting from its flag, else its variable.
    #[test]
    fn the_served_model_is_the_name_llama_server_serves_it_under() {
        let model = |args: &[&str], vars: &[(&str, &str)]| {
            llamacpp_launch(args, |name| {
                vars.iter()
                    .find(|(var, _)| *var == name)
                    .map(|(_, value)| value.to_string())
            })
            .served_model()
        };
        let named = |name: &str| Some(name.to_string());

        assert_eq!(
            model(&["llama-server", "-a", "qwen-tiny,qwen-small"], &[]),
            named("qwen-small")
        );
        assert_eq!(
            model(&["llama-server", "--alias", " , x "], &[]),
            named("x")
        );
        assert_eq!(
            model(
                &["llama-server", "-m", "/m.gguf", "-hf", "org/repo:Q4_K_M"],
                &[]
            ),
            named("org/repo:Q4_K_M")
        );
        assert_eq!(
            model(&["llama-server", "-m", "/m.gguf", "-dr", "gemma3"], &[]),
            named("gemma3")
        );
        assert_eq!(
            model(&["llama-server", "-dr", "gemma3", "-hfr", "org/repo"], &[]),
            named("org/repo")
        );
        assert_eq!(
            model(
                &["llama-server", "-m", "/m.gguf"],
                &[("LLAMA_ARG_ALIAS", "env-alias")]
            ),
            named("env-alias")
        );
        assert_eq!(
            model(
                &["llama-server", "-hf", "org/repo"],
                &[("LLAMA_ARG_MODEL", "/m.gguf")]
            ),
            named("org/repo")
        );
        assert_eq!(
            model(&["llama-server"], &[("LLAMA_ARG_HF_REPO", "org/repo")]),
            named("org/repo")
        );
        // A draft model is not the model; a router serves none of its own.
        assert_eq!(model(&["llama-server", "-md", "/draft.gguf"], &[]), None);
        assert_eq!(
            model(&["llama-server", "--models-dir", "/models"], &[]),
            None
        );
    }

    /// A llama-server bound only to a Unix socket — docker-model-runner's
    /// child, `--host <path>.sock` — has no TCP endpoint, nor has one on
    /// `--port 0`; neither is a candidate. Of several addresses, the first
    /// TCP one is probed.
    #[test]
    fn a_llama_server_without_a_tcp_port_it_names_is_no_endpoint() {
        let model_runner_child = "/app/llama-server -ngl 999 --metrics --model /models/x.gguf --host /var/run/docker-model-runner/inference-llama.cpp-0.sock --ctx-size 4096";
        assert!(scan(&[
            (300, Some(1), "/app/model-runner"),
            (301, Some(300), model_runner_child),
        ])
        .is_empty());
        assert!(
            scan_with(&[(1, None, "/app/llama-server -m /m.gguf")], |_, name| {
                Ok((name == "LLAMA_ARG_HOST").then(|| "/tmp/llama.sock".to_string()))
            })
            .is_empty()
        );
        assert!(scan(&[(1, None, "llama-server -m /m.gguf --port 0")]).is_empty());

        let endpoint = |line: &str| {
            scan(&[(1, None, line)])
                .first()
                .map(|engine| engine.endpoint.clone())
        };
        assert_eq!(
            endpoint("llama-server --host /tmp/a.sock,127.0.0.1 --port 8081").as_deref(),
            Some("http://127.0.0.1:8081")
        );
        assert_eq!(
            endpoint("llama-server --host ::1 --port 8081").as_deref(),
            Some("http://[::1]:8081")
        );
        assert_eq!(
            endpoint("llama-server --host :: --port 8081").as_deref(),
            Some("http://localhost:8081")
        );
    }

    /// A router (started with no model) is an engine; the child it spawns
    /// per model — an ordinary-looking `llama-server --port <random>`
    /// carrying `LLAMA_SERVER_ROUTER_PORT` — is not one of its own. The
    /// children's PIDs are the router's, so the GPU they run on is its.
    #[test]
    fn a_routers_children_are_never_engines_of_their_own() {
        let child_env = include_bytes!("fixtures/llamacpp_proc_router_child.environ");
        let detected = scan_argvs(
            &[
                (300, Some(1), llamacpp_cmdline("router")),
                (301, Some(300), llamacpp_cmdline("router_child")),
                (
                    302,
                    Some(300),
                    argv("/opt/llama-server --host 127.0.0.1 --port 41234 --alias other --model /m2.gguf"),
                ),
            ],
            |pid, name| match pid {
                301 => environ(child_env)(pid, name),
                _ => unreadable(pid, name),
            },
        );
        assert_eq!(detected.len(), 1);
        assert_eq!(detected[0].engine_type, EngineType::LlamaCpp);
        assert_eq!(
            endpoints_of(&detected[0]),
            strings(&["http://localhost:18088"])
        );
        assert_eq!(detected[0].served_model, None);
        assert_eq!(detected[0].pids, vec![300, 301, 302]);
        assert_eq!(detected[0].server_pids, vec![300]);

        // A bare router names nothing at all — the binary, no argument — so
        // it is probed on the default ports, children and all.
        let bare = llamacpp_cmdline("env")[0].to_string_lossy().into_owned();
        let detected = scan(&[
            (400, Some(1), bare.as_str()),
            (
                401,
                Some(400),
                "/opt/llama-server --host 127.0.0.1 --port 50000 --model /m.gguf",
            ),
        ]);
        assert_eq!(detected.len(), 1);
        assert_eq!(
            endpoints_of(&detected[0]),
            strings(&["http://localhost:9931", "http://localhost:8080"])
        );
        assert_eq!(detected[0].pids, vec![400, 401]);
    }

    /// Image, then command, then name, as for the other engines: a
    /// repository named after llama.cpp (any spelling) or a command that
    /// runs llama-server is enough; a name must be confirmed by the
    /// container's processes. Ollama — "llama" is in its name, llama.cpp in
    /// its runners — and docker-model-runner, which serves its bundled
    /// llama-server on a Unix socket, are not llama.cpp containers.
    #[test]
    fn a_llamacpp_container_is_classified_by_image_command_then_name() {
        let llamacpp = |strong_signal| {
            Some(ContainerClass {
                engine_type: EngineType::LlamaCpp,
                strong_signal,
            })
        };
        assert_eq!(
            classify_container(
                &["/llamacpp-cap-pub".into()],
                "ghcr.io/ggml-org/llama.cpp:server-cuda13-b11669",
                "/app/llama-server -m /models/x.gguf --metrics"
            ),
            llamacpp(true)
        );
        for image in [
            "ghcr.io/ggml-org/llama.cpp:full",
            "local/llama-cpp:cuda",
            "myorg/llamacpp-server:1",
            "registry.local:5000/ggml/llama.cpp@sha256:0123abcd",
        ] {
            assert_eq!(
                classify_container(&[], image, "/app/tools.sh --server"),
                llamacpp(true),
                "{image}"
            );
        }
        assert_eq!(
            classify_container(
                &[],
                "myorg/inference:1",
                "/usr/local/bin/llama-server --port 9000"
            ),
            llamacpp(true)
        );
        for name in [
            "/llama-server",
            "/llamacpp-qwen",
            "/my-llama.cpp",
            "/Llama-CPP-box",
        ] {
            assert_eq!(
                classify_container(&[name.to_string()], "myorg/base", "sleep infinity"),
                llamacpp(false),
                "{name}"
            );
        }
        // A weak match is confirmed by the processes `docker top` lists.
        let server = to_row(&["4242", "/app/llama-server -m /models/x.gguf"]);
        assert!(runs_engine(
            &top_row_command(&server),
            &EngineType::LlamaCpp
        ));
        let idle = to_row(&["4243", "sleep infinity"]);
        assert!(!runs_engine(&top_row_command(&idle), &EngineType::LlamaCpp));

        let ollama = |strong_signal| {
            Some(ContainerClass {
                engine_type: EngineType::Ollama,
                strong_signal,
            })
        };
        assert_eq!(
            classify_container(
                &["/ollama".into()],
                "ollama/ollama:0.40.5",
                "/bin/ollama serve"
            ),
            ollama(true)
        );
        assert_eq!(
            classify_container(&["/ollama".into()], "myorg/base", "sleep infinity"),
            ollama(false)
        );
        assert_eq!(
            classify_container(
                &["/docker-model-runner".into()],
                "docker/model-runner:latest-cuda",
                "/app/model-runner"
            ),
            None
        );
        // A tag is not the repository.
        assert_eq!(
            classify_container(&["/web".into()], "myorg/inference:llamacpp", "nginx"),
            None
        );
    }

    /// What `docker inspect` says of a captured container: its command
    /// (entrypoint and arguments, joined as the container list shows it),
    /// its environment (the image's merged with the run's), its network
    /// mode and its published TCP ports.
    struct Inspected {
        command: String,
        env: Vec<String>,
        network_mode: Option<String>,
        published: Vec<(u16, u16, String)>,
    }

    fn inspected(json: &str) -> Inspected {
        let v: serde_json::Value = serde_json::from_str(json).expect("inspect JSON");
        let words = |value: &serde_json::Value| -> Vec<String> {
            value
                .as_array()
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|item| item.as_str().map(String::from))
                        .collect()
                })
                .unwrap_or_default()
        };
        let config = &v["Config"];
        let command = [words(&config["Entrypoint"]), words(&config["Cmd"])]
            .concat()
            .join(" ");
        let mut published = Vec::new();
        for (port, bindings) in v["NetworkSettings"]["Ports"]
            .as_object()
            .into_iter()
            .flatten()
        {
            let Some(container) = port
                .strip_suffix("/tcp")
                .and_then(|p| p.parse::<u16>().ok())
            else {
                continue;
            };
            for binding in bindings.as_array().into_iter().flatten() {
                let host = binding["HostPort"]
                    .as_str()
                    .and_then(|p| p.parse::<u16>().ok());
                let ip = binding["HostIp"].as_str().unwrap_or_default().to_string();
                published.extend(host.map(|host| (container, host, ip)));
            }
        }
        Inspected {
            command,
            env: words(&config["Env"]),
            network_mode: v["HostConfig"]["NetworkMode"].as_str().map(String::from),
            published,
        }
    }

    /// Where a container's llama-server is probed from the host and what its
    /// model is called, from its command, environment, network and ports —
    /// `None` when it listens on no TCP port.
    fn container_engine(container: &Inspected) -> Option<(Vec<String>, Option<String>)> {
        let args: Vec<&str> = container.command.split_whitespace().collect();
        let launch = llamacpp_launch(&args, |name| {
            env_var_in(container.env.iter().map(|e| e.as_bytes()), name)
        });
        let listen = launch.listen(llamacpp::default_ports(&DeploymentMode::Docker))?;
        let published: Vec<PublishedPort<'_>> = container
            .published
            .iter()
            .map(|(port, host, ip)| PublishedPort {
                container: *port,
                host: Some(*host),
                host_ip: Some(ip.as_str()),
                tcp: true,
            })
            .collect();
        let endpoints = llamacpp_container_endpoints(
            &listen,
            container.network_mode.as_deref(),
            &published,
            &[],
        );
        Some((endpoints, launch.served_model()))
    }

    /// The three captured containers: published on a bridge (`-p
    /// 18090:8080`, the image's `LLAMA_ARG_PORT=8080`), on the host network
    /// with `--port 18091` over the image's 8080, and on the host network
    /// configured by environment alone.
    #[test]
    fn a_captured_llamacpp_container_is_read_from_its_command_and_environment() {
        let model = Some(IN_CONTAINER.to_string());
        assert_eq!(
            container_engine(&inspected(include_str!(
                "fixtures/llamacpp_docker_published.json"
            ))),
            Some((strings(&["http://localhost:18090"]), model.clone()))
        );
        assert_eq!(
            container_engine(&inspected(include_str!(
                "fixtures/llamacpp_docker_host.json"
            ))),
            Some((strings(&["http://localhost:18091"]), model))
        );
        assert_eq!(
            container_engine(&inspected(include_str!(
                "fixtures/llamacpp_docker_env.json"
            ))),
            Some((
                strings(&["http://localhost:18092"]),
                Some("docker-env".to_string())
            ))
        );
    }

    /// Every other way a llama.cpp container can be run. No readable port
    /// means llama.cpp's own defaults for a container — 8080, which the
    /// official images set, then 9931 — never vLLM's 8000. A bridge
    /// container publishing nothing is unreachable from the host: probing
    /// its port there would reach whatever else is on it.
    #[test]
    fn a_llamacpp_container_is_probed_where_the_host_reaches_it() {
        let custom =
            |command: &str, env: &[&str], mode: Option<&str>, published: &[(u16, u16, &str)]| {
                container_engine(&Inspected {
                    command: command.to_string(),
                    env: strings(env),
                    network_mode: mode.map(String::from),
                    published: published
                        .iter()
                        .map(|&(port, host, ip)| (port, host, ip.to_string()))
                        .collect(),
                })
                .map(|(endpoints, _)| endpoints)
            };
        let official = ["LLAMA_ARG_HOST=0.0.0.0", "LLAMA_ARG_PORT=8080"];

        let defaults = custom("/usr/bin/llama-server -m /m.gguf", &[], Some("host"), &[]);
        assert_eq!(
            defaults,
            Some(strings(&["http://localhost:8080", "http://localhost:9931"]))
        );
        assert!(!defaults.unwrap().iter().any(|e| e.ends_with(":8000")));

        assert_eq!(
            custom(
                "/app/llama-server -m /m.gguf",
                &official,
                Some("bridge"),
                &[]
            ),
            Some(vec![])
        );
        assert_eq!(
            custom(
                "/app/llama-server -m /m.gguf",
                &official,
                Some("my-network"),
                &[]
            ),
            Some(vec![])
        );
        // With the network unknown, or another container's, the listening
        // port is assumed reachable and the probe decides.
        for mode in [None, Some("container:abc123")] {
            assert_eq!(
                custom("/app/llama-server -m /m.gguf", &official, mode, &[]),
                Some(strings(&["http://localhost:8080"])),
                "{mode:?}"
            );
        }
        // The binding of the port it listens on comes first; any other
        // published port after it, for a port set where neither the command
        // nor the environment shows it.
        assert_eq!(
            custom(
                "/app/llama-server -m /m.gguf",
                &official,
                Some("bridge"),
                &[
                    (9100, 9100, "0.0.0.0"),
                    (8080, 9000, "0.0.0.0"),
                    (8080, 9000, "::")
                ]
            ),
            Some(strings(&["http://localhost:9000", "http://localhost:9100"]))
        );
        assert_eq!(
            custom(
                "/app/llama-server -m /m.gguf --port 9001",
                &official,
                Some("bridge"),
                &[(9001, 19001, "127.0.0.1")]
            ),
            Some(strings(&["http://127.0.0.1:19001"]))
        );
        // A Unix socket only: no TCP endpoint at all.
        assert_eq!(
            custom(
                "/app/llama-server -m /m.gguf --host /sockets/llama.sock",
                &official,
                Some("host"),
                &[]
            ),
            None
        );
    }

    /// On a bridge or other network with nothing published, a container's
    /// llama-server is probed on its addresses there, on each port it may
    /// listen on in order; published ports and the host network still come
    /// first.
    #[test]
    fn a_llamacpp_container_on_a_network_of_its_own_is_probed_on_its_address() {
        let named = LlamaCppListen {
            host: Some("0.0.0.0"),
            port: 8080,
            fallback_ports: Vec::new(),
        };
        let defaults = LlamaCppListen {
            host: None,
            port: 8080,
            fallback_ports: vec![9931],
        };
        let address = ["172.21.0.6"];
        assert_eq!(
            llamacpp_container_endpoints(&named, Some("bridge"), &[], &address),
            strings(&["http://172.21.0.6:8080"])
        );
        assert_eq!(
            llamacpp_container_endpoints(&defaults, Some("my-network"), &[], &address),
            strings(&["http://172.21.0.6:8080", "http://172.21.0.6:9931"])
        );
        assert_eq!(
            llamacpp_container_endpoints(
                &named,
                Some("bridge"),
                &[published(8080, Some(18090), "0.0.0.0")],
                &address
            ),
            strings(&["http://localhost:18090"])
        );
        assert_eq!(
            llamacpp_container_endpoints(&named, Some("host"), &[], &address),
            strings(&["http://localhost:8080"])
        );
        assert!(llamacpp_container_endpoints(&named, Some("bridge"), &[], &[]).is_empty());
        assert_eq!(
            llamacpp_container_endpoints(&named, Some("default"), &[], &address),
            strings(&["http://172.21.0.6:8080"])
        );
        assert!(llamacpp_container_endpoints(&named, Some("none"), &[], &[]).is_empty());
    }

    /// A llama.cpp container's launch is its server's: the container's own
    /// command when that runs llama-server, else the first llama-server
    /// among its processes (a wrapper entrypoint's child). A router's
    /// children come after it, with the random ports it gave them.
    #[test]
    fn a_llamacpp_containers_launch_is_its_servers() {
        let router = "/app/llama-server --models-dir /models";
        let processes = strings(&[
            router,
            "/app/llama-server --host 127.0.0.1 --port 41234 --alias x --model /models/x.gguf",
        ]);
        assert_eq!(llamacpp_container_command(router, &processes), router);

        let wrapped = strings(&["./llama-server -m /models/x.gguf --port 8000"]);
        assert_eq!(
            llamacpp_container_command(
                "/app/tools.sh --server -m /models/x.gguf --port 8000",
                &wrapped
            ),
            wrapped[0]
        );
        assert_eq!(
            llamacpp_container_command("sleep infinity", &strings(&["sleep infinity"])),
            "sleep infinity"
        );
    }

    /// The host scan sees a container's server too — its environment
    /// unreadable, so on the default ports — and the container's engine
    /// absorbs it, as for every engine type.
    #[test]
    fn a_llamacpp_containers_server_is_its_engine_not_a_native_one() {
        let mut candidates = scan_argvs(
            &[(700, Some(690), llamacpp_cmdline("docker_env"))],
            unreadable,
        );
        assert_eq!(candidates[0].endpoint, "http://localhost:9931");
        let container = DetectedEngine {
            engine_type: EngineType::LlamaCpp,
            served_model: Some("docker-env".into()),
            model_source: None,
            container_id: Some("c0ffee".into()),
            ..candidate("http://localhost:18092", DeploymentMode::Docker, &[700])
        };
        merge_docker_candidates(&mut candidates, vec![container]);
        assert_eq!(candidates.len(), 1);
        assert_eq!(candidates[0].endpoint, "http://localhost:18092");
        assert_eq!(candidates[0].deployment_mode, DeploymentMode::Docker);
        assert_eq!(candidates[0].served_model.as_deref(), Some("docker-env"));
        assert_eq!(candidates[0].pids, vec![700]);
    }

    /// A llama-server's answer to `/health`, header and all.
    async fn llamacpp_server() -> super::super::test_server::TestServer {
        super::super::test_server::TestServer::start_with_headers(|_| {
            (
                200,
                r#"{"status":"ok"}"#.to_string(),
                vec![("Server", "llama.cpp".to_string())],
            )
        })
        .await
    }

    /// Nothing listens on port 1 of the loopback: a refused connection.
    const NOTHING_THERE: &str = "http://127.0.0.1:1";

    fn no_keys() -> ApiKeyResolver {
        ApiKeyResolver::from_pairs(&[], &[], None)
    }

    /// A candidate with more than one endpoint is kept on the first that
    /// answers as its engine type — a refused port, or another engine's
    /// server, does not — and the endpoints after that one are not asked.
    /// One that answers nowhere is dropped.
    #[tokio::test]
    async fn a_candidate_is_kept_on_the_first_of_its_endpoints_that_identifies() {
        use super::super::test_server::TestServer;
        let vllm = TestServer::start(|_| (200, String::new())).await;
        let llama = llamacpp_server().await;
        let unasked = llamacpp_server().await;
        let native = DetectedEngine {
            engine_type: EngineType::LlamaCpp,
            fallback_endpoints: vec![vllm.url.clone(), llama.url.clone(), unasked.url.clone()],
            ..candidate(NOTHING_THERE, DeploymentMode::Native, &[10])
        };
        let verified = verify_candidates(vec![native], &reqwest::Client::new(), &no_keys()).await;
        assert_eq!(verified.len(), 1);
        assert_eq!(verified[0].endpoint, llama.url);
        assert_eq!(
            verified[0].fallback_endpoints,
            vec![
                NOTHING_THERE.to_string(),
                vllm.url.clone(),
                unasked.url.clone()
            ],
            "the others it was probed on stay with it, for the engine map"
        );
        assert_eq!(vllm.requests().len(), 1, "the vLLM server was asked once");
        assert!(unasked.requests().is_empty());

        let nowhere = DetectedEngine {
            engine_type: EngineType::LlamaCpp,
            fallback_endpoints: vec![vllm.url.clone()],
            ..candidate(NOTHING_THERE, DeploymentMode::Native, &[10])
        };
        assert!(
            verify_candidates(vec![nowhere], &reqwest::Client::new(), &no_keys())
                .await
                .is_empty()
        );
    }

    /// Two candidates verified on one endpoint are one server, one engine —
    /// the host scan's guess at a default port and a container whose
    /// processes could not be listed, say — and the container's view of it
    /// wins, whichever came first: its model too, which the host scan read
    /// off the command line alone.
    #[tokio::test]
    async fn candidates_verified_on_one_endpoint_are_one_engine() {
        let llama = llamacpp_server().await;
        let host_view = DetectedEngine {
            engine_type: EngineType::LlamaCpp,
            served_model: Some("/models/qwen.gguf".into()),
            model_source: None,
            fallback_endpoints: vec![llama.url.clone()],
            ..candidate(NOTHING_THERE, DeploymentMode::Native, &[500])
        };
        let container = DetectedEngine {
            engine_type: EngineType::LlamaCpp,
            served_model: Some("docker-env".into()),
            model_source: None,
            container_id: Some("c0ffee".into()),
            ..candidate(&llama.url, DeploymentMode::Docker, &[])
        };
        for candidates in [
            vec![host_view.clone(), container.clone()],
            vec![container.clone(), host_view.clone()],
        ] {
            let verified = verify_candidates(candidates, &reqwest::Client::new(), &no_keys()).await;
            assert_eq!(verified.len(), 1);
            let engine = &verified[0];
            assert_eq!(engine.endpoint, llama.url);
            assert_eq!(engine.deployment_mode, DeploymentMode::Docker);
            assert_eq!(engine.container_id.as_deref(), Some("c0ffee"));
            assert_eq!(engine.served_model.as_deref(), Some("docker-env"));
            assert_eq!(engine.pids, vec![500]);
        }
    }

    /// Candidates are probed side by side, and one that hangs on every
    /// endpoint is cut off at CANDIDATE_PROBE_BUDGET: two hung candidates
    /// (2 s each) and one with three hung endpoints (6 s) took 10 s one
    /// after another, past the detection budget, so a healthy engine beside
    /// them was never found. Side by side, the round costs the 4 s cap.
    #[tokio::test]
    async fn hung_candidates_do_not_starve_a_healthy_ones_detection() {
        use super::super::test_server::TestServer;
        let hung = || {
            TestServer::start_delayed(|_| (200, String::new(), std::time::Duration::from_secs(60)))
        };
        let (a, b, c, d, e) = (
            hung().await,
            hung().await,
            hung().await,
            hung().await,
            hung().await,
        );
        let healthy = TestServer::start(|_| (200, String::new())).await;
        let vllm = |url: &str| candidate(url, DeploymentMode::Native, &[]);
        let candidates = vec![
            vllm(&a.url),
            DetectedEngine {
                fallback_endpoints: vec![b.url.clone(), c.url.clone()],
                ..vllm(&d.url)
            },
            vllm(&e.url),
            vllm(&healthy.url),
        ];

        let started = std::time::Instant::now();
        let verified = verify_candidates(candidates, &reqwest::Client::new(), &no_keys()).await;
        let took = started.elapsed();

        assert_eq!(verified.len(), 1);
        assert_eq!(verified[0].endpoint, healthy.url);
        assert!(
            took < CANDIDATE_PROBE_BUDGET + std::time::Duration::from_millis(500),
            "the slowest candidate's cap, not the sum: {took:?}"
        );
    }

    /// A container address nothing answers at — another Docker network,
    /// seen from a bridge-networked dashboard — costs the probe its short
    /// connect timeout, not the 2 s request timeout, before the next
    /// endpoint is tried. 192.0.2.1 (TEST-NET-1) is never routed: the
    /// connection hangs, or fails at once where there is no route at all.
    #[tokio::test]
    async fn an_address_nothing_answers_at_costs_the_connect_timeout() {
        use super::super::test_server::TestServer;
        let vllm = TestServer::start(|_| (200, String::new())).await;
        let unreachable = DetectedEngine {
            fallback_endpoints: vec![vllm.url.clone()],
            ..candidate("http://192.0.2.1:8000", DeploymentMode::Docker, &[])
        };
        let started = std::time::Instant::now();
        let verified = verify_candidates(vec![unreachable], &probe_client(), &no_keys()).await;
        let took = started.elapsed();
        assert_eq!(verified.len(), 1);
        assert_eq!(verified[0].endpoint, vllm.url);
        assert!(
            took < PROBE_CONNECT_TIMEOUT + std::time::Duration::from_millis(600),
            "the connect timeout, not the request timeout: {took:?}"
        );
    }

    /// The host scan cannot read a root container's environment, so where a
    /// llama.cpp container names its model by `LLAMA_ARG_ALIAS` the host
    /// scan has only the `-m` path, which `/models` does not report. Where
    /// the two join, the container's served model wins when it names one,
    /// whichever came first; the host scan's fills in when it names none.
    #[test]
    fn a_containers_served_model_wins_where_candidates_join() {
        let joined = |order: [&DetectedEngine; 2]| {
            let mut candidates = Vec::new();
            for candidate in order {
                join_on_endpoint(&mut candidates, candidate.clone());
            }
            assert_eq!(candidates.len(), 1);
            candidates.remove(0).served_model
        };
        let host_view = DetectedEngine {
            engine_type: EngineType::LlamaCpp,
            served_model: Some("/models/qwen2.5-1.5b-instruct-q4_k_m.gguf".into()),
            model_source: None,
            ..candidate("http://localhost:8080", DeploymentMode::Native, &[500])
        };
        let container = DetectedEngine {
            engine_type: EngineType::LlamaCpp,
            served_model: Some("qwen-small".into()),
            model_source: None,
            container_id: Some("c0ffee".into()),
            ..candidate("http://localhost:8080", DeploymentMode::Docker, &[])
        };
        let alias = Some("qwen-small".to_string());
        assert_eq!(joined([&host_view, &container]), alias);
        assert_eq!(joined([&container, &host_view]), alias);

        let unnamed = DetectedEngine {
            served_model: None,
            model_source: None,
            ..container
        };
        assert_eq!(joined([&host_view, &unnamed]), host_view.served_model);
        assert_eq!(joined([&unnamed, &host_view]), host_view.served_model);
    }

    /// A container probed first where nothing answers is verified on the
    /// fallback that does — its address on its network — and keeps what the
    /// Docker scan saw of it; one that answers nowhere is dropped.
    #[tokio::test]
    async fn a_container_is_verified_on_the_address_that_answers() {
        use super::super::test_server::TestServer;
        let vllm = TestServer::start(|request| {
            let status = if request.path == "/health" { 200 } else { 404 };
            (status, String::new())
        })
        .await;
        let info = ContainerInfo {
            name: "reda-vllm-1".into(),
            image: "eugr/spark-vllm".into(),
            network_mode: Some("reda_default".into()),
        };
        let container = DetectedEngine {
            container_id: Some("c0ffee".into()),
            container: Some(info.clone()),
            fallback_endpoints: vec![vllm.url.clone()],
            ..candidate(NOTHING_THERE, DeploymentMode::Docker, &[42])
        };
        let verified =
            verify_candidates(vec![container.clone()], &reqwest::Client::new(), &no_keys()).await;
        assert_eq!(verified.len(), 1);
        assert_eq!(verified[0].endpoint, vllm.url);
        assert_eq!(verified[0].container.as_ref(), Some(&info));
        assert_eq!(verified[0].container_id.as_deref(), Some("c0ffee"));

        let nowhere = DetectedEngine {
            fallback_endpoints: Vec::new(),
            ..container
        };
        assert!(
            verify_candidates(vec![nowhere], &reqwest::Client::new(), &no_keys())
                .await
                .is_empty()
        );
    }

    /// A dropped container is noted once per container and endpoints, not
    /// every detection tick, and again when either changes, or once it has
    /// been verified in between; past its memory the notes start over
    /// rather than grow without bound.
    #[test]
    fn a_dropped_container_is_noted_once_per_container_and_endpoints() {
        let seen = std::sync::Mutex::new(std::collections::BTreeMap::new());
        let note = |container: &str, endpoints: &str| {
            first_notice(&seen, container.into(), endpoints.into())
        };
        assert!(note("c0ffee", "http://172.21.0.5:8000"));
        assert!(!note("c0ffee", "http://172.21.0.5:8000"));
        assert!(note("c0ffee", "http://172.21.0.9:8000"));
        assert!(note("beef", "http://172.21.0.5:8000"));
        assert!(!note("beef", "http://172.21.0.5:8000"));
        forget_notice(&seen, "beef");
        assert!(
            note("beef", "http://172.21.0.5:8000"),
            "verified in between"
        );
        assert!(
            !note("c0ffee", "http://172.21.0.9:8000"),
            "only beef was forgotten"
        );
        for n in 0..NOTICE_MEMORY {
            note(&format!("filler-{n}"), "");
        }
        assert!(seen.lock().unwrap().len() <= NOTICE_MEMORY);
        assert!(note("c0ffee", "http://172.21.0.9:8000"));
    }

    /// A note is remembered by the container's id, else — the Docker API
    /// listing none — its name, and by its endpoints whatever their order.
    #[test]
    fn a_notes_key_is_its_container_and_its_sorted_endpoints() {
        let info = ContainerInfo {
            name: "reda-vllm-1".into(),
            image: "vllm/vllm-openai".into(),
            network_mode: Some("reda_default".into()),
        };
        let with_id = DetectedEngine {
            container_id: Some("c0ffee".into()),
            container: Some(info.clone()),
            ..candidate("http://172.21.0.5:8000", DeploymentMode::Docker, &[])
        };
        let endpoints = strings(&["http://172.30.0.2:8000", "http://172.21.0.5:8000"]);
        let key = notice_key(&with_id, &info, &endpoints);
        assert_eq!(
            key,
            (
                "c0ffee".to_string(),
                "http://172.21.0.5:8000,http://172.30.0.2:8000".to_string()
            )
        );
        let reversed: Vec<String> = endpoints.iter().rev().cloned().collect();
        assert_eq!(notice_key(&with_id, &info, &reversed), key);
        let without_id = DetectedEngine {
            container_id: None,
            ..with_id
        };
        assert_eq!(notice_key(&without_id, &info, &endpoints).0, "reda-vllm-1");
    }

    /// The host scan's candidate and the container's, joined on one
    /// endpoint, keep what the Docker scan saw of the container, whichever
    /// came first.
    #[test]
    fn a_joined_candidate_keeps_its_container() {
        let info = ContainerInfo {
            name: "vllm".into(),
            image: "vllm/vllm-openai".into(),
            network_mode: Some("host".into()),
        };
        let host_view = candidate("http://localhost:8000", DeploymentMode::Native, &[500]);
        let container = DetectedEngine {
            container_id: Some("c0ffee".into()),
            container: Some(info.clone()),
            ..candidate("http://localhost:8000", DeploymentMode::Docker, &[])
        };
        for order in [
            [host_view.clone(), container.clone()],
            [container.clone(), host_view.clone()],
        ] {
            let mut candidates = Vec::new();
            for candidate in order {
                join_on_endpoint(&mut candidates, candidate);
            }
            assert_eq!(candidates.len(), 1);
            assert_eq!(candidates[0].container.as_ref(), Some(&info));
            assert_eq!(candidates[0].container_id.as_deref(), Some("c0ffee"));
        }
    }

    // -----------------------------------------------------------------------
    // infernix
    // -----------------------------------------------------------------------

    /// The captured infernix-serve: the containerized server as the host's
    /// process table shows it, its API key redacted.
    const INFERNIX_PROC: &[u8] = include_bytes!("fixtures/infernix_proc.cmdline");

    /// infernix-serve by its program, whichever path it was started from.
    #[test]
    fn infernix_serve_is_recognized_by_its_program() {
        assert_eq!(
            engine_of_process(&cmdline(INFERNIX_PROC)),
            Some(EngineType::Infernix)
        );
        for line in [
            "/src/build-native/apps/infernix-serve /models/m.infernix",
            "./build/apps/infernix-serve models/m.ninfer --port 8081",
            "infernix-serve m.infernix",
            "C:\\infernix\\infernix-serve.exe m.infernix",
        ] {
            assert_eq!(
                engine_of_process(&argv(line)),
                Some(EngineType::Infernix),
                "{line}"
            );
            assert!(runs_engine(line, &EngineType::Infernix), "{line}");
        }
    }

    /// Only the program counts: a process that names infernix-serve among
    /// its arguments, or a program merely named like it, is not one.
    #[test]
    fn nothing_else_named_infernix_serve_is_the_server() {
        for line in [
            "journalctl -u infernix-serve",
            "tmux new -s infernix-serve",
            "tail -f /var/log/infernix-serve",
            "/usr/local/bin/infernix-serve-wrapper m.infernix",
            "infernix m.infernix",
            "/opt/nvidia/nvidia_entrypoint.sh /src/build-native/apps/infernix-serve m.infernix",
        ] {
            assert_eq!(engine_of_process(&argv(line)), None, "{line}");
        }
    }

    /// The captured launch: probed where `--host 0.0.0.0 --port 8000`
    /// listens, named by its `--model-id`, and with no provider — its
    /// artifact is a `.infernix` file, not a hub-cache repo.
    #[test]
    fn the_captured_infernix_serve_is_probed_where_it_listens() {
        let found = scan_argvs(&[(42, Some(1), cmdline(INFERNIX_PROC))], unreadable);
        assert_eq!(found.len(), 1);
        let engine = &found[0];
        assert_eq!(engine.engine_type, EngineType::Infernix);
        assert_eq!(engine.endpoint, "http://localhost:8000");
        assert!(engine.fallback_endpoints.is_empty());
        assert_eq!(engine.served_model.as_deref(), Some("qwen4-35b-a3b"));
        assert_eq!(
            engine.model_source.as_deref(),
            Some("/models/Qwen4-35B-A3B-NVFP4-FastQ-RHT16-Infernix.infernix")
        );
        assert_eq!(engine.pids, [42]);
        assert_eq!(engine.deployment_mode, DeploymentMode::Native);
    }

    /// Its launch forms: infernix's defaults (127.0.0.1:8080), an address
    /// to probe on, the last of a repeated flag, an IPv6 wildcard, and the
    /// artifact.
    #[test]
    fn an_infernix_launch_reads_like_infernix_serve_reads_it() {
        let read = |line: &str| {
            let launch = infernix_launch(&line.split(' ').collect::<Vec<_>>());
            (launch.endpoint(), launch.model_id.clone(), launch.artifact)
        };
        assert_eq!(
            read("infernix-serve m.infernix"),
            (
                Some("http://localhost:8080".into()),
                None,
                Some("m.infernix".into())
            )
        );
        assert_eq!(
            read("infernix-serve m.infernix --host 192.168.1.5 --port 9000 --model-id a"),
            (
                Some("http://192.168.1.5:9000".into()),
                Some("a".into()),
                Some("m.infernix".into())
            )
        );
        assert_eq!(
            read("infernix-serve m.infernix --port 9000 --port 9001 --model-id a --model-id b").0,
            Some("http://localhost:9001".into())
        );
        assert_eq!(
            read("infernix-serve m.infernix --host :: --port 9000").0,
            Some("http://localhost:9000".into())
        );
        assert_eq!(read("infernix-serve m.infernix --port 0").0, None);
        // A --config file can name the artifact instead; then there is none.
        assert_eq!(read("infernix-serve --config serve.json").2, None);
        // Another program's first argument is no artifact.
        assert_eq!(read("/opt/nvidia/nvidia_entrypoint.sh bash").2, None);
        // A server bound to port 0 is not a candidate.
        assert!(scan(&[(7, None, "infernix-serve m.infernix --port 0")]).is_empty());
    }

    /// The captured container: its command runs infernix-serve behind the
    /// CUDA images' entrypoint, which classifies it with no help from its
    /// local image; it is probed on the published port and named by its
    /// `--model-id`.
    #[test]
    fn the_captured_infernix_container_is_found_by_its_command() {
        let container = inspected(include_str!("fixtures/infernix_docker.json"));
        let class = classify_container(
            &strings(&["/infernix-qwen4"]),
            "infernix-deps:local",
            &container.command.to_lowercase(),
        );
        assert_eq!(
            class,
            Some(ContainerClass {
                engine_type: EngineType::Infernix,
                strong_signal: true,
            })
        );
        let port = listen_port(&EngineType::Infernix, &container.command, &[]);
        assert_eq!(port, Some(8000));
        let published: Vec<PublishedPort<'_>> = container
            .published
            .iter()
            .map(|(port, host, ip)| published(*port, Some(*host), ip))
            .collect();
        assert_eq!(
            vllm_container_endpoints(8000, container.network_mode.as_deref(), &published, &[]),
            strings(&["http://localhost:8000"])
        );
        assert_eq!(
            parse_model_for(&EngineType::Infernix, &container.command).as_deref(),
            Some("qwen4-35b-a3b")
        );
        assert_eq!(
            parse_source_for(&EngineType::Infernix, &container.command).as_deref(),
            Some("/models/Qwen4-35B-A3B-NVFP4-FastQ-RHT16-Infernix.infernix")
        );
    }

    /// A container named like infernix is only a candidate its processes
    /// must confirm. The first word naming a server decides: an argument
    /// naming another server does not make an infernix-serve command that
    /// server, and an argument naming infernix-serve — a served model name,
    /// a model path — does not make another server's launch infernix.
    #[test]
    fn infernix_containers_are_told_by_command_then_name() {
        let class = |names: &[&str], image: &str, command: &str| {
            classify_container(&strings(names), image, command)
        };
        assert_eq!(
            class(
                &["/infernix-qwen4"],
                "nvcr.io/nvidia/cuda:13.0",
                "sleep infinity"
            ),
            Some(ContainerClass {
                engine_type: EngineType::Infernix,
                strong_signal: false,
            })
        );
        assert!(runs_engine(
            "/src/build-native/apps/infernix-serve /models/m.infernix --port 8000",
            &EngineType::Infernix
        ));
        assert_eq!(
            class(
                &["/x"],
                "local:dev",
                "/entrypoint.sh /opt/infernix-serve /m.infernix --model-id vllm"
            )
            .map(|c| c.engine_type),
            Some(EngineType::Infernix)
        );
        assert_eq!(
            class(
                &["/x"],
                "local:dev",
                "llama-server --alias infernix-serve -m m.gguf"
            )
            .map(|c| c.engine_type),
            Some(EngineType::LlamaCpp)
        );
        assert_eq!(
            class(
                &["/x"],
                "vllm/vllm-openai:latest",
                "vllm serve Qwen/Qwen3-8B"
            )
            .map(|c| c.engine_type),
            Some(EngineType::Vllm)
        );
        for (command, engine_type) in [
            (
                "vllm serve Qwen/Qwen3-8B --served-model-name infernix-serve",
                EngineType::Vllm,
            ),
            (
                "python3 -m vllm.entrypoints.openai.api_server --model /data/infernix-serve",
                EngineType::Vllm,
            ),
            (
                "python3 -m sglang.launch_server --model-path /models/infernix-serve",
                EngineType::Sglang,
            ),
            (
                "/opt/nvidia/nvidia_entrypoint.sh /src/build-native/apps/infernix-serve \
                 /m.infernix --model-id vllm",
                EngineType::Infernix,
            ),
        ] {
            assert_eq!(
                class(&["/x"], "local:dev", command).map(|c| c.engine_type),
                Some(engine_type),
                "{command}"
            );
        }
    }

    /// infernix-serve is a single process: its descendants are not its to
    /// keep from the matchers, as vLLM's and SGLang's are not.
    #[test]
    fn infernix_serve_owns_no_descendants() {
        assert!(!owns_its_descendants(&EngineType::Infernix));
    }

    /// A keyed infernix-serve without the dashboard's key is not taken by
    /// the llama.cpp, SGLang or Ollama probe, and is by infernix's own. Its
    /// `/health` reads like llama-server's and it refuses `/props`, so
    /// llama.cpp's probe would have taken it — the refusal is infernix's,
    /// and it does not.
    ///
    /// vLLM's probe is not covered: it is `/health` answering 2xx and
    /// nothing else, which infernix's public `/health` passes. That is a
    /// known weakness of the vLLM probe, older than infernix: a candidate
    /// reaches it only when its command line, image or container name
    /// already says vLLM.
    #[tokio::test]
    async fn a_keyed_infernix_is_not_taken_by_the_llamacpp_sglang_or_ollama_probe() {
        use super::super::test_server::TestServer;
        const HEALTH: &str = include_str!("fixtures/infernix_health.json");
        const NO_KEY: &str = include_str!("fixtures/infernix_no_key_401.json");
        let server = TestServer::start(|r| match r.path.as_str() {
            "/health" => (200, HEALTH.to_string()),
            _ => (401, NO_KEY.to_string()),
        })
        .await;
        let http = EngineHttp::new(reqwest::Client::new(), server.url.clone(), None);
        for engine_type in [EngineType::LlamaCpp, EngineType::Sglang, EngineType::Ollama] {
            assert!(!probe_engine(&http, &engine_type).await, "{engine_type:?}");
        }
        assert!(probe_engine(&http, &EngineType::Infernix).await);
    }

    // -----------------------------------------------------------------------
    // Hibana
    // -----------------------------------------------------------------------

    /// A `hibana serve` as `/proc` holds it: the venv's console script run by
    /// its interpreter, behind no wrapper.
    const HIBANA_SERVE: &[u8] = include_bytes!("fixtures/hibana_proc_serve.cmdline");

    /// The live server's command line (Hibana v0.3.0), as `ps` showed it.
    const HIBANA_LIVE: &str = "/home/niklas/hibana-test/hibana/.venv/bin/python \
                               /home/niklas/hibana-test/hibana/.venv/bin/hibana serve inkling \
                               --exact --port 18100";

    /// `hibana serve` (or `sharar serve`, its former name) is the server on
    /// its own and behind what launches it on this host: the venv's
    /// interpreter, `python -m` and `uv run`, and any of those behind `sudo`
    /// and its options.
    #[test]
    fn hibana_serve_is_the_server_alone_and_behind_a_local_launcher() {
        assert_eq!(
            engine_of_process(&cmdline(HIBANA_SERVE)),
            Some(EngineType::Hibana)
        );
        for line in [
            HIBANA_LIVE,
            "hibana serve flashnext",
            "/opt/hibana/.venv/bin/hibana serve",
            "sharar serve 27b",
            "python3 -m hibana serve qwen4",
            "uv run --project /opt/hibana hibana serve",
            "sudo -u hibana /opt/hibana/.venv/bin/hibana serve",
            "sudo --user=hibana -E HIBANA_PORT=9000 hibana serve",
            "sudo -u hibana /opt/hibana/.venv/bin/python -m hibana serve",
        ] {
            assert_eq!(
                engine_of_process(&argv(line)),
                Some(EngineType::Hibana),
                "{line}"
            );
        }
    }

    /// What only names `hibana serve` runs no server here, behind `sudo` or
    /// not: `ssh` serves on another host, `docker exec` in a container the
    /// Docker scan reads, and a shell script starts the server as a process
    /// of its own. Nor is any other subcommand the server, or a flag between
    /// program and `serve`.
    #[test]
    fn nothing_else_that_names_hibana_serve_is_the_server() {
        for line in [
            "ssh spark hibana serve",
            "docker exec c hibana serve",
            "bash /serve.sh /opt/hibana/.venv/bin/hibana serve",
            "journalctl -u hibana serve",
            "sudo ssh spark hibana serve",
            "sudo docker exec c hibana serve",
            "sudo journalctl -u hibana serve",
            "sudo -u hibana bash /serve.sh hibana serve",
            "hibana --help",
            "hibana chat",
            "hibana status inkling",
            "hibana --port 8004 serve",
            "tail -f /var/log/hibana.log",
            "vllm serve /models/hibana",
        ] {
            assert_ne!(
                engine_of_process(&argv(line)),
                Some(EngineType::Hibana),
                "{line}"
            );
        }
    }

    /// `hibana serve --tp 2` runs one `hibana engine` per rank; tensor-parallel
    /// serving is out of scope, so a rank is no candidate.
    #[test]
    fn hibana_engine_ranks_of_tensor_parallel_serving_are_out_of_scope() {
        let rank = "/opt/hibana/.venv/bin/python /opt/hibana/.venv/bin/hibana engine \
                    --target qwen38 --host 127.0.0.1 --port 30001";
        assert_eq!(engine_of_process(&argv(rank)), None);
        assert!(scan(&[(5, None, rank)]).is_empty());
    }

    /// Where a native Hibana is probed: its `--port` (`--port N` or
    /// `--port=N`, the last counting), else `HIBANA_PORT`, else its target's
    /// own port — named on the command line or by `HIBANA_TARGET` — else the
    /// default target's; each setting by its former `SHARAR_` name too, and
    /// on its `--host`, else `HIBANA_HOST`. It names no model at launch.
    #[test]
    fn a_native_hibana_is_probed_on_its_flag_then_env_then_target_port() {
        let endpoint = |line: &str, vars: &[(&str, &str)]| {
            let vars: Vec<(String, String)> = vars
                .iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect();
            let detected = scan_with(&[(9, Some(1), line)], move |pid, name| {
                assert_eq!(pid, 9);
                Ok(vars.iter().find(|(k, _)| k == name).map(|(_, v)| v.clone()))
            });
            assert_eq!(detected.len(), 1, "{line}");
            assert_eq!(detected[0].engine_type, EngineType::Hibana);
            assert_eq!(detected[0].served_model, None);
            assert_eq!(detected[0].model_source, None);
            detected[0].endpoint.clone()
        };
        assert_eq!(endpoint(HIBANA_LIVE, &[]), "http://localhost:18100");
        assert_eq!(
            endpoint("hibana serve inkling", &[]),
            "http://localhost:30007"
        );
        assert_eq!(
            endpoint("hibana serve --fast Flash-Next", &[]),
            "http://localhost:30004"
        );
        assert_eq!(
            endpoint("hibana serve 27b --port=9000", &[]),
            "http://localhost:9000"
        );
        assert_eq!(
            endpoint("hibana serve 27b --port 1 --port 2", &[]),
            "http://localhost:2"
        );
        assert_eq!(
            endpoint("hibana serve inkling", &[("HIBANA_PORT", "31000")]),
            "http://localhost:31000"
        );
        assert_eq!(
            endpoint(
                "hibana serve inkling --port 8004",
                &[("HIBANA_PORT", "31000")]
            ),
            "http://localhost:8004"
        );
        assert_eq!(
            endpoint("hibana serve", &[("HIBANA_TARGET", "nemotron")]),
            "http://localhost:30005"
        );
        // The former SHARAR_ names, when the HIBANA_ one is not set.
        assert_eq!(
            endpoint("hibana serve inkling", &[("SHARAR_PORT", "31001")]),
            "http://localhost:31001"
        );
        assert_eq!(
            endpoint(
                "hibana serve inkling",
                &[("SHARAR_PORT", "31001"), ("HIBANA_PORT", "31000")]
            ),
            "http://localhost:31000"
        );
        assert_eq!(
            endpoint("hibana serve", &[("SHARAR_TARGET", "bolt")]),
            "http://localhost:30006"
        );
        assert_eq!(
            endpoint(
                "hibana serve",
                &[("SHARAR_TARGET", "bolt"), ("HIBANA_TARGET", "qwen4")]
            ),
            "http://localhost:30008"
        );
        // A value-taking option's value is no target, even one spelled so.
        assert_eq!(
            endpoint("hibana serve --draft bolt inkling", &[]),
            "http://localhost:30007"
        );
        assert_eq!(
            endpoint("hibana serve --draft=bolt inkling", &[]),
            "http://localhost:30007"
        );
        assert_eq!(
            endpoint("hibana serve --draft bolt", &[]),
            "http://localhost:30001"
        );
        assert_eq!(
            endpoint("hibana serve --tp 1 --detach --fast qwen4", &[]),
            "http://localhost:30008"
        );
        // HIBANA_HOST binds it like --host, which wins over it.
        assert_eq!(
            endpoint("hibana serve inkling", &[("HIBANA_HOST", "192.168.1.5")]),
            "http://192.168.1.5:30007"
        );
        assert_eq!(
            endpoint("hibana serve inkling", &[("HIBANA_HOST", "0.0.0.0")]),
            "http://localhost:30007"
        );
        assert_eq!(
            endpoint(
                "hibana serve inkling --host 10.0.0.2",
                &[("HIBANA_HOST", "192.168.1.5")]
            ),
            "http://10.0.0.2:30007"
        );
        assert_eq!(
            endpoint("hibana serve bolt", &[("HIBANA_TARGET", "nemotron")]),
            "http://localhost:30006"
        );
        assert_eq!(endpoint("hibana serve", &[]), "http://localhost:30001");
        assert_eq!(
            endpoint("hibana serve qwen4 --host 192.168.1.5", &[]),
            "http://192.168.1.5:30008"
        );
        // An environment that cannot be read leaves the target's port.
        let detected = scan(&[(9, None, "hibana serve inkling")]);
        assert_eq!(detected[0].endpoint, "http://localhost:30007");
        // The captured launch binds every interface on its --port.
        let detected = scan_argvs(&[(9, None, cmdline(HIBANA_SERVE))], unreadable);
        assert_eq!(detected[0].endpoint, "http://localhost:8004");
    }

    /// A launcher and the server it starts are one engine on one endpoint.
    #[test]
    fn a_launcher_and_its_hibana_server_are_one_engine() {
        let detected = scan(&[
            (
                10,
                Some(1),
                "sudo -u hibana /opt/hibana/.venv/bin/hibana serve inkling",
            ),
            (
                11,
                Some(10),
                "/opt/hibana/.venv/bin/python /opt/hibana/.venv/bin/hibana serve inkling",
            ),
        ]);
        assert_eq!(detected.len(), 1);
        assert_eq!(detected[0].endpoint, "http://localhost:30007");
        assert_eq!(detected[0].pids, [10, 11]);
    }

    /// A container runs Hibana when its command does, behind an entrypoint
    /// wrapper too; a container only named like Hibana is a candidate its
    /// processes must confirm. Its image says nothing: Hibana publishes none.
    #[test]
    fn hibana_containers_are_told_by_command_then_name() {
        let class = |names: &[&str], image: &str, command: &str| {
            classify_container(&strings(names), image, command)
        };
        let strong = Some(ContainerClass {
            engine_type: EngineType::Hibana,
            strong_signal: true,
        });
        assert_eq!(
            class(
                &["/x"],
                "local:dev",
                "/opt/hibana/.venv/bin/hibana serve flashnext"
            ),
            strong
        );
        assert_eq!(
            class(
                &["/x"],
                "local:dev",
                "bash /entrypoint.sh /opt/hibana/.venv/bin/hibana serve inkling"
            ),
            strong
        );
        assert_eq!(
            class(
                &["/hibana-inkling"],
                "nvcr.io/nvidia/pytorch:25.09-py3",
                "sleep infinity"
            ),
            Some(ContainerClass {
                engine_type: EngineType::Hibana,
                strong_signal: false,
            })
        );
        assert_eq!(
            class(&["/x"], "hibana-flashnext-vision:v1", "bash /serve.sh"),
            None
        );
        assert_eq!(
            class(
                &["/x"],
                "local:dev",
                "vllm serve Qwen/Qwen3-8B --served-model-name hibana"
            )
            .map(|c| c.engine_type),
            Some(EngineType::Vllm)
        );
        assert!(runs_engine(
            "/opt/hibana/.venv/bin/python /opt/hibana/.venv/bin/hibana serve inkling",
            &EngineType::Hibana
        ));
        let command = "/opt/hibana/.venv/bin/hibana serve inkling";
        assert_eq!(parse_model_for(&EngineType::Hibana, command), None);
        assert_eq!(parse_source_for(&EngineType::Hibana, command), None);
    }

    /// A container's Hibana listens on its `--port` — on its own command, or
    /// on the process of its that runs `hibana serve` — else the container's
    /// `HIBANA_PORT`, else its target's port, else the default target's.
    #[test]
    fn a_hibana_container_listens_on_its_flag_then_env_then_target_port() {
        let process = strings(&[
            "/bin/bash /serve.sh",
            "/opt/hibana/.venv/bin/python /opt/hibana/.venv/bin/hibana serve inkling",
        ]);
        let none = |_: &str| None;
        let port_env = |name: &str| (name == "HIBANA_PORT").then(|| "30100".to_string());
        let launch = hibana_container_launch("bash /serve.sh", &process);
        assert_eq!(launch.port(none), 30007);
        assert_eq!(launch.port(port_env), 30100);
        let flagged = hibana_container_launch("hibana serve inkling --port 8004", &process);
        assert_eq!(flagged.port(port_env), 8004);
        assert_eq!(
            hibana_container_launch("bash /serve.sh", &[]).port(none),
            super::super::hibana::DEFAULT_PORT
        );
        assert_eq!(default_port(&EngineType::Hibana), 30001);
    }

    /// Hibana answers as itself on both routes: `/health` says `ok` and a
    /// model `/v1/models` lists is owned by `hibana` (the live server's
    /// answers). A plain OpenAI server, an unhealthy Hibana and one refusing
    /// `/v1/models` are not taken.
    #[tokio::test]
    async fn the_hibana_probe_needs_its_health_and_its_own_models() {
        use super::super::test_server::TestServer;
        const HEALTH: &str = include_str!("fixtures/hibana_health.json");
        const MODELS: &str = include_str!("fixtures/hibana_v1_models.json");
        const OPENAI: &str = r#"{"data":[{"id":"gpt-x","owned_by":"openai"}]}"#;
        const UNAVAILABLE: &str = r#"{"status":"unavailable","uptime_seconds":9.0}"#;
        for (name, health, models, expected) in [
            ("the live answers", (200, HEALTH), (200, MODELS), true),
            ("a plain OpenAI server", (200, HEALTH), (200, OPENAI), false),
            (
                "an unhealthy Hibana",
                (503, UNAVAILABLE),
                (200, MODELS),
                false,
            ),
            ("refused models", (200, HEALTH), (401, "{}"), false),
        ] {
            let server = TestServer::start(move |r| {
                let (status, body) = match r.path.as_str() {
                    "/health" => health,
                    "/v1/models" => models,
                    _ => (404, ""),
                };
                (status, body.to_string())
            })
            .await;
            let http = EngineHttp::new(reqwest::Client::new(), server.url.clone(), None);
            assert_eq!(
                probe_engine(&http, &EngineType::Hibana).await,
                expected,
                "{name}"
            );
        }
    }

    // -----------------------------------------------------------------------
    // Basalt
    // -----------------------------------------------------------------------

    /// The captured server, as `/proc` holds it: the Python process `basalt
    /// serve` execs, which owns the port.
    const BASALT_SERVER: &[u8] = include_bytes!("fixtures/basalt_proc_server.cmdline");
    /// Its child, the engine binary the server runs: `basalt --serve`.
    const BASALT_ENGINE: &[u8] = include_bytes!("fixtures/basalt_proc_engine.cmdline");

    /// Basalt's server is the Python process with `-m serve.server` and an
    /// `--engine-bin` naming the `basalt` binary, by either spelling, also
    /// behind `sudo`; and the launcher `basalt serve`, the form a container's
    /// entrypoint names.
    #[test]
    fn basalt_serve_is_the_python_server_that_runs_its_engine() {
        assert_eq!(
            engine_of_process(&cmdline(BASALT_SERVER)),
            Some(EngineType::Basalt)
        );
        for line in [
            "/opt/basalt/.venv/bin/python3 -m serve.server --engine-bin /opt/basalt/bin/basalt \
             --model m.basalt",
            "python -m serve.server --engine-bin=/opt/basalt/bin/basalt --port 9000",
            "sudo -u llm /opt/basalt/.venv/bin/python -m serve.server --engine-bin \
             /opt/basalt/bin/basalt",
            "basalt serve m.basalt --port 8000",
            "/opt/basalt/bin/basalt serve --config /data/basalt_config.json --host 0.0.0.0",
        ] {
            assert_eq!(
                engine_of_process(&argv(line)),
                Some(EngineType::Basalt),
                "{line}"
            );
            assert!(runs_engine(line, &EngineType::Basalt), "{line}");
        }
    }

    /// The engine the server runs is no server of its own, and nothing that
    /// merely mentions Basalt is one: a log, a unit, a session, another
    /// program's `serve.server`, a Python server whose engine is not Basalt.
    #[test]
    fn nothing_else_named_basalt_is_the_server() {
        assert_eq!(engine_of_process(&cmdline(BASALT_ENGINE)), None);
        for line in [
            "basalt --serve --model m.basalt --gpu 0",
            "journalctl --user -u basalt-qwen4",
            "tail -f /var/log/basalt.log",
            "tmux new -s basalt",
            "vim /opt/basalt/serve/server.py",
            "python -m serve.server --port 8000",
            "python -m serve.server --engine-bin /opt/other/bin/engine",
            "python -m http.server --engine-bin /opt/basalt/bin/basalt",
            "ssh spark basalt serve m.basalt",
        ] {
            assert_eq!(engine_of_process(&argv(line)), None, "{line}");
        }
    }

    /// The captured server is probed where `--host 0.0.0.0 --port 8000`
    /// listens and named by its `--alias`; its engine child is no second
    /// engine but one of its PIDs, the one the GPU sees. Its key-file path
    /// naming infernix makes it no infernix either.
    #[test]
    fn the_captured_basalt_server_is_one_engine_with_its_child() {
        let found = scan_argvs(
            &[
                (42, Some(1), cmdline(BASALT_SERVER)),
                (43, Some(42), cmdline(BASALT_ENGINE)),
            ],
            unreadable,
        );
        assert_eq!(found.len(), 1);
        let engine = &found[0];
        assert_eq!(engine.engine_type, EngineType::Basalt);
        assert_eq!(engine.endpoint, "http://localhost:8000");
        assert!(engine.fallback_endpoints.is_empty());
        assert_eq!(engine.served_model.as_deref(), Some("qwen4-35b-a3b"));
        assert_eq!(
            engine.model_source.as_deref(),
            Some("/srv/llm/models/qwen4-35b-a3b-basalt/Qwen4-35B-A3B-NVFP4.basalt")
        );
        assert_eq!(engine.pids, [42, 43]);
        assert_eq!(engine.deployment_mode, DeploymentMode::Native);
    }

    /// Its launch, read as argparse reads it: Basalt's defaults
    /// (127.0.0.1:8080), an address to probe on, `--flag=value`, the last of
    /// a repeated flag, and `--allowed-host`, which is no `--host`.
    #[test]
    fn a_basalt_launch_reads_like_its_server_reads_it() {
        let read = |line: &str| {
            let launch = basalt_launch(&line.split(' ').collect::<Vec<_>>());
            (launch.endpoint(), launch.alias)
        };
        assert_eq!(
            read("basalt serve --config c.json"),
            ("http://localhost:8080".into(), None)
        );
        assert_eq!(
            read("python -m serve.server --host 192.168.1.5 --port=9000 --alias=a"),
            ("http://192.168.1.5:9000".into(), Some("a".into()))
        );
        assert_eq!(
            read("python -m serve.server --port 9000 --lazy --port 9001 --alias a --alias b"),
            ("http://localhost:9001".into(), Some("b".into()))
        );
        assert_eq!(
            read("python -m serve.server --allowed-host 192.168.1.5 --port 9000").0,
            "http://localhost:9000"
        );
        assert_eq!(default_port(&EngineType::Basalt), 8080);
        assert_eq!(
            parse_model_for(&EngineType::Basalt, "basalt serve m.basalt --alias qwen"),
            Some("qwen".into())
        );
        for (line, model) in [
            ("basalt serve m.basalt", Some("m.basalt")),
            ("sudo basalt serve m.basalt --port 9000", Some("m.basalt")),
            ("basalt serve --config c.json", None),
            ("python -m serve.server --model=m.basalt", Some("m.basalt")),
        ] {
            let source = parse_source_for(&EngineType::Basalt, line);
            assert_eq!(source.as_deref(), model, "{line}");
        }
    }

    /// A container is Basalt by its entrypoint, `basalt serve` (its image's
    /// own), on its own or behind a wrapper; by its name only once a process
    /// of its runs the server. It listens on the server's `--port`, else on
    /// Basalt's default.
    #[test]
    fn a_basalt_container_is_found_by_its_command_or_named_and_running_it() {
        let class = |names: &[&str], image: &str, command: &str| {
            classify_container(&strings(names), image, command)
        };
        for command in [
            "basalt serve --config /data/basalt_config.json --host 0.0.0.0",
            "/usr/bin/tini -- basalt serve --config /data/basalt_config.json",
        ] {
            assert_eq!(
                class(&["/x"], "basalt", command),
                Some(ContainerClass {
                    engine_type: EngineType::Basalt,
                    strong_signal: true,
                }),
                "{command}"
            );
        }
        assert_eq!(
            class(&["/basalt-qwen4"], "local:dev", "sleep infinity"),
            Some(ContainerClass {
                engine_type: EngineType::Basalt,
                strong_signal: false,
            })
        );
        let server = "/app/.venv/bin/python -m serve.server --engine-bin /app/bin/basalt \
                      --config /data/basalt_config.json --host 0.0.0.0";
        assert!(runs_engine(server, &EngineType::Basalt));
        let flagged = strings(&[&format!("{server} --port 9000")]);
        assert_eq!(
            listen_port(
                &EngineType::Basalt,
                "basalt serve --config c.json",
                &flagged
            ),
            Some(9000)
        );
        assert_eq!(
            listen_port(
                &EngineType::Basalt,
                "basalt serve --config c.json",
                &strings(&[server])
            ),
            None
        );
    }

    /// A server that answers as Basalt does — its public `/health`, its
    /// refusal without the key, and behind the key a llama-server-like
    /// `/props` and an OpenAI `/v1/models` — is taken by Basalt's probe
    /// alone, with the dashboard's key and without it: vLLM's, whose own is
    /// any healthy `/health`, and llama.cpp's, whose `/health` and `/props`
    /// Basalt's read like, included.
    #[tokio::test]
    async fn a_basalt_server_is_taken_by_its_own_probe_alone() {
        use super::super::test_server::TestServer;
        const HEALTH: &str = include_str!("fixtures/basalt_health.json");
        const NO_KEY: &str = include_str!("fixtures/basalt_no_key_401.json");
        const MODELS: &str = include_str!("fixtures/basalt_v1_models.json");
        const STATS: &str = include_str!("fixtures/basalt_metrics_idle.json");
        const PROPS: &str = r#"{"build_info":"basalt 0.7.2","total_slots":8}"#;
        let server = TestServer::start(|r| {
            let keyed = r.authorization.as_deref() == Some("Bearer k");
            let path = r.path.split('?').next().unwrap_or_default();
            match path {
                "/health" => (200, HEALTH.to_string()),
                "/props" | "/v1/models" | "/metrics" if !keyed => (401, NO_KEY.to_string()),
                "/props" => (200, PROPS.to_string()),
                "/v1/models" => (200, MODELS.to_string()),
                "/metrics" => (200, STATS.to_string()),
                _ => (404, r#"{"error":{"message":"not found"}}"#.to_string()),
            }
        })
        .await;
        for key in [None, Some("k".to_string())] {
            let http = EngineHttp::new(reqwest::Client::new(), server.url.clone(), key.clone());
            for engine_type in [
                EngineType::Vllm,
                EngineType::LlamaCpp,
                EngineType::Sglang,
                EngineType::Ollama,
                EngineType::Infernix,
                EngineType::Hibana,
                EngineType::TensorRtLlm,
                EngineType::TensorFold,
            ] {
                assert!(
                    !probe_engine(&http, &engine_type).await,
                    "{engine_type:?} with key {key:?}"
                );
            }
            assert!(probe_engine(&http, &EngineType::Basalt).await, "{key:?}");
        }
    }

    /// The Spark's setup: an engine URL and its key given without an engine
    /// type. The Basalt server the process scan found there is verified by
    /// its probe and keeps that URL's key; a vLLM candidate on the same port
    /// — vLLM's default, 8000 — is not verified there.
    #[tokio::test]
    async fn an_unpinned_url_and_key_verify_the_basalt_found_there() {
        use super::super::test_server::TestServer;
        const HEALTH: &str = include_str!("fixtures/basalt_health.json");
        let server = TestServer::start(|r| match r.path.as_str() {
            "/health" => (200, HEALTH.to_string()),
            _ => (404, String::new()),
        })
        .await;
        let keys =
            ApiKeyResolver::from_pairs(std::slice::from_ref(&server.url), &["k".to_string()], None);
        let basalt = DetectedEngine {
            engine_type: EngineType::Basalt,
            ..candidate(&server.url, DeploymentMode::Native, &[42])
        };
        let vllm = candidate(&server.url, DeploymentMode::Native, &[7]);
        let verified = verify_candidates(vec![basalt, vllm], &reqwest::Client::new(), &keys).await;
        assert_eq!(verified.len(), 1);
        assert_eq!(verified[0].engine_type, EngineType::Basalt);
        assert_eq!(keys.resolve(&verified[0].endpoint).as_deref(), Some("k"));
        assert!(server
            .requests()
            .iter()
            .all(|r| r.authorization.as_deref() == Some("Bearer k")));
    }

    // -----------------------------------------------------------------------
    // TensorRT-LLM
    // -----------------------------------------------------------------------

    /// The captured 1.3.0 server, as `/proc` holds it: the console script
    /// run by its interpreter.
    const TRTLLM_SERVER: &[u8] = include_bytes!("fixtures/trtllm_proc_serve.cmdline");
    /// One of the seven children 1.4.0rc6's server runs: its own argv with
    /// `--gpus_per_node 1` added.
    const TRTLLM_RC6_CHILD: &[u8] = include_bytes!("fixtures/trtllm_rc6_proc_child.cmdline");

    /// `trtllm-serve` by any path, its `serve` subcommand, the interpreter
    /// running its console script or its module, and either behind `sudo`.
    #[test]
    fn trtllm_serve_is_the_server_by_any_launch_form() {
        assert_eq!(
            engine_of_process(&cmdline(TRTLLM_SERVER)),
            Some(EngineType::TensorRtLlm)
        );
        for line in [
            "trtllm-serve nvidia/Qwen3-8B-NVFP4",
            "/usr/local/bin/trtllm-serve serve /models/qwen --port 8001",
            "/usr/bin/python3 /usr/local/bin/trtllm-serve nvidia/Qwen3-8B-NVFP4 --host 0.0.0.0",
            "python -m tensorrt_llm.commands.serve nvidia/Qwen3-8B-NVFP4",
            "sudo -u llm trtllm-serve nvidia/Qwen3-8B-NVFP4",
        ] {
            assert_eq!(
                engine_of_process(&argv(line)),
                Some(EngineType::TensorRtLlm),
                "{line}"
            );
            assert!(runs_engine(line, &EngineType::TensorRtLlm), "{line}");
        }
    }

    /// TensorRT-LLM's other programs and subcommands, a gRPC server, a load
    /// generator, a launcher's command line and Triton are not its OpenAI
    /// server; nor is vLLM serving a model named after it.
    #[test]
    fn nothing_else_named_trtllm_is_the_server() {
        for line in [
            "trtllm-bench --model m throughput",
            "trtllm-eval --model m mmlu",
            "trtllm-build --checkpoint_dir /c",
            "trtllm-serve disaggregated -c disagg.yaml",
            "trtllm-serve disaggregated_mpi_worker -c disagg.yaml",
            "trtllm-serve mm_embedding_serve m",
            "trtllm-serve embeddings m",
            "trtllm-serve m --grpc --port 50051",
            "python -m tensorrt_llm.serve.scripts.benchmark_serving --model m",
            "bash /usr/local/bin/trtllm-llmapi-launch trtllm-serve m",
            "mpirun -n 2 trtllm-serve m",
            "ssh spark trtllm-serve m",
            "docker exec c trtllm-serve m",
            "tritonserver --model-repository /models",
            "journalctl -u trtllm-serve",
        ] {
            assert_eq!(engine_of_process(&argv(line)), None, "{line}");
        }
        assert_eq!(
            engine_of_process(&argv("vllm serve x --served-model-name trtllm-serve")),
            Some(EngineType::Vllm)
        );
    }

    /// The captured server is probed where `--host 0.0.0.0 --port 8000`
    /// listens and named by its model. Its descendants are its PIDs, not
    /// engines: 1.4.0rc6's seven children carry its argv, so they read as
    /// the same endpoint, and nothing claims `prte` or the Python process
    /// under it that holds the GPU memory.
    #[test]
    fn the_captured_trtllm_server_is_one_engine_with_its_descendants() {
        let found = scan_argvs(
            &[
                (100, Some(1), cmdline(TRTLLM_SERVER)),
                (
                    101,
                    Some(100),
                    argv("prte --prtemca schizo prte --no-ready-msg"),
                ),
                (
                    102,
                    Some(101),
                    argv("/usr/bin/python3 -R -c import -m mpi4py.futures.server"),
                ),
                (103, Some(100), cmdline(TRTLLM_RC6_CHILD)),
                (104, Some(100), cmdline(TRTLLM_RC6_CHILD)),
            ],
            unreadable,
        );
        assert_eq!(found.len(), 1);
        let engine = &found[0];
        assert_eq!(engine.engine_type, EngineType::TensorRtLlm);
        assert_eq!(engine.endpoint, "http://localhost:8000");
        assert_eq!(
            engine.served_model.as_deref(),
            Some("nvidia/Qwen3-8B-NVFP4")
        );
        assert_eq!(
            engine.model_source.as_deref(),
            Some("nvidia/Qwen3-8B-NVFP4")
        );
        let mut pids = engine.pids.clone();
        pids.sort_unstable();
        assert_eq!(pids, [100, 101, 102, 103, 104]);
    }

    /// Its launch, as `trtllm-serve` reads it: its defaults (localhost:8000),
    /// `serve`, `--flag=value`, the last of a repeated flag, a served name
    /// over the model, and a local directory named by its basename.
    #[test]
    fn a_trtllm_launch_reads_like_its_server_reads_it() {
        let read = |line: &str| {
            let launch = trtllm_launch(&line.split(' ').collect::<Vec<_>>());
            (launch.endpoint(), launch.served_model(), launch.model)
        };
        assert_eq!(
            read("trtllm-serve nvidia/Qwen3-8B-NVFP4"),
            (
                "http://localhost:8000".into(),
                Some("nvidia/Qwen3-8B-NVFP4".into()),
                Some("nvidia/Qwen3-8B-NVFP4".into())
            )
        );
        assert_eq!(
            read("trtllm-serve serve /models/qwen3/ --host 192.168.1.5 --port=9000"),
            (
                "http://192.168.1.5:9000".into(),
                Some("qwen3".into()),
                Some("/models/qwen3/".into())
            )
        );
        assert_eq!(
            read("trtllm-serve org/m --port 9000 --port 9001 --served_model_name qwen"),
            (
                "http://localhost:9001".into(),
                Some("qwen".into()),
                Some("org/m".into())
            )
        );
        assert_eq!(read("trtllm-serve --config c.yaml").1, None);
        // The model after the options, or between them.
        assert_eq!(
            read("trtllm-serve --host 0.0.0.0 org/m"),
            (
                "http://localhost:8000".into(),
                Some("org/m".into()),
                Some("org/m".into())
            )
        );
        assert_eq!(
            read("trtllm-serve serve --trust_remote_code --config c.yaml org/m --port 9000"),
            (
                "http://localhost:9000".into(),
                Some("org/m".into()),
                Some("org/m".into())
            )
        );
        assert_eq!(default_port(&EngineType::TensorRtLlm), 8000);
        assert_eq!(
            parse_model_for(&EngineType::TensorRtLlm, "trtllm-serve org/m --port 8001"),
            Some("org/m".into())
        );
        assert_eq!(
            parse_source_for(&EngineType::TensorRtLlm, "trtllm-serve ./m").as_deref(),
            Some("./m")
        );
    }

    /// The captured container: `trtllm-serve` behind NVIDIA's entrypoint, a
    /// strong signal; probed on the port that publishes its `--port`.
    #[test]
    fn the_captured_trtllm_container_is_found_by_its_command() {
        let container = inspected(include_str!("fixtures/trtllm_docker.json"));
        let image = "nvcr.io/nvidia/tensorrt-llm/release:1.3.0";
        assert_eq!(
            classify_container(
                &strings(&["/trtllm-smoke"]),
                image,
                &container.command.to_lowercase()
            ),
            Some(ContainerClass {
                engine_type: EngineType::TensorRtLlm,
                strong_signal: true,
            })
        );
        let port = listen_port(&EngineType::TensorRtLlm, &container.command, &[]);
        assert_eq!(port, Some(8000));
        let published: Vec<PublishedPort<'_>> = container
            .published
            .iter()
            .map(|(port, host, ip)| published(*port, Some(*host), ip))
            .collect();
        assert_eq!(
            vllm_container_endpoints(8000, container.network_mode.as_deref(), &published, &[]),
            strings(&["http://localhost:8010"])
        );
        assert_eq!(
            parse_model_for(&EngineType::TensorRtLlm, &container.command).as_deref(),
            Some("nvidia/Qwen3-8B-NVFP4")
        );
    }

    /// NVIDIA's image runs benchmarks, builds and shells as much as servers:
    /// on its own it is a weak signal, as a name is, which a `trtllm-serve`
    /// process must confirm. Triton's TensorRT-LLM image names it only in
    /// its tag. A server named by command decides over a name.
    #[test]
    fn trtllm_containers_are_told_by_command_then_image_and_name() {
        let class = |names: &[&str], image: &str, command: &str| {
            classify_container(&strings(names), image, command)
        };
        let weak = Some(ContainerClass {
            engine_type: EngineType::TensorRtLlm,
            strong_signal: false,
        });
        assert_eq!(
            class(
                &["/x"],
                "nvcr.io/nvidia/tensorrt-llm/release:1.3.0",
                "/bin/bash"
            ),
            weak
        );
        assert_eq!(
            class(&["/x"], "tensorrt_llm/release:dev", "sleep infinity"),
            weak
        );
        assert_eq!(
            class(&["/trtllm-qwen"], "local:dev", "sleep infinity"),
            weak
        );
        assert_eq!(
            class(
                &["/x"],
                "nvcr.io/nvidia/tritonserver:25.10-trtllm-python-py3",
                "tritonserver --model-repository /models"
            ),
            None
        );
        assert_eq!(
            class(
                &["/x"],
                "nvcr.io/nvidia/tensorrt-llm/release:1.3.0",
                "trtllm-serve disaggregated -c c.yaml"
            ),
            weak
        );
        assert_eq!(
            class(
                &["/trtllm-proxy"],
                "local:dev",
                "vllm serve x --served-model-name trtllm-serve"
            ),
            Some(ContainerClass {
                engine_type: EngineType::Vllm,
                strong_signal: true,
            })
        );
        let server = "/usr/bin/python3 /usr/local/bin/trtllm-serve m --host 0.0.0.0 --port 9000";
        assert!(runs_engine(server, &EngineType::TensorRtLlm));
        assert_eq!(
            listen_port(&EngineType::TensorRtLlm, "/bin/bash", &strings(&[server])),
            Some(9000)
        );
    }

    // -----------------------------------------------------------------------
    // TensorFold
    // -----------------------------------------------------------------------

    /// The captured servers, as `/proc` holds them: v1.4.2's release archive
    /// on `--port 18110`, on no `--port` at all, with a key file, and the
    /// official image's `tensorfold-native`, bare.
    const TENSORFOLD_SERVER: &[u8] = include_bytes!("fixtures/tensorfold_proc_serve.cmdline");
    const TENSORFOLD_DEFAULT_PORT: &[u8] =
        include_bytes!("fixtures/tensorfold_proc_default_port.cmdline");
    const TENSORFOLD_KEYED: &[u8] = include_bytes!("fixtures/tensorfold_proc_keyed.cmdline");
    const TENSORFOLD_CONTAINER: &[u8] =
        include_bytes!("fixtures/tensorfold_proc_container.cmdline");

    /// `tensorfold-native serve`, `tensorfold serve` and a family build's
    /// by any path, the Python server's `python -m tensorfold serve` and its
    /// script as the interpreter runs it, and each behind `sudo`.
    #[test]
    fn tensorfold_serve_is_the_server_by_any_launch_form() {
        for captured in [
            TENSORFOLD_SERVER,
            TENSORFOLD_DEFAULT_PORT,
            TENSORFOLD_KEYED,
            TENSORFOLD_CONTAINER,
        ] {
            assert_eq!(
                engine_of_process(&cmdline(captured)),
                Some(EngineType::TensorFold)
            );
        }
        for line in [
            "tensorfold-native serve /srv/models/qwen35-2b",
            "tensorfold-native serve --config /etc/tensorfold/serve.toml",
            "/opt/homebrew/bin/tensorfold serve org/m --port 9000",
            "C:\\TensorFold\\bin\\tensorfold-native.exe serve m",
            "/opt/tensorfold/bin/tensorfold-dsv41 serve /srv/models/dsv41 --port 8000",
            "tensorfold-xpu serve m",
            "python -m tensorfold serve m",
            "/usr/bin/python3 -m tensorfold serve m --port 8001",
            "/usr/bin/python3 /usr/local/bin/tensorfold serve m",
            "sudo -u llm tensorfold-native serve m",
        ] {
            assert_eq!(
                engine_of_process(&argv(line)),
                Some(EngineType::TensorFold),
                "{line}"
            );
            assert!(runs_engine(line, &EngineType::TensorFold), "{line}");
        }
    }

    /// TensorFold's other subcommands are not its server, the router in
    /// front of servers is not either, nor is a flag before `serve`, which
    /// the server refuses; nor a program that names it, Python running
    /// anything but TensorFold, or a vLLM serving a model named after it.
    #[test]
    fn nothing_else_named_tensorfold_is_the_server() {
        for line in [
            "tensorfold-native pull org/m",
            "tensorfold benchmark m",
            "tensorfold-native info",
            "tensorfold models",
            "tensorfold start m",
            "tensorfold chat m",
            "tensorfold-native mcp",
            "tensorfold web",
            "tensorfold launch m",
            "tensorfold device",
            "tensorfold rm m",
            "tensorfold tfq3 m",
            "tensorfold log",
            "tensorfold slide",
            "tensorfold-native capabilities --json",
            "tensorfold-native --version",
            "tensorfold-native serve --router --port 8080",
            "tensorfold-native --config f.toml serve",
            "tensorfold-dsv41 pull org/m",
            "tensorfold- serve m",
            "python -m tensorfold.tools serve m",
            "python3 -m pytest tests/tensorfold serve",
            "/usr/bin/python3 /usr/local/bin/tensorfold chat m",
            "journalctl -u tensorfold",
            "tail -f /var/log/tensorfold-native serve",
        ] {
            assert_eq!(engine_of_process(&argv(line)), None, "{line}");
        }
        assert_eq!(
            engine_of_process(&argv("vllm serve x --served-model-name tensorfold")),
            Some(EngineType::Vllm)
        );
    }

    /// The captured servers are probed where they listen and named by
    /// `--name`: `--host 127.0.0.1 --port 18110`, and TensorFold's default,
    /// the loopback's 8080, without either.
    #[test]
    fn the_captured_tensorfold_servers_are_probed_where_they_listen() {
        for (captured, endpoint) in [
            (TENSORFOLD_SERVER, "http://127.0.0.1:18110"),
            (TENSORFOLD_DEFAULT_PORT, "http://localhost:8080"),
            (TENSORFOLD_KEYED, "http://127.0.0.1:18111"),
        ] {
            let found = scan_argvs(&[(100, Some(1), cmdline(captured))], unreadable);
            assert_eq!(found.len(), 1, "{endpoint}");
            let engine = &found[0];
            assert_eq!(engine.engine_type, EngineType::TensorFold);
            assert_eq!(engine.endpoint, endpoint);
            assert_eq!(engine.served_model.as_deref(), Some("qwen3.5-2b"));
            assert_eq!(
                engine.model_source.as_deref(),
                Some("/srv/models/qwen35-2b")
            );
        }
    }

    /// The server `tensorfold start`, `chat` and `benchmark` spawn listens
    /// on `--port 0`, a port the kernel picks and no command line shows; one
    /// on a Unix socket or an inherited descriptor has none. None of them is
    /// an endpoint to probe (`--engine tensorfold --engine-url` names one).
    #[test]
    fn a_tensorfold_server_on_no_port_its_launch_names_is_not_probed() {
        for line in [
            "/opt/tensorfold/bin/tensorfold-native serve /srv/models/m --host 127.0.0.1 \
             --port 0 --name m",
            "tensorfold-native serve m --port=0",
            "tensorfold-native serve m --unix-socket /run/tensorfold.sock",
            "tensorfold-native serve m --listen-fd 3",
        ] {
            assert_eq!(engine_of_process(&argv(line)), Some(EngineType::TensorFold));
            assert!(
                scan_argvs(&[(100, Some(1), argv(line))], unreadable).is_empty(),
                "{line}"
            );
        }
    }

    /// Its launch, as `tensorfold serve` reads it: the loopback's 8080 by
    /// default, `--flag=value`, the last of a repeated flag, `--name` over
    /// the model, a directory or repo id named by its last part, and an HF
    /// repo without its `@revision`.
    #[test]
    fn a_tensorfold_launch_reads_like_its_server_reads_it() {
        let read = |line: &str| {
            let launch = tensorfold_launch(&line.split(' ').collect::<Vec<_>>()).expect(line);
            let source = launch.model().map(str::to_string);
            (launch.endpoint(), launch.served_model(), source)
        };
        assert_eq!(
            read("tensorfold-native serve /srv/models/qwen35-2b/"),
            (
                Some("http://localhost:8080".into()),
                Some("qwen35-2b".into()),
                Some("/srv/models/qwen35-2b/".into())
            )
        );
        assert_eq!(
            read("tensorfold serve org/m@abc123 --host 0.0.0.0 --port=9000"),
            (
                Some("http://localhost:9000".into()),
                Some("m".into()),
                Some("org/m".into())
            )
        );
        assert_eq!(
            read("tensorfold serve org/m --host 203.0.113.5 --port 9000 --port 9001 --name qwen"),
            (
                Some("http://203.0.113.5:9001".into()),
                Some("qwen".into()),
                Some("org/m".into())
            )
        );
        // A flag that takes no value is not read as taking `--port`.
        assert_eq!(
            read("tensorfold serve m --metrics-open --port 9002").0,
            Some("http://localhost:9002".into())
        );
        assert_eq!(read("tensorfold serve --port 9003").1, None);
        assert_eq!(default_port(&EngineType::TensorFold), 8080);
        assert_eq!(
            parse_model_for(
                &EngineType::TensorFold,
                "tensorfold serve org/m --port 8001"
            ),
            Some("m".into())
        );
        assert_eq!(
            parse_source_for(&EngineType::TensorFold, "tensorfold serve ./m").as_deref(),
            Some("./m")
        );
    }

    /// The captured container: the official image runs `tensorfold-native`
    /// as its entrypoint, `serve` and the rest its command, a strong signal;
    /// on the default port, published on the loopback's 18112.
    #[test]
    fn the_captured_tensorfold_container_is_found_by_its_command() {
        let container = inspected(include_str!("fixtures/tensorfold_docker.json"));
        assert_eq!(
            classify_container(
                &strings(&["/tensorfold-smoke"]),
                "ghcr.io/ashhart/tensorfold:v1.4.2",
                &container.command.to_lowercase()
            ),
            Some(ContainerClass {
                engine_type: EngineType::TensorFold,
                strong_signal: true,
            })
        );
        assert_eq!(
            engine_of_process(&cmdline(TENSORFOLD_CONTAINER)),
            Some(EngineType::TensorFold)
        );
        assert_eq!(
            tensorfold_container_port(&container.command, &[]),
            Some(8080)
        );
        let published: Vec<PublishedPort<'_>> = container
            .published
            .iter()
            .map(|(port, host, ip)| published(*port, Some(*host), ip))
            .collect();
        assert_eq!(
            vllm_container_endpoints(
                default_port(&EngineType::TensorFold),
                container.network_mode.as_deref(),
                &published,
                &[]
            ),
            strings(&["http://localhost:18112"])
        );
        assert_eq!(
            parse_model_for(&EngineType::TensorFold, &container.command).as_deref(),
            Some("qwen3.5-2b")
        );
    }

    /// The official image runs every subcommand through the same
    /// entrypoint: on its own it is a weak signal, as a name is, which a
    /// `tensorfold-native serve` process must confirm. A tag alone names
    /// nothing, and a server named by command decides over a name.
    #[test]
    fn tensorfold_containers_are_told_by_command_then_image_and_name() {
        let class = |names: &[&str], image: &str, command: &str| {
            classify_container(&strings(names), image, command)
        };
        let weak = Some(ContainerClass {
            engine_type: EngineType::TensorFold,
            strong_signal: false,
        });
        assert_eq!(
            class(
                &["/x"],
                "ghcr.io/ashhart/tensorfold:v1.4.2",
                "tensorfold-native --version"
            ),
            weak
        );
        assert_eq!(
            class(&["/tensorfold"], "ubuntu:24.04", "sleep infinity"),
            weak
        );
        assert_eq!(
            class(&["/x"], "local/runner:tensorfold", "sleep infinity"),
            None
        );
        assert_eq!(
            class(
                &["/x"],
                "local:dev",
                "/opt/nvidia/nvidia_entrypoint.sh tensorfold-native serve /m --port 9000"
            ),
            Some(ContainerClass {
                engine_type: EngineType::TensorFold,
                strong_signal: true,
            })
        );
        assert_eq!(
            class(
                &["/tensorfold-proxy"],
                "local:dev",
                "vllm serve x --served-model-name tensorfold"
            ),
            Some(ContainerClass {
                engine_type: EngineType::Vllm,
                strong_signal: true,
            })
        );
        let server = "tensorfold-native serve /m --host 0.0.0.0 --port 9000";
        assert!(runs_engine(server, &EngineType::TensorFold));
        assert_eq!(
            tensorfold_container_port("/bin/bash", &strings(&["/bin/bash", server])),
            Some(9000)
        );
    }

    /// In the official image, the router and `tensorfold start`, `chat` and
    /// `benchmark` serve through children on `--port 0`, a port the kernel
    /// picks and no command line shows: such a container is TensorFold's, a
    /// serve process confirms it, but it has no port to probe, as the same
    /// launches outside a container have none. Beside them, a server on a
    /// port its launch names is where the container serves.
    #[test]
    fn a_tensorfold_container_serving_on_no_named_port_has_no_endpoint() {
        let image = "ghcr.io/ashhart/tensorfold:v1.4.2";
        let child = |model: &str| {
            format!(
                "/opt/tensorfold/bin/tensorfold-native serve /huggingface/{model} --host \
                 127.0.0.1 --port 0 --name {model}"
            )
        };
        for command in [
            "tensorfold-native serve --router --host 0.0.0.0 --port 8080",
            "tensorfold-native start",
            "tensorfold-native chat qwen3.5-2b",
            "tensorfold-native benchmark qwen3.5-2b",
        ] {
            let processes = [
                command.replace("tensorfold-native", "/opt/tensorfold/bin/tensorfold-native"),
                child("a"),
                child("b"),
            ];
            assert_eq!(
                classify_container(&strings(&["/x"]), image, command),
                Some(ContainerClass {
                    engine_type: EngineType::TensorFold,
                    strong_signal: false,
                }),
                "{command}"
            );
            assert!(processes
                .iter()
                .any(|c| runs_engine(c, &EngineType::TensorFold)));
            assert_eq!(
                tensorfold_container_port(command, &processes),
                None,
                "{command}"
            );
            let mut serving = processes.to_vec();
            serving.push("tensorfold-native serve /huggingface/c --port 9000".to_string());
            assert_eq!(
                tensorfold_container_port(command, &serving),
                Some(9000),
                "{command}"
            );
        }
        for command in [
            "tensorfold-native serve m --port 0",
            "tensorfold-native serve m --unix-socket /run/tensorfold.sock",
        ] {
            assert_eq!(tensorfold_container_port(command, &[]), None, "{command}");
        }
    }

    /// TensorFold and llama-server share the port 8080, and each probe
    /// claims only its own: TensorFold's answers name their server, open,
    /// keyed or parked, and llama-server's name theirs. No other probe but
    /// vLLM's, which takes any 2xx `/health`, claims TensorFold's.
    #[tokio::test]
    async fn the_tensorfold_probe_tells_tensorfold_from_llama_cpp_on_one_port() {
        use super::super::test_server::TestServer;
        fn body(capture: &'static str) -> (u16, String) {
            let (head, body) = capture.split_once("\r\n\r\n").expect("a curl -i capture");
            let status = head.split(' ').nth(1).unwrap().parse().unwrap();
            (status, body.to_string())
        }
        for health in [
            include_str!("fixtures/tensorfold_health.txt"),
            include_str!("fixtures/tensorfold_keyed_health.txt"),
            include_str!("fixtures/tensorfold_parked_health.txt"),
        ] {
            let server = TestServer::start_with_headers(move |r| {
                let (status, body) = match r.path.as_str() {
                    "/health" => body(health),
                    "/v1/models" => body(include_str!("fixtures/tensorfold_v1_models.txt")),
                    "/metrics" | "/v1/metrics" => {
                        body(include_str!("fixtures/tensorfold_metrics_fresh.txt"))
                    }
                    _ => (404, String::new()),
                };
                (status, body, vec![("Server", "TensorFold".to_string())])
            })
            .await;
            let http = EngineHttp::new(reqwest::Client::new(), server.url.clone(), None);
            for engine_type in [
                EngineType::LlamaCpp,
                EngineType::Sglang,
                EngineType::Ollama,
                EngineType::Infernix,
                EngineType::Hibana,
                EngineType::Basalt,
                EngineType::TensorRtLlm,
            ] {
                assert!(!probe_engine(&http, &engine_type).await, "{engine_type:?}");
            }
            assert!(probe_engine(&http, &EngineType::TensorFold).await);
        }

        let llama = TestServer::start_with_headers(|_| {
            let headers = vec![("Server", "llama.cpp".to_string())];
            (200, r#"{"status":"ok"}"#.to_string(), headers)
        })
        .await;
        let http = EngineHttp::new(reqwest::Client::new(), llama.url.clone(), None);
        assert!(probe_engine(&http, &EngineType::LlamaCpp).await);
        assert!(!probe_engine(&http, &EngineType::TensorFold).await);
    }

    /// The endpoints the one candidate of a `dgpp-serve` process is probed
    /// on, in order.
    fn dgpp_endpoints(line: &str) -> Vec<String> {
        let found = scan_argvs(&[(100, Some(1), argv(line))], unreadable);
        assert_eq!(found.len(), 1, "{line}");
        assert_eq!(found[0].engine_type, EngineType::Dgpp, "{line}");
        std::iter::once(&found[0].endpoint)
            .chain(&found[0].fallback_endpoints)
            .cloned()
            .collect()
    }

    /// `--port` is the one port probed, `--config` beside it or not. Without
    /// it, a `--config` launch is tried on the ports DGPP's own files set
    /// and its default, any other on the default alone; a port that does not
    /// parse is none.
    #[test]
    fn a_dgpp_server_is_probed_on_the_ports_its_launch_leaves_open() {
        let localhost = |ports: &[u16]| -> Vec<String> {
            ports
                .iter()
                .map(|port| format!("http://localhost:{port}"))
                .collect()
        };
        for (line, ports) in [
            ("dgpp-serve --model org/m", &[8080][..]),
            ("dgpp-serve --model org/m --port 9000", &[9000]),
            ("dgpp-serve --port=9000 --port 9001", &[9001]),
            (
                "/opt/dgpp/build-release/dgpp-serve --config c.json --rank 0",
                &[8000, 18080, 8080],
            ),
            ("dgpp-serve --config=c.json", &[8000, 18080, 8080]),
            ("dgpp-serve --config c.json --port 9000", &[9000]),
            ("dgpp-serve --port 9000 --config c.json", &[9000]),
            ("dgpp-serve --port eighty", &[8080]),
            ("dgpp-serve --port 65536", &[8080]),
            ("dgpp-serve --config c.json --port -1", &[8000, 18080, 8080]),
            ("sudo -u llm dgpp-serve --port 9000", &[9000]),
        ] {
            assert_eq!(dgpp_endpoints(line), localhost(ports), "{line}");
        }
        assert_eq!(default_port(&EngineType::Dgpp), 8080);
    }

    /// `--bind-host` is probed as given when it is an IPv4 address, and on
    /// localhost when it is the wildcard or anything else.
    #[test]
    fn a_dgpp_server_is_probed_on_an_ipv4_bind_host_alone() {
        for (bind_host, host) in [
            ("192.168.1.20", "192.168.1.20"),
            ("127.0.0.1", "127.0.0.1"),
            ("0.0.0.0", "localhost"),
            ("attacker.example", "localhost"),
            ("user@attacker.example", "localhost"),
            ("192.168.1.20@attacker.example", "localhost"),
            ("2130706433", "localhost"),
            ("::1", "localhost"),
            ("", "localhost"),
        ] {
            let line = format!("dgpp-serve --port 9000 --bind-host {bind_host}");
            assert_eq!(
                dgpp_endpoints(&line),
                [format!("http://{host}:9000")],
                "{line}"
            );
        }
    }

    /// Peer ranks and `--memory-plan` runs serve no HTTP API, and `--port 0`
    /// is a port no command line shows: none is a candidate.
    #[test]
    fn a_dgpp_process_serving_no_http_on_a_known_port_is_no_candidate() {
        for line in [
            "dgpp-serve --config c.json --rank 1",
            "dgpp-serve --rank=3 --port 9000",
            "sudo dgpp-serve --config c.json --rank 1",
            "dgpp-serve --model org/m --memory-plan",
            "dgpp-serve --memory-plan --port 9000",
            "dgpp-serve --port 0",
            "dgpp-serve --config c.json --port=0",
        ] {
            assert_eq!(engine_of_process(&argv(line)), Some(EngineType::Dgpp));
            assert!(
                scan_argvs(&[(100, Some(1), argv(line))], unreadable).is_empty(),
                "{line}"
            );
        }
    }

    /// Its alias names the model, else `--model`, else the checkpoint
    /// directory; what it loaded is `--model`, else the checkpoint directory.
    /// A `--config` launch that gives neither names none.
    #[test]
    fn a_dgpp_launch_names_its_model_and_source() {
        for (line, model, source) in [
            ("dgpp-serve --model org/m", Some("org/m"), Some("org/m")),
            (
                "dgpp-serve --model org/m --model-alias qwen",
                Some("qwen"),
                Some("org/m"),
            ),
            (
                "dgpp-serve --checkpoint-dir /srv/qwen/",
                Some("qwen"),
                Some("/srv/qwen/"),
            ),
            ("dgpp-serve --config org/m", None, None),
            ("dgpp-serve --model org/m --rank 1", None, None),
        ] {
            let model_of = parse_model_for(&EngineType::Dgpp, line);
            assert_eq!(model_of.as_deref(), model, "{line}");
            let source_of = parse_source_for(&EngineType::Dgpp, line);
            assert_eq!(source_of.as_deref(), source, "{line}");
        }
    }

    /// A DGPP container is told by `dgpp-serve` in its command, and one only
    /// named or tagged after DGPP by a `dgpp-serve` process in it.
    #[test]
    fn dgpp_containers_are_told_by_command_then_image_and_name() {
        let class = |names: &[&str], image: &str, command: &str| {
            classify_container(&strings(names), image, command)
        };
        let dgpp = |strong_signal| {
            Some(ContainerClass {
                engine_type: EngineType::Dgpp,
                strong_signal,
            })
        };
        assert_eq!(class(&["/x"], "base", "dgpp-serve --port 8000"), dgpp(true));
        assert_eq!(
            class(&["/x"], "base", "/entrypoint.sh dgpp-serve --port 8000"),
            dgpp(true)
        );
        assert_eq!(class(&["/x"], "org/dgpp:0.4.2", "bash"), dgpp(false));
        assert_eq!(class(&["/dgpp-node0"], "ubuntu", "bash"), dgpp(false));
        assert!(runs_engine(
            "/opt/dgpp/dgpp-serve --config /etc/dgpp/cluster.json --rank 0",
            &EngineType::Dgpp
        ));
        assert!(!runs_engine("tail -f /var/log/dgpp", &EngineType::Dgpp));
    }

    /// A DGPP container listens where its `dgpp-serve` process says, else
    /// where its command does; one that only runs a peer rank, a memory plan
    /// or `--port 0` has no port to probe.
    #[test]
    fn a_dgpp_container_is_probed_on_the_ports_of_a_server_in_it() {
        let ports =
            |command: &str, processes: &[&str]| dgpp_container_ports(command, &strings(processes));
        assert_eq!(ports("dgpp-serve --port 9000", &[]), [9000]);
        assert_eq!(ports("dgpp-serve --model org/m", &[]), [8080]);
        assert_eq!(
            ports("dgpp-serve --config c.json", &[]),
            [8000, 18080, 8080]
        );
        assert_eq!(
            ports(
                "/entrypoint.sh dgpp-serve",
                &[
                    "/bin/sh /entrypoint.sh dgpp-serve",
                    "exporter --port 9400",
                    "dgpp-serve --port 9000"
                ]
            ),
            [9000]
        );
        assert_eq!(
            ports("bash", &["dgpp-serve --rank 1", "dgpp-serve --port 9000"]),
            [9000]
        );
        for launch in [
            "dgpp-serve --config c.json --rank 1",
            "dgpp-serve --memory-plan --port 9000",
            "dgpp-serve --port 0",
        ] {
            assert!(ports(launch, &[]).is_empty(), "{launch}");
            assert!(ports(launch, &[launch]).is_empty(), "{launch}");
            assert!(ports("sleep infinity", &[launch]).is_empty(), "{launch}");
        }
    }

    /// DGPP often serves on vLLM's port 8000, and on 8080 like llama-server
    /// and TensorFold: its answers are taken by its own probe alone, vLLM's,
    /// whose own is any healthy `/health`, included.
    #[tokio::test]
    async fn a_dgpp_server_is_taken_by_its_own_probe_alone() {
        use super::super::test_server::TestServer;
        let server = TestServer::start(|r| match r.path.as_str() {
            "/health" => (200, include_str!("fixtures/dgpp_health.json").into()),
            "/v1/models" => (200, include_str!("fixtures/dgpp_v1_models.json").into()),
            "/metrics" | "/v1/metrics" => (200, "{}".into()),
            "/metrics/prometheus" => (200, include_str!("fixtures/dgpp_metrics.txt").into()),
            _ => (404, String::new()),
        })
        .await;
        let http = EngineHttp::new(reqwest::Client::new(), server.url.clone(), None);
        for engine_type in [
            EngineType::Vllm,
            EngineType::Sglang,
            EngineType::LlamaCpp,
            EngineType::Ollama,
            EngineType::Infernix,
            EngineType::Hibana,
            EngineType::Basalt,
            EngineType::TensorRtLlm,
            EngineType::TensorFold,
        ] {
            assert!(!probe_engine(&http, &engine_type).await, "{engine_type:?}");
        }
        assert!(probe_engine(&http, &EngineType::Dgpp).await);
    }

    /// The other way round: each other engine's answers are taken by its own
    /// probe and not by DGPP's, a healthy `/health` that says `ok` included.
    #[tokio::test]
    async fn the_dgpp_probe_takes_no_other_engines_server() {
        use super::super::test_server::TestServer;
        fn body(capture: &'static str) -> &'static str {
            capture.split_once("\r\n\r\n").expect("a curl -i capture").1
        }
        type Routes = Vec<(&'static str, &'static str)>;
        let servers: [(EngineType, &str, Routes); 10] = [
            (
                EngineType::Vllm,
                "uvicorn",
                vec![
                    ("/health", ""),
                    ("/v1/models", r#"{"data":[{"id":"m","owned_by":"vllm"}]}"#),
                ],
            ),
            (
                EngineType::Sglang,
                "uvicorn",
                vec![
                    ("/health", ""),
                    ("/ready", ""),
                    ("/model_info", "{}"),
                    ("/v1/models", r#"{"data":[{"id":"m","owned_by":"sglang"}]}"#),
                ],
            ),
            (
                EngineType::LlamaCpp,
                "llama.cpp",
                vec![
                    ("/health", include_str!("fixtures/llamacpp_health.json")),
                    (
                        "/v1/models",
                        include_str!("fixtures/llamacpp_v1_models.json"),
                    ),
                ],
            ),
            (
                EngineType::Ollama,
                "",
                vec![
                    ("/", include_str!("fixtures/ollama_root.txt")),
                    ("/api/version", include_str!("fixtures/ollama_version.json")),
                    ("/api/ps", include_str!("fixtures/ollama_ps_loaded.json")),
                    (
                        "/v1/models",
                        r#"{"data":[{"id":"m","owned_by":"library"}]}"#,
                    ),
                ],
            ),
            (
                EngineType::Infernix,
                "",
                vec![
                    ("/health", include_str!("fixtures/infernix_health.json")),
                    (
                        "/v1/models",
                        include_str!("fixtures/infernix_v1_models.json"),
                    ),
                    ("/metrics", include_str!("fixtures/infernix_metrics.txt")),
                ],
            ),
            (
                EngineType::Hibana,
                "",
                vec![
                    ("/health", include_str!("fixtures/hibana_health.json")),
                    ("/v1/models", include_str!("fixtures/hibana_v1_models.json")),
                ],
            ),
            (
                EngineType::Basalt,
                "",
                vec![
                    ("/health", include_str!("fixtures/basalt_health.json")),
                    ("/v1/models", include_str!("fixtures/basalt_v1_models.json")),
                ],
            ),
            (
                EngineType::TensorRtLlm,
                "uvicorn",
                vec![
                    ("/health", ""),
                    ("/v1/models", include_str!("fixtures/trtllm_v1_models.json")),
                ],
            ),
            (
                EngineType::TensorFold,
                "TensorFold",
                vec![
                    (
                        "/health",
                        body(include_str!("fixtures/tensorfold_health.txt")),
                    ),
                    (
                        "/v1/models",
                        body(include_str!("fixtures/tensorfold_v1_models.txt")),
                    ),
                ],
            ),
            (
                EngineType::NemoChonk,
                "",
                vec![
                    ("/health", include_str!("fixtures/nemochonk_health.json")),
                    ("/metrics", include_str!("fixtures/nemochonk_metrics.prom")),
                ],
            ),
        ];
        for (engine_type, name, routes) in servers {
            let server = TestServer::start_with_headers(move |r| {
                let route = routes.iter().find(|(path, _)| *path == r.path);
                let (status, body) = route.map_or((404, ""), |(_, body)| (200, *body));
                let headers = match name {
                    "" => Vec::new(),
                    name => vec![("Server", name.to_string())],
                };
                (status, body.to_string(), headers)
            })
            .await;
            let http = EngineHttp::new(reqwest::Client::new(), server.url.clone(), None);
            assert!(probe_engine(&http, &engine_type).await, "{engine_type:?}");
            assert!(
                !probe_engine(&http, &EngineType::Dgpp).await,
                "{engine_type:?}"
            );
        }
    }

    #[test]
    fn a_nemochonk_launch_reads_its_endpoint_model_and_source() {
        let read = |line: &str| {
            let args: Vec<_> = line.split(' ').collect();
            let launch = nemo_chonk_launch(&args).expect(line);
            (launch.endpoint(), launch.served_model, launch.model_source)
        };
        assert_eq!(
            read("/opt/NemoChonk-Engine/server/http_server.py --model-name NemoChonk-Nano"),
            (
                Some("http://localhost:8888".into()),
                Some("NemoChonk-Nano".into()),
                None,
            )
        );
        assert_eq!(
            read("sudo -u nc python3 /srv/server/http_server.py --host 0.0.0.0 --port=9000 --model-dir /models/nano/ --model-name=nano"),
            (
                Some("http://localhost:9000".into()),
                Some("nano".into()),
                Some("/models/nano/".into()),
            )
        );
        assert_eq!(
            read("python -m server.http_server --host 192.168.1.20 --port 9001").0,
            Some("http://192.168.1.20:9001".into())
        );
        assert_eq!(read("python /srv/server/http_server.py --port 0").0, None);
        assert_eq!(
            read("/usr/bin/python3 -u -m server.http_server --port 9002").0,
            Some("http://localhost:9002".into())
        );
        assert_eq!(
            read("/opt/NemoChonk-Engine/server/http_server.py --port 9003").0,
            Some("http://localhost:9003".into())
        );
        assert_eq!(default_port(&EngineType::NemoChonk), 8888);
    }

    #[test]
    fn a_nemochonk_process_is_discovered_at_its_configured_endpoint() {
        for (pid, line) in [
            (
                100,
                "python3 /opt/NemoChonk-Engine/server/http_server.py --model-dir /models/nano/ --model-name NemoChonk-Nano",
            ),
            (
                101,
                "python3 /opt/NemoChonk-Engine/server/http_server.py --host 127.0.0.1 --port 9000 --model-name other",
            ),
        ] {
            let detected = scan_argvs(&[(pid, Some(1), argv(line))], unreadable);
            assert_eq!(detected.len(), 1, "{line}");
            assert_eq!(detected[0].engine_type, EngineType::NemoChonk);
            assert_eq!(detected[0].pids, [pid]);
            assert!(detected[0].endpoint.ends_with(if pid == 100 { ":8888" } else { ":9000" }));
        }
        for line in [
            "tail -f /tmp/http_server.py",
            "tail -f /opt/NemoChonk-Engine/server/http_server.py",
            "python3 -c 'print(open(\"/opt/NemoChonk-Engine/server/http_server.py\").read())'",
            "python3 /tmp/other/http_server.py --port 9000",
        ] {
            assert!(
                scan_argvs(&[(100, Some(1), argv(line))], unreadable).is_empty(),
                "{line}"
            );
        }
    }

    #[test]
    fn a_nemochonk_container_uses_its_server_process_port() {
        let container = inspected(include_str!("fixtures/trtllm_docker.json"));
        assert_eq!(
            classify_container(
                &strings(&["nemochonk-node"]),
                "registry.local/NemoChonk-Engine:dev",
                "bash",
            ),
            Some(ContainerClass {
                engine_type: EngineType::NemoChonk,
                strong_signal: false,
            })
        );
        let command =
            "python3 /opt/NemoChonk-Engine/server/http_server.py --port 9000 --model-name nano";
        assert!(runs_engine(command, &EngineType::NemoChonk));
        assert_eq!(
            listen_port(&EngineType::NemoChonk, "bash", &[command.into()]),
            Some(9000)
        );
        let published: Vec<PublishedPort<'_>> = container
            .published
            .iter()
            .map(|(port, host, ip)| published(*port, Some(*host), ip))
            .collect();
        assert_eq!(
            vllm_container_endpoints(9000, container.network_mode.as_deref(), &published, &[],),
            strings(&["http://localhost:8010"])
        );
    }

    #[tokio::test]
    async fn the_nemochonk_probe_requires_its_metrics_readiness() {
        use super::super::test_server::TestServer;
        let server = TestServer::start(|request| match request.path.as_str() {
            "/health" | "/v1/models" => (200, String::new()),
            "/metrics" => (
                200,
                include_str!("fixtures/nemochonk_metrics_first.txt").into(),
            ),
            _ => (404, String::new()),
        })
        .await;
        let http = EngineHttp::new(reqwest::Client::new(), server.url.clone(), None);
        assert!(probe_engine(&http, &EngineType::NemoChonk).await);
        assert_eq!(
            server
                .requests()
                .iter()
                .map(|request| request.path.as_str())
                .collect::<Vec<_>>(),
            ["/health", "/metrics"]
        );
    }
}
