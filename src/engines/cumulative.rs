//! What an engine counts up, and the arithmetic on it.

use super::prometheus::ParsedMetrics;
use std::collections::BTreeMap;

/// Counters and cumulative histogram buckets under the names the engine
/// gives them. Ordered maps, so one state always encodes to the same bytes.
#[derive(Clone, Debug, Default, PartialEq, serde::Serialize, serde::Deserialize)]
pub(crate) struct Cumulative {
    #[serde(default)]
    counters: BTreeMap<String, f64>,
    #[serde(default)]
    histograms: BTreeMap<String, Buckets>,
}

/// In the retention file the `+Inf` bound is `null`, which JSON has a spelling for.
#[derive(Clone, Debug, Default, PartialEq)]
struct Buckets(Vec<(f64, f64)>);

impl serde::Serialize for Buckets {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_seq(
            self.0
                .iter()
                .map(|&(le, count)| (le.is_finite().then_some(le), count)),
        )
    }
}

impl<'de> serde::Deserialize<'de> for Buckets {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let pairs = Vec::<(Option<f64>, f64)>::deserialize(deserializer)?;
        Ok(Buckets(
            pairs
                .into_iter()
                .map(|(le, count)| (le.unwrap_or(f64::INFINITY), count))
                .collect(),
        ))
    }
}

impl Buckets {
    fn same_bounds(&self, bounds: &[(f64, f64)]) -> bool {
        self.0.len() == bounds.len()
            && self
                .0
                .iter()
                .zip(bounds)
                .all(|((a, _), (b, _))| a == b || (a.is_infinite() && b.is_infinite()))
    }

    fn fell(&self, now: &Buckets) -> bool {
        self.0
            .iter()
            .zip(&now.0)
            .any(|((_, then), (_, now))| now < then)
    }

    /// What `self` counted beyond `earlier`, bucket for bucket. Always a
    /// valid cumulative histogram, even across a restart that went unseen.
    fn since(&self, earlier: &Buckets) -> Buckets {
        let mut gain: Vec<(f64, f64)> = self
            .0
            .iter()
            .zip(&earlier.0)
            .map(|(&(le, now), &(_, then))| (le, (now - then).max(0.0)))
            .collect();
        let mut above = f64::INFINITY;
        for (_, count) in gain.iter_mut().rev() {
            *count = count.min(above);
            above = *count;
        }
        Buckets(gain)
    }

    fn add(&mut self, gain: &Buckets) {
        for ((_, count), (_, more)) in self.0.iter_mut().zip(&gain.0) {
            *count += more;
        }
    }
}

impl Cumulative {
    /// The cumulative part of a scrape. A value that is not finite is left out.
    pub(crate) fn of(scrape: &ParsedMetrics) -> Self {
        let counters = scrape
            .counters
            .iter()
            .filter(|(_, value)| value.is_finite())
            .map(|(name, value)| (name.clone(), *value))
            .collect();
        let histograms = scrape
            .histograms
            .iter()
            .filter(|(_, buckets)| {
                buckets
                    .iter()
                    .all(|(le, count)| !le.is_nan() && count.is_finite())
            })
            .map(|(name, buckets)| (name.clone(), Buckets(buckets.clone())))
            .collect();
        Self {
            counters,
            histograms,
        }
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.counters.is_empty() && self.histograms.is_empty()
    }

    /// One counter's value; `None` when this reading has no such counter.
    pub(crate) fn counter(&self, name: &str) -> Option<f64> {
        self.counters.get(name).copied()
    }

    /// Whether any counter or histogram bucket of `now` is below its value
    /// here.
    pub(crate) fn fell(&self, now: &Cumulative) -> bool {
        let counter_fell = now
            .counters
            .iter()
            .any(|(name, value)| self.counters.get(name).is_some_and(|last| value < last));
        let bucket_fell = now.histograms.iter().any(|(name, buckets)| {
            self.histograms
                .get(name)
                .is_some_and(|last| buckets.same_bounds(&last.0) && last.fell(buckets))
        });
        counter_fell || bucket_fell
    }

    /// Add what the engine counted between the readings `cursor` and `now`.
    ///
    /// A counter or histogram `cursor` does not have counts in full. A
    /// histogram whose bounds changed between `cursor` and `now` adds nothing.
    /// One whose bounds differ from what is accumulated here replaces it.
    pub(crate) fn add_since(&mut self, cursor: &Cumulative, now: &Cumulative) {
        for (name, value) in &now.counters {
            let gain = (value - cursor.counters.get(name).unwrap_or(&0.0)).max(0.0);
            *self.counters.entry(name.clone()).or_insert(0.0) += gain;
        }
        for (name, buckets) in &now.histograms {
            let gain = match cursor.histograms.get(name) {
                None => buckets.clone(),
                Some(last) if buckets.same_bounds(&last.0) => buckets.since(last),
                Some(_) => continue,
            };
            match self.histograms.get_mut(name) {
                Some(total) if total.same_bounds(&gain.0) => total.add(&gain),
                _ => {
                    self.histograms.insert(name.clone(), gain);
                }
            }
        }
    }

    /// Move this cursor on to the reading `now`. A counter `now` leaves out
    /// keeps its last value here.
    pub(crate) fn advance(&mut self, now: Cumulative) {
        self.counters.extend(now.counters);
        self.histograms.extend(now.histograms);
    }

    /// `scrape` with each cumulative value replaced by the one accumulated
    /// here, and zero where nothing is. The result has exactly the counters
    /// and histograms the scrape has, each histogram on the scrape's bounds.
    /// Gauges pass through untouched; `counter_series` is left empty.
    pub(crate) fn in_place_of(&self, scrape: &ParsedMetrics) -> ParsedMetrics {
        let counters = scrape
            .counters
            .keys()
            .map(|name| (name.clone(), self.counter(name).unwrap_or(0.0)))
            .collect();
        let histograms = scrape
            .histograms
            .iter()
            .map(|(name, bounds)| {
                let buckets = match self.histograms.get(name) {
                    Some(total) if total.same_bounds(bounds) => total.0.clone(),
                    _ => bounds.iter().map(|&(le, _)| (le, 0.0)).collect(),
                };
                (name.clone(), buckets)
            })
            .collect();
        ParsedMetrics {
            gauges: scrape.gauges.clone(),
            counters,
            counter_series: Default::default(),
            histograms,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reading(counters: &[(&str, f64)], histograms: &[(&str, &[(f64, f64)])]) -> Cumulative {
        Cumulative::of(&scrape(counters, histograms))
    }

    fn scrape(counters: &[(&str, f64)], histograms: &[(&str, &[(f64, f64)])]) -> ParsedMetrics {
        ParsedMetrics {
            counters: counters.iter().map(|(k, v)| (k.to_string(), *v)).collect(),
            histograms: histograms
                .iter()
                .map(|(k, v)| (k.to_string(), v.to_vec()))
                .collect(),
            ..ParsedMetrics::default()
        }
    }

    const INF: f64 = f64::INFINITY;

    #[test]
    fn the_gain_between_two_readings_adds_onto_what_is_accumulated() {
        let mut total = reading(&[("tokens", 40.0)], &[("ttft", &[(0.5, 3.0), (INF, 4.0)])]);
        let cursor = reading(
            &[("tokens", 100.0)],
            &[("ttft", &[(0.5, 10.0), (INF, 12.0)])],
        );
        let now = reading(
            &[("tokens", 130.0)],
            &[("ttft", &[(0.5, 15.0), (INF, 18.0)])],
        );

        total.add_since(&cursor, &now);

        assert_eq!(
            total,
            reading(&[("tokens", 70.0)], &[("ttft", &[(0.5, 8.0), (INF, 10.0)])])
        );
    }

    #[test]
    fn a_counter_that_appeared_since_the_cursor_is_new_in_full() {
        let mut total = Cumulative::default();
        total.add_since(&reading(&[], &[]), &reading(&[("drafts", 7.0)], &[]));
        assert_eq!(total.counter("drafts"), Some(7.0));
    }

    #[test]
    fn a_fallen_counter_reads_as_a_restart_whatever_the_others_did() {
        let last = reading(&[("requests", 10.0), ("tokens", 500.0)], &[]);
        assert!(last.fell(&reading(&[("requests", 12.0), ("tokens", 3.0)], &[])));
        assert!(!last.fell(&reading(&[("requests", 12.0), ("tokens", 500.0)], &[])));
        assert!(!last.fell(&reading(&[("drafts", 0.0)], &[])));
    }

    #[test]
    fn a_fallen_bucket_reads_as_a_restart_the_counters_have_outgrown() {
        let last = reading(
            &[("ttft_count", 12.0)],
            &[("ttft", &[(0.5, 10.0), (INF, 12.0)])],
        );
        let outgrown = reading(
            &[("ttft_count", 30.0)],
            &[("ttft", &[(0.5, 4.0), (INF, 30.0)])],
        );
        assert!(last.fell(&outgrown));
        let grown = reading(
            &[("ttft_count", 30.0)],
            &[("ttft", &[(0.5, 11.0), (INF, 30.0)])],
        );
        assert!(!last.fell(&grown));
        let recut = reading(
            &[("ttft_count", 30.0)],
            &[("ttft", &[(0.1, 1.0), (INF, 30.0)])],
        );
        assert!(!last.fell(&recut));
    }

    #[test]
    fn what_a_histogram_gained_is_itself_a_histogram() {
        let mut total = Cumulative::default();
        let cursor = reading(&[], &[("ttft", &[(0.1, 0.0), (0.5, 10.0), (INF, 10.0)])]);
        let now = reading(&[], &[("ttft", &[(0.1, 9.0), (0.5, 10.0), (INF, 13.0)])]);

        total.add_since(&cursor, &now);

        assert_eq!(
            total,
            reading(&[], &[("ttft", &[(0.1, 0.0), (0.5, 0.0), (INF, 3.0)])])
        );
    }

    #[test]
    fn a_counter_missing_from_one_scrape_is_not_counted_twice() {
        let mut total = Cumulative::default();
        let mut cursor = reading(&[("requests", 10.0), ("drafts", 4.0)], &[]);

        for now in [
            reading(&[("requests", 11.0)], &[]),
            reading(&[("requests", 12.0), ("drafts", 6.0)], &[]),
        ] {
            total.add_since(&cursor, &now);
            cursor.advance(now);
        }

        assert_eq!(total.counter("requests"), Some(2.0));
        assert_eq!(total.counter("drafts"), Some(2.0));
    }

    #[test]
    fn a_histogram_on_new_bounds_starts_its_distribution_over() {
        let mut total = reading(&[], &[("ttft", &[(0.5, 8.0), (INF, 9.0)])]);
        let cursor = reading(&[], &[("ttft", &[(0.1, 0.0), (1.0, 0.0), (INF, 0.0)])]);
        let now = reading(&[], &[("ttft", &[(0.1, 2.0), (1.0, 5.0), (INF, 5.0)])]);

        total.add_since(&cursor, &now);

        assert_eq!(
            total,
            reading(&[], &[("ttft", &[(0.1, 2.0), (1.0, 5.0), (INF, 5.0)])])
        );
    }

    #[test]
    fn a_histogram_whose_bounds_changed_between_two_readings_adds_nothing() {
        let before = reading(&[], &[("ttft", &[(0.5, 8.0), (INF, 9.0)])]);
        let mut total = before.clone();
        let now = reading(&[], &[("ttft", &[(0.1, 2.0), (INF, 5.0)])]);

        total.add_since(&before, &now);

        assert_eq!(total, before);
    }

    #[test]
    fn the_accumulation_stands_in_for_exactly_what_the_scrape_carries() {
        let total = reading(
            &[("tokens", 70.0), ("gone", 5.0)],
            &[("ttft", &[(0.5, 8.0), (INF, 10.0)])],
        );
        let mut now = scrape(
            &[("tokens", 9000.0), ("drafts", 3.0)],
            &[
                ("ttft", &[(0.5, 900.0), (INF, 950.0)]),
                ("e2e", &[(1.0, 4.0), (INF, 4.0)]),
            ],
        );
        now.gauges.insert("running".to_string(), Vec::new());

        let view = total.in_place_of(&now);

        assert_eq!(view.counters.get("tokens"), Some(&70.0));
        assert_eq!(view.counters.get("drafts"), Some(&0.0));
        assert_eq!(view.counters.get("gone"), None);
        assert_eq!(view.histograms["ttft"], vec![(0.5, 8.0), (INF, 10.0)]);
        assert_eq!(view.histograms["e2e"], vec![(1.0, 0.0), (INF, 0.0)]);
        assert!(view.gauges.contains_key("running"));
    }

    #[test]
    fn a_value_that_is_not_finite_is_left_out_of_a_reading() {
        let now = reading(
            &[("tokens", f64::NAN), ("requests", 3.0)],
            &[("ttft", &[(0.5, f64::INFINITY), (INF, 2.0)])],
        );
        assert_eq!(now, reading(&[("requests", 3.0)], &[]));
    }

    #[test]
    fn the_infinite_bound_survives_json() {
        let total = reading(&[("tokens", 70.5)], &[("ttft", &[(0.5, 8.0), (INF, 10.0)])]);
        let json = serde_json::to_string(&total).expect("serializes");
        assert!(json.contains("[null,10.0]"), "{json}");
        assert_eq!(
            serde_json::from_str::<Cumulative>(&json).expect("parses"),
            total
        );
    }
}
