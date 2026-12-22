//! System appearance (dark mode) helpers.
//!
//! The renderer calls `appearance_sync` for the initial value and subscribes to
//! `shell:appearance`; `WindowEvent::ThemeChanged` pushes updates.

use crate::events::emit_appearance;
use tauri::{AppHandle, Theme, WebviewWindow};

pub fn is_dark_theme(theme: Theme) -> bool {
    matches!(theme, Theme::Dark)
}

/// Read the current window theme. Falls back to light when the platform does
/// not report a theme (e.g. some Linux setups).
pub fn current_dark(window: &WebviewWindow) -> bool {
    window.theme().map(is_dark_theme).unwrap_or(false)
}

pub fn push_theme(app: &AppHandle, theme: Theme) {
    emit_appearance(app, is_dark_theme(theme));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn theme_mapping() {
        assert!(is_dark_theme(Theme::Dark));
        assert!(!is_dark_theme(Theme::Light));
    }
}
