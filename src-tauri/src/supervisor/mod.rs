//! Engine sidecar supervisor: one process per role (`run`, `memory`).
//!
//! Lifecycle:
//! 1. spawn `ultra-engine --role <role> --protocol 1 --data-dir <dir>`;
//! 2. read + validate the `ULTRA_ENGINE_READY <json>` handshake (5 s);
//! 3. store `{port, token, protocol, pid}` in memory only and emit
//!    `engine:ready`; token never goes to disk or logs;
//! 4. on unexpected exit: emit `engine:status exited`, apply the crash fence
//!    (3 restarts / 30 s, backoff 0/250/500/1000/2000 ms) and respawn, or
//!    emit `engine:status fenced` and stop. In-flight runs are never re-posted.
//! 5. on quit: `POST /v1/shutdown` (Bearer token) -> wait 5 s -> SIGTERM
//!    process group -> wait 2 s -> SIGKILL process group.

pub mod fence;
pub mod paths;
pub mod process;

use crate::events::EventSink;
use fence::{CrashFence, FenceDecision};
use process::SpawnError;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::ffi::OsString;
use std::fmt;
use std::path::PathBuf;
use std::process::Child;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

pub const READY_PREFIX: &str = "ULTRA_ENGINE_READY ";
pub const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(5);
pub const GRACEFUL_SHUTDOWN_WAIT: Duration = Duration::from_secs(5);
pub const TERMINATE_WAIT: Duration = Duration::from_secs(2);
pub const KILL_WAIT: Duration = Duration::from_secs(1);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum EngineRole {
    Run,
    Memory,
}

impl EngineRole {
    pub const ALL: [EngineRole; 2] = [EngineRole::Run, EngineRole::Memory];

    pub fn as_str(self) -> &'static str {
        match self {
            EngineRole::Run => "run",
            EngineRole::Memory => "memory",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "run" => Some(EngineRole::Run),
            "memory" => Some(EngineRole::Memory),
            _ => None,
        }
    }
}

impl fmt::Display for EngineRole {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Wire shape of the `ULTRA_ENGINE_READY` JSON line. Mirrors the TypeBox
/// `EngineReady` contract (additionalProperties: false).
#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct EngineReady {
    pub role: String,
    pub port: u32,
    pub token: String,
    pub protocol: u32,
    pub pid: u32,
}

impl fmt::Debug for EngineReady {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("EngineReady")
            .field("role", &self.role)
            .field("port", &self.port)
            .field("token", &"[redacted]")
            .field("protocol", &self.protocol)
            .field("pid", &self.pid)
            .finish()
    }
}

impl EngineReady {
    pub fn role_enum(&self) -> Option<EngineRole> {
        EngineRole::parse(&self.role)
    }

    pub fn to_event(&self) -> EngineReadyEvent {
        EngineReadyEvent {
            role: self.role.clone(),
            port: self.port as u16,
            token: self.token.clone(),
            protocol: self.protocol,
            pid: self.pid,
        }
    }
}

/// Validate a stdout line against the handshake contract.
pub fn parse_ready_line(line: &str, expected: Option<EngineRole>) -> Result<EngineReady, String> {
    let trimmed = line.trim_end_matches(['\r', '\n']);
    let Some(json) = trimmed.strip_prefix(READY_PREFIX) else {
        return Err("missing ULTRA_ENGINE_READY prefix".into());
    };
    let ready: EngineReady =
        serde_json::from_str(json).map_err(|err| format!("invalid handshake JSON: {err}"))?;
    let role = ready
        .role_enum()
        .ok_or_else(|| format!("unknown engine role `{}`", ready.role))?;
    if let Some(expected) = expected {
        if role != expected {
            return Err(format!(
                "engine role mismatch: expected {}, got {}",
                expected, role
            ));
        }
    }
    if ready.protocol != 1 {
        return Err(format!("unsupported engine protocol {}", ready.protocol));
    }
    if ready.port == 0 || ready.port > 65535 {
        return Err(format!("engine port {} out of range", ready.port));
    }
    let token_len = ready.token.chars().count();
    if token_len < 32 || token_len > 256 {
        return Err(format!("engine token length {token_len} out of range"));
    }
    if ready
        .token
        .chars()
        .any(|c| c.is_whitespace() || c.is_control())
    {
        return Err("engine token contains whitespace or control characters".into());
    }
    if ready.pid == 0 {
        return Err("engine pid must be positive".into());
    }
    if !ready
        .token
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("engine token contains unsupported characters".into());
    }
    Ok(ready)
}

/// Payload emitted on `engine:ready` and returned by `engine_info`.
#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct EngineReadyEvent {
    pub role: String,
    pub port: u16,
    pub token: String,
    pub protocol: u32,
    pub pid: u32,
}

impl fmt::Debug for EngineReadyEvent {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("EngineReadyEvent")
            .field("role", &self.role)
            .field("port", &self.port)
            .field("token", &"[redacted]")
            .field("protocol", &self.protocol)
            .field("pid", &self.pid)
            .finish()
    }
}

/// Connection info returned by `engine_info(role)`; token stays in memory.
#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct EngineInfo {
    pub port: u16,
    pub token: String,
    pub protocol: u32,
    pub pid: u32,
}

impl fmt::Debug for EngineInfo {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("EngineInfo")
            .field("port", &self.port)
            .field("token", &"[redacted]")
            .field("protocol", &self.protocol)
            .field("pid", &self.pid)
            .finish()
    }
}

/// Payload emitted on `engine:status`; `code` is omitted when absent.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct EngineStatusPayload {
    pub role: String,
    pub state: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<i32>,
}

impl EngineStatusPayload {
    pub fn new(role: EngineRole, state: &str, code: Option<i32>) -> Self {
        Self {
            role: role.as_str().to_string(),
            state: state.to_string(),
            code,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum EngineState {
    Starting,
    Ready,
    Exited,
    Fenced,
}

impl EngineState {
    fn as_str(self) -> &'static str {
        match self {
            EngineState::Starting => "starting",
            EngineState::Ready => "ready",
            EngineState::Exited => "exited",
            EngineState::Fenced => "fenced",
        }
    }
}

struct RoleSlot {
    state: EngineState,
    info: Option<EngineInfo>,
    child: Option<Arc<Mutex<Child>>>,
    generation: u64,
    last_code: Option<i32>,
}

impl Default for RoleSlot {
    fn default() -> Self {
        Self {
            state: EngineState::Exited,
            info: None,
            child: None,
            generation: 0,
            last_code: None,
        }
    }
}

struct SupervisorInner {
    roles: HashMap<EngineRole, RoleSlot>,
    fences: HashMap<EngineRole, CrashFence>,
}

pub struct SupervisorConfig {
    pub engine_bin_override: Option<PathBuf>,
    pub target_triple: String,
    pub data_dir: PathBuf,
    pub log_dir: PathBuf,
    pub handshake_timeout: Duration,
    pub graceful_shutdown_wait: Duration,
    pub terminate_wait: Duration,
    pub kill_wait: Duration,
    pub path_env: Option<OsString>,
}

impl SupervisorConfig {
    pub fn new(data_dir: PathBuf, log_dir: PathBuf) -> Self {
        Self {
            engine_bin_override: None,
            target_triple: env!("ULTRA_TARGET_TRIPLE").to_string(),
            data_dir,
            log_dir,
            handshake_timeout: HANDSHAKE_TIMEOUT,
            graceful_shutdown_wait: GRACEFUL_SHUTDOWN_WAIT,
            terminate_wait: TERMINATE_WAIT,
            kill_wait: KILL_WAIT,
            path_env: None,
        }
    }
}

fn lock_inner<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

struct ShutdownProc {
    info: Option<EngineInfo>,
    child: Option<Arc<Mutex<Child>>>,
    pid: u32,
    exited: bool,
}

fn poll_proc_exited(proc: &mut ShutdownProc) -> bool {
    if proc.exited {
        return true;
    }
    match &proc.child {
        Some(child) => {
            if process::poll_exited(child) {
                proc.exited = true;
            }
            proc.exited
        }
        None => {
            proc.exited = true;
            true
        }
    }
}

pub struct EngineSupervisor {
    inner: Mutex<SupervisorInner>,
    sink: Arc<dyn EventSink>,
    config: SupervisorConfig,
    shutdown: AtomicBool,
}

impl EngineSupervisor {
    pub fn new(sink: Arc<dyn EventSink>, config: SupervisorConfig) -> Arc<Self> {
        let mut roles = HashMap::new();
        for role in EngineRole::ALL {
            roles.insert(role, RoleSlot::default());
        }
        let mut fences = HashMap::new();
        for role in EngineRole::ALL {
            fences.insert(role, CrashFence::new());
        }
        Arc::new(Self {
            inner: Mutex::new(SupervisorInner { roles, fences }),
            sink,
            config,
            shutdown: AtomicBool::new(false),
        })
    }

    pub fn start_all(self: &Arc<Self>) {
        for role in EngineRole::ALL {
            let sup = Arc::clone(self);
            let _ = thread::Builder::new()
                .name(format!("engine-{}-start", role.as_str()))
                .spawn(move || sup.start_role(role));
        }
    }

    fn begin_attempt(&self, role: EngineRole) -> Option<u64> {
        if self.shutdown.load(Ordering::SeqCst) {
            return None;
        }
        let mut g = lock_inner(&self.inner);
        let slot = g.roles.get_mut(&role)?;
        if matches!(slot.state, EngineState::Starting | EngineState::Ready) {
            return None;
        }
        slot.generation = slot.generation.wrapping_add(1);
        slot.state = EngineState::Starting;
        slot.info = None;
        slot.child = None;
        slot.last_code = None;
        Some(slot.generation)
    }

    pub fn start_role(self: &Arc<Self>, role: EngineRole) {
        let Some(generation) = self.begin_attempt(role) else {
            return;
        };
        self.sink
            .engine_status(EngineStatusPayload::new(role, "starting", None));

        let current_exe = std::env::current_exe().unwrap_or_else(|_| PathBuf::from("ultra-shell"));
        let bin = match paths::resolve_engine_binary(
            &current_exe,
            self.config.engine_bin_override.as_deref(),
            &self.config.target_triple,
        ) {
            Ok(bin) => bin,
            Err(err) => {
                eprintln!("[supervisor] {} engine binary not found: {err}", role.as_str());
                self.handle_down(role, generation, None);
                return;
            }
        };

        // A per-spawn slot keeps each engine's token redacted in its own log
        // threads even when both roles (or a restarted role) are active.
        let token_slot = paths::new_shared_token();
        match process::spawn_and_handshake(
            role,
            &bin,
            &self.config.data_dir,
            &self.config.log_dir,
            self.config.path_env.as_deref(),
            self.config.handshake_timeout,
            &self.shutdown,
            token_slot,
        ) {
            Ok(spawned) => {
                let accepted = {
                    let mut g = lock_inner(&self.inner);
                    let slot = g.roles.get_mut(&role).expect("role slot exists");
                    if self.shutdown.load(Ordering::SeqCst) || slot.generation != generation {
                        false
                    } else {
                        slot.child = Some(Arc::clone(&spawned.child));
                        slot.info = Some(spawned.info.clone());
                        slot.state = EngineState::Ready;
                        true
                    }
                };
                if !accepted {
                    process::force_kill_child(&spawned.child, spawned.info.pid);
                    return;
                }
                let event = EngineReadyEvent {
                    role: role.as_str().to_string(),
                    port: spawned.info.port,
                    token: spawned.info.token.clone(),
                    protocol: spawned.info.protocol,
                    pid: spawned.info.pid,
                };
                self.sink.engine_ready(event);

                let sup = Arc::clone(self);
                let child = Arc::clone(&spawned.child);
                let _ = thread::Builder::new()
                    .name(format!("engine-{}-monitor", role.as_str()))
                    .spawn(move || {
                        let code: Option<i32> = loop {
                            let status = {
                                let mut c = lock_inner(&child);
                                c.try_wait()
                            };
                            match status {
                                Ok(Some(status)) => break status.code(),
                                Ok(None) => thread::sleep(Duration::from_millis(25)),
                                Err(_) => break None,
                            }
                        };
                        sup.handle_down(role, generation, code);
                    });
            }
            Err(err) => {
                match &err {
                    SpawnError::Cancelled => {}
                    _ => eprintln!(
                        "[supervisor] {} engine start failed: {err}",
                        role.as_str()
                    ),
                }
                self.handle_down(role, generation, err.exit_code());
            }
        }
    }

    fn handle_down(self: &Arc<Self>, role: EngineRole, generation: u64, code: Option<i32>) {
        let decision = {
            let mut g = lock_inner(&self.inner);
            let slot = g.roles.get_mut(&role).expect("role slot exists");
            if slot.generation != generation {
                return;
            }
            slot.info = None;
            slot.child = None;
            slot.last_code = code;
            slot.state = EngineState::Exited;
            if self.shutdown.load(Ordering::SeqCst) {
                return;
            }
            let fence = g.fences.entry(role).or_insert_with(CrashFence::new);
            fence.record_crash(Instant::now())
        };

        self.sink
            .engine_status(EngineStatusPayload::new(role, "exited", code));

        match decision {
            FenceDecision::Fenced { .. } => {
                {
                    let mut g = lock_inner(&self.inner);
                    let slot = g.roles.get_mut(&role).expect("role slot exists");
                    if slot.generation == generation {
                        slot.state = EngineState::Fenced;
                    }
                }
                self.sink
                    .engine_status(EngineStatusPayload::new(role, "fenced", None));
            }
            FenceDecision::Restart { delay_ms, .. } => {
                let sup = Arc::clone(self);
                let _ = thread::Builder::new()
                    .name(format!("engine-{}-restart", role.as_str()))
                    .spawn(move || {
                        if delay_ms > 0 {
                            thread::sleep(Duration::from_millis(delay_ms));
                        }
                        if sup.shutdown.load(Ordering::SeqCst) {
                            return;
                        }
                        let should_restart = {
                            let g = lock_inner(&sup.inner);
                            g.roles
                                .get(&role)
                                .map(|slot| {
                                    slot.generation == generation
                                        && slot.state == EngineState::Exited
                                })
                                .unwrap_or(false)
                        };
                        if should_restart {
                            sup.start_role(role);
                        }
                    });
            }
        }
    }

    /// Connection info for the renderer, or `None` until the engine is ready.
    pub fn engine_info(&self, role: EngineRole) -> Option<EngineInfo> {
        let g = lock_inner(&self.inner);
        let slot = g.roles.get(&role)?;
        if slot.state == EngineState::Ready {
            slot.info.clone()
        } else {
            None
        }
    }

    /// "starting" | "ready" | "exited" | "fenced".
    pub fn engine_status(&self, role: EngineRole) -> String {
        let g = lock_inner(&self.inner);
        g.roles
            .get(&role)
            .map(|slot| slot.state.as_str().to_string())
            .unwrap_or_else(|| "exited".to_string())
    }

    pub fn is_shutdown(&self) -> bool {
        self.shutdown.load(Ordering::SeqCst)
    }

    /// Stop both engines: authenticated HTTP shutdown, wait, SIGTERM group,
    /// wait, SIGKILL group. Returns true when every child exited. Idempotent.
    pub fn shutdown_all(&self) -> bool {
        self.shutdown.store(true, Ordering::SeqCst);
        let mut procs: Vec<ShutdownProc> = Vec::new();
        {
            let mut g = lock_inner(&self.inner);
            for role in EngineRole::ALL {
                if let Some(slot) = g.roles.get_mut(&role) {
                    // Invalidate monitor/restart generations so no further events
                    // or restarts fire for this shutdown.
                    slot.generation = slot.generation.wrapping_add(1);
                    let info = slot.info.take();
                    let child = slot.child.take();
                    slot.state = EngineState::Exited;
                    if info.is_some() || child.is_some() {
                        let pid = child
                            .as_ref()
                            .map(|c| lock_inner(c).id())
                            .or_else(|| info.as_ref().map(|i| i.pid))
                            .unwrap_or(0);
                        procs.push(ShutdownProc {
                            info,
                            child,
                            pid,
                            exited: false,
                        });
                    }
                }
            }
        }
        if procs.is_empty() {
            return true;
        }

        // 1. Authenticated graceful shutdown request.
        for proc in &procs {
            if let Some(info) = &proc.info {
                let _ = process::post_shutdown(info.port, &info.token, Duration::from_millis(400));
            }
        }

        fn all_exited(procs: &mut [ShutdownProc]) -> bool {
            let mut all = true;
            for proc in procs.iter_mut() {
                if !poll_proc_exited(proc) {
                    all = false;
                }
            }
            all
        }

        fn wait_until(procs: &mut [ShutdownProc], timeout: Duration) -> bool {
            let deadline = Instant::now() + timeout;
            loop {
                if all_exited(procs) {
                    return true;
                }
                if Instant::now() >= deadline {
                    return false;
                }
                thread::sleep(Duration::from_millis(25));
            }
        }

        // 2. Wait for graceful exit.
        if wait_until(&mut procs, self.config.graceful_shutdown_wait) {
            return true;
        }

        // 3. SIGTERM the remaining process groups.
        for proc in procs.iter_mut() {
            if !proc.exited {
                if let Some(child) = &proc.child {
                    process::terminate_child(child, proc.pid);
                }
            }
        }
        if wait_until(&mut procs, self.config.terminate_wait) {
            return true;
        }

        // 4. SIGKILL the remaining process groups.
        for proc in procs.iter_mut() {
            if !proc.exited {
                if let Some(child) = &proc.child {
                    process::force_kill_child(child, proc.pid);
                }
            }
        }
        wait_until(&mut procs, self.config.kill_wait)
    }
}

impl Drop for EngineSupervisor {
    fn drop(&mut self) {
        self.shutdown.store(true, Ordering::SeqCst);
        let g = lock_inner(&self.inner);
        for slot in g.roles.values() {
            if let Some(child) = &slot.child {
                let pid = lock_inner(child).id();
                process::force_kill_child(child, pid);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::events::EventSink;

    #[derive(Debug, Clone, PartialEq, Eq)]
    enum Recorded {
        Ready(EngineReadyEvent),
        Status(EngineStatusPayload),
    }

    #[derive(Default)]
    struct RecordingSink {
        events: Mutex<Vec<Recorded>>,
    }

    impl RecordingSink {
        fn snapshot(&self) -> Vec<Recorded> {
            lock_inner(&self.events).clone()
        }

        fn has_status(&self, role: EngineRole, state: &str) -> bool {
            self.snapshot().iter().any(|event| {
                matches!(event, Recorded::Status(p) if p.role == role.as_str() && p.state == state)
            })
        }
    }

    impl EventSink for RecordingSink {
        fn engine_ready(&self, payload: EngineReadyEvent) {
            lock_inner(&self.events).push(Recorded::Ready(payload));
        }

        fn engine_status(&self, payload: EngineStatusPayload) {
            lock_inner(&self.events).push(Recorded::Status(payload));
        }
    }

    fn wait_until(timeout: Duration, mut check: impl FnMut() -> bool) -> bool {
        let deadline = Instant::now() + timeout;
        loop {
            if check() {
                return true;
            }
            if Instant::now() >= deadline {
                return false;
            }
            thread::sleep(Duration::from_millis(20));
        }
    }

    fn temp_dir(label: &str) -> PathBuf {
        let id = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "ultra-supervisor-{label}-{}-{id}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[cfg(unix)]
    fn write_script(path: &std::path::Path, body: &str) {
        use std::os::unix::fs::PermissionsExt;
        std::fs::write(path, body).unwrap();
        let mut perms = std::fs::metadata(path).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(path, perms).unwrap();
    }

    fn test_config(dir: &std::path::Path, bin: PathBuf) -> SupervisorConfig {
        SupervisorConfig {
            engine_bin_override: Some(bin),
            target_triple: "x86_64-unknown-linux-gnu".into(),
            data_dir: dir.join("data"),
            log_dir: dir.join("logs"),
            handshake_timeout: Duration::from_secs(2),
            graceful_shutdown_wait: Duration::from_millis(150),
            terminate_wait: Duration::from_millis(800),
            kill_wait: Duration::from_millis(500),
            path_env: None,
        }
    }

    #[test]
    fn parses_and_validates_ready_lines() {
        let token = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
        let line = format!(
            "ULTRA_ENGINE_READY {{\"role\":\"run\",\"port\":53421,\"token\":\"{token}\",\"protocol\":1,\"pid\":123}}"
        );
        let ready = parse_ready_line(&line, Some(EngineRole::Run)).unwrap();
        assert_eq!(ready.port, 53421);
        assert_eq!(ready.protocol, 1);
        assert_eq!(ready.pid, 123);
        assert_eq!(ready.token, token);
        assert!(parse_ready_line(&format!("{line}\r\n"), Some(EngineRole::Run)).is_ok());

        // Role mismatch.
        assert!(parse_ready_line(&line, Some(EngineRole::Memory)).is_err());
        // Unknown role.
        assert!(parse_ready_line(
            &format!("ULTRA_ENGINE_READY {{\"role\":\"other\",\"port\":1,\"token\":\"{token}\",\"protocol\":1,\"pid\":1}}"),
            None
        )
        .is_err());
        // Protocol mismatch.
        assert!(parse_ready_line(
            &format!("ULTRA_ENGINE_READY {{\"role\":\"run\",\"port\":1,\"token\":\"{token}\",\"protocol\":2,\"pid\":1}}"),
            None
        )
        .is_err());
        // Port out of range.
        for port in [0, 65536] {
            assert!(parse_ready_line(
                &format!("ULTRA_ENGINE_READY {{\"role\":\"run\",\"port\":{port},\"token\":\"{token}\",\"protocol\":1,\"pid\":1}}"),
                None
            )
            .is_err());
        }
        // Token too short / too long / whitespace.
        assert!(parse_ready_line(
            "ULTRA_ENGINE_READY {\"role\":\"run\",\"port\":1,\"token\":\"short\",\"protocol\":1,\"pid\":1}",
            None
        )
        .is_err());
        assert!(parse_ready_line(
            &format!("ULTRA_ENGINE_READY {{\"role\":\"run\",\"port\":1,\"token\":\"{}\",\"protocol\":1,\"pid\":1}}", "a".repeat(257)),
            None
        )
        .is_err());
        // Pid zero.
        assert!(parse_ready_line(
            &format!("ULTRA_ENGINE_READY {{\"role\":\"run\",\"port\":1,\"token\":\"{token}\",\"protocol\":1,\"pid\":0}}"),
            None
        )
        .is_err());
        // Unknown field / bad prefix / bad JSON.
        assert!(parse_ready_line(
            &format!("ULTRA_ENGINE_READY {{\"role\":\"run\",\"port\":1,\"token\":\"{token}\",\"protocol\":1,\"pid\":1,\"extra\":true}}"),
            None
        )
        .is_err());
        assert!(parse_ready_line("READY {}", None).is_err());
        assert!(parse_ready_line("ULTRA_ENGINE_READY {nope", None).is_err());
    }

    #[test]
    fn serialized_payload_shapes_match_contract() {
        let ready = EngineReadyEvent {
            role: "run".into(),
            port: 53421,
            token: "x".repeat(64),
            protocol: 1,
            pid: 42,
        };
        let value = serde_json::to_value(&ready).unwrap();
        assert_eq!(value["role"], "run");
        assert_eq!(value["port"], 53421);
        assert_eq!(value["protocol"], 1);
        assert_eq!(value["pid"], 42);
        assert_eq!(value["token"], "x".repeat(64));
        // Debug output never leaks the token.
        assert!(!format!("{ready:?}").contains(&"x".repeat(64)));
        let info = EngineInfo {
            port: 53421,
            token: "y".repeat(64),
            protocol: 1,
            pid: 7,
        };
        assert!(!format!("{info:?}").contains(&"y".repeat(64)));
        let value = serde_json::to_value(&info).unwrap();
        assert!(value.get("role").is_none());
        assert_eq!(value["port"], 53421);

        let status = EngineStatusPayload::new(EngineRole::Memory, "exited", Some(3));
        let value = serde_json::to_value(&status).unwrap();
        assert_eq!(value, serde_json::json!({"role":"memory","state":"exited","code":3}));
        let status = EngineStatusPayload::new(EngineRole::Run, "fenced", None);
        let value = serde_json::to_value(&status).unwrap();
        assert_eq!(value, serde_json::json!({"role":"run","state":"fenced"}));
    }

    #[cfg(unix)]
    #[test]
    fn supervisor_spawns_handshakes_logs_and_shuts_down_fake_engine() {
        let dir = temp_dir("lifecycle");
        let script = dir.join("fake-engine.sh");
        write_script(
            &script,
            r#"#!/bin/sh
role=""
while [ $# -gt 0 ]; do
  case "$1" in
    --role) role="$2"; shift 2;;
    --data-dir) shift 2;;
    *) shift;;
  esac
done
token=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
echo "fake engine starting for $role" >&2
echo "ULTRA_ENGINE_READY {\"role\":\"$role\",\"port\":1,\"token\":\"$token\",\"protocol\":1,\"pid\":$$}"
echo "post-ready line with $token" >&2
trap 'exit 0' TERM INT
while true; do sleep 1; done
"#,
        );
        let sink = Arc::new(RecordingSink::default());
        let supervisor = EngineSupervisor::new(sink.clone(), test_config(&dir, script));
        supervisor.start_all();

        assert!(wait_until(Duration::from_secs(4), || {
            supervisor.engine_info(EngineRole::Run).is_some()
                && supervisor.engine_info(EngineRole::Memory).is_some()
        }));
        let run_info = supervisor.engine_info(EngineRole::Run).unwrap();
        let memory_info = supervisor.engine_info(EngineRole::Memory).unwrap();
        assert_eq!(run_info.port, 1);
        assert_eq!(run_info.protocol, 1);
        assert_eq!(run_info.token.len(), 64);
        assert_ne!(run_info.pid, memory_info.pid);
        assert_eq!(supervisor.engine_status(EngineRole::Run), "ready");
        assert_eq!(supervisor.engine_status(EngineRole::Memory), "ready");

        let events = sink.snapshot();
        let ready_roles: Vec<&str> = events
            .iter()
            .filter_map(|event| match event {
                Recorded::Ready(p) => Some(p.role.as_str()),
                _ => None,
            })
            .collect();
        assert!(ready_roles.contains(&"run"));
        assert!(ready_roles.contains(&"memory"));
        assert!(sink.has_status(EngineRole::Run, "starting"));

        // Logs contain stderr/stdout lines, never the token. The post-ready
        // stderr line is drained asynchronously after the handshake, so wait
        // for the log pipe reader rather than racing it.
        let log_path = dir.join("logs/engine-run.log");
        assert!(wait_until(Duration::from_secs(2), || {
            std::fs::read_to_string(&log_path)
                .map(|text| text.contains("post-ready line with [redacted]"))
                .unwrap_or(false)
        }));
        let log = std::fs::read_to_string(&log_path).unwrap();
        assert!(log.contains("fake engine running") || log.contains("fake engine starting for run"));
        assert!(log.contains("post-ready line with [redacted]"));
        assert!(!log.contains(&run_info.token));
        assert!(!log.contains("ULTRA_ENGINE_READY"));

        // Graceful shutdown escalates to SIGTERM group (fake ignores HTTP).
        let started = Instant::now();
        assert!(supervisor.shutdown_all());
        assert!(started.elapsed() < Duration::from_secs(3));
        assert!(supervisor.engine_info(EngineRole::Run).is_none());
        assert!(supervisor.engine_info(EngineRole::Memory).is_none());
        assert_eq!(supervisor.engine_status(EngineRole::Run), "exited");
        // Idempotent.
        assert!(supervisor.shutdown_all());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn crash_fence_trips_after_three_restarts() {
        let dir = temp_dir("fence");
        let script = dir.join("crash-engine.sh");
        write_script(&script, "#!/bin/sh\nexit 3\n");
        let sink = Arc::new(RecordingSink::default());
        let supervisor = EngineSupervisor::new(sink.clone(), test_config(&dir, script));
        supervisor.start_role(EngineRole::Run);

        assert!(wait_until(Duration::from_secs(5), || {
            supervisor.engine_status(EngineRole::Run) == "fenced"
        }));
        let events = sink.snapshot();
        assert!(events.iter().all(|e| !matches!(e, Recorded::Ready(_))));
        let exited_count = events
            .iter()
            .filter(|e| matches!(e, Recorded::Status(p) if p.role == "run" && p.state == "exited"))
            .count();
        assert_eq!(exited_count, 4, "3 restarts + fenced crash");
        assert!(sink.has_status(EngineRole::Run, "fenced"));
        assert_eq!(supervisor.engine_info(EngineRole::Run), None);

        // Fenced role stays down; no further starting events.
        thread::sleep(Duration::from_millis(200));
        let starting_count = sink
            .snapshot()
            .iter()
            .filter(|e| matches!(e, Recorded::Status(p) if p.role == "run" && p.state == "starting"))
            .count();
        assert_eq!(starting_count, 4);
        assert!(supervisor.shutdown_all());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Optional real-sidecar smoke test (run with `ULTRA_TEST_REAL_ENGINE=1
    /// cargo test real_engine_sidecar -- --nocapture` after building the engine).
    #[cfg(unix)]
    #[test]
    fn real_engine_sidecar_smoke_when_requested() {
        if std::env::var("ULTRA_TEST_REAL_ENGINE").ok().as_deref() != Some("1") {
            return;
        }
        let triple = env!("ULTRA_TARGET_TRIPLE");
        let bin = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("binaries")
            .join(format!("ultra-engine-{triple}"));
        if !bin.is_file() {
            eprintln!("skipping real engine smoke: {} missing", bin.display());
            return;
        }
        let dir = temp_dir("real-engine");
        let sink = Arc::new(RecordingSink::default());
        let mut config = test_config(&dir, bin);
        config.handshake_timeout = Duration::from_secs(6);
        config.graceful_shutdown_wait = Duration::from_secs(5);
        let supervisor = EngineSupervisor::new(sink.clone(), config);
        supervisor.start_all();
        assert!(
            wait_until(Duration::from_secs(10), || {
                supervisor.engine_info(EngineRole::Run).is_some()
                    && supervisor.engine_info(EngineRole::Memory).is_some()
            }),
            "real engine roles did not become ready: {:?}",
            sink.snapshot()
        );
        let run_info = supervisor.engine_info(EngineRole::Run).unwrap();
        assert_eq!(run_info.protocol, 1);
        assert!(run_info.port >= 1);
        assert!(run_info.token.len() >= 32);
        let started = Instant::now();
        assert!(supervisor.shutdown_all());
        assert!(started.elapsed() < Duration::from_secs(5));
        for role in ["run", "memory"] {
            let log_path = dir.join("logs").join(format!("engine-{role}.log"));
            if let Ok(log) = std::fs::read_to_string(&log_path) {
                assert!(!log.contains(&run_info.token));
                assert!(!log.contains("ULTRA_ENGINE_READY"));
            }
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn handshake_timeout_is_a_startup_failure_and_shutdown_cancels() {
        let dir = temp_dir("timeout");
        let script = dir.join("slow-engine.sh");
        write_script(&script, "#!/bin/sh\nsleep 10\n");
        let sink = Arc::new(RecordingSink::default());
        let mut config = test_config(&dir, script);
        config.handshake_timeout = Duration::from_millis(150);
        let supervisor = EngineSupervisor::new(sink.clone(), config);
        supervisor.start_role(EngineRole::Memory);

        assert!(wait_until(Duration::from_secs(2), || {
            sink.has_status(EngineRole::Memory, "exited")
        }));
        assert!(supervisor.engine_info(EngineRole::Memory).is_none());

        // Shutdown must cancel in-flight handshake waits quickly.
        let started = Instant::now();
        assert!(supervisor.shutdown_all());
        assert!(started.elapsed() < Duration::from_secs(1));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
