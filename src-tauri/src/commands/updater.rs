//! Updater commands backed by `tauri-plugin-updater`.
//!
//! Status is pushed to the renderer as `updater:status {kind, version?,
//! message?, percent?}`. Kinds: `checking`, `update-available`, `up-to-date`,
//! `download-progress`, `update-downloaded`, `update-error`, `installing`,
//! `update-installed`.
//!
//! In unpackaged debug builds only, `ULTRA_UPDATE_FEED` overrides the updater
//! endpoint for lifecycle verification (mirrors the old `ULTRA_UPDATE_FEED`).
//! Packaged builds always use the signed update feed from `tauri.conf.json`.

use crate::events::{emit_updater_status, UpdaterStatusPayload};
use crate::state::AppState;
use std::sync::atomic::Ordering;
use tauri::{AppHandle, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

const MAX_MESSAGE: usize = 300;

fn truncate_message(message: &str) -> String {
    message.chars().take(MAX_MESSAGE).collect()
}

fn status_error(app: &AppHandle, message: String) -> UpdaterStatusPayload {
    let payload = UpdaterStatusPayload::new("update-error").message(message);
    emit_updater_status(app, payload.clone());
    payload
}

async fn check_for_update(app: &AppHandle) -> Result<Option<Update>, String> {
    let builder = app.updater_builder();
    #[cfg(debug_assertions)]
    let builder = {
        let mut builder = builder;
        if let Ok(feed) = std::env::var("ULTRA_UPDATE_FEED") {
            let feed = feed.trim();
            if !feed.is_empty() {
                let url = url::Url::parse(feed)
                    .map_err(|err| format!("invalid ULTRA_UPDATE_FEED: {err}"))?;
                builder = builder
                    .endpoints(vec![url])
                    .map_err(|err| err.to_string())?;
            }
        }
        builder
    };
    let updater = builder.build().map_err(|err| err.to_string())?;
    updater.check().await.map_err(|err| err.to_string())
}

/// Check the configured feed. Never panics; failures resolve with an
/// `update-error` status and event.
#[tauri::command]
pub async fn updater_check(app: AppHandle) -> UpdaterStatusPayload {
    emit_updater_status(&app, UpdaterStatusPayload::new("checking"));
    match check_for_update(&app).await {
        Ok(Some(update)) => {
            let version = update.version.clone();
            {
                let state = app.state::<AppState>();
                let mut slot = state
                    .updater
                    .update
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                *slot = Some(update);
                let mut bytes = state
                    .updater
                    .bytes
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                *bytes = None;
            }
            let payload = UpdaterStatusPayload::new("update-available").version(version);
            emit_updater_status(&app, payload.clone());
            payload
        }
        Ok(None) => {
            let payload = UpdaterStatusPayload::new("up-to-date");
            emit_updater_status(&app, payload.clone());
            payload
        }
        Err(err) => status_error(&app, truncate_message(&err)),
    }
}

/// Download and verify the update found by `updater_check`, keeping the
/// verified bytes in memory for `updater_install`.
#[tauri::command]
pub async fn updater_download(app: AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    let update = {
        let slot = state
            .updater
            .update
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        slot.clone()
    };
    let Some(update) = update else {
        let message = "no update available".to_string();
        status_error(&app, message.clone());
        return Err(message);
    };

    emit_updater_status(
        &app,
        UpdaterStatusPayload::new("download-progress").percent(0.0),
    );

    let progress_app = app.clone();
    let mut downloaded: u64 = 0;
    let mut last_percent: i32 = -1;
    let result = update
        .download(
            |chunk_len, content_length| {
                downloaded += chunk_len as u64;
                if let Some(total) = content_length {
                    if total > 0 {
                        let percent = ((downloaded as f64 / total as f64) * 100.0).clamp(0.0, 100.0);
                        let whole = percent.floor() as i32;
                        if whole != last_percent {
                            last_percent = whole;
                            emit_updater_status(
                                &progress_app,
                                UpdaterStatusPayload::new("download-progress").percent(percent),
                            );
                        }
                    }
                }
            },
            || {},
        )
        .await;

    match result {
        Ok(bytes) => {
            {
                let mut slot = state
                    .updater
                    .bytes
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                *slot = Some(bytes);
            }
            let payload = UpdaterStatusPayload::new("update-downloaded")
                .version(update.version.clone())
                .percent(100.0);
            emit_updater_status(&app, payload);
            Ok(())
        }
        Err(err) => {
            let message = truncate_message(&err.to_string());
            status_error(&app, message.clone());
            Err(message)
        }
    }
}

/// Install the downloaded update, flush prefs, stop the engines, and relaunch
/// into the new version.
#[tauri::command]
pub async fn updater_install(app: AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    let update = {
        let slot = state
            .updater
            .update
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        slot.clone()
    };
    let bytes = {
        let slot = state
            .updater
            .bytes
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        slot.clone()
    };
    let (Some(update), Some(bytes)) = (update, bytes) else {
        let message = "no downloaded update to install".to_string();
        status_error(&app, message.clone());
        return Err(message);
    };

    emit_updater_status(&app, UpdaterStatusPayload::new("installing"));
    // On Windows the updater plugin exits the process from inside install(),
    // so persist prefs and stop engines first. On other platforms install
    // returns and cleanup runs below.
    #[cfg(target_os = "windows")]
    {
        let _ = state.prefs.flush();
        let _ = state.supervisor.shutdown_all();
        state.prefs.close();
        state.cleanup_done.store(true, Ordering::SeqCst);
    }
    if let Err(err) = update.install(bytes) {
        let message = truncate_message(&err.to_string());
        status_error(&app, message.clone());
        return Err(message);
    }

    emit_updater_status(
        &app,
        UpdaterStatusPayload::new("update-installed").version(update.version.clone()),
    );

    // Flush prefs and stop engines before relaunching. cleanup_done lets the
    // restart's ExitRequested through without the close handshake.
    let _ = state.prefs.flush();
    let _ = state.supervisor.shutdown_all();
    state.prefs.close();
    state.cleanup_done.store(true, Ordering::SeqCst);
    app.request_restart();
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn updater_plugin_config_in_tauri_conf_deserializes() {
        let raw = include_str!("../../tauri.conf.json");
        let value: serde_json::Value = serde_json::from_str(raw).expect("tauri.conf.json is JSON");
        let updater = value
            .get("plugins")
            .and_then(|plugins| plugins.get("updater"))
            .cloned()
            .expect("plugins.updater exists");
        let config: tauri_plugin_updater::Config =
            serde_json::from_value(updater).expect("plugins.updater matches updater plugin Config");
        assert!(!config.pubkey.is_empty());
        assert!(!config.endpoints.is_empty());
        assert_eq!(config.endpoints[0].scheme(), "https");
    }

    #[test]
    fn truncates_error_messages_to_contract_limit() {
        let long = "x".repeat(500);
        let truncated = super::truncate_message(&long);
        assert_eq!(truncated.chars().count(), super::MAX_MESSAGE);
    }
}
