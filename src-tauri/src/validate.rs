//! Pure argument validation shared by the Tauri commands. Keeping these
//! functions free of Tauri types makes the security allowlists unit-testable.

use std::path::{Path, PathBuf};
use url::Url;

pub const MAX_PATH_LEN: usize = 4096;
pub const MAX_URL_LEN: usize = 2048;
pub const MAX_TITLE_LEN: usize = 200;
pub const MAX_FILTER_EXTENSIONS: usize = 32;
pub const MAX_FILTER_EXTENSION_LEN: usize = 16;

/// Old Electron main allowlist: light/dark native paint colors only.
pub fn parse_window_background(hex: &str) -> Option<(u8, u8, u8)> {
    match hex.to_ascii_lowercase().as_str() {
        "#f3f4f7" => Some((0xf3, 0xf4, 0xf7)),
        "#0b1120" => Some((0x0b, 0x11, 0x20)),
        _ => None,
    }
}

/// `open_external` accepts only http/https/mailto URLs, bounded in length and
/// free of control characters.
pub fn validate_external_url(raw: &str) -> Result<String, String> {
    if raw.is_empty() || raw.chars().count() > MAX_URL_LEN {
        return Err("url length is out of range".into());
    }
    if raw.chars().any(|c| c.is_control()) {
        return Err("url contains control characters".into());
    }
    let parsed = Url::parse(raw).map_err(|_| "url is not a valid absolute URL".to_string())?;
    match parsed.scheme() {
        "http" | "https" => {
            if parsed.host_str().map(|h| h.is_empty()).unwrap_or(true) {
                return Err("http(s) url requires a host".into());
            }
        }
        "mailto" => {
            if parsed.path().is_empty() {
                return Err("mailto url requires a recipient".into());
            }
        }
        other => {
            return Err(format!("unsupported url scheme: {other}"));
        }
    }
    Ok(parsed.to_string())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowAction {
    Minimize,
    Maximize,
    Unmaximize,
    ToggleMaximize,
    Close,
    StartDragging,
}

pub fn parse_window_action(action: &str) -> Result<WindowAction, String> {
    match action {
        "minimize" => Ok(WindowAction::Minimize),
        "maximize" => Ok(WindowAction::Maximize),
        "unmaximize" => Ok(WindowAction::Unmaximize),
        "toggle-maximize" | "toggle_maximize" | "toggleMaximize" | "toggle" => {
            Ok(WindowAction::ToggleMaximize)
        }
        "close" => Ok(WindowAction::Close),
        "start-dragging" | "start_dragging" | "startDragging" => Ok(WindowAction::StartDragging),
        _ => Err(format!("unsupported window action: {action}")),
    }
}

pub fn validate_dialog_title(title: &str) -> Result<String, String> {
    let len = title.chars().count();
    if len == 0 || len > MAX_TITLE_LEN {
        return Err("dialog title length is out of range".into());
    }
    if title.chars().any(|c| c.is_control()) {
        return Err("dialog title contains control characters".into());
    }
    Ok(title.to_string())
}

/// Normalize extension filters: optional leading dot, ASCII alphanumeric,
/// 1..=16 chars, at most 32 unique values.
pub fn normalize_extensions(extensions: Option<Vec<String>>) -> Result<Vec<String>, String> {
    let Some(list) = extensions else {
        return Ok(Vec::new());
    };
    if list.len() > MAX_FILTER_EXTENSIONS {
        return Err("too many file extension filters".into());
    }
    let mut out: Vec<String> = Vec::new();
    for raw in list {
        let ext = raw.trim().trim_start_matches('.');
        if ext.is_empty() || ext.len() > MAX_FILTER_EXTENSION_LEN {
            return Err("invalid file extension filter".into());
        }
        if !ext.bytes().all(|b| b.is_ascii_alphanumeric()) {
            return Err("invalid file extension filter".into());
        }
        let lower = ext.to_ascii_lowercase();
        if !out.contains(&lower) {
            out.push(lower);
        }
    }
    Ok(out)
}

pub fn validate_path_string(path: &str, label: &str) -> Result<PathBuf, String> {
    let len = path.chars().count();
    if len == 0 || len > MAX_PATH_LEN {
        return Err(format!("{label} length is out of range"));
    }
    if path.contains('\0') || path.chars().any(|c| c.is_control()) {
        return Err(format!("{label} contains control characters"));
    }
    Ok(PathBuf::from(path))
}

pub fn validate_default_path(path: &str) -> Result<PathBuf, String> {
    let p = validate_path_string(path, "defaultPath")?;
    if !p.is_absolute() {
        return Err("defaultPath must be absolute".into());
    }
    Ok(p)
}

/// A suggested save-dialog file name (for example an artifact name). Must be a
/// single path component: no separators, traversal names, or control chars.
pub fn validate_default_file_name(name: &str) -> Result<String, String> {
    let len = name.chars().count();
    if len == 0 || len > 255 {
        return Err("defaultPath name length is out of range".into());
    }
    if name.contains('\0') || name.chars().any(|c| c.is_control()) {
        return Err("defaultPath contains control characters".into());
    }
    if name == "." || name == ".." || name.contains('/') || name.contains('\\') || name.contains(':') {
        return Err("defaultPath name must be a single file name".into());
    }
    if name.ends_with('.') || name.ends_with(' ') {
        return Err("defaultPath name must not end with a dot or space".into());
    }
    let stem = name.split('.').next().unwrap_or("").to_ascii_uppercase();
    let reserved = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || ((stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.len() == 4
            && stem.as_bytes()[3].is_ascii_digit());
    if reserved {
        return Err("defaultPath name is reserved on Windows".into());
    }
    Ok(name.to_string())
}

/// `show_item_in_folder` reveals an existing regular file only.
pub fn validate_existing_file(path: &str) -> Result<PathBuf, String> {
    let p = validate_path_string(path, "path")?;
    let meta = std::fs::metadata(&p).map_err(|_| "path does not exist".to_string())?;
    if !meta.is_file() {
        return Err("path is not a regular file".into());
    }
    Ok(p)
}

pub fn validate_existing_dir(path: &str) -> Result<PathBuf, String> {
    let p = validate_path_string(path, "path")?;
    let meta = std::fs::symlink_metadata(&p).map_err(|_| "path does not exist".to_string())?;
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return Err("path is not a plain directory".into());
    }
    Ok(p)
}

/// Extract the first existing path argument (used for single-instance /
/// launch `shell:opened-with` forwarding).
pub fn path_from_args(args: &[String], cwd: &Path) -> Option<String> {
    for arg in args.iter().skip(1) {
        if arg.is_empty() || arg.starts_with('-') {
            continue;
        }
        let candidate = PathBuf::from(arg);
        let absolute = if candidate.is_absolute() {
            candidate
        } else {
            cwd.join(candidate)
        };
        if absolute.exists() {
            let text = absolute.to_string_lossy().to_string();
            if text.chars().count() <= MAX_PATH_LEN && !text.chars().any(|c| c.is_control()) {
                return Some(text);
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn window_background_is_allowlisted() {
        assert_eq!(parse_window_background("#f3f4f7"), Some((0xf3, 0xf4, 0xf7)));
        assert_eq!(parse_window_background("#0b1120"), Some((0x0b, 0x11, 0x20)));
        assert_eq!(parse_window_background("#F3F4F7"), Some((0xf3, 0xf4, 0xf7)));
        assert_eq!(parse_window_background("#ffffff"), None);
        assert_eq!(parse_window_background("#0b1120; evil"), None);
        assert_eq!(parse_window_background("0b1120"), None);
        assert_eq!(parse_window_background(""), None);
    }

    #[test]
    fn external_urls_are_scheme_allowlisted() {
        assert!(validate_external_url("https://example.com/a?b=1").is_ok());
        assert!(validate_external_url("http://127.0.0.1:8080/x").is_ok());
        assert!(validate_external_url("mailto:user@example.com").is_ok());
        assert!(validate_external_url("file:///etc/passwd").is_err());
        assert!(validate_external_url("javascript:alert(1)").is_err());
        assert!(validate_external_url("data:text/html,hi").is_err());
        assert!(validate_external_url("not a url").is_err());
        assert!(validate_external_url("https://").is_err());
        assert!(validate_external_url("mailto:").is_err());
        assert!(validate_external_url("https://example.com/\nnewline").is_err());
        assert!(validate_external_url(&format!("https://example.com/{}", "a".repeat(MAX_URL_LEN))).is_err());
    }

    #[test]
    fn window_actions_are_allowlisted() {
        assert_eq!(parse_window_action("minimize"), Ok(WindowAction::Minimize));
        assert_eq!(parse_window_action("maximize"), Ok(WindowAction::Maximize));
        assert_eq!(parse_window_action("toggle-maximize"), Ok(WindowAction::ToggleMaximize));
        assert_eq!(parse_window_action("close"), Ok(WindowAction::Close));
        assert_eq!(parse_window_action("start-dragging"), Ok(WindowAction::StartDragging));
        assert_eq!(parse_window_action("start_dragging"), Ok(WindowAction::StartDragging));
        assert!(parse_window_action("quit").is_err());
        assert!(parse_window_action("exec").is_err());
        assert!(parse_window_action("").is_err());
    }

    #[test]
    fn dialog_titles_are_bounded_and_control_free() {
        assert_eq!(validate_dialog_title("Select project").unwrap(), "Select project");
        assert!(validate_dialog_title("").is_err());
        assert!(validate_dialog_title(&"x".repeat(MAX_TITLE_LEN + 1)).is_err());
        assert!(validate_dialog_title("bad\ntitle").is_err());
    }

    #[test]
    fn extensions_are_normalized_and_restricted() {
        assert_eq!(
            normalize_extensions(Some(vec![".graph".into(), "MD".into(), "graph".into()])).unwrap(),
            vec!["graph".to_string(), "md".to_string()]
        );
        assert_eq!(normalize_extensions(None).unwrap(), Vec::<String>::new());
        assert!(normalize_extensions(Some(vec!["../sh".into()])).is_err());
        assert!(normalize_extensions(Some(vec!["".into()])).is_err());
        assert!(normalize_extensions(Some(vec!["a".repeat(MAX_FILTER_EXTENSION_LEN + 1)])).is_err());
        let too_many: Vec<String> = (0..=MAX_FILTER_EXTENSIONS).map(|i| format!("e{i}")).collect();
        assert!(normalize_extensions(Some(too_many)).is_err());
    }

    #[test]
    fn default_path_requires_absolute_and_valid() {
        assert!(validate_default_path("/tmp/out.txt").is_ok());
        assert!(validate_default_path("relative.txt").is_err());
        assert!(validate_default_path("/tmp/a\0b").is_err());
        assert!(validate_default_path("").is_err());
    }

    #[test]
    fn default_file_name_allows_bare_names_and_rejects_traversal() {
        assert_eq!(validate_default_file_name("report.md").unwrap(), "report.md");
        assert_eq!(validate_default_file_name("a.json").unwrap(), "a.json");
        assert!(validate_default_file_name("").is_err());
        assert!(validate_default_file_name(".").is_err());
        assert!(validate_default_file_name("..").is_err());
        assert!(validate_default_file_name("../out.txt").is_err());
        assert!(validate_default_file_name("dir/out.txt").is_err());
        assert!(validate_default_file_name("dir\\out.txt").is_err());
        assert!(validate_default_file_name("bad\nname").is_err());
        assert!(validate_default_file_name("bad:name").is_err());
        assert!(validate_default_file_name("trailing.").is_err());
        assert!(validate_default_file_name("CON.md").is_err());
        assert!(validate_default_file_name(&"a".repeat(256)).is_err());
    }

    #[test]
    fn existing_file_validation_rejects_dirs_and_missing() {
        let dir = std::env::temp_dir().join(format!("ultra-validate-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("a.txt");
        std::fs::write(&file, "hi").unwrap();

        assert!(validate_existing_file(file.to_str().unwrap()).is_ok());
        assert!(validate_existing_file(dir.to_str().unwrap()).is_err());
        assert!(validate_existing_file(dir.join("missing").to_str().unwrap()).is_err());
        assert!(validate_existing_dir(dir.to_str().unwrap()).is_ok());
        assert!(validate_existing_dir(file.to_str().unwrap()).is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn path_from_args_skips_flags_and_resolves_relative_to_cwd() {
        let dir = std::env::temp_dir().join(format!("ultra-args-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("project.graph");
        std::fs::write(&file, "{}").unwrap();

        let args = vec![
            "/app/ultra-shell".to_string(),
            "--flag".to_string(),
            "project.graph".to_string(),
        ];
        assert_eq!(
            path_from_args(&args, &dir),
            Some(file.to_string_lossy().to_string())
        );
        assert_eq!(path_from_args(&["/app/ultra-shell".to_string()], &dir), None);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
