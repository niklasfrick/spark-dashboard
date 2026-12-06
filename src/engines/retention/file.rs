//! The retention file: `<state-dir>/retention.json`, beside the dashboard
//! configuration document.
//!
//! Each model's total and each session's cursor are written together in one
//! atomic replace, so the next scrape after a restart or crash folds what the
//! engine counted since then exactly once. The format is this build's own and
//! not part of the metrics contract.

use super::{ModelKey, RateMean, Retained, Serving, State};
use crate::engines::cumulative::Cumulative;
use crate::engines::warmup::Session;
use crate::engines::EngineType;
use std::io;
use std::path::{Path, PathBuf};

pub(super) const FILE_NAME: &str = "retention.json";

/// A file of another version is left as it is: a newer build wrote it.
const FORMAT_VERSION: u32 = 1;

#[derive(serde::Serialize, serde::Deserialize)]
struct Stored {
    version: u32,
    models: Vec<StoredModel>,
    sessions: Vec<StoredSession>,
}

#[derive(serde::Serialize, serde::Deserialize)]
struct StoredModel {
    engine_type: EngineType,
    endpoint: String,
    model: String,
    since: u64,
    total: Cumulative,
    generation_rate: RateMean,
    prompt_rate: RateMean,
}

#[derive(serde::Serialize, serde::Deserialize)]
struct StoredSession {
    engine_type: EngineType,
    endpoint: String,
    model: String,
    cursor: Cumulative,
}

#[derive(serde::Deserialize)]
struct Versioned {
    version: u32,
}

#[derive(Debug)]
pub(super) enum Unreadable {
    Corrupt(serde_json::Error),
    UnknownVersion(u32),
}

/// `state` as the bytes of a retention file. The same state always encodes
/// to the same bytes, so "nothing changed" can be read off them.
pub(super) fn encode(state: &State) -> serde_json::Result<Vec<u8>> {
    let mut models: Vec<StoredModel> = state
        .models
        .iter()
        .map(|(key, retained)| StoredModel {
            engine_type: key.engine_type.clone(),
            endpoint: key.endpoint.clone(),
            model: key.model.clone(),
            since: retained.since,
            total: retained.total.clone(),
            generation_rate: retained.generation_rate,
            prompt_rate: retained.prompt_rate,
        })
        .collect();
    models.sort_by_cached_key(|m| {
        (
            m.engine_type.to_string(),
            m.endpoint.clone(),
            m.model.clone(),
        )
    });

    let mut sessions: Vec<StoredSession> = state
        .serving
        .iter()
        .filter_map(
            |((engine_type, endpoint), serving)| match &serving.session {
                Session::Active { cursor } => Some(StoredSession {
                    engine_type: engine_type.clone(),
                    endpoint: endpoint.clone(),
                    model: serving.model.clone(),
                    cursor: cursor.clone(),
                }),
                Session::Warming { .. } => None,
            },
        )
        .collect();
    sessions.sort_by_cached_key(|s| (s.engine_type.to_string(), s.endpoint.clone()));

    serde_json::to_vec(&Stored {
        version: FORMAT_VERSION,
        models,
        sessions,
    })
}

pub(super) fn decode(bytes: &[u8]) -> Result<State, Unreadable> {
    let Versioned { version } = serde_json::from_slice(bytes).map_err(Unreadable::Corrupt)?;
    if version != FORMAT_VERSION {
        return Err(Unreadable::UnknownVersion(version));
    }
    let stored: Stored = serde_json::from_slice(bytes).map_err(Unreadable::Corrupt)?;

    let mut state = State::default();
    for m in stored.models {
        let key = ModelKey {
            engine_type: m.engine_type,
            endpoint: m.endpoint,
            model: m.model,
        };
        let retained = Retained {
            since: m.since,
            total: m.total,
            generation_rate: m.generation_rate,
            prompt_rate: m.prompt_rate,
        };
        state.models.insert(key, retained);
    }
    for s in stored.sessions {
        let serving = Serving {
            model: s.model,
            session: Session::Active { cursor: s.cursor },
        };
        state.serving.insert((s.engine_type, s.endpoint), serving);
    }
    Ok(state)
}

#[derive(Debug)]
pub(super) struct RetentionFile {
    path: PathBuf,
    /// Held for the length of a write, so an older state never lands on a
    /// newer one.
    written: tokio::sync::Mutex<Option<Vec<u8>>>,
}

impl RetentionFile {
    /// Replace the file with what `encoded` returns, unless it already holds
    /// exactly that. `encoded` is called once the previous write is over, so
    /// it sees the state that write left out.
    pub(super) async fn store(
        &self,
        encoded: impl FnOnce() -> serde_json::Result<Vec<u8>>,
    ) -> io::Result<()> {
        let mut written = self.written.lock().await;
        let bytes = encoded()?;
        if written.as_ref() == Some(&bytes) {
            return Ok(());
        }
        crate::config_store::write_atomically(&self.path, &bytes).await?;
        *written = Some(bytes);
        Ok(())
    }
}

/// Read the retention file in `state_dir`. Returns the state to start from
/// and where to store it, `None` when this run keeps retention in memory.
///
/// None of the ways this can go wrong stops the dashboard. Each is logged,
/// and retention carries on in memory:
///
/// - no file: retention starts empty and is stored from now on;
/// - a file that cannot be parsed: retention starts empty, and the next
///   write replaces the file;
/// - a file of an unknown format version, or one that cannot be read at all:
///   retention starts empty and the file is left untouched for the run;
/// - a read-only state directory: what the file holds is loaded, and nothing
///   is written.
pub(super) async fn open(state_dir: &Path, read_only: bool) -> (State, Option<RetentionFile>) {
    let path = state_dir.join(FILE_NAME);
    let shown = path.display();

    let (state, written) = match tokio::fs::read(&path).await {
        Err(err) if err.kind() == io::ErrorKind::NotFound => {
            tracing::info!("No retention file at {shown}: per-model retention starts empty");
            (State::default(), Some(in_step(&State::default())))
        }
        Err(err) => {
            tracing::warn!(
                "retention file {shown} could not be read ({err}); per-model retention is \
                 kept in memory for this run and the file is left untouched"
            );
            (State::default(), None)
        }
        Ok(bytes) => match decode(&bytes) {
            Ok(state) => {
                tracing::info!(
                    "Loaded per-model retention for {} model(s) from {shown}",
                    state.models.len()
                );
                let written = in_step(&state);
                (state, Some(written))
            }
            Err(Unreadable::Corrupt(err)) => {
                tracing::warn!(
                    "retention file {shown} is corrupt ({err}); per-model retention starts \
                     empty and the file is replaced at the next write"
                );
                (State::default(), Some(None))
            }
            Err(Unreadable::UnknownVersion(version)) => {
                tracing::warn!(
                    "retention file {shown} has format version {version}, and this build \
                     knows version {FORMAT_VERSION}; per-model retention is kept in memory \
                     for this run and the file is left untouched"
                );
                (State::default(), None)
            }
        },
    };

    if read_only {
        tracing::warn!(
            "state directory {} is not writable; per-model retention is kept in memory and \
             what it gains is lost at the next restart",
            state_dir.display()
        );
        return (state, None);
    }
    let file = written.map(|written| RetentionFile {
        path,
        written: tokio::sync::Mutex::new(written),
    });
    (state, file)
}

fn in_step(state: &State) -> Option<Vec<u8>> {
    encode(state).ok()
}
