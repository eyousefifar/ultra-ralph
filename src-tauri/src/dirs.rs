//! App-owned directories: prefs live in the app config dir, engine data in the
//! app data dir, engine logs in the app log dir. `ULTRA_USER_DATA` redirects
//! all three only for unpackaged test builds.

use crate::flags::{user_data_override, ShellFlags};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, Runtime};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppDirs {
    pub config: PathBuf,
    pub data: PathBuf,
    pub log: PathBuf,
}

impl AppDirs {
    pub fn resolve<R: Runtime>(app: &AppHandle<R>, flags: &ShellFlags) -> Self {
        if let Some(dir) = user_data_override(cfg!(debug_assertions), flags, |key| {
            std::env::var(key).ok()
        }) {
            return Self::override_all(dir);
        }

        let path = app.path();
        let fallback = default_fallback_dir();
        let config = path.app_config_dir().unwrap_or_else(|_| fallback.clone());
        let data = path.app_data_dir().unwrap_or_else(|_| config.clone());
        let log = path
            .app_log_dir()
            .unwrap_or_else(|_| data.join("logs"));
        Self { config, data, log }
    }

    /// Test / e2e constructor: every app directory points at `dir`.
    pub fn override_all(dir: PathBuf) -> Self {
        Self {
            config: dir.clone(),
            data: dir.clone(),
            log: dir,
        }
    }

    pub fn state_file(&self) -> PathBuf {
        state_file_in(&self.config)
    }

    pub fn engine_log(&self, role: &str) -> PathBuf {
        engine_log_in(&self.log, role)
    }
}

pub fn state_file_in(dir: &Path) -> PathBuf {
    dir.join("ultra-state.json")
}

pub fn engine_log_in(log_dir: &Path, role: &str) -> PathBuf {
    log_dir.join(format!("engine-{role}.log"))
}

fn default_fallback_dir() -> PathBuf {
    if let Some(home) = std::env::var_os("HOME") {
        return PathBuf::from(home).join(".ultra-ralph");
    }
    if let Some(appdata) = std::env::var_os("APPDATA") {
        return PathBuf::from(appdata).join("com.ultraralph.app");
    }
    std::env::temp_dir().join("com.ultraralph.app")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn override_all_keeps_paths_under_one_root() {
        let dirs = AppDirs::override_all(PathBuf::from("/tmp/ultra-test"));
        assert_eq!(dirs.state_file(), PathBuf::from("/tmp/ultra-test/ultra-state.json"));
        assert_eq!(
            dirs.engine_log("run"),
            PathBuf::from("/tmp/ultra-test/engine-run.log")
        );
        assert_eq!(
            dirs.engine_log("memory"),
            PathBuf::from("/tmp/ultra-test/engine-memory.log")
        );
        assert_eq!(dirs.data, PathBuf::from("/tmp/ultra-test"));
    }
}
