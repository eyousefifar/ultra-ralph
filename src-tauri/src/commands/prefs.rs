//! Prefs commands backed by `PrefsStore` (`ultra-state.json` v2).

use crate::state::AppState;
use serde_json::Value;
use tauri::State;

#[tauri::command]
pub fn prefs_load(state: State<'_, AppState>) -> Option<Value> {
    state.prefs.current()
}

/// Validate and accept a v2 snapshot into memory; the coalescing writer
/// persists it after 250 ms of quiescence. Invalid payloads reject with a
/// descriptive string so the bridge can surface a persistence error.
#[tauri::command]
pub fn prefs_save(value: Value, state: State<'_, AppState>) -> Result<(), String> {
    state.prefs.save(value)
}

/// Flush the latest accepted snapshot synchronously; `true` when durable.
#[tauri::command]
pub fn prefs_flush(state: State<'_, AppState>) -> bool {
    state.prefs.flush()
}

/// Renderer finished awaiting prefs, graph, and Studio/chat writes during
/// `shell:closing`; the shell may now shut the engines down.
#[tauri::command]
pub fn shell_close_ready(state: State<'_, AppState>) -> bool {
    if !state.cleanup_started.load(std::sync::atomic::Ordering::SeqCst) {
        return false;
    }
    state.close_gate.mark_ready();
    true
}

/// Switch to a directory already in `recentProjects` (and still a plain
/// directory); updates recent order, saves, and returns the dir or `null`.
#[tauri::command]
pub fn open_recent_project(dir: String, state: State<'_, AppState>) -> Option<String> {
    state.prefs.open_recent(&dir)
}
