//! Tauri command handlers. Only this narrow, validated surface is exposed to
//! the webview; broad plugin permissions are not granted in capabilities.

pub mod dialogs;
pub mod engine;
pub mod prefs;
pub mod shell;
pub mod updater;
