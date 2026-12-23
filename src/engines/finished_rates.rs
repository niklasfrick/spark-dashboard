//! Token rates from counters that move only when a request finishes, as
//! TensorRT-LLM's and SGLang's do, and TensorFold's where it publishes no
//! scheduler counters: the tokens a poll sees finish are read over the time their
//! requests were in service, not over the poll.

use std::collections::VecDeque;
use std::time::Instant;

/// How far back the token rates look: a request that spent longer in the
/// engine is taken to have spent an hour.
const HORIZON_SECS: f64 = 3600.0;

/// What a scrape says of the requests that have finished, each counter
/// read as zero where the scrape lacks it: their generation and prompt
/// tokens, and the seconds they were in service, the queue left out where
/// the scrape can tell it, with their count.
#[derive(Debug, Default, Clone, Copy, PartialEq)]
pub(super) struct Finished {
    pub(super) generation: f64,
    pub(super) prompt: f64,
    pub(super) service_seconds: f64,
    pub(super) requests: f64,
}

/// The token counters, as a poll reads them.
#[derive(Debug, Default, Clone, Copy, PartialEq)]
struct Tokens {
    generation: f64,
    prompt: f64,
}

/// A poll that saw requests finish.
#[derive(Debug, Clone, Copy)]
struct Finish {
    /// Seconds since the first poll.
    at: f64,
    tokens: Tokens,
    /// The serving time the finishes up to this one added, in seconds.
    served: f64,
}

/// The live rates a finish read, which the polls after it read until a
/// finish replaces them or they end.
#[derive(Debug, Clone, Copy)]
struct Held {
    generation: f64,
    prompt: f64,
    /// When the finish was read, in seconds since the first poll.
    at: f64,
    /// How long after `at` the rates end where the scrape cannot say
    /// whether requests still run: the span the finished requests ran over,
    /// and a poll, since a finish is read up to a poll late.
    lasts: f64,
}

/// One poll's token rates.
#[derive(Debug, Default, Clone, Copy, PartialEq)]
pub(super) struct TokenRates {
    pub(super) generation: Option<f64>,
    pub(super) prompt: Option<f64>,
    /// The poll's part in the mean rates: the rates of the tokens that
    /// finished over the serving time they add, and that time in seconds.
    pub(super) mean_generation: Option<f64>,
    pub(super) mean_prompt: Option<f64>,
    pub(super) serving_seconds: f64,
}

/// Token rates from counters that move only when a request finishes.
///
/// The requests a poll sees finish ran over a span that ends now, as long
/// as their mean time in service. When several finished that cannot all
/// have run at once, as long as they took together, up to the time since
/// the last poll. A poll adds to the serving time what its span adds to the
/// spans before it, so that time requests share counts once.
///
/// The mean rates are the tokens a poll saw finish over the serving time it
/// added. The live rates are the tokens that finished since the span began
/// over the serving time added since: what the engine served while those
/// requests ran, whoever ran beside them.
///
/// A poll reads a finish up to a poll late, so a finish read less than a
/// poll after the span began may have happened before it: the last request
/// of a client that sends one after another did, and so did the request
/// whose slot a queued one took. Its tokens are not counted in the span.
/// Nor is an overlap with the last finish shorter than a poll taken for
/// time the requests shared, while such overlaps add up to less than a
/// poll (`lag`).
///
/// A poll that sees nothing finish reads the live rates of the last finish
/// (`held`) while requests still run, not zero. Where the scrape says
/// whether any run or wait (`busy`), they end once none do; elsewhere they
/// end when no finish has come for as long as the last one's requests ran.
#[derive(Debug, Default)]
pub(super) struct FinishedRates {
    origin: Option<Instant>,
    /// When the last poll was, in seconds since the first.
    polled: f64,
    /// The seconds the finished requests were in service and their count,
    /// at the newest of `finishes`.
    ran: (f64, f64),
    /// The polls that saw requests finish, oldest first, after the first
    /// poll; from the newest one at least `HORIZON_SECS` old.
    finishes: VecDeque<Finish>,
    /// The disjoint spans the finished requests ran over, oldest first.
    serving: Vec<(f64, f64)>,
    /// The seconds of overlap not taken for shared time, less the pauses
    /// in serving since: how long before its poll the last finish happened
    /// if those requests ran one after another. Never more than a poll.
    lag: f64,
    /// The live rates of the last finish, until they end.
    held: Option<Held>,
}

impl FinishedRates {
    /// Leaves out the requests that finished without a token, and their
    /// seconds, so that the next finish is not read over them. Call it before
    /// `observe`, and only for an engine whose scrape never holds a request
    /// before its tokens: elsewhere those tokens may still come.
    pub(super) fn skip_tokenless(&mut self, finished: Finished) {
        if self
            .finishes
            .back()
            .is_some_and(|last| last.tokens.generation == finished.generation)
        {
            self.ran = (finished.service_seconds, finished.requests);
        }
    }

    /// `busy`: whether requests run or wait, where the scrape can say.
    pub(super) fn observe(
        &mut self,
        finished: Finished,
        busy: Option<bool>,
        now: Instant,
    ) -> TokenRates {
        let tokens = Tokens {
            generation: finished.generation,
            prompt: finished.prompt,
        };
        let ran = (finished.service_seconds, finished.requests);
        let at = now
            .duration_since(*self.origin.get_or_insert(now))
            .as_secs_f64();
        let poll = at - std::mem::replace(&mut self.polled, at);
        let Some(&last) = self.finishes.back() else {
            self.ran = ran;
            self.finishes.push_back(Finish {
                at,
                tokens,
                served: 0.0,
            });
            return TokenRates::default();
        };
        let finished = Tokens {
            generation: tokens.generation - last.tokens.generation,
            prompt: tokens.prompt - last.tokens.prompt,
        };
        let (seconds, requests) = (ran.0 - self.ran.0, ran.1 - self.ran.1);
        // Tokens whose requests the histograms do not hold yet wait for the
        // poll that reads them.
        if finished == Tokens::default() || seconds <= 0.0 || requests <= 0.0 {
            self.held = self.held.filter(|held| match busy {
                Some(busy) => busy,
                None => at - held.at <= held.lasts,
            });
            return TokenRates {
                generation: Some(self.held.map_or(0.0, |held| held.generation)),
                prompt: Some(self.held.map_or(0.0, |held| held.prompt)),
                ..TokenRates::default()
            };
        }
        self.ran = ran;

        let span = seconds
            .min((seconds / requests).max(poll))
            .min(HORIZON_SECS);
        let start = at - span;
        let overlap = self.serving.last().map_or(0.0, |&(_, end)| end - start);
        let (mut from, mut shared) = (start, 0.0);
        if overlap > 0.0 && self.lag + overlap <= poll {
            self.lag += overlap;
            from = self.serving.pop().map_or(start, |(begin, _)| begin);
        } else {
            self.lag = (self.lag + overlap.min(0.0)).max(0.0);
            while let Some(&(begin, end)) = self.serving.last().filter(|&&(_, end)| end >= start) {
                shared += end - begin.max(start);
                from = from.min(begin);
                self.serving.pop();
            }
        }
        self.serving.push((from, at));
        let added = span - shared;
        let served = last.served + added;
        let base = self
            .finishes
            .iter()
            .rev()
            .find(|finish| finish.at <= start + poll)
            .map_or(self.finishes[0], |finish| *finish);

        self.finishes.push_back(Finish { at, tokens, served });
        let horizon = at - HORIZON_SECS;
        while self
            .finishes
            .get(1)
            .is_some_and(|finish| finish.at <= horizon)
        {
            self.finishes.pop_front();
        }
        self.serving.retain(|&(_, end)| end >= horizon);

        let held = Held {
            generation: (tokens.generation - base.tokens.generation) / (served - base.served),
            prompt: (tokens.prompt - base.tokens.prompt) / (served - base.served),
            at,
            lasts: span + poll,
        };
        self.held = Some(held);
        TokenRates {
            generation: Some(held.generation),
            prompt: Some(held.prompt),
            mean_generation: Some(finished.generation / added),
            mean_prompt: Some(finished.prompt / added),
            serving_seconds: added,
        }
    }
}
