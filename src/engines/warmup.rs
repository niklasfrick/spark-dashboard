//! Engine sessions: when an engine's counters start to count, and when they
//! start over.
//!
//! vLLM (and most Prometheus-style engines) exposes cumulative histograms and
//! counters. The first inference after a model start is typically much slower
//! than steady-state due to CUDA kernel JIT, KV cache allocation, and CUDA
//! graph capture. Because the histograms are cumulative, those outlier
//! observations pollute every percentile and average forever. A session
//! therefore skips the engine's first requests before it folds anything, the
//! same way Prometheus's `rate()` operates over a time range.
use super::cumulative::Cumulative;
use super::prometheus::ParsedMetrics;

/// Which of an engine's requests count as warmup.
#[derive(Clone, Copy, Debug)]
pub struct WarmupTracker {
    skip_requests: u64,
    /// The request counter warmup progress is measured on — e.g. vLLM's
    /// `vllm_time_to_first_token_seconds_count`. A key the scrape never
    /// carries reads as zero requests forever, and warmup never ends.
    trigger_key: &'static str,
}

impl WarmupTracker {
    /// Exclude the first `skip_requests` requests the engine handles after
    /// we start watching it, counted on `trigger_key`. Every request an
    /// engine serves adds exactly one observation to its time-to-first-token
    /// histogram, so that histogram's `_count` is the natural key.
    ///
    /// **Already-running engines:** if the dashboard attaches to a vLLM that
    /// has already served thousands of requests, we cannot tell which of those
    /// were warmup. The first poll's request count is the initial cursor, and
    /// the session folds only after another `skip_requests` requests arrive.
    /// This excludes one extra request per attach, which is harmless and
    /// keeps the code path uniform.
    ///
    /// **`skip_requests = 0`:** folds from the first poll. Useful as an
    /// override but does not skip any warmup observations — only what an
    /// already-running engine counted before the dashboard saw it.
    pub const fn new(skip_requests: u64, trigger_key: &'static str) -> Self {
        Self {
            skip_requests,
            trigger_key,
        }
    }
}

/// One engine's session with the model it serves. `Warming` until the engine
/// has served the warmup requests since we started watching it; `Active`
/// thereafter, holding the engine's own reading at the last fold.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Session {
    Warming { initial_total: Option<u64> },
    Active { cursor: Cumulative },
}

impl Default for Session {
    fn default() -> Self {
        Session::Warming {
            initial_total: None,
        }
    }
}

/// What one scrape did to a session.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Step {
    /// The session is still skipping warmup requests: nothing was folded.
    pub warming_up: bool,
    /// The session started folding on this scrape.
    pub just_transitioned: bool,
    /// A counter fell: the engine restarted since the previous scrape.
    pub restarted: bool,
}

impl Session {
    /// Take one scrape's reading `now`, and fold into `total` what the engine
    /// counted since the last one. An engine that restarted reads below the
    /// cursor: nothing is folded, the session warms up again, and `total`
    /// keeps what it had.
    pub(crate) fn observe(
        &mut self,
        warmup: &WarmupTracker,
        now: Cumulative,
        total: &mut Cumulative,
    ) -> Step {
        let current_total = now.counter(warmup.trigger_key).unwrap_or(0.0) as u64;

        match self {
            Session::Warming { initial_total } => {
                // First poll captures the cursor; subsequent polls measure
                // progress against it. With `skip_requests = 0` the cursor is
                // captured and the threshold check below starts the session
                // folding in the same poll.
                let initial = *initial_total.get_or_insert(current_total);

                // Counter regression while still warming → engine restarted
                // before we finished warmup. Reset the cursor.
                if current_total < initial {
                    *initial_total = Some(current_total);
                    return Step {
                        warming_up: true,
                        just_transitioned: false,
                        restarted: true,
                    };
                }

                let warming_up = current_total - initial < warmup.skip_requests;
                if !warming_up {
                    *self = Session::Active { cursor: now };
                }
                Step {
                    warming_up,
                    just_transitioned: !warming_up,
                    restarted: false,
                }
            }
            Session::Active { cursor } => {
                if cursor.fell(&now) {
                    // Engine restarted (counter dropped). Re-enter warming
                    // with a fresh cursor so the next `skip_requests` are
                    // treated as warmup.
                    *self = Session::Warming {
                        initial_total: Some(current_total),
                    };
                    return Step {
                        warming_up: true,
                        just_transitioned: false,
                        restarted: true,
                    };
                }

                total.add_since(cursor, &now);
                cursor.advance(now);
                Step {
                    warming_up: false,
                    just_transitioned: false,
                    restarted: false,
                }
            }
        }
    }
}

/// What warmup leaves out of one poll's figures.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Warmup {
    /// The session folds: every figure shows.
    Over,
    /// The session warms up, and the model has retained figures from
    /// earlier sessions. Those show; the rates between two polls are blank.
    Again,
    /// The session warms up and the model has retained nothing yet, being
    /// new on its endpoint or just reset. The figures read off what it
    /// retained are blank as well as the rates, until warmup ends.
    First,
}

impl Warmup {
    /// Whether the engine's session is skipping its warmup requests, which
    /// blanks the rates between two polls. On the wire as `warming_up`.
    pub fn warming_up(self) -> bool {
        self != Warmup::Over
    }

    /// Whether the figures read off what the model retained are blank too.
    pub fn blanks_retained(self) -> bool {
        self == Warmup::First
    }
}

/// Result of observing one scrape. Callers should:
///   1. Use `adjusted` for every cumulative figure: its counters and
///      histograms are what the model has retained, not the engine's own
///      (gauges pass through untouched).
///   2. If `just_transitioned` is true, clear any per-poll state kept from
///      the engine's own readings (previous-counter caches).
///   3. Blank what `warmup` says is blank, and surface
///      `warmup.warming_up()` to the UI.
pub struct WarmupOutput {
    pub warmup: Warmup,
    pub just_transitioned: bool,
    pub adjusted: ParsedMetrics,
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The vLLM trigger key, which most tests below are written against.
    const TRIGGER_COUNT_KEY: &str = "vllm_time_to_first_token_seconds_count";
    const TOKENS: &str = "vllm_generation_tokens_total";
    const TTFT: &str = "vllm_time_to_first_token_seconds";

    fn reading(counters: &[(&str, f64)], histograms: &[(&str, &[(f64, f64)])]) -> Cumulative {
        Cumulative::of(&ParsedMetrics {
            counters: counters.iter().map(|(k, v)| (k.to_string(), *v)).collect(),
            histograms: histograms
                .iter()
                .map(|(k, v)| (k.to_string(), v.to_vec()))
                .collect(),
            ..ParsedMetrics::default()
        })
    }

    struct Watched {
        warmup: WarmupTracker,
        session: Session,
        total: Cumulative,
    }

    impl Watched {
        fn skipping(skip_requests: u64, trigger_key: &'static str) -> Self {
            Self {
                warmup: WarmupTracker::new(skip_requests, trigger_key),
                session: Session::default(),
                total: Cumulative::default(),
            }
        }

        fn observe(&mut self, counters: &[(&str, f64)]) -> Step {
            self.session
                .observe(&self.warmup, reading(counters, &[]), &mut self.total)
        }
    }

    #[test]
    fn the_first_poll_starts_warmup_and_folds_nothing() {
        let mut w = Watched::skipping(1, TRIGGER_COUNT_KEY);
        let step = w.observe(&[(TRIGGER_COUNT_KEY, 0.0), (TOKENS, 40.0)]);
        assert!(step.warming_up);
        assert!(!step.just_transitioned);
        assert_eq!(w.total, Cumulative::default());
    }

    #[test]
    fn the_warmup_requests_stay_out_of_what_is_folded() {
        let mut w = Watched::skipping(1, TRIGGER_COUNT_KEY);
        let ttft = |fast: f64, slow: f64| -> Vec<(f64, f64)> {
            vec![
                (0.05, fast),
                (5.0, fast + slow),
                (f64::INFINITY, fast + slow),
            ]
        };
        let mut observe = |requests: f64, tokens: f64, buckets: Vec<(f64, f64)>| {
            let now = reading(
                &[(TRIGGER_COUNT_KEY, requests), (TOKENS, tokens)],
                &[(TTFT, &buckets)],
            );
            w.session.observe(&w.warmup, now, &mut w.total)
        };

        assert!(observe(0.0, 0.0, ttft(0.0, 0.0)).warming_up);
        // The slow first request ends warmup.
        let ended = observe(1.0, 50.0, ttft(0.0, 1.0));
        assert!(!ended.warming_up);
        assert!(ended.just_transitioned);
        // Steady state: 100 fast requests.
        let steady = observe(101.0, 10_050.0, ttft(100.0, 1.0));
        assert!(!steady.warming_up);
        assert!(!steady.just_transitioned);

        assert_eq!(
            w.total,
            reading(
                &[(TRIGGER_COUNT_KEY, 100.0), (TOKENS, 10_000.0)],
                &[(TTFT, &ttft(100.0, 0.0))],
            )
        );
    }

    #[test]
    fn a_restart_while_warming_restarts_the_count_of_warmup_requests() {
        let mut w = Watched::skipping(3, TRIGGER_COUNT_KEY);
        w.observe(&[(TRIGGER_COUNT_KEY, 10.0)]);
        // Restart while still warming: the count drops below the cursor.
        assert!(w.observe(&[(TRIGGER_COUNT_KEY, 0.0)]).restarted);
        // Two requests on the new engine are not three.
        assert!(w.observe(&[(TRIGGER_COUNT_KEY, 2.0)]).warming_up);
        assert!(w.observe(&[(TRIGGER_COUNT_KEY, 3.0)]).just_transitioned);
    }

    #[test]
    fn a_restart_keeps_what_was_folded_and_warms_up_again() {
        let mut w = Watched::skipping(1, TRIGGER_COUNT_KEY);
        w.observe(&[(TRIGGER_COUNT_KEY, 5.0), (TOKENS, 500.0)]);
        w.observe(&[(TRIGGER_COUNT_KEY, 6.0), (TOKENS, 600.0)]);
        w.observe(&[(TRIGGER_COUNT_KEY, 9.0), (TOKENS, 900.0)]);

        // Restart: the counters drop.
        let restarted = w.observe(&[(TRIGGER_COUNT_KEY, 0.0), (TOKENS, 0.0)]);
        assert!(restarted.restarted);
        assert!(restarted.warming_up);
        assert_eq!(w.total.counter(TOKENS), Some(300.0));

        // The new engine's first request is warmup again; the next counts.
        let warmed = w.observe(&[(TRIGGER_COUNT_KEY, 1.0), (TOKENS, 80.0)]);
        assert!(warmed.just_transitioned);
        w.observe(&[(TRIGGER_COUNT_KEY, 3.0), (TOKENS, 280.0)]);
        assert_eq!(w.total.counter(TOKENS), Some(500.0));
        assert_eq!(w.total.counter(TRIGGER_COUNT_KEY), Some(5.0));
    }

    #[test]
    fn any_fallen_counter_is_a_restart() {
        let mut w = Watched::skipping(0, TRIGGER_COUNT_KEY);
        w.observe(&[(TRIGGER_COUNT_KEY, 5.0), (TOKENS, 500.0)]);
        let step = w.observe(&[(TRIGGER_COUNT_KEY, 7.0), (TOKENS, 10.0)]);
        assert!(step.restarted);
        assert_eq!(w.total, Cumulative::default());
    }

    #[test]
    fn skipping_no_request_folds_from_the_first_poll() {
        let mut w = Watched::skipping(0, TRIGGER_COUNT_KEY);
        let step = w.observe(&[(TRIGGER_COUNT_KEY, 5.0), (TOKENS, 500.0)]);
        assert!(!step.warming_up);
        assert!(step.just_transitioned);
        // What the engine counted before the dashboard saw it stays out.
        w.observe(&[(TRIGGER_COUNT_KEY, 6.0), (TOKENS, 620.0)]);
        assert_eq!(w.total.counter(TOKENS), Some(120.0));
    }

    #[test]
    fn a_resumed_session_counts_what_the_engine_served_meanwhile() {
        let warmup = WarmupTracker::new(1, TRIGGER_COUNT_KEY);
        let mut total = reading(&[(TOKENS, 300.0)], &[]);
        let mut session = Session::Active {
            cursor: reading(&[(TRIGGER_COUNT_KEY, 9.0), (TOKENS, 900.0)], &[]),
        };

        let step = session.observe(
            &warmup,
            reading(&[(TRIGGER_COUNT_KEY, 12.0), (TOKENS, 1250.0)], &[]),
            &mut total,
        );

        assert!(!step.warming_up);
        assert!(!step.just_transitioned);
        assert_eq!(total.counter(TOKENS), Some(650.0));
    }

    #[test]
    fn warmup_ends_on_the_trigger_key_the_adapter_names() {
        const SGLANG_KEY: &str = "sglang_time_to_first_token_seconds_count";
        let mut w = Watched::skipping(1, SGLANG_KEY);
        assert!(w.observe(&[(SGLANG_KEY, 3.0)]).warming_up);
        let step = w.observe(&[(SGLANG_KEY, 4.0)]);
        assert!(!step.warming_up);
        assert!(step.just_transitioned);

        // The same scrapes against a session watching vLLM's key read as no
        // requests at all, and never leave warmup — the bug this guards.
        let mut wrong = Watched::skipping(1, TRIGGER_COUNT_KEY);
        for count in [3.0, 4.0, 50.0] {
            assert!(wrong.observe(&[(SGLANG_KEY, count)]).warming_up);
        }
    }
}
