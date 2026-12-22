//! Renderer-visible test/live flags.
//!
//! Packaged builds never honor environment-driven scripted playback: every
//! flag is fixed to `false`/`null` unless this is an unpackaged debug build
//! (`cfg!(debug_assertions)`), mirroring the old Electron rule
//! (`!app.isPackaged && ULTRA_TEST=1`).

use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellFlags {
    pub test: bool,
    pub mock: bool,
    pub mock_script: Option<String>,
    pub live: bool,
}

impl Default for ShellFlags {
    fn default() -> Self {
        Self {
            test: false,
            mock: false,
            mock_script: None,
            live: false,
        }
    }
}

impl ShellFlags {
    /// Pure constructor so the packaged/debug rules are unit-testable without
    /// mutating process environment variables.
    pub fn from_env_map<F>(debug_build: bool, get: F) -> Self
    where
        F: Fn(&str) -> Option<String>,
    {
        if !debug_build {
            return Self::default();
        }
        let test = get("ULTRA_TEST").as_deref() == Some("1");
        let mock = test && get("ULTRA_MOCK").as_deref() == Some("1");
        let mock_script = if test { get("ULTRA_MOCK_SCRIPT") } else { None };
        let live = get("ULTRA_LIVE").as_deref() == Some("1");
        Self {
            test,
            mock,
            mock_script,
            live,
        }
    }

    pub fn detect() -> Self {
        Self::from_env_map(cfg!(debug_assertions), |key| std::env::var(key).ok())
    }
}

/// `ULTRA_USER_DATA` redirects prefs/data/log dirs only for unpackaged test
/// builds (`debug_assertions` + `ULTRA_TEST=1`), matching the old Electron
/// e2e override.
pub fn user_data_override<F>(debug_build: bool, flags: &ShellFlags, get: F) -> Option<PathBuf>
where
    F: Fn(&str) -> Option<String>,
{
    if !(debug_build && flags.test) {
        return None;
    }
    get("ULTRA_USER_DATA")
        .filter(|value| !value.trim().is_empty())
        .map(PathBuf::from)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn env(pairs: &[(&str, &str)]) -> HashMap<String, String> {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    }

    #[test]
    fn packaged_builds_ignore_all_env_flags() {
        let vars = env(&[
            ("ULTRA_TEST", "1"),
            ("ULTRA_MOCK", "1"),
            ("ULTRA_MOCK_SCRIPT", "finished.json"),
            ("ULTRA_LIVE", "1"),
        ]);
        let flags = ShellFlags::from_env_map(false, |k| vars.get(k).cloned());
        assert_eq!(flags, ShellFlags::default());
    }

    #[test]
    fn debug_build_exposes_test_mock_script_and_live() {
        let vars = env(&[
            ("ULTRA_TEST", "1"),
            ("ULTRA_MOCK", "1"),
            ("ULTRA_MOCK_SCRIPT", "finished.json"),
            ("ULTRA_LIVE", "1"),
        ]);
        let flags = ShellFlags::from_env_map(true, |k| vars.get(k).cloned());
        assert!(flags.test);
        assert!(flags.mock);
        assert_eq!(flags.mock_script.as_deref(), Some("finished.json"));
        assert!(flags.live);
    }

    #[test]
    fn mock_and_script_require_test_flag() {
        let vars = env(&[
            ("ULTRA_MOCK", "1"),
            ("ULTRA_MOCK_SCRIPT", "finished.json"),
        ]);
        let flags = ShellFlags::from_env_map(true, |k| vars.get(k).cloned());
        assert!(!flags.test);
        assert!(!flags.mock);
        assert_eq!(flags.mock_script, None);
        assert!(!flags.live);
    }

    #[test]
    fn mock_script_is_null_without_env_and_live_is_independent() {
        let vars = env(&[("ULTRA_LIVE", "1")]);
        let flags = ShellFlags::from_env_map(true, |k| vars.get(k).cloned());
        assert!(flags.live);
        assert!(!flags.test);
        assert_eq!(flags.mock_script, None);
    }

    #[test]
    fn user_data_override_only_in_debug_test_mode() {
        let vars = env(&[
            ("ULTRA_TEST", "1"),
            ("ULTRA_USER_DATA", "/tmp/ultra-e2e"),
        ]);
        let test_flags = ShellFlags::from_env_map(true, |k| vars.get(k).cloned());
        assert_eq!(
            user_data_override(true, &test_flags, |k| vars.get(k).cloned()),
            Some(PathBuf::from("/tmp/ultra-e2e"))
        );
        // Packaged builds never honor the override.
        assert_eq!(
            user_data_override(false, &test_flags, |k| vars.get(k).cloned()),
            None
        );
        // Debug build without ULTRA_TEST never honors the override.
        let vars_no_test = env(&[("ULTRA_USER_DATA", "/tmp/ultra-e2e")]);
        let no_test = ShellFlags::from_env_map(true, |k| vars_no_test.get(k).cloned());
        assert!(!no_test.test);
        assert_eq!(
            user_data_override(true, &no_test, |k| vars_no_test.get(k).cloned()),
            None
        );
    }
}
