//! Shell commands: flags, appearance, window background/actions, external URLs,
//! reveal in folder.

use crate::appearance;
use crate::flags::ShellFlags;
use crate::state::AppState;
use crate::validate::{self, WindowAction};
use tauri::window::Color;
use tauri::{State, WebviewWindow};
use tauri_plugin_opener::OpenerExt;

#[tauri::command]
pub fn shell_flags(state: State<'_, AppState>) -> ShellFlags {
    state.flags.clone()
}

#[tauri::command]
pub fn appearance_sync(window: WebviewWindow) -> bool {
    appearance::current_dark(&window)
}

/// Allowlisted native window paint color (`#f3f4f7` / `#0b1120` only).
#[tauri::command]
pub fn set_window_background(window: WebviewWindow, hex: String) -> Result<(), String> {
    let (r, g, b) = validate::parse_window_background(&hex)
        .ok_or_else(|| format!("unsupported window background: {hex}"))?;
    window
        .set_background_color(Some(Color(r, g, b, 255)))
        .map_err(|err| err.to_string())
}

/// Allowlisted window controls for the custom title bar.
#[tauri::command]
pub fn window_action(window: WebviewWindow, action: String) -> Result<(), String> {
    match validate::parse_window_action(&action)? {
        WindowAction::Minimize => window.minimize(),
        WindowAction::Maximize => window.maximize(),
        WindowAction::Unmaximize => window.unmaximize(),
        WindowAction::ToggleMaximize => {
            let maximized = window.is_maximized().map_err(|err| err.to_string())?;
            if maximized {
                window.unmaximize()
            } else {
                window.maximize()
            }
        }
        WindowAction::Close => window.close(),
        WindowAction::StartDragging => window.start_dragging(),
    }
    .map_err(|err| err.to_string())
}

/// Open http/https/mailto URLs with the OS default handler. No arbitrary
/// schemes or commands.
#[tauri::command]
pub fn open_external(app: tauri::AppHandle, url: String) -> Result<(), String> {
    let url = validate::validate_external_url(&url)?;
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|err| err.to_string())
}

/// Reveal an existing file in the OS file manager.
#[tauri::command]
pub fn show_item_in_folder(path: String) -> Result<(), String> {
    let path = validate::validate_existing_file(&path)?;
    tauri_plugin_opener::reveal_item_in_dir(&path).map_err(|err| err.to_string())
}
