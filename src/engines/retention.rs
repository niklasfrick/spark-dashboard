//! Per-model retention: what a model has counted across every engine session
//! that served it.

mod file;

use super::cumulative::Cumulative;
use super::prometheus::ParsedMetrics;
use super::warmup::{Session, Warmup, WarmupOutput, WarmupTracker};
use super::{EngineKey, EngineType};
use std::collections::HashMap;
use std::io;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct ModelKey {
    engine_type: EngineType,
    endpoint: String,
    model: String,
}

#[derive(Clone, Debug, PartialEq)]
struct Retained {
    /// Seconds since the Unix epoch.
    since: u64,
    total: Cumulative,
    generation_rate: RateMean,
    prompt_rate: RateMean,
}

impl Retained {
    fn beginning(since: u64) -> Self {
        Self {
            since,
            total: Cumulative::default(),
            generation_rate: RateMean::default(),
            prompt_rate: RateMean::default(),
        }
    }
}

/// A mean of rates, each weighed by the seconds it held: a poll's rate holds
/// for one, the engine poll interval.
#[derive(Clone, Copy, Debug, Default, PartialEq, serde::Serialize, serde::Deserialize)]
struct RateMean {
    sum: f64,
    /// The seconds the rates held. Whole seconds are an integer in the
    /// file, the count of polls an older build wrote and reads there.
    #[serde(serialize_with = "integer_when_whole")]
    samples: f64,
}

impl RateMean {
    fn add(&mut self, rate: Option<f64>, seconds: f64) {
        if let Some(rate) = rate.filter(|r| r.is_finite() && *r > 0.0 && seconds > 0.0) {
            self.sum += rate * seconds;
            self.samples += seconds;
        }
    }

    /// `None` until a poll has seen throughput.
    fn mean(&self) -> Option<f64> {
        (self.samples > 0.0).then_some(self.sum / self.samples)
    }
}

fn integer_when_whole<S: serde::Serializer>(seconds: &f64, s: S) -> Result<S::Ok, S::Error> {
    if seconds.fract() == 0.0 {
        s.serialize_u64(*seconds as u64)
    } else {
        s.serialize_f64(*seconds)
    }
}

#[derive(Debug)]
struct Serving {
    model: String,
    session: Session,
}

#[derive(Debug)]
struct Unnamed {
    session: Session,
    retained: Retained,
}

#[derive(Debug, Default)]
struct State {
    models: HashMap<ModelKey, Retained>,
    serving: HashMap<EngineKey, Serving>,
    unnamed: HashMap<EngineKey, Unnamed>,
}

impl State {
    fn slot(&mut self, engine: &EngineKey, model: Option<&str>) -> (&mut Session, &mut Retained) {
        let Some(model) = model else {
            let unnamed = self
                .unnamed
                .entry(engine.clone())
                .or_insert_with(|| Unnamed {
                    session: Session::default(),
                    retained: Retained::beginning(epoch_seconds()),
                });
            return (&mut unnamed.session, &mut unnamed.retained);
        };

        self.unnamed.remove(engine);
        let serving = self
            .serving
            .entry(engine.clone())
            .or_insert_with(|| Serving {
                model: model.to_string(),
                session: Session::default(),
            });
        if serving.model != model {
            *serving = Serving {
                model: model.to_string(),
                session: Session::default(),
            };
        }
        let retained = self
            .models
            .entry(model_key(engine, model))
            .or_insert_with(|| Retained::beginning(epoch_seconds()));
        (&mut serving.session, retained)
    }

    fn retained(&self, engine: &EngineKey, model: Option<&str>) -> Option<&Retained> {
        match model {
            Some(model) => self.models.get(&model_key(engine, model)),
            None => self.unnamed.get(engine).map(|unnamed| &unnamed.retained),
        }
    }

    fn retained_mut(&mut self, engine: &EngineKey, model: Option<&str>) -> Option<&mut Retained> {
        match model {
            Some(model) => self.models.get_mut(&model_key(engine, model)),
            None => self
                .unnamed
                .get_mut(engine)
                .map(|unnamed| &mut unnamed.retained),
        }
    }
}

fn model_key(engine: &EngineKey, model: &str) -> ModelKey {
    ModelKey {
        engine_type: engine.0.clone(),
        endpoint: engine.1.clone(),
        model: model.to_string(),
    }
}

fn epoch_seconds() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_secs())
}

/// Every model's retained total and every engine's session.
#[derive(Debug, Default)]
pub struct Retention {
    state: Mutex<State>,
    /// `None` keeps the state in memory only.
    file: Option<file::RetentionFile>,
}

impl Retention {
    /// Retention that lasts as long as this process and touches no file.
    pub fn in_memory() -> Arc<Self> {
        Arc::new(Self::default())
    }

    /// Retention stored in `state_dir`, starting from what is stored there.
    /// `read_only` is a state directory that cannot be written: what it
    /// holds is loaded and nothing is stored. Whatever is wrong with the
    /// directory or the file, retention works in memory and a log line says
    /// why (`file::open`).
    pub async fn open(state_dir: &Path, read_only: bool) -> Arc<Self> {
        let (state, file) = file::open(state_dir, read_only).await;
        Arc::new(Self {
            state: Mutex::new(state),
            file,
        })
    }

    /// Zero what `model` has retained on the engine at `endpoint`, so that
    /// its figures count from now, and store that. `None` is what the engine
    /// has accumulated under no model name.
    ///
    /// The session is kept, so nothing the engine counted before now comes
    /// back in. Resetting a model nothing is retained for changes nothing.
    /// Resetting twice leaves the figures zero as once does, and counts them
    /// from the second time.
    ///
    /// An error is the write failing. The reset stands in memory all the
    /// same, and the next write stores it.
    pub async fn reset(
        &self,
        engine_type: EngineType,
        endpoint: &str,
        model: Option<&str>,
    ) -> io::Result<()> {
        let engine = (engine_type, endpoint.to_string());
        if let Some(retained) = self.state().retained_mut(&engine, model) {
            *retained = Retained::beginning(epoch_seconds());
        }
        self.flush().await
    }

    /// Store the state as it is now, if it is stored at all and has changed
    /// since it was last stored. The file is replaced atomically, so a crash
    /// leaves the previous state or this one.
    pub async fn flush(&self) -> io::Result<()> {
        let Some(file) = &self.file else {
            return Ok(());
        };
        file.store(|| file::encode(&self.state())).await
    }

    /// Store the state every `period`, for as long as the dashboard runs.
    /// Never at shutdown: a killed dashboard loses at most one period, which
    /// the engines' own counters give back at the next start.
    pub async fn flush_every(self: Arc<Self>, period: Duration) {
        if self.file.is_none() {
            return;
        }
        let mut ticks = tokio::time::interval(period);
        ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let mut failing = false;
        loop {
            ticks.tick().await;
            match self.flush().await {
                Ok(()) if failing => {
                    tracing::info!("per-model retention is stored again");
                    failing = false;
                }
                Ok(()) => {}
                Err(err) if !failing => {
                    tracing::warn!(
                        "per-model retention could not be stored ({err}); it is kept in \
                         memory and stored once the state directory takes a write again"
                    );
                    failing = true;
                }
                Err(_) => {}
            }
        }
    }

    /// The part of retention one poll of the engine at `endpoint` works on,
    /// serving `model` as far as its name is known.
    pub fn scope(
        self: &Arc<Self>,
        engine_type: EngineType,
        endpoint: &str,
        model: Option<&str>,
    ) -> RetentionScope {
        RetentionScope {
            retention: Arc::clone(self),
            engine: (engine_type, endpoint.to_string()),
            model: model.map(str::to_string),
            restarted: AtomicBool::new(false),
            failed_scrape: Mutex::default(),
        }
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// One poll's view of retention: one engine, and the model it is serving as
/// far as its name is known. `None` is an engine whose model has no name
/// yet.
#[derive(Debug)]
pub struct RetentionScope {
    retention: Arc<Retention>,
    engine: EngineKey,
    model: Option<String>,
    restarted: AtomicBool,
    failed_scrape: Mutex<Option<String>>,
}

impl RetentionScope {
    /// Fold one scrape and hand back the scrape with the model's retained
    /// values in place of the engine's own (`Cumulative::in_place_of`).
    pub(crate) fn observe(&self, scrape: &ParsedMetrics, warmup: &WarmupTracker) -> WarmupOutput {
        let mut state = self.retention.state();
        let (session, retained) = state.slot(&self.engine, self.model.as_deref());
        let step = session.observe(warmup, Cumulative::of(scrape), &mut retained.total);
        if step.restarted {
            self.restarted.store(true, Ordering::Relaxed);
        }
        let warmup = match (step.warming_up, retained.total.is_empty()) {
            (false, _) => Warmup::Over,
            (true, false) => Warmup::Again,
            (true, true) => Warmup::First,
        };
        WarmupOutput {
            warmup,
            just_transitioned: step.just_transitioned,
            adjusted: retained.total.in_place_of(scrape),
        }
    }

    /// Add this poll's token rates to the model's running means and return
    /// the means, generation first. A rate read while the session warms up
    /// is left out, as the counters of that time are.
    pub(crate) fn mean_rates(
        &self,
        generation: Option<f64>,
        prompt: Option<f64>,
    ) -> (Option<f64>, Option<f64>) {
        self.mean_rates_over(1.0, generation, prompt)
    }

    /// As `mean_rates`, for rates that held for `seconds` rather than one
    /// poll: an engine that counts a request's tokens as it finishes reads
    /// them over the time the request ran.
    pub(crate) fn mean_rates_over(
        &self,
        seconds: f64,
        generation: Option<f64>,
        prompt: Option<f64>,
    ) -> (Option<f64>, Option<f64>) {
        let mut state = self.retention.state();
        let (session, retained) = state.slot(&self.engine, self.model.as_deref());
        if matches!(session, Session::Active { .. }) {
            retained.generation_rate.add(generation, seconds);
            retained.prompt_rate.add(prompt, seconds);
        }
        (retained.generation_rate.mean(), retained.prompt_rate.mean())
    }

    /// Whether a scrape of this poll showed the engine restarted: a counter
    /// fell, or the engine said it serves another model (`note_restart`).
    /// The model it serves may no longer be the one this scope names.
    pub(crate) fn engine_restarted(&self) -> bool {
        self.restarted.load(Ordering::Relaxed)
    }

    /// The model this scope names, as far as its name is known.
    pub(crate) fn model(&self) -> Option<&str> {
        self.model.as_deref()
    }

    /// Mark the engine restarted without a scrape to show it: one that says
    /// it serves another model than this scope names has swapped models,
    /// and the model is resolved again, as after a restart.
    pub(crate) fn note_restart(&self) {
        self.restarted.store(true, Ordering::Relaxed);
    }

    /// Note why this poll's scrape failed, for the poll to log.
    pub(crate) fn note_failed_scrape(&self, reason: String) {
        *self
            .failed_scrape
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = Some(reason);
    }

    /// Why this poll's scrape failed, taken off the scope.
    pub(crate) fn take_failed_scrape(&self) -> Option<String> {
        self.failed_scrape
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take()
    }

    /// When the model's retention began, in seconds since the Unix epoch.
    /// `None` when nothing has been folded for it, which is every engine
    /// that reports no metrics.
    pub(crate) fn since(&self) -> Option<u64> {
        let state = self.retention.state();
        state
            .retained(&self.engine, self.model.as_deref())
            .map(|retained| retained.since)
    }
}

#[cfg(test)]
impl RetentionScope {
    /// A scope on retention of its own, for an adapter driven without an
    /// `EngineState`: one engine, its model unnamed.
    pub(crate) fn detached() -> Self {
        Retention::in_memory().scope(EngineType::Vllm, "http://detached", None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config_store::{ConfigStore, Private};
    use std::path::PathBuf;

    const REQUESTS: &str = "requests_total";
    const TOKENS: &str = "tokens_total";
    const TTFT: &str = "ttft_seconds";
    const ENDPOINT: &str = "http://127.0.0.1:8000";

    const NO_WARMUP: WarmupTracker = WarmupTracker::new(0, REQUESTS);

    /// `requests` requests of 10 tokens each, every one under 0.5 s to first token.
    fn scrape(requests: u64) -> ParsedMetrics {
        let n = requests as f64;
        ParsedMetrics {
            counters: [(REQUESTS, n), (TOKENS, n * 10.0)]
                .map(|(name, value)| (name.to_string(), value))
                .into(),
            histograms: [(TTFT.to_string(), vec![(0.5, n), (f64::INFINITY, n)])].into(),
            ..ParsedMetrics::default()
        }
    }

    /// `model`'s retained (requests, tokens, TTFT observations) after one more scrape.
    fn observe(
        retention: &Arc<Retention>,
        endpoint: &str,
        model: Option<&str>,
        requests: u64,
    ) -> (f64, f64, f64) {
        let out = retention
            .scope(EngineType::Vllm, endpoint, model)
            .observe(&scrape(requests), &NO_WARMUP);
        (
            out.adjusted.counters[REQUESTS],
            out.adjusted.counters[TOKENS],
            out.adjusted.histograms[TTFT][0].1,
        )
    }

    #[test]
    fn a_model_counts_from_when_it_is_first_seen() {
        let retention = Retention::in_memory();
        assert_eq!(
            observe(&retention, ENDPOINT, Some("a"), 40),
            (0.0, 0.0, 0.0)
        );
        assert_eq!(
            observe(&retention, ENDPOINT, Some("a"), 45),
            (5.0, 50.0, 5.0)
        );
    }

    #[test]
    fn an_engine_restart_adds_to_what_the_model_retained() {
        let retention = Retention::in_memory();
        observe(&retention, ENDPOINT, Some("a"), 40);
        observe(&retention, ENDPOINT, Some("a"), 45);

        // The engine restarts: its counters begin again.
        let scope = retention.scope(EngineType::Vllm, ENDPOINT, Some("a"));
        let restarted = scope.observe(&scrape(0), &NO_WARMUP);
        assert_eq!(restarted.warmup, Warmup::Again);
        assert!(scope.engine_restarted());
        assert_eq!(restarted.adjusted.counters[REQUESTS], 5.0);

        observe(&retention, ENDPOINT, Some("a"), 0);
        assert_eq!(
            observe(&retention, ENDPOINT, Some("a"), 3),
            (8.0, 80.0, 8.0)
        );
    }

    #[test]
    fn only_a_model_with_nothing_retained_warms_up_blank() {
        let retention = Retention::in_memory();
        let scope = retention.scope(EngineType::Vllm, ENDPOINT, Some("a"));
        let skip_one = WarmupTracker::new(1, REQUESTS);
        let warmup = |requests| scope.observe(&scrape(requests), &skip_one).warmup;

        assert_eq!(warmup(40), Warmup::First);
        assert_eq!(warmup(41), Warmup::Over);
        assert_eq!(warmup(45), Warmup::Over);
        // The engine restarts, and the model has four requests to show.
        assert_eq!(warmup(0), Warmup::Again);
    }

    #[test]
    fn a_model_swapped_in_starts_empty_and_the_first_gets_its_data_back() {
        let retention = Retention::in_memory();
        observe(&retention, ENDPOINT, Some("a"), 40);
        observe(&retention, ENDPOINT, Some("a"), 45);

        // Model b takes the endpoint over, on a fresh engine process.
        assert_eq!(observe(&retention, ENDPOINT, Some("b"), 0), (0.0, 0.0, 0.0));
        assert_eq!(
            observe(&retention, ENDPOINT, Some("b"), 2),
            (2.0, 20.0, 2.0)
        );

        // Model a returns.
        assert_eq!(
            observe(&retention, ENDPOINT, Some("a"), 0),
            (5.0, 50.0, 5.0)
        );
        assert_eq!(
            observe(&retention, ENDPOINT, Some("a"), 1),
            (6.0, 60.0, 6.0)
        );
        assert_eq!(
            observe(&retention, ENDPOINT, Some("b"), 0),
            (2.0, 20.0, 2.0)
        );
    }

    #[test]
    fn a_returning_model_is_not_measured_against_its_last_session() {
        let retention = Retention::in_memory();
        observe(&retention, ENDPOINT, Some("a"), 40);
        observe(&retention, ENDPOINT, Some("a"), 45);
        observe(&retention, ENDPOINT, Some("b"), 0);

        assert_eq!(
            observe(&retention, ENDPOINT, Some("a"), 100),
            (5.0, 50.0, 5.0)
        );
        assert_eq!(
            observe(&retention, ENDPOINT, Some("a"), 101),
            (6.0, 60.0, 6.0)
        );
    }

    #[test]
    fn the_same_model_on_two_endpoints_is_retained_apart() {
        let retention = Retention::in_memory();
        let other = "http://127.0.0.1:8001";
        observe(&retention, ENDPOINT, Some("a"), 0);
        observe(&retention, other, Some("a"), 0);

        assert_eq!(
            observe(&retention, ENDPOINT, Some("a"), 5),
            (5.0, 50.0, 5.0)
        );
        assert_eq!(observe(&retention, other, Some("a"), 2), (2.0, 20.0, 2.0));
    }

    #[test]
    fn an_engine_type_is_part_of_what_a_model_is_retained_under() {
        let retention = Retention::in_memory();
        observe(&retention, ENDPOINT, Some("a"), 0);
        observe(&retention, ENDPOINT, Some("a"), 5);

        let sglang = retention.scope(EngineType::Sglang, ENDPOINT, Some("a"));
        assert_eq!(sglang.since(), None);
        let out = sglang.observe(&scrape(9), &NO_WARMUP);
        assert_eq!(out.adjusted.counters[REQUESTS], 0.0);
    }

    #[tokio::test]
    async fn a_reset_zeroes_one_model_and_counts_from_now() {
        let retention = Retention::in_memory();
        let other = "http://127.0.0.1:8001";
        for endpoint in [ENDPOINT, other] {
            observe(&retention, endpoint, Some("a"), 40);
            observe(&retention, endpoint, Some("a"), 45);
        }
        let scope = retention.scope(EngineType::Vllm, ENDPOINT, Some("a"));
        let began = scope.since().expect("retained");

        let reset = || retention.reset(EngineType::Vllm, ENDPOINT, Some("a"));
        reset().await.expect("reset");
        reset().await.expect("reset");

        assert!(scope.since().expect("still retained") >= began);
        assert_eq!(
            observe(&retention, ENDPOINT, Some("a"), 45),
            (0.0, 0.0, 0.0)
        );
        assert_eq!(
            observe(&retention, ENDPOINT, Some("a"), 47),
            (2.0, 20.0, 2.0)
        );
        assert_eq!(observe(&retention, other, Some("a"), 45), (5.0, 50.0, 5.0));
    }

    #[tokio::test]
    async fn resetting_a_model_nothing_is_retained_for_changes_nothing() {
        let retention = Retention::in_memory();
        for model in [Some("never-seen"), None] {
            retention
                .reset(EngineType::Vllm, ENDPOINT, model)
                .await
                .expect("reset");
        }

        let scope = retention.scope(EngineType::Vllm, ENDPOINT, Some("never-seen"));
        assert_eq!(scope.since(), None);
    }

    #[tokio::test]
    async fn an_unnamed_model_can_be_reset_too() {
        let retention = Retention::in_memory();
        observe(&retention, ENDPOINT, None, 40);
        observe(&retention, ENDPOINT, None, 45);

        retention
            .reset(EngineType::Vllm, ENDPOINT, None)
            .await
            .expect("reset");

        assert_eq!(observe(&retention, ENDPOINT, None, 46), (1.0, 10.0, 1.0));
    }

    #[tokio::test]
    async fn a_reset_survives_a_dashboard_restart() {
        let dir = tempfile::tempdir().unwrap();
        a_run_that_retained_five_requests(dir.path()).await;

        let run = Retention::open(dir.path(), false).await;
        run.reset(EngineType::Vllm, ENDPOINT, Some("a"))
            .await
            .expect("reset");
        drop(run);

        let after = Retention::open(dir.path(), false).await;
        assert_eq!(observe(&after, ENDPOINT, Some("a"), 46), (1.0, 10.0, 1.0));
    }

    #[tokio::test]
    async fn the_running_means_of_the_rates_are_retained_and_reset_with_the_model() {
        let retention = Retention::in_memory();
        let scope = retention.scope(EngineType::Vllm, ENDPOINT, Some("a"));
        scope.observe(&scrape(5), &NO_WARMUP);

        assert_eq!(scope.mean_rates(None, None), (None, None));
        assert_eq!(
            scope.mean_rates(Some(100.0), Some(40.0)),
            (Some(100.0), Some(40.0))
        );
        // An idle poll is a zero rate.
        assert_eq!(scope.mean_rates(Some(0.0), None), (Some(100.0), Some(40.0)));
        assert_eq!(
            scope.mean_rates(Some(300.0), Some(60.0)),
            (Some(200.0), Some(50.0))
        );

        // The engine restarts and warms up.
        let restarted = scope.observe(&scrape(0), &WarmupTracker::new(1, REQUESTS));
        assert!(restarted.warmup.warming_up());
        assert_eq!(
            scope.mean_rates(Some(900.0), Some(900.0)),
            (Some(200.0), Some(50.0))
        );

        retention
            .reset(EngineType::Vllm, ENDPOINT, Some("a"))
            .await
            .expect("reset");
        assert_eq!(scope.mean_rates(None, None), (None, None));
    }

    /// A rate weighs by the seconds it held, a fraction of one too. The
    /// file keeps whole seconds as the integer an older build reads there,
    /// and a fraction as it is.
    #[tokio::test]
    async fn a_rate_weighs_by_the_seconds_it_held() {
        const SHORT: &str = "http://127.0.0.1:8001";
        let dir = tempfile::tempdir().unwrap();
        let retention = Retention::open(dir.path(), false).await;
        let scope = retention.scope(EngineType::TensorRtLlm, ENDPOINT, Some("a"));
        scope.observe(&scrape(5), &NO_WARMUP);
        let short = retention.scope(EngineType::TensorRtLlm, SHORT, Some("b"));
        short.observe(&scrape(5), &NO_WARMUP);

        scope.mean_rates_over(30.0, Some(40.0), None);
        assert_eq!(
            scope.mean_rates_over(10.0, Some(80.0), None),
            (Some(50.0), None)
        );
        assert_eq!(
            short.mean_rates_over(0.4, Some(50.0), None),
            (Some(50.0), None)
        );
        retention.flush().await.expect("stored");
        let stored = std::fs::read_to_string(file_in(dir.path())).unwrap();
        assert!(
            stored.contains(r#""generation_rate":{"sum":2000.0,"samples":40}"#),
            "{stored}"
        );
        assert!(
            stored.contains(r#""generation_rate":{"sum":20.0,"samples":0.4}"#),
            "{stored}"
        );
        drop(retention);

        let after = Retention::open(dir.path(), false).await;
        let scope = after.scope(EngineType::TensorRtLlm, ENDPOINT, Some("a"));
        assert_eq!(scope.mean_rates(None, None), (Some(50.0), None));
        let short = after.scope(EngineType::TensorRtLlm, SHORT, Some("b"));
        assert_eq!(short.mean_rates(None, None), (Some(50.0), None));
    }

    #[test]
    fn an_unnamed_model_accumulates_until_it_has_a_name() {
        let retention = Retention::in_memory();
        observe(&retention, ENDPOINT, None, 40);
        assert_eq!(observe(&retention, ENDPOINT, None, 45), (5.0, 50.0, 5.0));
        let unnamed = retention.scope(EngineType::Vllm, ENDPOINT, None);
        assert!(unnamed.since().is_some());

        // The name arrives.
        assert_eq!(
            observe(&retention, ENDPOINT, Some("a"), 45),
            (0.0, 0.0, 0.0)
        );
        assert_eq!(unnamed.since(), None);
    }

    #[test]
    fn a_name_going_missing_does_not_end_the_named_models_session() {
        let retention = Retention::in_memory();
        observe(&retention, ENDPOINT, Some("a"), 40);
        observe(&retention, ENDPOINT, Some("a"), 45);

        observe(&retention, ENDPOINT, None, 46);
        observe(&retention, ENDPOINT, None, 47);

        // The same engine process, two more requests on.
        assert_eq!(
            observe(&retention, ENDPOINT, Some("a"), 49),
            (9.0, 90.0, 9.0)
        );
    }

    #[tokio::test]
    async fn a_model_just_reset_warms_up_blank() {
        let retention = Retention::in_memory();
        observe(&retention, ENDPOINT, Some("a"), 40);
        observe(&retention, ENDPOINT, Some("a"), 45);
        retention
            .reset(EngineType::Vllm, ENDPOINT, Some("a"))
            .await
            .expect("reset");

        let scope = retention.scope(EngineType::Vllm, ENDPOINT, Some("a"));
        let restarted = scope.observe(&scrape(0), &NO_WARMUP);
        assert_eq!(restarted.warmup, Warmup::First);
    }

    fn file_in(dir: &Path) -> PathBuf {
        dir.join(file::FILE_NAME)
    }

    /// Model a's engine went from 40 to 45 requests; the run stored that and stopped.
    async fn a_run_that_retained_five_requests(dir: &Path) {
        let run = Retention::open(dir, false).await;
        observe(&run, ENDPOINT, Some("a"), 40);
        observe(&run, ENDPOINT, Some("a"), 45);
        run.flush().await.expect("stored");
    }

    #[tokio::test]
    async fn what_a_model_retained_survives_a_dashboard_restart() {
        let dir = tempfile::tempdir().unwrap();
        let before = Retention::open(dir.path(), false).await;
        observe(&before, ENDPOINT, Some("a"), 40);
        observe(&before, ENDPOINT, Some("a"), 45);
        let scope = before.scope(EngineType::Vllm, ENDPOINT, Some("a"));
        scope.mean_rates(Some(100.0), Some(40.0));
        let began = scope.since().expect("retained");
        before.flush().await.expect("stored");
        drop((scope, before));

        // The engine never stopped and served two requests meanwhile.
        let after = Retention::open(dir.path(), false).await;
        let scope = after.scope(EngineType::Vllm, ENDPOINT, Some("a"));
        assert_eq!(scope.since(), Some(began));
        assert_eq!(observe(&after, ENDPOINT, Some("a"), 47), (7.0, 70.0, 7.0));
        assert_eq!(scope.mean_rates(None, None), (Some(100.0), Some(40.0)));
    }

    #[tokio::test]
    async fn an_engine_that_restarted_while_the_dashboard_was_down_adds_to_the_total() {
        let dir = tempfile::tempdir().unwrap();
        a_run_that_retained_five_requests(dir.path()).await;

        let after = Retention::open(dir.path(), false).await;
        // The engine's counters are below the stored cursor: a new process.
        let scope = after.scope(EngineType::Vllm, ENDPOINT, Some("a"));
        assert!(scope.observe(&scrape(3), &NO_WARMUP).warmup.warming_up());
        assert!(scope.engine_restarted());
        assert_eq!(observe(&after, ENDPOINT, Some("a"), 3), (5.0, 50.0, 5.0));
        assert_eq!(observe(&after, ENDPOINT, Some("a"), 4), (6.0, 60.0, 6.0));
    }

    #[tokio::test]
    async fn a_crash_after_the_last_write_counts_nothing_twice_and_loses_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let before = Retention::open(dir.path(), false).await;
        observe(&before, ENDPOINT, Some("a"), 40);
        observe(&before, ENDPOINT, Some("a"), 45);
        before.flush().await.expect("stored");
        // Folded, never stored.
        assert_eq!(observe(&before, ENDPOINT, Some("a"), 47), (7.0, 70.0, 7.0));
        drop(before);

        let after = Retention::open(dir.path(), false).await;
        assert_eq!(observe(&after, ENDPOINT, Some("a"), 49), (9.0, 90.0, 9.0));
    }

    #[tokio::test]
    async fn a_restart_remembers_which_model_an_endpoint_was_serving() {
        let dir = tempfile::tempdir().unwrap();
        let before = Retention::open(dir.path(), false).await;
        observe(&before, ENDPOINT, Some("a"), 40);
        observe(&before, ENDPOINT, Some("a"), 45);
        observe(&before, ENDPOINT, Some("b"), 0);
        observe(&before, ENDPOINT, Some("b"), 2);
        before.flush().await.expect("stored");
        drop(before);

        let after = Retention::open(dir.path(), false).await;
        assert_eq!(observe(&after, ENDPOINT, Some("a"), 100), (5.0, 50.0, 5.0));
        assert_eq!(observe(&after, ENDPOINT, Some("a"), 101), (6.0, 60.0, 6.0));
        assert_eq!(observe(&after, ENDPOINT, Some("b"), 0), (2.0, 20.0, 2.0));
    }

    #[tokio::test]
    async fn a_missing_file_is_written_once_a_named_model_retains_something() {
        let dir = tempfile::tempdir().unwrap();
        let retention = Retention::open(dir.path(), false).await;
        retention.flush().await.expect("nothing to store");
        assert!(!file_in(dir.path()).exists());

        observe(&retention, ENDPOINT, None, 40);
        observe(&retention, ENDPOINT, None, 45);
        retention.flush().await.expect("nothing to store");
        assert!(
            !file_in(dir.path()).exists(),
            "an unnamed model is not stored"
        );

        observe(&retention, ENDPOINT, Some("a"), 45);
        observe(&retention, ENDPOINT, Some("a"), 50);
        retention.flush().await.expect("stored");
        drop(retention);

        let after = Retention::open(dir.path(), false).await;
        assert_eq!(observe(&after, ENDPOINT, Some("a"), 50), (5.0, 50.0, 5.0));
    }

    #[tokio::test]
    async fn a_corrupt_file_starts_retention_empty_and_is_replaced() {
        let corrupt: [&[u8]; 5] = [
            b"",
            b"not json",
            b"[]",
            br#"{"version":1}"#,
            br#"{"version":1,"models":[{"engine_type":"Vllm","endp"#,
        ];
        for bytes in corrupt {
            let shown = String::from_utf8_lossy(bytes);
            let dir = tempfile::tempdir().unwrap();
            std::fs::write(file_in(dir.path()), bytes).unwrap();

            let retention = Retention::open(dir.path(), false).await;
            assert_eq!(
                observe(&retention, ENDPOINT, Some("a"), 40),
                (0.0, 0.0, 0.0),
                "{shown}"
            );
            assert_eq!(
                observe(&retention, ENDPOINT, Some("a"), 45),
                (5.0, 50.0, 5.0),
                "{shown}"
            );
            retention.flush().await.expect("stored");
            drop(retention);

            let after = Retention::open(dir.path(), false).await;
            assert_eq!(
                observe(&after, ENDPOINT, Some("a"), 46),
                (6.0, 60.0, 6.0),
                "{shown}"
            );
        }
    }

    #[tokio::test]
    async fn a_version_1_file_reads_as_what_it_says() {
        let stored = r#"{
            "version": 1,
            "models": [{
                "engine_type": "Vllm",
                "endpoint": "http://127.0.0.1:8000",
                "model": "a",
                "since": 1700000000,
                "total": {
                    "counters": {"requests_total": 5.0, "tokens_total": 50.0},
                    "histograms": {"ttft_seconds": [[0.5, 5.0], [null, 5.0]]}
                },
                "generation_rate": {"sum": 300.0, "samples": 2},
                "prompt_rate": {"sum": 0.0, "samples": 0}
            }],
            "sessions": [{
                "engine_type": "Vllm",
                "endpoint": "http://127.0.0.1:8000",
                "model": "a",
                "cursor": {
                    "counters": {"requests_total": 45.0, "tokens_total": 450.0},
                    "histograms": {"ttft_seconds": [[0.5, 45.0], [null, 45.0]]}
                }
            }]
        }"#;
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(file_in(dir.path()), stored).unwrap();

        let retention = Retention::open(dir.path(), false).await;
        let scope = retention.scope(EngineType::Vllm, ENDPOINT, Some("a"));
        assert_eq!(scope.since(), Some(1_700_000_000));
        assert_eq!(
            observe(&retention, ENDPOINT, Some("a"), 47),
            (7.0, 70.0, 7.0)
        );
        assert_eq!(scope.mean_rates(None, None), (Some(150.0), None));
    }

    #[tokio::test]
    async fn a_file_of_an_unknown_version_is_left_untouched() {
        let newer = br#"{"version":2,"shape":"not this build's"}"#;
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(file_in(dir.path()), newer).unwrap();

        let retention = Retention::open(dir.path(), false).await;
        observe(&retention, ENDPOINT, Some("a"), 40);
        assert_eq!(
            observe(&retention, ENDPOINT, Some("a"), 45),
            (5.0, 50.0, 5.0)
        );
        retention.flush().await.expect("nothing to store");

        assert_eq!(std::fs::read(file_in(dir.path())).unwrap(), newer);
    }

    #[tokio::test]
    async fn a_read_only_dashboard_loads_what_is_stored_and_writes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        a_run_that_retained_five_requests(dir.path()).await;
        let stored = std::fs::read(file_in(dir.path())).unwrap();

        let retention = Retention::open(dir.path(), true).await;
        assert_eq!(
            observe(&retention, ENDPOINT, Some("a"), 47),
            (7.0, 70.0, 7.0)
        );
        retention.flush().await.expect("nothing to store");

        assert_eq!(std::fs::read(file_in(dir.path())).unwrap(), stored);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn an_unwritable_state_directory_keeps_retention_in_memory() {
        use std::os::unix::fs::PermissionsExt;
        let lock = |dir: &Path, mode| {
            std::fs::set_permissions(dir, std::fs::Permissions::from_mode(mode)).unwrap()
        };

        let dir = tempfile::tempdir().unwrap();
        lock(dir.path(), 0o555);
        let store = ConfigStore::<Private>::new(dir.path()).await;
        let read_only = store.is_read_only();
        if !read_only {
            lock(dir.path(), 0o755);
            eprintln!("skipping: running privileged, directory permissions do not apply");
            return;
        }

        let retention = Retention::open(dir.path(), read_only).await;
        observe(&retention, ENDPOINT, Some("a"), 40);
        assert_eq!(
            observe(&retention, ENDPOINT, Some("a"), 45),
            (5.0, 50.0, 5.0)
        );
        retention.flush().await.expect("nothing to store");
        let left_behind = std::fs::read_dir(dir.path()).unwrap().count();

        lock(dir.path(), 0o755);
        assert_eq!(left_behind, 0);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_failed_write_is_made_up_for_by_the_next_one() {
        use std::os::unix::fs::PermissionsExt;
        let lock = |dir: &Path, mode| {
            std::fs::set_permissions(dir, std::fs::Permissions::from_mode(mode)).unwrap()
        };

        let dir = tempfile::tempdir().unwrap();
        let retention = Retention::open(dir.path(), false).await;
        observe(&retention, ENDPOINT, Some("a"), 40);
        observe(&retention, ENDPOINT, Some("a"), 45);

        lock(dir.path(), 0o555);
        let refused = retention.flush().await.is_err();
        lock(dir.path(), 0o755);
        if !refused {
            eprintln!("skipping: running privileged, directory permissions do not apply");
            return;
        }
        assert!(!file_in(dir.path()).exists());

        assert_eq!(
            observe(&retention, ENDPOINT, Some("a"), 46),
            (6.0, 60.0, 6.0)
        );
        retention.flush().await.expect("stored");
        drop(retention);
        let after = Retention::open(dir.path(), false).await;
        assert_eq!(observe(&after, ENDPOINT, Some("a"), 46), (6.0, 60.0, 6.0));
    }

    #[tokio::test]
    async fn nothing_is_written_while_nothing_changes() {
        let dir = tempfile::tempdir().unwrap();
        let retention = Retention::open(dir.path(), false).await;
        observe(&retention, ENDPOINT, Some("a"), 40);
        retention.flush().await.expect("stored");

        std::fs::write(file_in(dir.path()), b"not ours").unwrap();
        retention.flush().await.expect("nothing to store");
        assert_eq!(std::fs::read(file_in(dir.path())).unwrap(), b"not ours");

        observe(&retention, ENDPOINT, Some("a"), 45);
        retention.flush().await.expect("stored");
        assert_ne!(std::fs::read(file_in(dir.path())).unwrap(), b"not ours");
    }

    #[tokio::test]
    async fn a_temporary_file_left_by_a_crash_is_ignored() {
        let dir = tempfile::tempdir().unwrap();
        a_run_that_retained_five_requests(dir.path()).await;
        std::fs::write(
            file_in(dir.path()).with_extension("tmp-4242-0"),
            br#"{"version":1,"models":[{"engine_ty"#,
        )
        .unwrap();

        let after = Retention::open(dir.path(), false).await;
        assert_eq!(observe(&after, ENDPOINT, Some("a"), 47), (7.0, 70.0, 7.0));
    }
}
