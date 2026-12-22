//! Shell -> renderer event payloads and the engine supervisor's event sink.

use crate::supervisor::{EngineReadyEvent, EngineStatusPayload};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

pub const EVENT_APPEARANCE: &str = "shell:appearance";
pub const EVENT_ENGINE_READY: &str = "engine:ready";
pub const EVENT_ENGINE_STATUS: &str = "engine:status";
pub const EVENT_OPENED_WITH: &str = "shell:opened-with";
pub const EVENT_UPDATER_STATUS: &str = "updater:status";
pub const EVENT_CLOSING: &str = "shell:closing";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AppearancePayload {
    pub dark: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct OpenedWithPayload {
    pub path: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct UpdaterStatusPayload {
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub percent: Option<f64>,
}

impl UpdaterStatusPayload {
    pub fn new(kind: impl Into<String>) -> Self {
        Self {
            kind: kind.into(),
            ..Default::default()
        }
    }

    pub fn version(mut self, version: impl Into<String>) -> Self {
        self.version = Some(version.into());
        self
    }

    pub fn message(mut self, message: impl Into<String>) -> Self {
        self.message = Some(message.into());
        self
    }

    pub fn percent(mut self, percent: f64) -> Self {
        self.percent = Some(percent);
        self
    }
}

/// Emit a renderer event. Tauri event delivery is best-effort: if the window is
/// gone the error is ignored.
pub fn emit_updater_status(app: &AppHandle, payload: UpdaterStatusPayload) {
    let _ = app.emit(EVENT_UPDATER_STATUS, payload);
}

pub fn emit_appearance(app: &AppHandle, dark: bool) {
    let _ = app.emit(EVENT_APPEARANCE, AppearancePayload { dark });
}

pub fn emit_opened_with(app: &AppHandle, path: String) {
    let _ = app.emit(EVENT_OPENED_WITH, OpenedWithPayload { path });
}

/// Decouples the supervisor state machine from Tauri so it can be unit-tested
/// with a recording sink.
pub trait EventSink: Send + Sync + 'static {
    fn engine_ready(&self, payload: EngineReadyEvent);
    fn engine_status(&self, payload: EngineStatusPayload);
}

pub struct TauriEventSink {
    app: AppHandle,
}

impl TauriEventSink {
    pub fn new(app: AppHandle) -> Self {
        Self { app }
    }
}

impl EventSink for TauriEventSink {
    fn engine_ready(&self, payload: EngineReadyEvent) {
        let _ = self.app.emit(EVENT_ENGINE_READY, payload);
    }

    fn engine_status(&self, payload: EngineStatusPayload) {
        let _ = self.app.emit(EVENT_ENGINE_STATUS, payload);
    }
}
