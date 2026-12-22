//! Sidecar binary resolution, login-shell PATH discovery, and engine log files.

use std::collections::HashSet;
use std::env;
use std::ffi::{OsStr, OsString};
use std::fs::{self, OpenOptions};
use std::io::{BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub const LOG_ROTATE_BYTES: u64 = 5 * 1024 * 1024;
pub const LOGIN_SHELL_TIMEOUT: Duration = Duration::from_millis(1500);

/// Token redaction slot shared with the stdout/stderr log threads so a token is
/// never written to `engine-<role>.log`.
pub type SharedToken = Arc<Mutex<Option<String>>>;

pub fn new_shared_token() -> SharedToken {
    Arc::new(Mutex::new(None))
}

pub fn set_token(slot: &SharedToken, token: String) {
    if let Ok(mut g) = slot.lock() {
        *g = Some(token);
    }
}

pub fn read_token(slot: &SharedToken) -> Option<String> {
    slot.lock().ok().and_then(|g| g.clone())
}

pub fn redact_token(line: &str, token: Option<&str>) -> String {
    match token {
        Some(token) if token.len() >= 8 => line.replace(token, "[redacted]"),
        _ => line.to_string(),
    }
}

/// Deduplicated PATH: login shell first, then inherited PATH, then common bin
/// dirs (mirrors `broadenPath` in `app/src/main/harness-paths.ts`).
pub fn merge_path_lists(login: &str, current: &str, home: Option<&Path>) -> String {
    let mut seen: HashSet<PathBuf> = HashSet::new();
    let mut kept: Vec<PathBuf> = Vec::new();
    let mut push = |candidate: PathBuf| {
        if candidate.as_os_str().is_empty() {
            return;
        }
        if seen.insert(candidate.clone()) {
            kept.push(candidate);
        }
    };

    for part in env::split_paths(OsStr::new(login)) {
        push(part);
    }
    for part in env::split_paths(OsStr::new(current)) {
        push(part);
    }
    #[cfg(not(target_os = "windows"))]
    {
        for dir in [
            "/opt/homebrew/bin",
            "/opt/homebrew/sbin",
            "/usr/local/bin",
            "/usr/local/sbin",
            "/usr/bin",
            "/bin",
        ] {
            push(PathBuf::from(dir));
        }
        if let Some(home) = home {
            for rel in [".local/bin", ".cargo/bin", ".bun/bin"] {
                push(home.join(rel));
            }
        }
    }
    #[cfg(target_os = "windows")]
    let _ = home;

    match env::join_paths(&kept) {
        Ok(joined) => joined.to_string_lossy().to_string(),
        Err(_) => current.to_string(),
    }
}

fn extract_path_from_output(output: &str) -> String {
    // Login scripts occasionally print banners; keep the last PATH-shaped line.
    output
        .lines()
        .map(str::trim)
        .filter(|line| line.contains(':') && !line.contains('\0'))
        .last()
        .unwrap_or("")
        .to_string()
}

/// Run the user's login shell once to discover its PATH, with a hard timeout.
pub fn run_login_shell_path(shell: &str, timeout: Duration) -> String {
    let mut child = match Command::new(shell)
        .args(["-ilc", "printf %s \"$PATH\""])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
    {
        Ok(child) => child,
        Err(_) => return String::new(),
    };
    let stdout = child.stdout.take();
    let (tx, rx) = mpsc::channel::<String>();
    if let Some(out) = stdout {
        let _ = thread::Builder::new()
            .name("login-shell-path".into())
            .spawn(move || {
                let mut buf = String::new();
                let mut reader = BufReader::new(out);
                let _ = reader.read_to_string(&mut buf);
                let _ = tx.send(buf);
            });
    }
    match rx.recv_timeout(timeout) {
        Ok(output) => {
            let _ = child.wait();
            extract_path_from_output(&output)
        }
        Err(_) => {
            let _ = child.kill();
            let _ = child.wait();
            String::new()
        }
    }
}

pub fn discover_login_path() -> String {
    // Tests stay hermetic and fast (legacy harness-paths rule). Packaged
    // builds never honor ULTRA_TEST.
    if cfg!(debug_assertions) && env::var("ULTRA_TEST").ok().as_deref() == Some("1") {
        return String::new();
    }
    #[cfg(target_os = "windows")]
    {
        return String::new();
    }
    #[cfg(not(target_os = "windows"))]
    {
        let shell = env::var("SHELL")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| {
                if cfg!(target_os = "macos") {
                    "/bin/zsh".to_string()
                } else {
                    "/bin/sh".to_string()
                }
            });
        run_login_shell_path(&shell, LOGIN_SHELL_TIMEOUT)
    }
}

/// PATH handed to engine children: login shell + inherited + common bins.
pub fn merged_engine_path() -> Option<OsString> {
    let login = discover_login_path();
    let current = env::var("PATH").unwrap_or_default();
    let home = env::var_os("HOME").map(PathBuf::from);
    let merged = merge_path_lists(&login, &current, home.as_deref());
    if merged.is_empty() {
        None
    } else {
        Some(OsString::from(merged))
    }
}

/// Resolve the `ultra-engine` sidecar.
///
/// Order: `ULTRA_ENGINE_BIN` override (dev/tests only; the production config
/// only passes it in debug builds), next to the app binary (`ultra-engine` or
/// triple-suffixed), macOS `../MacOS` / `../Resources`, then dev-tree
/// `binaries/ultra-engine-<triple>` fallbacks relative to exe ancestors/cwd.
pub fn resolve_engine_binary(
    current_exe: &Path,
    env_override: Option<&Path>,
    target_triple: &str,
) -> Result<PathBuf, String> {
    if let Some(path) = env_override {
        if !path.as_os_str().is_empty() {
            if path.is_file() {
                return Ok(path.to_path_buf());
            }
            return Err(format!(
                "ULTRA_ENGINE_BIN does not point to a file: {}",
                path.display()
            ));
        }
    }

    let exe_suffix = env::consts::EXE_SUFFIX;
    let plain_name = format!("ultra-engine{exe_suffix}");
    let triple_name = format!("ultra-engine-{target_triple}{exe_suffix}");
    let exe_dir = current_exe.parent().unwrap_or_else(|| Path::new("."));

    let mut candidates: Vec<PathBuf> = vec![
        exe_dir.join(&plain_name),
        exe_dir.join(&triple_name),
        exe_dir.join("../MacOS").join(&plain_name),
        exe_dir.join("../Resources").join(&plain_name),
    ];
    // Dev-tree/cwd fallbacks are only for unpackaged builds; release builds
    // accept only the bundled sidecar locations above.
    if cfg!(debug_assertions) {
        for ancestor in current_exe.ancestors().skip(1).take(5) {
            candidates.push(ancestor.join("binaries").join(&triple_name));
            candidates.push(ancestor.join("src-tauri").join("binaries").join(&triple_name));
        }
        if let Ok(cwd) = env::current_dir() {
            candidates.push(cwd.join("binaries").join(&triple_name));
            candidates.push(cwd.join("src-tauri").join("binaries").join(&triple_name));
        }
    }

    for candidate in &candidates {
        if candidate.is_file() {
            return Ok(candidate.clone());
        }
    }
    Err(format!(
        "ultra-engine sidecar not found (looked for {} and {}); run scripts/build-engine-sidecar.ts or set ULTRA_ENGINE_BIN",
        exe_dir.join(&plain_name).display(),
        triple_name
    ))
}

pub fn engine_log_path(log_dir: &Path, role: &str) -> PathBuf {
    log_dir.join(format!("engine-{role}.log"))
}

/// Append one line to the engine log, rotating at 5 MB (`.log` -> `.log.1`).
pub fn append_log_line(log_path: &Path, line: &str) {
    if let Some(parent) = log_path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(meta) = fs::metadata(log_path) {
        if meta.len() >= LOG_ROTATE_BYTES {
            let rotated = log_path.with_extension("log.1");
            let _ = fs::remove_file(&rotated);
            let _ = fs::rename(log_path, &rotated);
        }
    }
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(log_path) {
        let _ = writeln!(file, "[{timestamp}] {line}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static NEXT_ID: AtomicU64 = AtomicU64::new(1);

    fn temp_dir(label: &str) -> PathBuf {
        let id = NEXT_ID.fetch_add(1, Ordering::SeqCst);
        let dir = env::temp_dir().join(format!(
            "ultra-supervisor-paths-{label}-{}-{id}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn merge_paths_dedups_preserving_order_and_common_dirs() {
        let home = Path::new("/home/tester");
        let merged = merge_path_lists("/custom/bin:/usr/bin", "/usr/bin:/current/bin", Some(home));
        let parts: Vec<&str> = merged.split(':').collect();
        assert_eq!(parts[0], "/custom/bin");
        assert_eq!(parts[1], "/usr/bin");
        assert_eq!(parts[2], "/current/bin");
        assert!(parts.contains(&"/opt/homebrew/bin"));
        assert!(parts.contains(&"/home/tester/.bun/bin"));
        // No duplicates.
        let unique: HashSet<&str> = parts.iter().copied().collect();
        assert_eq!(unique.len(), parts.len());
    }

    #[test]
    fn redacts_token_values() {
        let token = "a".repeat(64);
        let line = format!("listening token={token} ok");
        let redacted = redact_token(&line, Some(&token));
        assert!(!redacted.contains(&token));
        assert!(redacted.contains("[redacted]"));
        assert_eq!(redact_token("plain", None), "plain");
    }

    #[test]
    fn resolve_prefers_env_override_and_rejects_missing_file() {
        let dir = temp_dir("resolve");
        let fake = dir.join("fake-engine");
        fs::write(&fake, "#!/bin/sh\n").unwrap();
        let exe = dir.join("ultra-shell");
        fs::write(&exe, "").unwrap();

        let resolved = resolve_engine_binary(&exe, Some(&fake), "x86_64-unknown-linux-gnu").unwrap();
        assert_eq!(resolved, fake);
        assert!(resolve_engine_binary(&exe, Some(&dir.join("missing")), "t").is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn resolve_finds_binary_next_to_exe_and_in_dev_tree() {
        let dir = temp_dir("candidates");
        let target_debug = dir.join("target/debug");
        fs::create_dir_all(&target_debug).unwrap();
        let exe = target_debug.join("ultra-shell");
        fs::write(&exe, "").unwrap();
        let triple = "ultra-unit-test-triple";
        let triple_name = format!("ultra-engine-{triple}{}", env::consts::EXE_SUFFIX);
        let plain_name = format!("ultra-engine{}", env::consts::EXE_SUFFIX);

        // Nothing present -> clear error.
        assert!(resolve_engine_binary(&exe, None, triple).is_err());

        // Dev-tree fallback: <root>/src-tauri/binaries/ultra-engine-<triple>.
        let dev_bin = dir.join("src-tauri/binaries");
        fs::create_dir_all(&dev_bin).unwrap();
        let dev_file = dev_bin.join(&triple_name);
        fs::write(&dev_file, "").unwrap();
        assert_eq!(resolve_engine_binary(&exe, None, triple).unwrap(), dev_file);

        // A binary next to the exe wins over the dev fallback.
        let next_to_exe = target_debug.join(&plain_name);
        fs::write(&next_to_exe, "").unwrap();
        assert_eq!(resolve_engine_binary(&exe, None, triple).unwrap(), next_to_exe);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn login_shell_path_reads_output_and_times_out() {
        let dir = temp_dir("shell");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let good = dir.join("good-shell");
            fs::write(
                &good,
                "#!/bin/sh\nprintf 'banner\\n/custom/one:/custom/two\\n'\n",
            )
            .unwrap();
            let mut perms = fs::metadata(&good).unwrap().permissions();
            perms.set_mode(0o755);
            fs::set_permissions(&good, perms).unwrap();
            let path = run_login_shell_path(good.to_str().unwrap(), Duration::from_secs(2));
            assert_eq!(path, "/custom/one:/custom/two");

            let slow = dir.join("slow-shell");
            fs::write(&slow, "#!/bin/sh\nsleep 5\n").unwrap();
            let mut perms = fs::metadata(&slow).unwrap().permissions();
            perms.set_mode(0o755);
            fs::set_permissions(&slow, perms).unwrap();
            let started = std::time::Instant::now();
            let path = run_login_shell_path(slow.to_str().unwrap(), Duration::from_millis(150));
            assert_eq!(path, "");
            assert!(started.elapsed() < Duration::from_secs(2));
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn append_log_line_creates_parent_and_writes() {
        let dir = temp_dir("log");
        let log = dir.join("nested/engine-run.log");
        append_log_line(&log, "hello");
        append_log_line(&log, "world");
        let text = fs::read_to_string(&log).unwrap();
        assert!(text.contains("hello"));
        assert!(text.contains("world"));
        assert_eq!(text.lines().count(), 2);
        let _ = fs::remove_dir_all(&dir);
    }
}
