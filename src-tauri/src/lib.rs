//! Ultra Ralph Tauri 2 shell library.

pub mod appearance;
pub mod commands;
pub mod dirs;
pub mod events;
pub mod flags;
pub mod lifecycle;
pub mod power;
pub mod prefs;
pub mod state;
pub mod supervisor;
pub mod validate;

use crate::dirs::AppDirs;
use crate::events::{emit_opened_with, TauriEventSink};
use crate::flags::ShellFlags;
use crate::power::begin_app_activity;
use crate::prefs::PrefsStore;
use crate::state::{AppState, CloseGate, UpdaterRuntime};
use crate::supervisor::{paths, EngineSupervisor, SupervisorConfig};
use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use tauri::{Manager, RunEvent, WindowEvent};

fn initial_open_path() -> Option<String> {
    let mut args: Vec<String> = vec![String::new()];
    args.extend(
        std::env::args_os()
            .skip(1)
            .filter_map(|arg| arg.into_string().ok()),
    );
    let cwd = std::env::current_dir().ok()?;
    validate::path_from_args(&args, &cwd)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        // Single-instance must be registered first: a second launch forwards its
        // path argument and exits before creating a window.
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
            if let Some(path) = validate::path_from_args(&args, Path::new(&cwd)) {
                emit_opened_with(app, path);
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            commands::engine::engine_info,
            commands::engine::engine_status,
            commands::shell::shell_flags,
            commands::shell::appearance_sync,
            commands::shell::set_window_background,
            commands::shell::window_action,
            commands::shell::open_external,
            commands::shell::show_item_in_folder,
            commands::dialogs::pick_directory,
            commands::dialogs::pick_file,
            commands::dialogs::pick_save_path,
            commands::prefs::prefs_load,
            commands::prefs::prefs_save,
            commands::prefs::prefs_flush,
            commands::prefs::shell_close_ready,
            commands::prefs::open_recent_project,
            commands::updater::updater_check,
            commands::updater::updater_download,
            commands::updater::updater_install,
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            let flags = ShellFlags::detect();
            let dirs = AppDirs::resolve(&handle, &flags);
            let prefs = PrefsStore::new(dirs.config.clone());
            let sink = Arc::new(TauriEventSink::new(handle.clone()));

            let mut config = SupervisorConfig::new(dirs.data.clone(), dirs.log.clone());
            // Login-shell PATH discovery runs once for the app lifetime.
            config.path_env = paths::merged_engine_path();
            if cfg!(debug_assertions) {
                config.engine_bin_override = std::env::var_os("ULTRA_ENGINE_BIN")
                    .filter(|value| !value.is_empty())
                    .map(std::path::PathBuf::from);
            }
            let supervisor = EngineSupervisor::new(sink, config);
            let pending_open = initial_open_path();

            app.manage(AppState {
                flags,
                dirs,
                prefs,
                supervisor: Arc::clone(&supervisor),
                _power: begin_app_activity(),
                updater: UpdaterRuntime::default(),
                pending_open: Mutex::new(pending_open),
                closing_started: AtomicBool::new(false),
                cleanup_started: AtomicBool::new(false),
                cleanup_done: AtomicBool::new(false),
                close_gate: CloseGate::new(),
            });

            supervisor.start_all();
            // Packaged builds check the signed update feed once at startup
            // (dev builds only when an explicit test feed override is set).
            if !cfg!(debug_assertions) || std::env::var_os("ULTRA_UPDATE_FEED").is_some() {
                let updater_handle = handle.clone();
                tauri::async_runtime::spawn(async move {
                    let _ = commands::updater::updater_check(updater_handle).await;
                });
            }
            Ok(())
        })
        .on_page_load(|webview, _payload| {
            let state = webview.state::<AppState>();
            if let Some(path) = state.take_pending_open() {
                emit_opened_with(webview.app_handle(), path);
            }
        })
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                if window.label() == "main" {
                    lifecycle::handle_close_requested(window.app_handle(), api);
                }
            }
            WindowEvent::ThemeChanged(theme) => {
                appearance::push_theme(window.app_handle(), *theme);
            }
            _ => {}
        });

    let app = builder
        .build(tauri::generate_context!())
        .expect("error while building Ultra Ralph shell");
    app.run(|app_handle, event| match event {
        RunEvent::ExitRequested { api, .. } => {
            lifecycle::handle_exit_requested(app_handle, &api);
        }
        RunEvent::Exit => {
            lifecycle::finalize_on_exit(app_handle);
        }
        _ => {}
    });
}
