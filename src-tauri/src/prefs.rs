//! App preferences (`ultra-state.json` v2) owned by the shell.
//!
//! Mirrors `app/src/main/persistence.ts` and the recent-project parts of
//! `project-catalog.ts`:
//! - v2 schema validation is strict (unknown fields rejected);
//! - v1 files are accepted only as input to the single-graph launch rule;
//! - writes are atomic (`tmp` + fsync + rename) and coalesced with a 250 ms
//!   trailing debounce; `flush` writes the latest accepted snapshot now.

use serde_json::{json, Map, Value};
use std::collections::HashSet;
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

pub const MAX_RECENT: usize = 8;
pub const MAX_RUN_SUMMARIES: usize = 20;
pub const MAX_GRAPH_LIST: usize = 200;
pub const MAX_PATH_LEN: usize = 4096;
pub const COALESCE_MS: u64 = 250;
const STATE_FILE: &str = "ultra-state.json";

pub fn state_file_for(dir: &Path) -> PathBuf {
    dir.join(STATE_FILE)
}

fn lock_inner<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

// ---------------------------------------------------------------------------
// JSON validation helpers
// ---------------------------------------------------------------------------

fn char_len(s: &str) -> usize {
    s.chars().count()
}

fn check_allowed_keys(map: &Map<String, Value>, allowed: &[&str], context: &str) -> Result<(), String> {
    for key in map.keys() {
        if !allowed.contains(&key.as_str()) {
            return Err(format!("{context}: unknown field `{key}`"));
        }
    }
    Ok(())
}

fn require_str<'a>(
    map: &'a Map<String, Value>,
    key: &str,
    min: usize,
    max: usize,
    context: &str,
) -> Result<&'a str, String> {
    let value = map
        .get(key)
        .ok_or_else(|| format!("{context}: missing field `{key}`"))?;
    let s = value
        .as_str()
        .ok_or_else(|| format!("{context}.{key}: expected string"))?;
    let len = char_len(s);
    if len < min || len > max {
        return Err(format!("{context}.{key}: length {len} outside {min}..={max}"));
    }
    Ok(s)
}

fn optional_str<'a>(
    map: &'a Map<String, Value>,
    key: &str,
    max: usize,
    context: &str,
) -> Result<Option<&'a str>, String> {
    match map.get(key) {
        None => Ok(None),
        Some(value) => {
            let s = value
                .as_str()
                .ok_or_else(|| format!("{context}.{key}: expected string"))?;
            if char_len(s) > max {
                return Err(format!("{context}.{key}: length exceeds {max}"));
            }
            Ok(Some(s))
        }
    }
}

fn require_nonneg_int(map: &Map<String, Value>, key: &str, context: &str) -> Result<u64, String> {
    let value = map
        .get(key)
        .ok_or_else(|| format!("{context}: missing field `{key}`"))?;
    value
        .as_u64()
        .ok_or_else(|| format!("{context}.{key}: expected non-negative integer"))
}

fn validate_open_graph(value: &Value) -> Result<(), String> {
    let map = value
        .as_object()
        .ok_or_else(|| "open: expected object".to_string())?;
    check_allowed_keys(map, &["projectPath", "graphFile"], "open")?;
    require_str(map, "projectPath", 1, MAX_PATH_LEN, "open")?;
    require_str(map, "graphFile", 1, 255, "open")?;
    Ok(())
}

fn validate_provider_pref(value: &Value, context: &str) -> Result<(), String> {
    let map = value
        .as_object()
        .ok_or_else(|| format!("{context}: expected object"))?;
    check_allowed_keys(
        map,
        &[
            "where",
            "endpoint",
            "model",
            "remoteEndpoint",
            "remoteModel",
            "cliEndpoint",
            "cliModel",
        ],
        context,
    )?;
    let where_value = require_str(map, "where", 1, 16, context)?;
    if !matches!(where_value, "local" | "remote" | "cli") {
        return Err(format!("{context}.where: unsupported value `{where_value}`"));
    }
    require_str(map, "endpoint", 0, 2048, context)?;
    require_str(map, "model", 0, 256, context)?;
    require_str(map, "remoteEndpoint", 0, 2048, context)?;
    require_str(map, "remoteModel", 0, 256, context)?;
    optional_str(map, "cliEndpoint", 64, context)?;
    optional_str(map, "cliModel", 256, context)?;
    Ok(())
}

fn validate_memory_prefs(value: &Value) -> Result<(), String> {
    let map = value
        .as_object()
        .ok_or_else(|| "memory: expected object".to_string())?;
    check_allowed_keys(map, &["embed", "llm"], "memory")?;
    let embed = map
        .get("embed")
        .ok_or_else(|| "memory: missing field `embed`".to_string())?;
    let llm = map
        .get("llm")
        .ok_or_else(|| "memory: missing field `llm`".to_string())?;
    validate_provider_pref(embed, "memory.embed")?;
    validate_provider_pref(llm, "memory.llm")?;
    Ok(())
}

fn is_node_id(s: &str) -> bool {
    match s.strip_prefix("node-") {
        Some(rest) => !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'),
        None => false,
    }
}

fn is_run_id(s: &str) -> bool {
    match s.strip_prefix("run-") {
        Some(rest) => !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit()),
        None => false,
    }
}

fn validate_run_summary(value: &Value) -> Result<(), String> {
    let map = value
        .as_object()
        .ok_or_else(|| "run summary: expected object".to_string())?;
    check_allowed_keys(
        map,
        &["id", "graphPath", "transport", "phase", "startedAt", "finishedAt", "agents"],
        "run summary",
    )?;
    let id = require_str(map, "id", 1, 128, "run summary")?;
    if !is_run_id(id) {
        return Err("run summary.id: invalid run id".into());
    }
    require_str(map, "graphPath", 1, MAX_PATH_LEN, "run summary")?;
    let transport = require_str(map, "transport", 1, 16, "run summary")?;
    if !matches!(transport, "mock" | "live") {
        return Err("run summary.transport: expected mock or live".into());
    }
    let phase = require_str(map, "phase", 1, 32, "run summary")?;
    if !matches!(phase, "finished" | "checker-failed" | "cancelled") {
        return Err("run summary.phase: unsupported value".into());
    }
    require_nonneg_int(map, "startedAt", "run summary")?;
    require_nonneg_int(map, "finishedAt", "run summary")?;
    let agents = map
        .get("agents")
        .and_then(Value::as_array)
        .ok_or_else(|| "run summary.agents: expected array".to_string())?;
    if agents.len() > 40 {
        return Err("run summary.agents: more than 40 agents".into());
    }
    for agent in agents {
        let agent_map = agent
            .as_object()
            .ok_or_else(|| "run summary agent: expected object".to_string())?;
        check_allowed_keys(agent_map, &["id", "status", "sentence"], "run summary agent")?;
        let agent_id = require_str(agent_map, "id", 1, 128, "run summary agent")?;
        if !is_node_id(agent_id) {
            return Err("run summary agent.id: invalid node id".into());
        }
        let status = require_str(agent_map, "status", 1, 32, "run summary agent")?;
        if !matches!(status, "queued" | "running" | "ok" | "failed" | "skipped" | "killed") {
            return Err("run summary agent.status: unsupported value".into());
        }
        require_str(agent_map, "sentence", 0, 120, "run summary agent")?;
    }
    Ok(())
}

/// Strict v2 contract check. Mirrors TypeBox `PersistedState` (additional
/// properties disallowed at every level).
pub fn validate_v2(value: &Value) -> Result<(), String> {
    let map = value
        .as_object()
        .ok_or_else(|| "state: expected object".to_string())?;
    check_allowed_keys(map, &["version", "recentProjects", "open", "memory", "runs"], "state")?;
    let version = map
        .get("version")
        .and_then(Value::as_u64)
        .ok_or_else(|| "state.version: expected integer 2".to_string())?;
    if version != 2 {
        return Err(format!("state.version: expected 2, got {version}"));
    }
    let recent = map
        .get("recentProjects")
        .and_then(Value::as_array)
        .ok_or_else(|| "state.recentProjects: expected array".to_string())?;
    if recent.len() > MAX_RECENT {
        return Err("state.recentProjects: more than 8 entries".into());
    }
    for entry in recent {
        let s = entry
            .as_str()
            .ok_or_else(|| "state.recentProjects: expected strings".to_string())?;
        let len = char_len(s);
        if len < 1 || len > MAX_PATH_LEN {
            return Err("state.recentProjects: path length out of range".into());
        }
    }
    if let Some(open) = map.get("open") {
        validate_open_graph(open)?;
    }
    if let Some(memory) = map.get("memory") {
        validate_memory_prefs(memory)?;
    }
    if let Some(runs) = map.get("runs") {
        let runs_map = runs
            .as_object()
            .ok_or_else(|| "state.runs: expected object".to_string())?;
        for (key, list) in runs_map {
            let key_len = char_len(key);
            if key_len < 1 || key_len > MAX_PATH_LEN {
                return Err("state.runs: key length out of range".into());
            }
            let list = list
                .as_array()
                .ok_or_else(|| "state.runs: expected arrays of run summaries".to_string())?;
            if list.len() > MAX_RUN_SUMMARIES {
                return Err("state.runs: more than 20 summaries for a graph".into());
            }
            for row in list {
                validate_run_summary(row)?;
            }
        }
    }
    Ok(())
}

fn validate_v1(value: &Value) -> Result<(), String> {
    let map = value
        .as_object()
        .ok_or_else(|| "v1 state: expected object".to_string())?;
    check_allowed_keys(
        map,
        &[
            "version",
            "skills",
            "prompts",
            "graph",
            "attachments",
            "budgets",
            "runs",
            "projectPath",
            "recentProjects",
            "open",
            "memory",
            "retained",
        ],
        "v1 state",
    )?;
    let version = map
        .get("version")
        .and_then(Value::as_u64)
        .ok_or_else(|| "v1 state.version: expected integer 1".to_string())?;
    if version != 1 {
        return Err(format!("v1 state.version: expected 1, got {version}"));
    }
    if let Some(project_path) = map.get("projectPath") {
        let s = project_path
            .as_str()
            .ok_or_else(|| "v1 state.projectPath: expected string".to_string())?;
        let len = char_len(s);
        if len < 1 || len > MAX_PATH_LEN {
            return Err("v1 state.projectPath: length out of range".into());
        }
    }
    if let Some(recent) = map.get("recentProjects") {
        let list = recent
            .as_array()
            .ok_or_else(|| "v1 state.recentProjects: expected array".to_string())?;
        if list.len() > MAX_RECENT {
            return Err("v1 state.recentProjects: more than 8 entries".into());
        }
        for entry in list {
            let s = entry
                .as_str()
                .ok_or_else(|| "v1 state.recentProjects: expected strings".to_string())?;
            let len = char_len(s);
            if len < 1 || len > MAX_PATH_LEN {
                return Err("v1 state.recentProjects: path length out of range".into());
            }
        }
    }
    if let Some(open) = map.get("open") {
        validate_open_graph(open)?;
    }
    if let Some(memory) = map.get("memory") {
        validate_memory_prefs(memory)?;
    }
    Ok(())
}

fn valid_runs(value: &Value) -> Option<Map<String, Value>> {
    let map = value.as_object()?;
    let mut runs = Map::new();
    for (key, list) in map {
        let key_len = char_len(key);
        if key_len < 1 || key_len > MAX_PATH_LEN {
            continue;
        }
        let Some(list) = list.as_array() else {
            continue;
        };
        let mut rows: Vec<Value> = list
            .iter()
            .filter(|row| validate_run_summary(row).is_ok())
            .cloned()
            .collect();
        if rows.len() > MAX_RUN_SUMMARIES {
            rows = rows.split_off(rows.len() - MAX_RUN_SUMMARIES);
        }
        if !rows.is_empty() {
            runs.insert(key.clone(), Value::Array(rows));
        }
    }
    if runs.is_empty() {
        None
    } else {
        Some(runs)
    }
}

/// Port of `normalizePrefs`: keeps only valid v2 fields, dropping corrupt
/// slices rather than failing the whole load.
pub fn normalize_prefs(input: &Value) -> Value {
    if validate_v2(input).is_ok() {
        return input.clone();
    }
    let raw = input.as_object();
    let recent: Vec<Value> = raw
        .and_then(|m| m.get("recentProjects"))
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(|entry| {
                    let s = entry.as_str()?;
                    let len = char_len(s);
                    if len >= 1 && len <= MAX_PATH_LEN {
                        Some(Value::String(s.to_string()))
                    } else {
                        None
                    }
                })
                .take(MAX_RECENT)
                .collect()
        })
        .unwrap_or_default();

    let mut next = Map::new();
    next.insert("version".into(), json!(2));
    next.insert("recentProjects".into(), Value::Array(recent));
    if let Some(open) = raw.and_then(|m| m.get("open")) {
        if validate_open_graph(open).is_ok() {
            next.insert("open".into(), open.clone());
        }
    }
    if let Some(memory) = raw.and_then(|m| m.get("memory")) {
        if validate_memory_prefs(memory).is_ok() {
            next.insert("memory".into(), memory.clone());
        }
    }
    if let Some(runs) = raw.and_then(|m| m.get("runs")) {
        if let Some(valid) = valid_runs(runs) {
            next.insert("runs".into(), Value::Object(valid));
        }
    }
    Value::Object(next)
}

// ---------------------------------------------------------------------------
// Project catalog helpers (recent projects / single-graph launch rule)
// ---------------------------------------------------------------------------

pub fn is_safe_graph_name(name: &str) -> bool {
    let len = char_len(name);
    if len < 1 || len > 255 {
        return false;
    }
    if name.contains('/') || name.contains('\\') || name.contains('\0') {
        return false;
    }
    if name == "." || name == ".." {
        return false;
    }
    if Path::new(name).file_name().and_then(|n| n.to_str()) != Some(name) {
        return false;
    }
    name.get(name.len().saturating_sub(6)..)
        .is_some_and(|suffix| suffix.eq_ignore_ascii_case(".graph"))
}

pub fn is_plain_directory(dir: &str) -> bool {
    match fs::symlink_metadata(dir) {
        Ok(meta) => !meta.file_type().is_symlink() && meta.is_dir(),
        Err(_) => false,
    }
}

fn is_regular_file_inside(root: &Path, full: &Path) -> bool {
    let Some(name) = full.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    if !is_safe_graph_name(name) {
        return false;
    }
    if full.parent() != Some(root) {
        return false;
    }
    let Ok(root_meta) = fs::symlink_metadata(root) else {
        return false;
    };
    if root_meta.file_type().is_symlink() || !root_meta.is_dir() {
        return false;
    }
    let Ok(file_meta) = fs::symlink_metadata(full) else {
        return false;
    };
    if file_meta.file_type().is_symlink() || !file_meta.is_file() {
        return false;
    }
    let (Ok(root_real), Ok(file_real)) = (fs::canonicalize(root), fs::canonicalize(full)) else {
        return false;
    };
    file_real.starts_with(&root_real) && file_real != root_real
}

pub fn list_top_level_graphs(root: &Path) -> Vec<String> {
    if !root.to_str().map(is_plain_directory).unwrap_or(false) {
        return Vec::new();
    }
    let Ok(entries) = fs::read_dir(root) else {
        return Vec::new();
    };
    let mut names: Vec<String> = Vec::new();
    for entry in entries.flatten() {
        let Some(name) = entry.file_name().to_str().map(str::to_string) else {
            continue;
        };
        if name == "node_modules" || !is_safe_graph_name(&name) {
            continue;
        }
        if !is_regular_file_inside(root, &root.join(&name)) {
            continue;
        }
        names.push(name);
    }
    names.sort_by(|a, b| {
        a.to_lowercase()
            .cmp(&b.to_lowercase())
            .then_with(|| a.cmp(b))
    });
    names.truncate(MAX_GRAPH_LIST);
    names
}

fn recent_list(base: &Value) -> Vec<String> {
    base.get("recentProjects")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default()
}

fn prepend_recent(base: &Value, dir: &str) -> Vec<String> {
    let mut seen: HashSet<String> = HashSet::new();
    let mut out: Vec<String> = Vec::new();
    for candidate in std::iter::once(dir.to_string()).chain(recent_list(base)) {
        if seen.insert(candidate.clone()) {
            out.push(candidate);
        }
        if out.len() == MAX_RECENT {
            break;
        }
    }
    out
}

fn set_recent(value: &mut Value, recent: Vec<String>) {
    if let Some(map) = value.as_object_mut() {
        map.insert(
            "recentProjects".into(),
            Value::Array(recent.into_iter().map(Value::String).collect()),
        );
    }
}

/// Version-1 launch rule: a v2 envelope is returned unchanged; a v1 file with
/// `projectPath` and exactly one top-level `*.graph` opens that graph.
pub fn with_single_graph_open(input: &Value) -> Value {
    if validate_v2(input).is_ok() {
        return input.clone();
    }
    let mut base = normalize_prefs(input);
    if validate_v1(input).is_err() {
        return base;
    }
    if let Some(open) = base.get("open").cloned() {
        if let Some(dir) = open.get("projectPath").and_then(Value::as_str) {
            let recent = prepend_recent(&base, dir);
            set_recent(&mut base, recent);
        }
        return base;
    }
    let project_path = input
        .as_object()
        .and_then(|m| m.get("projectPath"))
        .and_then(Value::as_str)
        .map(str::to_string);
    let Some(project_path) = project_path else {
        return base;
    };
    let recent = prepend_recent(&base, &project_path);
    set_recent(&mut base, recent);
    let graphs = list_top_level_graphs(Path::new(&project_path));
    if graphs.len() == 1 {
        if let Some(map) = base.as_object_mut() {
            map.insert(
                "open".into(),
                json!({ "projectPath": project_path, "graphFile": graphs[0] }),
            );
        }
    }
    base
}

pub fn remember_selected_project_value(current: Option<&Value>, selected: &str) -> Value {
    let base = match current {
        Some(value) => normalize_prefs(value),
        None => json!({ "version": 2, "recentProjects": [] }),
    };
    let recent = prepend_recent(&base, selected);
    let mut next = Map::new();
    next.insert("version".into(), json!(2));
    next.insert(
        "recentProjects".into(),
        Value::Array(recent.into_iter().map(Value::String).collect()),
    );
    if let Some(open) = base.get("open") {
        if open.get("projectPath").and_then(Value::as_str) == Some(selected) {
            next.insert("open".into(), open.clone());
        }
    }
    if let Some(memory) = base.get("memory") {
        next.insert("memory".into(), memory.clone());
    }
    if let Some(runs) = base.get("runs") {
        next.insert("runs".into(), runs.clone());
    }
    Value::Object(next)
}

// ---------------------------------------------------------------------------
// Disk IO
// ---------------------------------------------------------------------------

/// Parsed prefs file, or `None` when the file is missing or not JSON.
pub fn read_state_file(dir: &Path) -> Option<Value> {
    let text = fs::read_to_string(state_file_for(dir)).ok()?;
    serde_json::from_str(&text).ok()
}

/// Loads a v2 envelope; v1 files go through the launch rule; anything else
/// starts empty (`None`).
pub fn load_working_state(dir: &Path) -> Option<Value> {
    let parsed = read_state_file(dir)?;
    if parsed.is_null() {
        return None;
    }
    if validate_v2(&parsed).is_ok() {
        return Some(parsed);
    }
    if validate_v1(&parsed).is_ok() {
        return Some(with_single_graph_open(&parsed));
    }
    None
}

/// Atomic write: temp file in the same directory + fsync + rename.
pub fn save_state_atomic(dir: &Path, state: &Value) -> Result<(), String> {
    let next = normalize_prefs(state);
    let file = state_file_for(dir);
    fs::create_dir_all(dir).map_err(|e| format!("create config dir: {e}"))?;
    let tmp = dir.join(format!("{STATE_FILE}.tmp"));
    let data = serde_json::to_vec_pretty(&next).map_err(|e| format!("serialize state: {e}"))?;

    let write_result = (|| -> Result<(), String> {
        let mut f = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&tmp)
            .map_err(|e| format!("open temp state file: {e}"))?;
        f.write_all(&data)
            .map_err(|e| format!("write temp state file: {e}"))?;
        f.sync_all().map_err(|e| format!("fsync temp state file: {e}"))?;
        Ok(())
    })();
    if let Err(err) = write_result {
        let _ = fs::remove_file(&tmp);
        return Err(err);
    }

    if let Err(e) = fs::rename(&tmp, &file) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("rename state file: {e}"));
    }
    // Best-effort directory fsync so the rename survives a power cut.
    #[cfg(unix)]
    {
        if let Ok(d) = File::open(dir) {
            let _ = d.sync_all();
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Coalescing store
// ---------------------------------------------------------------------------

struct Inner {
    current: Option<Value>,
    current_seq: u64,
    next_seq: u64,
    pending: Option<(u64, Value)>,
    deadline: Option<Instant>,
    written_seq: u64,
    closed: bool,
    last_ok: bool,
    last_error: Option<String>,
}

pub struct PrefsStore {
    dir: PathBuf,
    inner: Mutex<Inner>,
    cv: Condvar,
    write_lock: Mutex<()>,
}

impl PrefsStore {
    pub fn new(dir: PathBuf) -> Arc<Self> {
        let current = load_working_state(&dir);
        let store = Arc::new(Self {
            dir,
            inner: Mutex::new(Inner {
                current,
                current_seq: 0,
                next_seq: 0,
                pending: None,
                deadline: None,
                written_seq: 0,
                closed: false,
                last_ok: true,
                last_error: None,
            }),
            cv: Condvar::new(),
            write_lock: Mutex::new(()),
        });
        let thread_store = Arc::clone(&store);
        let _ = thread::Builder::new()
            .name("ultra-prefs-writer".into())
            .spawn(move || writer_loop(thread_store));
        store
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    pub fn current(&self) -> Option<Value> {
        lock_inner(&self.inner).current.clone()
    }

    pub fn last_error(&self) -> Option<String> {
        lock_inner(&self.inner).last_error.clone()
    }

    /// Accept a validated v2 snapshot into memory and schedule a trailing
    /// write. Invalid payloads are rejected with an error string.
    pub fn save(&self, value: Value) -> Result<(), String> {
        validate_v2(&value).map_err(|e| format!("state save rejected: {e}"))?;
        let mut g = lock_inner(&self.inner);
        if g.closed {
            return Err("prefs store is closed".into());
        }
        g.next_seq += 1;
        let seq = g.next_seq;
        g.current = Some(value.clone());
        g.current_seq = seq;
        g.pending = Some((seq, value));
        g.deadline = Some(Instant::now() + Duration::from_millis(COALESCE_MS));
        self.cv.notify_all();
        Ok(())
    }

    /// Write the latest accepted snapshot synchronously. Returns `true` when
    /// the latest snapshot is durable on disk.
    pub fn flush(&self) -> bool {
        let _wl = lock_inner(&self.write_lock);
        let to_write = {
            let mut g = lock_inner(&self.inner);
            g.pending = None;
            g.deadline = None;
            if g.current_seq > g.written_seq {
                g.current.clone().map(|v| (g.current_seq, v))
            } else {
                None
            }
        };
        let Some((seq, value)) = to_write else {
            let g = lock_inner(&self.inner);
            return g.last_ok || g.last_error.is_none();
        };
        match save_state_atomic(&self.dir, &value) {
            Ok(()) => {
                let mut g = lock_inner(&self.inner);
                if seq > g.written_seq {
                    g.written_seq = seq;
                }
                g.last_ok = true;
                g.last_error = None;
                true
            }
            Err(err) => {
                eprintln!("[prefs] flush failed: {err}");
                let mut g = lock_inner(&self.inner);
                g.last_ok = false;
                g.last_error = Some(err);
                false
            }
        }
    }

    /// Commit a snapshot immediately (used by recent-project actions), keeping
    /// the coalescing writer in sync.
    pub fn commit_now(&self, value: Value) -> Result<(), String> {
        validate_v2(&value).map_err(|e| format!("state save rejected: {e}"))?;
        let _wl = lock_inner(&self.write_lock);
        let (seq, stored) = {
            let mut g = lock_inner(&self.inner);
            g.next_seq += 1;
            let seq = g.next_seq;
            g.current = Some(value.clone());
            g.current_seq = seq;
            g.pending = None;
            g.deadline = None;
            (seq, value)
        };
        match save_state_atomic(&self.dir, &stored) {
            Ok(()) => {
                let mut g = lock_inner(&self.inner);
                if seq > g.written_seq {
                    g.written_seq = seq;
                }
                g.last_ok = true;
                g.last_error = None;
                Ok(())
            }
            Err(err) => {
                eprintln!("[prefs] save failed: {err}");
                let mut g = lock_inner(&self.inner);
                // Keep current_seq > written_seq so `flush` retries later; do
                // not schedule a tight retry loop on a full disk.
                g.pending = None;
                g.deadline = None;
                g.last_ok = false;
                g.last_error = Some(err.clone());
                Err(err)
            }
        }
    }

    pub fn remember_selected(&self, dir: &str) -> Result<Value, String> {
        let current = self
            .current()
            .or_else(|| load_working_state(&self.dir));
        let next = remember_selected_project_value(current.as_ref(), dir);
        self.commit_now(next.clone())?;
        Ok(next)
    }

    /// Switch to a directory already present in `recentProjects`; refuses
    /// anything else and non-plain directories.
    pub fn open_recent(&self, dir: &str) -> Option<String> {
        if dir.trim().is_empty() {
            return None;
        }
        let state = self
            .current()
            .or_else(|| load_working_state(&self.dir))?;
        let normalized = normalize_prefs(&state);
        let listed = recent_list(&normalized).iter().any(|entry| entry == dir);
        if !listed {
            return None;
        }
        if !is_plain_directory(dir) {
            return None;
        }
        let next = remember_selected_project_value(Some(&normalized), dir);
        match self.commit_now(next) {
            Ok(()) => Some(dir.to_string()),
            Err(err) => {
                eprintln!("[prefs] open_recent_project save failed: {err}");
                None
            }
        }
    }

    pub fn close(&self) {
        let mut g = lock_inner(&self.inner);
        g.closed = true;
        self.cv.notify_all();
    }
}

fn writer_loop(store: Arc<PrefsStore>) {
    loop {
        let mut g = lock_inner(&store.inner);
        loop {
            if g.closed {
                return;
            }
            if g.pending.is_some() {
                let deadline = g.deadline.unwrap_or_else(Instant::now);
                let now = Instant::now();
                if now >= deadline {
                    break;
                }
                let (next_guard, _) = store
                    .cv
                    .wait_timeout(g, deadline - now)
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                g = next_guard;
            } else {
                g = store
                    .cv
                    .wait(g)
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
            }
        }
        drop(g);

        let _wl = lock_inner(&store.write_lock);
        let to_write = {
            let mut g = lock_inner(&store.inner);
            if g.closed {
                return;
            }
            let due = g.deadline.map(|d| Instant::now() >= d).unwrap_or(false);
            if !due {
                continue;
            }
            match g.pending.take() {
                Some((seq, value)) => {
                    g.deadline = None;
                    if seq > g.written_seq {
                        Some((seq, value))
                    } else {
                        None
                    }
                }
                None => {
                    g.deadline = None;
                    None
                }
            }
        };
        if let Some((seq, value)) = to_write {
            let result = save_state_atomic(&store.dir, &value);
            let mut g = lock_inner(&store.inner);
            match result {
                Ok(()) => {
                    if seq > g.written_seq {
                        g.written_seq = seq;
                    }
                    g.last_ok = true;
                    g.last_error = None;
                }
                Err(err) => {
                    eprintln!("[prefs] state save failed: {err}");
                    g.last_ok = false;
                    g.last_error = Some(err);
                }
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static NEXT_ID: AtomicU64 = AtomicU64::new(1);

    struct TempDir {
        path: PathBuf,
    }

    impl TempDir {
        fn new(label: &str) -> Self {
            let id = NEXT_ID.fetch_add(1, Ordering::SeqCst);
            let path = std::env::temp_dir().join(format!(
                "ultra-prefs-{label}-{}-{id}",
                std::process::id()
            ));
            let _ = fs::remove_dir_all(&path);
            fs::create_dir_all(&path).unwrap();
            Self { path }
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.path);
        }
    }

    fn sample_v2(recent: &[&str]) -> Value {
        json!({
            "version": 2,
            "recentProjects": recent,
        })
    }

    fn sample_run() -> Value {
        json!({
            "id": "run-abc123",
            "graphPath": "/tmp/project/run.graph",
            "transport": "mock",
            "phase": "finished",
            "startedAt": 10,
            "finishedAt": 20,
            "agents": [
                { "id": "node-a", "status": "ok", "sentence": "done" }
            ]
        })
    }

    fn sample_provider() -> Value {
        json!({
            "where": "local",
            "endpoint": "http://127.0.0.1:11434",
            "model": "nomic",
            "remoteEndpoint": "",
            "remoteModel": ""
        })
    }

    #[test]
    fn accepts_full_valid_v2() {
        let state = json!({
            "version": 2,
            "recentProjects": ["/tmp/a", "/tmp/b"],
            "open": { "projectPath": "/tmp/a", "graphFile": "run.graph" },
            "memory": { "embed": sample_provider(), "llm": sample_provider() },
            "runs": { "/tmp/a/run.graph": [sample_run()] }
        });
        assert!(validate_v2(&state).is_ok());
    }

    #[test]
    fn rejects_wrong_version_extra_fields_and_bad_limits() {
        assert!(validate_v2(&json!({ "version": 1, "recentProjects": [] })).is_err());
        assert!(validate_v2(&json!({ "version": 2, "recentProjects": [], "extra": true })).is_err());
        assert!(validate_v2(&json!({ "version": 2 })).is_err());
        let nine: Vec<&str> = vec!["/a", "/b", "/c", "/d", "/e", "/f", "/g", "/h", "/i"];
        assert!(validate_v2(&sample_v2(&nine)).is_err());
        assert!(validate_v2(&json!({ "version": 2, "recentProjects": [""] })).is_err());
        assert!(validate_v2(&json!({ "version": 2, "recentProjects": [12] })).is_err());
        assert!(validate_v2(&json!({ "version": 2, "recentProjects": [], "open": { "projectPath": "/a" } })).is_err());
        assert!(validate_v2(&json!({ "version": 2, "recentProjects": [], "open": { "projectPath": "/a", "graphFile": "a.graph", "x": 1 } })).is_err());
        let mut bad_run = sample_run();
        bad_run["id"] = json!("bad-id");
        assert!(validate_v2(&json!({ "version": 2, "recentProjects": [], "runs": { "/g": [bad_run] } })).is_err());
        let mut bad_provider = sample_provider();
        bad_provider["where"] = json!("cloud");
        assert!(validate_v2(&json!({ "version": 2, "recentProjects": [], "memory": { "embed": bad_provider, "llm": sample_provider() } })).is_err());
        let mut too_many = Vec::new();
        for _ in 0..21 {
            too_many.push(sample_run());
        }
        assert!(validate_v2(&json!({ "version": 2, "recentProjects": [], "runs": { "/g": too_many } })).is_err());
    }

    #[test]
    fn normalize_drops_corrupt_slices_and_keeps_valid_ones() {
        let raw = json!({
            "version": 1,
            "skills": [],
            "projectPath": "/tmp/a",
            "recentProjects": ["/tmp/a", 5, "", "/tmp/b"],
            "open": { "projectPath": "/tmp/a", "graphFile": "a.graph" },
            "memory": { "embed": { "where": "bad" }, "llm": sample_provider() },
            "runs": {
                "/tmp/a/a.graph": [sample_run(), { "bad": true }],
                "/tmp/empty.graph": [{ "bad": true }],
                "": [sample_run()]
            }
        });
        let normalized = normalize_prefs(&raw);
        assert_eq!(normalized["version"], 2);
        assert_eq!(normalized["recentProjects"], json!(["/tmp/a", "/tmp/b"]));
        assert!(normalized.get("open").is_some());
        assert!(normalized.get("memory").is_none());
        assert_eq!(normalized["runs"].as_object().unwrap().len(), 1);
        assert_eq!(normalized["runs"]["/tmp/a/a.graph"].as_array().unwrap().len(), 1);
        assert!(normalized.get("skills").is_none());
        assert!(normalized.get("projectPath").is_none());
    }

    #[test]
    fn normalize_caps_runs_to_last_twenty() {
        let mut list = Vec::new();
        for i in 0..25 {
            let mut row = sample_run();
            row["id"] = json!(format!("run-{i}"));
            list.push(row);
        }
        let raw = json!({ "version": 2, "recentProjects": [], "runs": { "/g": list } });
        let normalized = normalize_prefs(&raw);
        let rows = normalized["runs"]["/g"].as_array().unwrap();
        assert_eq!(rows.len(), 20);
        assert_eq!(rows[0]["id"], "run-5");
        assert_eq!(rows[19]["id"], "run-24");
    }

    #[test]
    fn v1_single_graph_launch_rule_opens_only_unique_graph() {
        let tmp = TempDir::new("v1");
        let project = tmp.path.join("project");
        fs::create_dir_all(&project).unwrap();
        fs::write(project.join("only.graph"), "{}").unwrap();
        let v1 = json!({
            "version": 1,
            "projectPath": project.to_string_lossy(),
            "recentProjects": ["/other"]
        });
        let upgraded = with_single_graph_open(&v1);
        assert_eq!(upgraded["version"], 2);
        assert_eq!(upgraded["open"]["graphFile"], "only.graph");
        assert_eq!(upgraded["open"]["projectPath"], project.to_string_lossy().as_ref());
        assert_eq!(upgraded["recentProjects"][0], project.to_string_lossy().as_ref());
        assert_eq!(upgraded["recentProjects"][1], "/other");

        // Two graphs => no open selected.
        fs::write(project.join("second.graph"), "{}").unwrap();
        let upgraded2 = with_single_graph_open(&v1);
        assert!(upgraded2.get("open").is_none());
        assert_eq!(upgraded2["recentProjects"][0], project.to_string_lossy().as_ref());
    }

    #[test]
    fn load_working_state_reads_v2_v1_and_rejects_garbage() {
        let tmp = TempDir::new("load");
        assert_eq!(load_working_state(&tmp.path), None);

        fs::write(state_file_for(&tmp.path), "{not json").unwrap();
        assert_eq!(load_working_state(&tmp.path), None);

        fs::write(state_file_for(&tmp.path), "null").unwrap();
        assert_eq!(load_working_state(&tmp.path), None);

        let v2 = json!({ "version": 2, "recentProjects": ["/a"] });
        fs::write(state_file_for(&tmp.path), serde_json::to_vec(&v2).unwrap()).unwrap();
        assert_eq!(load_working_state(&tmp.path), Some(v2));

        let v1 = json!({ "version": 1, "recentProjects": ["/a"] });
        fs::write(state_file_for(&tmp.path), serde_json::to_vec(&v1).unwrap()).unwrap();
        let loaded = load_working_state(&tmp.path).unwrap();
        assert_eq!(loaded["version"], 2);
        assert_eq!(loaded["recentProjects"], json!(["/a"]));
    }

    #[test]
    fn atomic_save_writes_pretty_json_and_leaves_no_tmp() {
        let tmp = TempDir::new("atomic");
        let state = json!({ "version": 2, "recentProjects": ["/a"] });
        save_state_atomic(&tmp.path, &state).unwrap();
        let file = state_file_for(&tmp.path);
        assert!(file.is_file());
        assert!(!tmp.path.join("ultra-state.json.tmp").exists());
        let text = fs::read_to_string(&file).unwrap();
        assert!(text.contains("\n  \"version\": 2"));
        let parsed: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(parsed, state);
    }

    #[test]
    fn store_rejects_invalid_save_and_keeps_previous_snapshot() {
        let tmp = TempDir::new("reject");
        let store = PrefsStore::new(tmp.path.clone());
        let good = sample_v2(&["/a"]);
        store.save(good.clone()).unwrap();
        assert!(store.save(json!({ "version": 2, "recentProjects": "nope" })).is_err());
        assert_eq!(store.current(), Some(good));
        assert!(store.flush());
        assert!(load_working_state(&tmp.path).is_some());
        store.close();
    }

    #[test]
    fn coalescing_writer_waits_for_quiescence_and_flush_writes_latest() {
        let tmp = TempDir::new("coalesce");
        let store = PrefsStore::new(tmp.path.clone());
        // Burst of saves inside the 250 ms window: only the last should land.
        for i in 0..10 {
            store
                .save(json!({ "version": 2, "recentProjects": [format!("/p{i}")] }))
                .unwrap();
        }
        assert!(store.flush());
        let loaded = load_working_state(&tmp.path).unwrap();
        assert_eq!(loaded["recentProjects"], json!(["/p9"]));
        assert!(!tmp.path.join("ultra-state.json.tmp").exists());

        // Trailing write happens after quiescence without flush.
        store.save(sample_v2(&["/delayed"])).unwrap();
        std::thread::sleep(Duration::from_millis(500));
        let loaded = load_working_state(&tmp.path).unwrap();
        assert_eq!(loaded["recentProjects"], json!(["/delayed"]));
        assert!(store.flush());
        store.close();
    }

    #[test]
    fn remember_selected_dedups_and_drops_foreign_open() {
        let current = json!({
            "version": 2,
            "recentProjects": ["/a", "/b"],
            "open": { "projectPath": "/b", "graphFile": "b.graph" },
            "memory": { "embed": sample_provider(), "llm": sample_provider() }
        });
        let next = remember_selected_project_value(Some(&current), "/a");
        assert_eq!(next["recentProjects"], json!(["/a", "/b"]));
        assert!(next.get("open").is_none());
        assert!(next.get("memory").is_some());

        let next_same = remember_selected_project_value(Some(&current), "/b");
        assert_eq!(next_same["recentProjects"], json!(["/b", "/a"]));
        assert_eq!(next_same["open"]["graphFile"], "b.graph");
    }

    #[test]
    fn open_recent_requires_membership_and_plain_directory() {
        let tmp = TempDir::new("recent");
        let store = PrefsStore::new(tmp.path.clone());
        let project = tmp.path.join("proj");
        let other = tmp.path.join("other");
        fs::create_dir_all(&project).unwrap();
        fs::create_dir_all(&other).unwrap();

        store
            .save(json!({
                "version": 2,
                "recentProjects": [other.to_string_lossy(), project.to_string_lossy()]
            }))
            .unwrap();
        let project_s = project.to_string_lossy().to_string();
        assert_eq!(store.open_recent(&project_s), Some(project_s.clone()));
        let after = store.current().unwrap();
        assert_eq!(after["recentProjects"][0], project_s);
        let on_disk = load_working_state(&tmp.path).unwrap();
        assert_eq!(on_disk["recentProjects"][0], project_s);

        // Not in recent list.
        let missing = tmp.path.join("missing");
        fs::create_dir_all(&missing).unwrap();
        assert_eq!(store.open_recent(&missing.to_string_lossy()), None);
        // In recent list but gone from disk.
        fs::remove_dir_all(&other).unwrap();
        assert_eq!(store.open_recent(&other.to_string_lossy()), None);
        // Blank input.
        assert_eq!(store.open_recent("  "), None);
        store.close();
    }

    #[cfg(unix)]
    #[test]
    fn symlinked_project_is_not_a_plain_directory() {
        use std::os::unix::fs::symlink;
        let tmp = TempDir::new("symlink");
        let real = tmp.path.join("real");
        let link = tmp.path.join("link");
        fs::create_dir_all(&real).unwrap();
        symlink(&real, &link).unwrap();
        assert!(is_plain_directory(real.to_str().unwrap()));
        assert!(!is_plain_directory(link.to_str().unwrap()));
    }

    #[test]
    fn graph_names_and_listing_follow_symlink_rules() {
        let tmp = TempDir::new("graphs");
        fs::write(tmp.path.join("b.graph"), "{}").unwrap();
        fs::write(tmp.path.join("A.GRAPH"), "{}").unwrap();
        fs::write(tmp.path.join("not.graph.txt"), "{}").unwrap();
        fs::write(tmp.path.join("bad name.graph"), "{}").unwrap();
        fs::create_dir_all(tmp.path.join("dir.graph")).unwrap();
        let names = list_top_level_graphs(&tmp.path);
        assert_eq!(
            names,
            vec![
                "A.GRAPH".to_string(),
                "b.graph".to_string(),
                "bad name.graph".to_string()
            ]
        );
        assert!(is_safe_graph_name("run.graph"));
        assert!(is_safe_graph_name("éaaaaa.graph"));
        assert!(!is_safe_graph_name("éaaaaa"));
        assert!(!is_safe_graph_name("../run.graph"));
        assert!(!is_safe_graph_name("run.txt"));
        assert!(!is_safe_graph_name(""));
        assert!(!is_safe_graph_name("a/b.graph"));
    }
}
