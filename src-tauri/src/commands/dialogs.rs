//! Native dialogs. Dialogs are invoked from Rust commands so the webview gets
//! no direct dialog/fs permissions. Async commands run off the main thread;
//! the plugin's blocking pickers dispatch the native dialog to the main thread.

use crate::state::AppState;
use crate::validate;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, FilePath};

fn file_path_to_string(file: Option<FilePath>) -> Result<Option<String>, String> {
    let Some(file) = file else {
        return Ok(None);
    };
    let path: PathBuf = file.into_path().map_err(|err| err.to_string())?;
    let text = path.to_string_lossy().to_string();
    if text.chars().count() == 0 || text.chars().count() > validate::MAX_PATH_LEN {
        return Err("selected path length is out of range".into());
    }
    if text.contains('\0') || text.chars().any(|c| c.is_control()) {
        return Err("selected path contains control characters".into());
    }
    Ok(Some(text))
}

#[tauri::command]
pub async fn pick_directory(
    app: AppHandle,
    title: String,
    remember: Option<bool>,
) -> Result<Option<String>, String> {
    let title = validate::validate_dialog_title(&title)?;
    let picked = app
        .dialog()
        .file()
        .set_title(title)
        .blocking_pick_folder();
    let Some(selected) = file_path_to_string(picked)? else {
        return Ok(None);
    };
    let is_dir = std::fs::metadata(&selected)
        .map(|meta| meta.is_dir())
        .unwrap_or(false);
    if !is_dir {
        return Ok(None);
    }
    // Project selection remembers the directory immediately; package/workflow
    // folder pickers pass `remember: false` so they never replace the project.
    if remember.unwrap_or(true) {
        let state = app.state::<AppState>();
        if let Err(err) = state.prefs.remember_selected(&selected) {
            eprintln!("[project] recent project update failed: {err}");
        }
    }
    Ok(Some(selected))
}

#[tauri::command]
pub async fn pick_file(
    app: AppHandle,
    title: String,
    extensions: Option<Vec<String>>,
) -> Result<Option<String>, String> {
    let title = validate::validate_dialog_title(&title)?;
    let extensions = validate::normalize_extensions(extensions)?;
    let mut dialog = app.dialog().file().set_title(title);
    if !extensions.is_empty() {
        let refs: Vec<&str> = extensions.iter().map(String::as_str).collect();
        dialog = dialog.add_filter("Files", &refs);
    }
    let picked = dialog.blocking_pick_file();
    file_path_to_string(picked)
}

#[tauri::command]
pub async fn pick_save_path(
    app: AppHandle,
    title: String,
    default_path: Option<String>,
) -> Result<Option<String>, String> {
    let title = validate::validate_dialog_title(&title)?;
    let mut dialog = app.dialog().file().set_title(title);
    if let Some(default_path) = default_path {
        // The renderer may suggest either an absolute path (an existing
        // location) or a bare file name such as an artifact name. Reject
        // traversal/separators for the relative form.
        let path = PathBuf::from(&default_path);
        if path.is_absolute() {
            let path = validate::validate_default_path(&default_path)?;
            if let Some(parent) = path.parent() {
                if parent.is_dir() {
                    dialog = dialog.set_directory(parent);
                }
            }
            if let Some(name) = path.file_name().and_then(|name| name.to_str()) {
                if !name.is_empty() {
                    dialog = dialog.set_file_name(name);
                }
            }
        } else {
            let name = validate::validate_default_file_name(&default_path)?;
            dialog = dialog.set_file_name(name);
        }
    }
    let picked = dialog.blocking_save_file();
    file_path_to_string(picked)
}
