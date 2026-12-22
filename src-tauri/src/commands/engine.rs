//! Engine lifecycle commands.

use crate::state::AppState;
use crate::supervisor::{EngineInfo, EngineRole};
use tauri::State;

/// Returns `{port, token, protocol, pid}` for a ready role, or `null` while
/// the engine is starting/restarting/fenced.
#[tauri::command]
pub fn engine_info(role: String, state: State<'_, AppState>) -> Option<EngineInfo> {
    EngineRole::parse(&role).and_then(|role| state.supervisor.engine_info(role))
}

/// Returns "starting" | "ready" | "exited" | "fenced" for a role.
#[tauri::command]
pub fn engine_status(role: String, state: State<'_, AppState>) -> String {
    match EngineRole::parse(&role) {
        Some(role) => state.supervisor.engine_status(role),
        None => "exited".to_string(),
    }
}
