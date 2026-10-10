import { spawn as ptySpawn, type IPty } from '@lydell/node-pty'

/**
 * PTY session registry (docs/platform/pty-engine.md §2, §5): sessions live in
 * the run-host, never in a window. Every session owns an IPty, a seq-numbered
 * ring buffer (≈4 MB), a generation token and a single renderer sink.
 *
 * Transport laws:
 * - Coalesced emits: bytes accumulate and flush on a 16 ms timer that fires
 *   INDEPENDENTLY of reads (the variant's coalescer starved single bursts when
 *   the flush only ran after a read returned — tauri-variant-retro.md).
 * - Flow control: node-pty has no stream backpressure, so the sink acks bytes
 *   after they are rendered; above 100 KB unacked the PTY is parked (XOFF) and
 *   resumed below 10 KB (VS Code's model, proven in the variant).
 * - Attach replays the ring before live chunks flow; only the newest token may
 *   install the sink — a stale DETACH or ATTACH completing late must not
 *   remove/replace the live sink (the race that blanked terminals in the variant).
 * - Kill law (cli-driver group law + graceful-first): `\x03` via the line
 *   discipline, 500 ms grace, then the whole process group, then wait for exit.
 */

const RING_CAP_BYTES = 4 * 1024 * 1024
const COALESCE_MS = 16
/** A single pending burst above this flushes immediately (bounds host memory). */
const FLUSH_NOW_BYTES = 64 * 1024
const PAUSE_UNACKED_BYTES = 100 * 1024
const RESUME_UNACKED_BYTES = 10 * 1024
const XOFF = '\x13'
const XON = '\x11'
const KILL_GRACE_MS = 500
const EXIT_WAIT_CAP_MS = 2_000

export type PtySessionState = 'starting' | 'running' | 'completed' | 'failed' | 'killed'

const TERMINAL_STATES: ReadonlySet<PtySessionState> = new Set(['completed', 'failed', 'killed'])

export interface PtySpawnSpec {
  runId: string
  nodeId: string
  agent: string
  command: string
  args: string[]
  cwd: string
  env: Record<string, string>
  cols?: number
  rows?: number
}

export interface PtySessionInfo {
  sessionId: string
  runId: string
  nodeId: string
  agent: string
  state: PtySessionState
}

export interface PtyRegistryEvents {
  onState(info: PtySessionInfo, detail?: string): void
  onAttached(sessionId: string, token: string, cols: number, rows: number): void
  onDataChunk(sessionId: string, seq: number, bytes: Uint8Array): void
}

export interface PtySessionHandle {
  readonly id: string
  setState(state: PtySessionState, detail?: string): void
  /** Raw, un-coalesced output stream (driver-side sentinel detection). */
  onBytes(cb: (chunk: string) => void): () => void
  onExit(cb: (exitCode: number) => void): void
  /** Keystrokes/bytes into the PTY (the driver's dispatch path). */
  write(bytes: Uint8Array): void
  kill(): Promise<void>
}

interface RingEntry {
  seq: number
  bytes: Uint8Array
}

interface Sink {
  token: string
}

export function createPtyRegistry(events: PtyRegistryEvents): {
  spawn(spec: PtySpawnSpec): PtySessionHandle
  attach(sessionId: string): string | null
  detach(sessionId: string, token: string): void
  write(sessionId: string, bytes: Uint8Array): void
  resize(sessionId: string, cols: number, rows: number): void
  ack(sessionId: string, bytes: number): void
  kill(sessionId: string): void
  killAll(): Promise<void>
  /** Drop session records (next run): rings are memory — released, not killed. */
  reset(): void
  sessions(): PtySessionInfo[]
} {
  const sessions = new Map<string, PtySession>()
  let nextId = 1

  const decoder = new TextDecoder('utf-8')
  const encoder = new TextEncoder()

  class PtySession {
    readonly id: string
    readonly info: PtySessionInfo
    private readonly pty: IPty
    private ring: RingEntry[] = []
    private ringBytes = 0
    private seq = 0
    private pending: string[] = []
    private pendingBytes = 0
    private flushTimer: NodeJS.Timeout | null = null
    private sink: Sink | null = null
    private unacked = 0
    private paused = false
    private byteObservers = new Set<(chunk: string) => void>()
    private exitObservers = new Set<(code: number) => void>()
    private exited = false
    private killInFlight: Promise<void> | null = null
    private killPending = false

    constructor(spec: PtySpawnSpec) {
      this.id = `pty-${spec.runId.slice(4)}-${nextId++}`
      this.info = { sessionId: this.id, runId: spec.runId, nodeId: spec.nodeId, agent: spec.agent, state: 'starting' }
      this.pty = ptySpawn(spec.command, spec.args, {
        name: 'xterm-256color',
        cols: spec.cols ?? 120,
        rows: spec.rows ?? 32,
        cwd: spec.cwd,
        env: spec.env,
      })
      this.pty.onData((chunk) => {
        for (const cb of this.byteObservers) cb(chunk)
        this.enqueue(chunk)
      })
      this.pty.onExit(({ exitCode }) => {
        this.exited = true
        this.flush()
        for (const cb of this.exitObservers) cb(exitCode)
      })
    }

    setState(state: PtySessionState, detail?: string): void {
      if (TERMINAL_STATES.has(this.info.state) || this.info.state === state) return
      this.info.state = state
      events.onState({ ...this.info }, detail)
    }

    onBytes(cb: (chunk: string) => void): () => void {
      this.byteObservers.add(cb)
      return () => this.byteObservers.delete(cb)
    }

    onExit(cb: (exitCode: number) => void): void {
      this.exitObservers.add(cb)
    }

    /** Track the tty-level flow-control state at SESSION scope: the line
     *  discipline is shared, so a paused PTY must un-pause on detach even
     *  though the unacked counter belonged to the (now gone) sink. */
    private enqueue(chunk: string): void {
      this.pending.push(chunk)
      this.pendingBytes += chunk.length
      if (this.pendingBytes >= FLUSH_NOW_BYTES) {
        this.flush()
        return
      }
      if (this.flushTimer === null) {
        this.flushTimer = setTimeout(() => this.flush(), COALESCE_MS)
      }
    }

    private flush(): void {
      if (this.flushTimer !== null) {
        clearTimeout(this.flushTimer)
        this.flushTimer = null
      }
      if (this.pending.length === 0) return
      const chunk = this.pending.join('')
      this.pending = []
      this.pendingBytes = 0
      const bytes = encoder.encode(chunk)
      this.seq += 1
      const entry: RingEntry = { seq: this.seq, bytes }
      this.ring.push(entry)
      this.ringBytes += bytes.byteLength
      while (this.ringBytes > RING_CAP_BYTES && this.ring.length > 1) {
        const dropped = this.ring.shift()
        this.ringBytes -= dropped?.bytes.byteLength ?? 0
      }
      if (this.sink !== null) {
        events.onDataChunk(this.id, entry.seq, bytes)
        this.unacked += bytes.byteLength
        if (!this.paused && this.unacked > PAUSE_UNACKED_BYTES) {
          this.paused = true
          this.pty.write(XOFF)
        }
      }
    }

    attach(): string | null {
      // A kill IN FLIGHT means the session is being torn down; a COMPLETED
      // kill stays replayable — the operator may attach to a settled run's
      // transcript until the next run resets the registry.
      if (this.killPending) return null
      // The newest attach always wins (stale-attach completing late must not
      // leave a dead window's sink installed — retro lesson).
      this.sink = { token: `tok-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}` }
      // The line discipline is session-wide: undo a previous sink's XOFF
      // before re-evaluating the watermark against the fresh replay bytes.
      if (this.paused) {
        this.paused = false
        this.pty.write(XON)
      }
      this.unacked = 0
      events.onAttached(this.id, this.sink.token, this.pty.cols, this.pty.rows)
      for (const entry of this.ring) {
        events.onDataChunk(this.id, entry.seq, entry.bytes)
        this.unacked += entry.bytes.byteLength
      }
      if (this.unacked > PAUSE_UNACKED_BYTES) {
        this.paused = true
        this.pty.write(XOFF)
      }
      return this.sink.token
    }

    detach(token: string): void {
      // Generation guard: a stale detach must not remove a newer sink.
      if (this.sink === null || this.sink.token !== token) return
      this.sink = null
      this.unacked = 0
      if (this.paused) {
        this.paused = false
        this.pty.write(XON)
      }
    }

    ack(bytes: number): void {
      if (this.sink === null) return
      this.unacked = Math.max(0, this.unacked - bytes)
      if (this.paused && this.unacked < RESUME_UNACKED_BYTES) {
        this.paused = false
        this.pty.write(XON)
      }
    }

    write(bytes: Uint8Array): void {
      // Keystrokes only flow while a view is attached — a headless session
      // must never receive input intended for a dead window.
      if (this.sink === null) return
      this.pty.write(decoder.decode(bytes))
    }

    /** Driver-side dispatch path: NOT sink-guarded — the prompt is written
     *  right after spawn, long before any renderer attaches. */
    writeRaw(bytes: Uint8Array): void {
      this.pty.write(decoder.decode(bytes))
    }

    resize(cols: number, rows: number): void {
      try {
        this.pty.resize(cols, rows)
      } catch {
        /* a resize racing an exit is a no-op, never an error */
      }
    }

    kill(): Promise<void> {
      if (this.killInFlight === null) {
        this.killPending = true
        this.killInFlight = this.killGroup().finally(() => {
          this.killPending = false
        })
      }
      return this.killInFlight
    }

    private killGroup(): Promise<void> {
      if (this.exited) return Promise.resolve()
      return new Promise<void>((resolve) => {
        let settled = false
        const finish = (): void => {
          if (settled) return
          settled = true
          this.exitObservers.delete(finish)
          resolve()
        }
        // Cap the wait: node-pty reaps internally; a stuck exit must not hold
        // the run's settle path hostage.
        this.exitObservers.add(finish)
        setTimeout(finish, EXIT_WAIT_CAP_MS)
        // Graceful-first: `\x03` through the line discipline reaches the
        // foreground process group as SIGINT — Ctrl+C alone often suffices.
        try {
          this.pty.write('\x03')
        } catch {
          /* an already-dead pty cannot be interrupted */
        }
        setTimeout(() => {
          if (this.exited) return
          killSignal(this.pty, 'SIGTERM')
          setTimeout(() => {
            if (!this.exited) killSignal(this.pty, 'SIGKILL')
          }, KILL_GRACE_MS)
        }, KILL_GRACE_MS)
      })
    }
  }

  /** node-pty spawns the child as a session leader: the negative pid targets
   *  its whole process group, mirroring cli-driver's group law. */
  function killSignal(pty: IPty, signal: NodeJS.Signals): void {
    if (pty.pid === undefined) return
    try {
      if (process.platform !== 'win32') process.kill(-pty.pid, signal)
      else pty.kill(signal)
    } catch {
      try {
        pty.kill(signal)
      } catch {
        /* ESRCH: the group is already gone — success by this module's law */
      }
    }
  }

  return {
    spawn(spec: PtySpawnSpec): PtySessionHandle {
      const session = new PtySession(spec)
      sessions.set(session.id, session)
      events.onState({ ...session.info })
      return {
        id: session.id,
        setState: (state, detail) => session.setState(state, detail),
        onBytes: (cb) => session.onBytes(cb),
        onExit: (cb) => session.onExit(cb),
        write: (bytes) => session.writeRaw(bytes),
        kill: () => session.kill(),
      }
    },
    attach(sessionId: string): string | null {
      return sessions.get(sessionId)?.attach() ?? null
    },
    detach(sessionId: string, token: string): void {
      sessions.get(sessionId)?.detach(token)
    },
    write(sessionId: string, bytes: Uint8Array): void {
      sessions.get(sessionId)?.write(bytes)
    },
    resize(sessionId: string, cols: number, rows: number): void {
      sessions.get(sessionId)?.resize(cols, rows)
    },
    ack(sessionId: string, bytes: number): void {
      sessions.get(sessionId)?.ack(bytes)
    },
    kill(sessionId: string): void {
      void sessions.get(sessionId)?.kill().then(() => {
        const session = sessions.get(sessionId)
        if (session) session.setState('killed')
      })
    },
    async killAll(): Promise<void> {
      // Kill every live harness group but KEEP the session records: rings stay
      // replayable so a window attaching after the run settled still renders
      // the transcript. reset() releases the memory at the next run start.
      await Promise.all([...sessions.values()].map((s) => s.kill()))
      for (const session of sessions.values()) session.setState('killed')
    },
    reset(): void {
      sessions.clear()
    },
    sessions(): PtySessionInfo[] {
      return [...sessions.values()].map((s) => ({ ...s.info }))
    },
  }
}
