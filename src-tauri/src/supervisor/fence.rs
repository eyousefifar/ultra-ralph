//! Crash fence ported from `app/src/main/run-host-lifecycle.ts`.
//!
//! At most `CRASH_LOOP_LIMIT` restarts inside `CRASH_LOOP_WINDOW`; the next
//! crash trips the fence. Backoff is 0 / 250 / 500 / 1000 / 2000 ms (capped).

use std::time::{Duration, Instant};

pub const CRASH_LOOP_LIMIT: usize = 3;
pub const CRASH_LOOP_WINDOW: Duration = Duration::from_secs(30);
pub const BACKOFF_BASE_MS: u64 = 250;
pub const BACKOFF_CAP_MS: u64 = 2_000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FenceDecision {
    Restart { delay_ms: u64, generation: u64 },
    Fenced { generation: u64 },
}

#[derive(Debug, Default, Clone)]
pub struct CrashFence {
    crashes: Vec<Instant>,
    generation: u64,
}

impl CrashFence {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn generation(&self) -> u64 {
        self.generation
    }

    pub fn recent_count(&self, now: Instant) -> usize {
        self.crashes
            .iter()
            .filter(|t| now.saturating_duration_since(**t) < CRASH_LOOP_WINDOW)
            .count()
    }

    fn prune(&mut self, now: Instant) {
        self.crashes
            .retain(|t| now.saturating_duration_since(*t) < CRASH_LOOP_WINDOW);
    }

    /// Record one crash or startup failure and decide whether to restart.
    /// Mirrors `createRunHostLifecycle().onHostExit`: the decision is based on
    /// crashes already inside the window before this one is recorded.
    pub fn record_crash(&mut self, now: Instant) -> FenceDecision {
        self.prune(now);
        let previous = self.crashes.len();
        self.generation = self.generation.wrapping_add(1);
        let generation = self.generation;
        self.crashes.push(now);
        self.prune(now);
        if previous >= CRASH_LOOP_LIMIT {
            FenceDecision::Fenced { generation }
        } else {
            FenceDecision::Restart {
                delay_ms: restart_delay_ms(previous),
                generation,
            }
        }
    }

    pub fn reset(&mut self) {
        self.crashes.clear();
    }
}

/// Capped exponential backoff: 0, 250, 500, 1000, 2000, 2000... ms.
pub fn restart_delay_ms(previous_crashes_in_window: usize) -> u64 {
    if previous_crashes_in_window == 0 {
        return 0;
    }
    let exponent = (previous_crashes_in_window - 1).min(16) as u32;
    BACKOFF_BASE_MS
        .saturating_mul(1u64 << exponent)
        .min(BACKOFF_CAP_MS)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backoff_is_capped_exponential() {
        assert_eq!(restart_delay_ms(0), 0);
        assert_eq!(restart_delay_ms(1), 250);
        assert_eq!(restart_delay_ms(2), 500);
        assert_eq!(restart_delay_ms(3), 1000);
        assert_eq!(restart_delay_ms(4), 2000);
        assert_eq!(restart_delay_ms(5), 2000);
        assert_eq!(restart_delay_ms(100), 2000);
    }

    #[test]
    fn restarts_three_times_then_fences_on_fourth_crash() {
        let mut fence = CrashFence::new();
        let t0 = Instant::now();
        assert_eq!(
            fence.record_crash(t0),
            FenceDecision::Restart { delay_ms: 0, generation: 1 }
        );
        assert_eq!(
            fence.record_crash(t0 + Duration::from_secs(1)),
            FenceDecision::Restart { delay_ms: 250, generation: 2 }
        );
        assert_eq!(
            fence.record_crash(t0 + Duration::from_secs(2)),
            FenceDecision::Restart { delay_ms: 500, generation: 3 }
        );
        assert_eq!(
            fence.record_crash(t0 + Duration::from_secs(3)),
            FenceDecision::Fenced { generation: 4 }
        );
    }

    #[test]
    fn crashes_outside_the_window_are_forgotten() {
        let mut fence = CrashFence::new();
        let t0 = Instant::now();
        fence.record_crash(t0);
        fence.record_crash(t0 + Duration::from_secs(1));
        fence.record_crash(t0 + Duration::from_secs(2));
        // At exactly 30s the t0 crash is outside the window; t0+1s and t0+2s
        // remain, so this is the third crash in the window -> 500 ms backoff.
        let decision = fence.record_crash(t0 + CRASH_LOOP_WINDOW);
        assert_eq!(
            decision,
            FenceDecision::Restart { delay_ms: 500, generation: 4 }
        );
    }

    #[test]
    fn recent_count_prunes_and_reset_clears() {
        let mut fence = CrashFence::new();
        let t0 = Instant::now();
        fence.record_crash(t0);
        fence.record_crash(t0 + Duration::from_secs(5));
        assert_eq!(fence.recent_count(t0 + Duration::from_secs(10)), 2);
        assert_eq!(fence.recent_count(t0 + Duration::from_secs(40)), 0);
        fence.reset();
        assert_eq!(fence.recent_count(t0), 0);
    }
}
