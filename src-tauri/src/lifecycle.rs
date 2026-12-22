//! Window-close / quit handshake.
//!
//! First close or quit request: prevent it, emit `shell:closing`, wait for the
//! renderer to finish its prefs/graph/Studio/chat writes and acknowledge
//! (`shell_close_ready`), then flush prefs, shut down both engines (HTTP
//! shutdown -> SIGTERM -> SIGKILL with timeouts), mark cleanup done and exit.
//! If no renderer answers, cleanup proceeds after the handshake timeout.
//! Subsequent close requests are not prevented; the cleanup is guarded by an
//! `AtomicBool` latch so there is no prevent-close loop and no duplicate
//! cleanup thread.

use crate::events::EVENT_CLOSING;
use crate::state::AppState;
use std::sync::atomic::Ordering;
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, Runtime};

pub const CLOSE_HANDSHAKE_WAIT: Duration = Duration::from_millis(3_000);

pub fn handle_close_requested<R: Runtime>(app: &AppHandle<R>, api: &tauri::CloseRequestApi) {
    let state = app.state::<AppState>();
    if state.cleanup_done.load(Ordering::SeqCst) {
        return;
    }
    // Keep the window alive for the whole handshake: a second close click must
    // not destroy the webview before its writes are acknowledged.
    api.prevent_close();
    if !state.closing_started.swap(true, Ordering::SeqCst) {
        begin_cleanup(app);
    }
}

pub fn handle_exit_requested<R: Runtime>(app: &AppHandle<R>, api: &tauri::ExitRequestApi) {
    let state = app.state::<AppState>();
    if state.cleanup_done.load(Ordering::SeqCst) {
        return;
    }
    api.prevent_exit();
    state.closing_started.store(true, Ordering::SeqCst);
    begin_cleanup(app);
}

fn cleanup_inline<R: Runtime>(app: &AppHandle<R>, state: &AppState) {
    let _ = state.prefs.flush();
    let _ = state.supervisor.shutdown_all();
    state.prefs.close();
    state.cleanup_done.store(true, Ordering::SeqCst);
    app.exit(0);
}

pub fn begin_cleanup<R: Runtime>(app: &AppHandle<R>) {
    let state = app.state::<AppState>();
    if state.cleanup_started.swap(true, Ordering::SeqCst) {
        return;
    }
    let thread_app = app.clone();
    state.close_gate.arm();
    let spawned = thread::Builder::new()
        .name("ultra-shell-cleanup".into())
        .spawn(move || {
            let state = thread_app.state::<AppState>();
            let _ = thread_app.emit(EVENT_CLOSING, serde_json::json!({}));
            // Renderer flushes prefs + graph + Studio/chat writes on
            // `shell:closing` and calls `shell_close_ready` when done.
            let _acknowledged = state.close_gate.wait(CLOSE_HANDSHAKE_WAIT);
            cleanup_inline(&thread_app, &state);
        });
    if spawned.is_err() {
        let _ = app.emit(EVENT_CLOSING, serde_json::json!({}));
        cleanup_inline(app, &state);
    }
}

/// Last-chance cleanup when the event loop is exiting (e.g. OS termination).
pub fn finalize_on_exit<R: Runtime>(app: &AppHandle<R>) {
    let state = app.state::<AppState>();
    if state.cleanup_done.swap(true, Ordering::SeqCst) {
        return;
    }
    let _ = state.prefs.flush();
    let _ = state.supervisor.shutdown_all();
    state.prefs.close();
}
