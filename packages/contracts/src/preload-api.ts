export interface UltraFlags {
  /** ULTRA_MOCK=1 — run host must play scripted fixtures instead of spawning CLIs (P2). */
  readonly mock: boolean;
  /** ULTRA_MOCK_SCRIPT — fixture the mock engine plays. */
  readonly mockScript: string | null;
  /** ULTRA_TEST=1 — e2e harness mode: no hardware acceleration, window-all-closed no-op. */
  readonly test: boolean;
  /** ULTRA_LIVE=1 — a live CLI is configured on this host (P8 engine host). */
  readonly live: boolean;
}

export interface AppearanceApi {
  /** Dark? — fresh read from main; call once at mount to resync after startup races. */
  sync(): boolean;
  /** Live system-appearance stream from the main process; returns an unsubscribe. */
  subscribe(listener: (dark: boolean) => void): () => void;
}

export interface RunChannel {
  /** Firehose of run-host messages (RunEvent payloads + host notices). */
  onEvent(listener: (event: unknown) => void): () => void;
  start(request: { graphPath: string; approved: boolean; transport: "mock" | "live"; fixture?: string }): void;
  ack(runId: string, upTo: number): void;
  cancel(runId: string): void;
}

/** Native directory picker — main owns the dialog; renderer stores the result. */
export interface ProjectApi {
  select(): Promise<string | null>;
  /** Recent directories from prefs, most recent first. Optional for partial test mocks. */
  recent?(): Promise<string[]>;
  /** Switch to a directory already stored by project-select. */
  openRecent?(dir: string): Promise<string | null>;
  /** Project markdown, at most 200 relative paths. */
  list?(): Promise<{ paths: string[] } | { refused: string }>;
  read?(req: { path: string }): Promise<{ path: string; text: string } | { path: string; reason: string }>;
  write?(req: {
    path: string;
    text: string;
    createOnly?: boolean;
  }): Promise<{ ok: true; path: string } | { path: string; reason: string }>;
  delete?(req: { path: string }): Promise<{ ok: true; path: string } | { path: string; reason: string }>;
}

/** Chat turn. The harness answers. The renderer applies the plan. */
export interface ChatApi {
  read(): Promise<unknown>;
  write(file: unknown): void;
  turn(message: unknown): void;
  onTurn(listener: (notice: unknown) => void): () => void;
}

export interface PackageCompileIssue {
  file: string;
  field: string;
  message: string;
}

/** Workflow package authoring. Main owns the root and all path checks. */
export interface PackageApi {
  open(): Promise<{ root: string } | { cancelled: true } | { refused: string }>;
  root(): Promise<{ root: string | null }>;
  close(): Promise<{ ok: true }>;
  list(): Promise<{ root: string; paths: string[] } | { refused: string }>;
  read(req: { path: string }): Promise<{ path: string; text: string } | { path: string; reason: string }>;
  write(req: {
    path: string;
    text: string;
    createOnly?: boolean;
  }): Promise<{ ok: true; path: string } | { path: string; reason: string }>;
  compile(): Promise<{ ok: true; lock: unknown } | { ok: false; issues: PackageCompileIssue[] }>;
}

/** Studio documents beside the open graph, and the harness session. */
/** Consumer workflow library, marketplace, runner, gates, and artifacts. */
export interface WorkflowApi {
  catalog(): Promise<import("./contracts/workflow-ipc").WorkflowCatalogResponseT>;
  install(req: { id: string; version: string }): Promise<import("./contracts/workflow-ipc").WorkflowInstallResultT>;
  installLocal(): Promise<import("./contracts/workflow-ipc").WorkflowInstallResultT>;
  /** Install a compiled package folder directly (e.g. from Studio), skipping the picker. */
  installLocalAt(dir: string): Promise<import("./contracts/workflow-ipc").WorkflowInstallResultT>;
  installArchive(): Promise<import("./contracts/workflow-ipc").WorkflowInstallResultT>;
  uninstall(req: { id: string; version: string }): Promise<{ ok: true } | { ok: false; reason: string }>;
  start(req: {
    workflowId: string;
    version: string;
    inputs: Record<string, string>;
    transport?: "live" | "fake";
    consentSetup?: boolean;
  }): Promise<import("./contracts/workflow-ipc").WorkflowStartResultT>;
  gate(req: {
    runId: string;
    stepId: string;
    action: string;
    values: Record<string, unknown>;
    notes?: string;
  }): Promise<{ ok: true } | { ok: false; reason: string }>;
  cancel(runId: string): Promise<{ ok: true } | { ok: false; reason: string }>;
  get(runId: string): Promise<import("./contracts/workflow-ipc").WorkflowResultT>;
  readArtifact(req: {
    runId: string;
    name: string;
  }): Promise<import("./contracts/workflow-ipc").WorkflowArtifactResultT>;
  exportArtifact(req: {
    runId: string;
    name: string;
  }): Promise<{ ok: true } | { cancelled: true } | { ok: false; reason: string }>;
  onEvent(listener: (notice: unknown) => void): () => void;
}

/** Host-rendered questions and declarative UI surfaces requested by a running harness. */
export interface UiApi {
  onRequest(listener: (request: unknown) => void): () => void;
  respond(response: { reqId: number; result?: unknown; error?: { code: string; message: string } }): void;
}

export interface StudioApi {
  read(): Promise<unknown>;
  write(file: unknown): void;
  session(message: unknown): void;
  onSession(listener: (notice: unknown) => void): () => void;
}

/** Memory cockpit. The utility owns SQLite and the provider probe. No vectors. */
export interface MemoryApi {
  connect(body: {
    embed: {
      where: "local" | "remote" | "cli";
      endpoint: string;
      model: string;
    };
    llm: { where: "local" | "remote" | "cli"; endpoint: string; model: string };
  }): Promise<{ ok: true } | { reason: string }>;
  disconnect(): Promise<{ ok: true } | { reason: string }>;
  ask(body: { text: string }): Promise<{ text: string } | { reason: string }>;
  facts(query: { offset: number; limit: number; q: string }): Promise<{
    total: number;
    matched: number;
    rows: Array<{
      id: string;
      subject: string;
      predicate: string;
      object: string;
      unitId: string;
      state: "approved" | "closed";
    }>;
  }>;
  memories(query: { offset: number; limit: number; q: string }): Promise<{
    total: number;
    matched: number;
    rows: Array<{
      id: string;
      kind: "source" | "fact";
      text: string;
      closed: boolean;
    }>;
  }>;
  neighborhood(query: { focusId: string }): Promise<{
    nodes: Array<{
      id: string;
      kind: "source" | "fact";
      text: string;
      closed: boolean;
      depth: number;
      line: string;
    }>;
    edges: Array<{
      id: string;
      source: string;
      target: string;
      type: "SUPERSEDES" | "DERIVED_FROM";
    }>;
    clipped: boolean;
  }>;
}

/** Top-level graphs in the open project. The shell lists and chooses; the editor loads. */
export interface GraphApi {
  list(): Promise<string[]>;
  /** Ask main to record prefs.open.graphFile. Returns the name main wrote. */
  open(name: string): Promise<string | null>;
  /** Validated CanvasGraph, or `{ refused }`. Optional so partial test mocks typecheck. */
  read?(name: string): Promise<unknown>;
  /** Create or choose the open graph. Optional so partial test mocks typecheck. */
  ensure?(): Promise<unknown>;
  /** Debounced atomic write. Main validates before it touches the file. */
  write?(graph: unknown): void;
  /** Main refused a write. The listener receives the reason string. */
  onRefused?(listener: (message: string) => void): () => void;
}

/** Read-only library import: main reads *.md files from a local directory and
 *  returns a closed envelope — per-file failures are reported, never collapsed. */
export interface LibraryApi {
  importFromDir(dir: string): Promise<{
    files: Array<{ name: string; content: string }>;
    rejected: Array<{ name: string; reason: string }>;
  }>;
}

/** Persistence (inv.row18): load/save the cockpit's persisted state blob. */
export interface StateApi {
  load(): Promise<unknown>;
  save(data: unknown): void;
  /** Synchronous flush for quit-time pending snapshots (P8 review r14). */
  flushSync?(data: unknown): boolean;
  /** Async flush: awaits prefs_save + prefs_flush through the shell. */
  flush?(data: unknown): Promise<boolean>;
}

/** Host configuration the renderer may read (never CLI commands themselves). */
export interface ConfigApi {
  /** Live mode is offered when any CLI route is configured host-side. */
  liveConfig(): Promise<{
    available: boolean;
    harnesses?: Array<{
      agent: string;
      binary: string;
      found: boolean;
      path: string | null;
      source: "env" | "path";
    }>;
  }>;
  /** The harness's own model catalog (fetched by the run-host per agent).
   *  `unavailable` carries a readable reason when nothing could be fetched.
   *  Optional so incomplete test mocks still typecheck; production sets it. */
  models?(agent: string): Promise<{
    models: Array<{ id: string; displayName?: string; isDefault?: boolean }>;
    unavailable?: string;
  }>;
}

/** Update lifecycle actions. Optional so incomplete test mocks still typecheck. */
export interface UpdateApi {
  download(): void;
  install(): void;
}

/** PTY sessions (docs/platform/pty-engine.md): the run-host owns them; the
 *  renderer attaches with a generation token and streams ordered chunks.
 *  Session/attach metadata rides `onSession`; raw bytes ride `onData`. */
export interface PtyChannel {
  /** Session metadata + state transitions (PtySessionNotice / PtyAttachedNotice). */
  onSession(listener: (notice: unknown) => void): () => void;
  /** Ordered seq-numbered byte chunks (PtyDataNotice) — replay and live alike. */
  onData(listener: (notice: unknown) => void): () => void;
  attach(sessionId: string): void;
  /** Stale detaches are refused host-side: only the current token removes the sink. */
  detach(sessionId: string, token: string): void;
  write(sessionId: string, bytes: Uint8Array): void;
  resize(sessionId: string, cols: number, rows: number): void;
  /** Renderer→host flow control: bytes rendered into the terminal. */
  ack(sessionId: string, bytes: number): void;
  kill(sessionId: string): void;
}

export interface PreloadApi {
  readonly flags: UltraFlags;
  readonly appearance: AppearanceApi;
  /** Sync the native window paint color (allowlisted hexes, validated in main). */
  setWindowBackground(hex: string): void;
  readonly run: RunChannel;
  /** Optional so incomplete test mocks still typecheck; production always sets it. */
  readonly pty?: PtyChannel;
  readonly library?: LibraryApi;
  readonly state: StateApi;
  readonly config: ConfigApi;
  /** Optional so incomplete test mocks still typecheck; production always sets it. */
  readonly update?: UpdateApi;
  /** Optional so incomplete test mocks still typecheck; production always sets it. */
  readonly project?: ProjectApi;
  /** Optional so incomplete test mocks still typecheck; production always sets it. */
  readonly graph?: GraphApi;
  /** Optional so incomplete test mocks still typecheck; production always sets it. */
  readonly package?: PackageApi;
  /** Consumer workflow marketplace, library, runner, gates, artifacts. */
  readonly workflow?: WorkflowApi;
  /** Host-rendered generative UI channel. */
  readonly ui?: UiApi;
  readonly studio?: StudioApi;
  readonly chat?: ChatApi;
  /** Optional so incomplete test mocks still typecheck; production always sets it. */
  readonly memory?: MemoryApi;
}
