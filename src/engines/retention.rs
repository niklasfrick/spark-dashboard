//! Per-model retention: what a model has counted across every engine session
//! that served it.
//!
//! An engine's counters and histograms last as long as its process, and the
//! figures read off them used to last as long as the dashboard's. Retention
//! keeps, per model, the sum of what each engine session counted, so that the
//! token totals, the latency means and percentiles, the goodput and the
//! average rates survive a restart of either.
//!
//! The data shape:
//!
//! - a **retained total** per `(engine type, endpoint, model name)`: a
//!   [`Cumulative`] that only ever grows, the running means of the token
//!   rates, and when it began;
//! - one **session** per `(engine type, endpoint)`, naming the model it
//!   serves: the warmup state, and once it folds, the engine's own reading at
//!   the last fold (`engines::warmup`).
//!
//! An endpoint serves one model at a time, so it has one session. A scrape
//! that names another model starts a new session and leaves the first
//! model's total where it was, to be picked up when that model returns.
//!
//! An engine whose model has no name yet accumulates under no name, for as
//! long as that lasts, and the session of the model last named there is left
//! alone until a name is back.

use super::cumulative::Cumulative;
use super::prometheus::ParsedMetrics;
use super::warmup::{Session, Warmup, WarmupOutput, WarmupTracker};
use super::{EngineKey, EngineType};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct ModelKey {
    engine_type: EngineType,
    endpoint: String,
    model: String,
}

#[derive(Clone, Debug, PartialEq)]
struct Retained {
    /// When this accumulation began, in seconds since the Unix epoch: when
    /// the model was first seen on its endpoint.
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

/// The running mean of a token rate's nonzero readings, as the sum and the
/// count it is made of, which add across sessions as the counters do. Only
/// polls with throughput count, so the mean holds steady while the engine
/// idles.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct RateMean {
    sum: f64,
    samples: u64,
}

impl RateMean {
    fn add(&mut self, rate: Option<f64>) {
        if let Some(rate) = rate.filter(|r| r.is_finite() && *r > 0.0) {
            self.sum += rate;
            self.samples += 1;
        }
    }

    /// `None` until a poll has seen throughput.
    fn mean(&self) -> Option<f64> {
        (self.samples > 0).then(|| self.sum / self.samples as f64)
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
}

impl Retention {
    /// Retention that lasts as long as this process.
    pub fn in_memory() -> Arc<Self> {
        Arc::new(Self::default())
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
        let mut state = self.retention.state();
        let (session, retained) = state.slot(&self.engine, self.model.as_deref());
        if matches!(session, Session::Active { .. }) {
            retained.generation_rate.add(generation);
            retained.prompt_rate.add(prompt);
        }
        (retained.generation_rate.mean(), retained.prompt_rate.mean())
    }

    /// Whether a scrape of this poll showed the engine restarted: a counter
    /// fell. The model it serves may no longer be the one this scope names.
    pub(crate) fn engine_restarted(&self) -> bool {
        self.restarted.load(Ordering::Relaxed)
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

    #[test]
    fn the_running_means_of_the_rates_are_retained() {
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
}
