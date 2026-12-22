//! Shared application state managed by Tauri.

use crate::dirs::AppDirs;
use crate::flags::ShellFlags;
use crate::power::ActivityGuard;
use crate::prefs::PrefsStore;
use crate::supervisor::EngineSupervisor;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Condvar, Mutex};
use tauri_plugin_updater::Update;

/// Renderer -> shell ack for the quit flush. The shell waits for this after
/// emitting `shell:closing` so graph/Studio/prefs writes reach the engine
/// before the engines are shut down.
#[derive(Default)]
pub struct CloseGate {
    ready: Mutex<bool>,
    wake: Condvar,
}

impl CloseGate {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn mark_ready(&self) {
        let mut ready = self
            .ready
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *ready = true;
        self.wake.notify_all();
    }

    /// Arm a fresh handshake before `shell:closing` is emitted so an earlier
    /// stray ack cannot satisfy a later quit.
    pub fn arm(&self) {
        let mut ready = self
            .ready
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *ready = false;
    }

    /// Wait for `mark_ready`, returning true when acknowledged in time.
    pub fn wait(&self, timeout: std::time::Duration) -> bool {
        let deadline = std::time::Instant::now() + timeout;
        let mut ready = self
            .ready
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        loop {
            if *ready {
                return true;
            }
            let now = std::time::Instant::now();
            if now >= deadline {
                return false;
            }
            let (guard, result) = self
                .wake
                .wait_timeout(ready, deadline - now)
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            ready = guard;
            if result.timed_out() && !*ready {
                return false;
            }
        }
    }
}

#[derive(Default)]
pub struct UpdaterRuntime {
    pub update: Mutex<Option<Update>>,
    pub bytes: Mutex<Option<Vec<u8>>>,
}

pub struct AppState {
    pub flags: ShellFlags,
    pub dirs: AppDirs,
    pub prefs: Arc<PrefsStore>,
    pub supervisor: Arc<EngineSupervisor>,
    /// Held for the app lifetime (macOS `NSProcessInfo` activity; no-op elsewhere).
    pub _power: ActivityGuard,
    pub updater: UpdaterRuntime,
    /// Initial launch path waiting for the first page load.
    pub pending_open: Mutex<Option<String>>,
    /// First close/exit request claimed the quit handshake (prevents the close
    /// event once, never loops).
    pub closing_started: AtomicBool,
    /// Guards spawning exactly one cleanup thread.
    pub cleanup_started: AtomicBool,
    /// Renderer acknowledgement that its quit-time writes finished.
    pub close_gate: CloseGate,
    /// Set once prefs are flushed and engines are shut down; lets the next
    /// `ExitRequested` through.
    pub cleanup_done: AtomicBool,
}

impl AppState {
    pub fn take_pending_open(&self) -> Option<String> {
        self.pending_open
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take()
    }
}

#[cfg(test)]
mod tests {
    use super::CloseGate;
    use std::sync::Arc;
    use std::thread;
    use std::time::Duration;

    #[test]
    fn close_gate_times_out_when_unacknowledged() {
        let gate = CloseGate::new();
        assert!(!gate.wait(Duration::from_millis(20)));
    }

    #[test]
    fn close_gate_wakes_on_renderer_ack() {
        let gate = Arc::new(CloseGate::new());
        let waiter = Arc::clone(&gate);
        let handle = thread::spawn(move || waiter.wait(Duration::from_secs(2)));
        thread::sleep(Duration::from_millis(20));
        gate.mark_ready();
        assert!(handle.join().unwrap());
        // Repeat waits stay ready.
        assert!(gate.wait(Duration::from_millis(1)));
        // Arming a new handshake clears the prior acknowledgement.
        gate.arm();
        assert!(!gate.wait(Duration::from_millis(20)));
    }
}
