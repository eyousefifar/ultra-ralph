export interface UltraFlags {
  /** ULTRA_MOCK=1 — run host must play scripted fixtures instead of spawning CLIs (P2). */
  readonly mock: boolean
  /** ULTRA_MOCK_SCRIPT — fixture the mock engine plays. */
  readonly mockScript: string | null
  /** ULTRA_TEST=1 — e2e harness mode: no hardware acceleration, window-all-closed no-op. */
  readonly test: boolean
  /** ULTRA_LIVE=1 — a live CLI is configured on this host (P8 engine host). */
  readonly live: boolean
}

export interface AppearanceApi {
  /** Dark? — fresh read from main; call once at mount to resync after startup races. */
  sync(): boolean
  /** Live system-appearance stream from the main process; returns an unsubscribe. */
  subscribe(listener: (dark: boolean) => void): () => void
}

export interface RunChannel {
  /** Firehose of run-host messages (RunEvent payloads + host notices). */
  onEvent(listener: (event: unknown) => void): () => void
  start(request: {
    mode: 'mock' | 'live'
    fixture?: string
    fromNode?: string
    graph?: unknown
    skillsByNode?: unknown
    approved?: boolean
    projectRoot?: string
  }): void
  ack(runId: string, upTo: number): void
  cancel(runId: string): void
  /** Copy the retained workspace dest onto the selected project (main applies). */
  applyWorkspace?(): Promise<{ ok: boolean; error?: string }>
}

/** Native directory picker — main owns the dialog; renderer stores the result. */
export interface ProjectApi {
  select(): Promise<string | null>
}

/** Read-only library import: main reads *.md files from a local directory and
 *  returns a closed envelope — per-file failures are reported, never collapsed. */
export interface LibraryApi {
  importFromDir(dir: string): Promise<{
    files: Array<{ name: string; content: string }>
    rejected: Array<{ name: string; reason: string }>
  }>
}

/** Persistence (inv.row18): load/save the cockpit's persisted state blob. */
export interface StateApi {
  load(): Promise<unknown>
  save(data: unknown): void
  /** Synchronous flush for quit-time pending snapshots (P8 review r14). */
  flushSync?(data: unknown): boolean
}

/** Host configuration the renderer may read (never CLI commands themselves). */
export interface ConfigApi {
  /** Live mode is offered when any CLI route is configured host-side. */
  liveConfig(): Promise<{ available: boolean }>
  /** The harness's own model catalog (fetched by the run-host per agent).
   *  `unavailable` carries a readable reason when nothing could be fetched.
   *  Optional so incomplete test mocks still typecheck; production sets it. */
  models?(agent: string): Promise<{
    models: Array<{ id: string; displayName?: string; isDefault?: boolean }>
    unavailable?: string
  }>
}

/** PTY sessions (docs/platform/pty-engine.md): the run-host owns them; the
 *  renderer attaches with a generation token and streams ordered chunks.
 *  Session/attach metadata rides `onSession`; raw bytes ride `onData`. */
export interface PtyChannel {
  /** Session metadata + state transitions (PtySessionNotice / PtyAttachedNotice). */
  onSession(listener: (notice: unknown) => void): () => void
  /** Ordered seq-numbered byte chunks (PtyDataNotice) — replay and live alike. */
  onData(listener: (notice: unknown) => void): () => void
  attach(sessionId: string): void
  /** Stale detaches are refused host-side: only the current token removes the sink. */
  detach(sessionId: string, token: string): void
  write(sessionId: string, bytes: Uint8Array): void
  resize(sessionId: string, cols: number, rows: number): void
  /** Renderer→host flow control: bytes rendered into the terminal. */
  ack(sessionId: string, bytes: number): void
  kill(sessionId: string): void
}

export interface PreloadApi {
  readonly flags: UltraFlags
  readonly appearance: AppearanceApi
  /** Sync the native window paint color (allowlisted hexes, validated in main). */
  setWindowBackground(hex: string): void
  readonly run: RunChannel
  /** Optional so incomplete test mocks still typecheck; production always sets it. */
  readonly pty?: PtyChannel
  readonly library: LibraryApi
  readonly state: StateApi
  readonly config: ConfigApi
  /** Optional so incomplete test mocks still typecheck; production always sets it. */
  readonly project?: ProjectApi
}
