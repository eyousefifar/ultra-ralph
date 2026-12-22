//! Spawning the engine sidecar, reading its handshake, logging its output, and
//! stopping it gracefully (HTTP shutdown -> SIGTERM group -> SIGKILL group).

use super::paths::{self, SharedToken};
use super::{parse_ready_line, EngineInfo, EngineRole, READY_PREFIX};
use std::ffi::OsStr;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

fn lock_child(child: &Mutex<Child>) -> MutexGuard<'_, Child> {
    child.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[derive(Debug)]
pub enum SpawnError {
    Spawn(String),
    Timeout(Duration),
    ExitedBeforeReady(Option<i32>),
    InvalidHandshake(String),
    /// Supervisor shutdown began while waiting for READY.
    Cancelled,
}

impl SpawnError {
    pub fn exit_code(&self) -> Option<i32> {
        match self {
            SpawnError::ExitedBeforeReady(code) => *code,
            _ => None,
        }
    }
}

impl std::fmt::Display for SpawnError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            SpawnError::Spawn(err) => write!(f, "spawn failed: {err}"),
            SpawnError::Timeout(d) => write!(f, "handshake timed out after {} ms", d.as_millis()),
            SpawnError::ExitedBeforeReady(Some(code)) => {
                write!(f, "engine exited before READY (code {code})")
            }
            SpawnError::ExitedBeforeReady(None) => write!(f, "engine exited before READY"),
            SpawnError::InvalidHandshake(err) => write!(f, "invalid handshake: {err}"),
            SpawnError::Cancelled => write!(f, "startup cancelled by shutdown"),
        }
    }
}

pub struct SpawnedEngine {
    pub info: EngineInfo,
    pub child: Arc<Mutex<Child>>,
}

fn extract_token_from_ready_line(line: &str) -> Option<String> {
    let json = line.strip_prefix(READY_PREFIX)?;
    let value: serde_json::Value = serde_json::from_str(json).ok()?;
    value.get("token").and_then(|t| t.as_str()).map(str::to_string)
}

#[cfg(unix)]
pub fn signal_group(pid: u32, signal: i32) {
    if pid == 0 {
        return;
    }
    let pid = pid as i32;
    // Negative pid targets the process group created with process_group(0).
    let rc = unsafe { libc::kill(-pid, signal) };
    if rc != 0 {
        unsafe {
            libc::kill(pid, signal);
        }
    }
}

#[cfg(unix)]
pub fn terminate_child(child: &Arc<Mutex<Child>>, pid: u32) {
    let _ = child;
    signal_group(pid, libc::SIGTERM);
}

#[cfg(unix)]
pub fn force_kill_child(child: &Arc<Mutex<Child>>, pid: u32) {
    let _ = child;
    signal_group(pid, libc::SIGKILL);
}

#[cfg(windows)]
pub fn terminate_child(child: &Arc<Mutex<Child>>, _pid: u32) {
    let mut c = lock_child(child);
    let _ = c.kill();
}

#[cfg(windows)]
pub fn force_kill_child(child: &Arc<Mutex<Child>>, _pid: u32) {
    let mut c = lock_child(child);
    let _ = c.kill();
}

#[cfg(not(any(unix, windows)))]
pub fn terminate_child(child: &Arc<Mutex<Child>>, _pid: u32) {
    let mut c = lock_child(child);
    let _ = c.kill();
}

#[cfg(not(any(unix, windows)))]
pub fn force_kill_child(child: &Arc<Mutex<Child>>, _pid: u32) {
    let mut c = lock_child(child);
    let _ = c.kill();
}

/// Returns true once the child has exited (reaping it if needed).
pub fn poll_exited(child: &Arc<Mutex<Child>>) -> bool {
    let mut c = lock_child(child);
    match c.try_wait() {
        Ok(Some(_)) => true,
        Ok(None) => false,
        Err(_) => true,
    }
}

fn force_stop_and_wait(child: &mut Child) -> Option<i32> {
    let pid = child.id();
    #[cfg(unix)]
    signal_group(pid, libc::SIGKILL);
    #[cfg(not(unix))]
    {
        let _ = pid;
        let _ = child.kill();
    }
    child.wait().ok().and_then(|status| status.code())
}

/// Spawn `ultra-engine --role <role> --protocol 1 --data-dir <dir>` and wait
/// for the single `ULTRA_ENGINE_READY <json>` stdout line within the timeout.
/// The ready line (which carries the bearer token) is never logged.
pub fn spawn_and_handshake(
    role: EngineRole,
    bin: &Path,
    data_dir: &Path,
    log_dir: &Path,
    path_env: Option<&OsStr>,
    handshake_timeout: Duration,
    shutdown: &AtomicBool,
    token_slot: SharedToken,
) -> Result<SpawnedEngine, SpawnError> {
    let log_path = paths::engine_log_path(log_dir, role.as_str());
    let mut cmd = Command::new(bin);
    cmd.arg("--role")
        .arg(role.as_str())
        .arg("--protocol")
        .arg("1")
        .arg("--data-dir")
        .arg(data_dir);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(path) = path_env {
        cmd.env("PATH", path);
    }
    #[cfg(not(debug_assertions))]
    {
        // Packaged builds never inherit test/mock hooks into the engine.
        cmd.env_remove("ULTRA_TEST");
        cmd.env_remove("ULTRA_MOCK");
        cmd.env_remove("ULTRA_MOCK_SCRIPT");
        cmd.env_remove("ULTRA_LIVE");
        cmd.env_remove("ULTRA_USER_DATA");
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // Own process group so shutdown can signal the engine and any children
        // it failed to reap.
        cmd.process_group(0);
    }

    let mut child = cmd.spawn().map_err(|e| SpawnError::Spawn(e.to_string()))?;
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    if let Some(stderr) = stderr {
        let log_path = log_path.clone();
        let token_slot = Arc::clone(&token_slot);
        let _ = thread::Builder::new()
            .name(format!("engine-{}-stderr", role.as_str()))
            .spawn(move || {
                let reader = BufReader::new(stderr);
                for line in reader.lines() {
                    match line {
                        Ok(line) => {
                            let token = paths::read_token(&token_slot);
                            let safe = paths::redact_token(&line, token.as_deref());
                            paths::append_log_line(&log_path, &format!("[stderr] {safe}"));
                        }
                        Err(_) => break,
                    }
                }
            });
    }

    let (ready_tx, ready_rx) = mpsc::channel::<Option<String>>();
    match stdout {
        Some(stdout) => {
            let log_path = log_path.clone();
            let token_slot = Arc::clone(&token_slot);
            let _ = thread::Builder::new()
                .name(format!("engine-{}-stdout", role.as_str()))
                .spawn(move || {
                    let reader = BufReader::new(stdout);
                    let mut ready_sent = false;
                    for line in reader.lines() {
                        match line {
                            Ok(line) => {
                                if !ready_sent && line.starts_with(READY_PREFIX) {
                                    ready_sent = true;
                                    // Store the token for redaction before anything else
                                    // can log it; the raw ready line itself is never logged.
                                    if let Some(token) = extract_token_from_ready_line(&line) {
                                        paths::set_token(&token_slot, token);
                                    }
                                    let _ = ready_tx.send(Some(line));
                                    continue;
                                }
                                let token = paths::read_token(&token_slot);
                                let safe = paths::redact_token(&line, token.as_deref());
                                paths::append_log_line(&log_path, &format!("[stdout] {safe}"));
                            }
                            Err(_) => break,
                        }
                    }
                    if !ready_sent {
                        let _ = ready_tx.send(None);
                    }
                });
        }
        None => {
            let _ = ready_tx.send(None);
        }
    }

    let deadline = Instant::now() + handshake_timeout;
    let ready_line = loop {
        if shutdown.load(Ordering::SeqCst) {
            let _ = force_stop_and_wait(&mut child);
            return Err(SpawnError::Cancelled);
        }
        let now = Instant::now();
        if now >= deadline {
            let _ = force_stop_and_wait(&mut child);
            return Err(SpawnError::Timeout(handshake_timeout));
        }
        let wait = (deadline - now).min(Duration::from_millis(50));
        match ready_rx.recv_timeout(wait) {
            Ok(Some(line)) => break line,
            Ok(None) => {
                let code = force_stop_and_wait(&mut child);
                return Err(SpawnError::ExitedBeforeReady(code));
            }
            Err(RecvTimeoutError::Timeout) => continue,
            Err(RecvTimeoutError::Disconnected) => {
                let code = force_stop_and_wait(&mut child);
                return Err(SpawnError::ExitedBeforeReady(code));
            }
        }
    };

    match parse_ready_line(&ready_line, Some(role)) {
        Ok(ready) => {
            if ready.pid != child.id() {
                let _ = force_stop_and_wait(&mut child);
                return Err(SpawnError::InvalidHandshake(
                    "engine pid does not match the spawned child".into(),
                ));
            }
            paths::set_token(&token_slot, ready.token.clone());
            let info = EngineInfo {
                port: ready.port as u16,
                token: ready.token.clone(),
                protocol: ready.protocol,
                pid: ready.pid,
            };
            Ok(SpawnedEngine {
                info,
                child: Arc::new(Mutex::new(child)),
            })
        }
        Err(err) => {
            let _ = force_stop_and_wait(&mut child);
            Err(SpawnError::InvalidHandshake(err))
        }
    }
}

/// Minimal HTTP/1.1 `POST /v1/shutdown` with the per-process bearer token.
/// Deliberately tiny (no HTTP client dependency); the engine may close the
/// connection as it stops, so a 2xx response is success and transport errors
/// just fall through to the signal escalation in the supervisor.
pub fn post_shutdown(port: u16, token: &str, timeout: Duration) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = match TcpStream::connect_timeout(&addr, timeout) {
        Ok(stream) => stream,
        Err(_) => return false,
    };
    let _ = stream.set_read_timeout(Some(timeout));
    let _ = stream.set_write_timeout(Some(timeout));
    let request = format!(
        "POST /v1/shutdown HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {token}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
    );
    if stream.write_all(request.as_bytes()).is_err() {
        return false;
    }
    let _ = stream.flush();
    let mut buf = [0u8; 512];
    let n = match stream.read(&mut buf) {
        Ok(n) => n,
        Err(_) => return false,
    };
    if n == 0 {
        return false;
    }
    let head = String::from_utf8_lossy(&buf[..n]);
    let status_line = head.lines().next().unwrap_or("");
    let mut parts = status_line.split_whitespace();
    let _proto = parts.next();
    match parts.next().and_then(|code| code.parse::<u16>().ok()) {
        Some(code) => (200..300).contains(&code),
        None => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    #[test]
    fn post_shutdown_sends_bearer_token_and_checks_2xx() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let token = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
        let handle = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = [0u8; 1024];
            let n = stream.read(&mut buf).unwrap();
            let request = String::from_utf8_lossy(&buf[..n]).to_string();
            assert!(request.starts_with("POST /v1/shutdown HTTP/1.1\r\n"));
            assert!(request.contains(&format!("Authorization: Bearer {token}\r\n")));
            assert!(request.contains("Host: 127.0.0.1:"));
            let _ = stream.write_all(
                b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{\"ok\":true}",
            );
        });
        assert!(post_shutdown(port, token, Duration::from_millis(500)));
        handle.join().unwrap();
    }

    #[test]
    fn post_shutdown_rejects_non_2xx_and_connection_errors() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let handle = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = [0u8; 1024];
            let _ = stream.read(&mut buf);
            let _ = stream.write_all(b"HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n");
        });
        assert!(!post_shutdown(port, "bad-token", Duration::from_millis(500)));
        handle.join().unwrap();

        // Closed port (connection refused) returns false quickly.
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let dead_port = listener.local_addr().unwrap().port();
        drop(listener);
        assert!(!post_shutdown(dead_port, "token", Duration::from_millis(200)));
    }
}
