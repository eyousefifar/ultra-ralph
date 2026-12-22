import { randomUUID } from "node:crypto";
import type { PtyDriver, PtyHandle } from "./terminal-adapter";
import { BunTerminalDriver } from "./terminal-adapter";
export type { PtyDriver, PtyHandle, PtySpawnOptions } from "./terminal-adapter";

/**
 * PTY session registry (docs/platform/pty-engine.md §2, §5): sessions live in
 * the engine. Each owns a PtyHandle (Bun.Terminal by default), a seq-numbered
 * 4 MB ring, a generation token and one attached sink.
 *
 * Laws: coalesce 16 ms/64 KB on an independent timer; XOFF >100 KB unacked /
 * XON <10 KB; attach replays the ring and only the newest token may install;
 * raw driver bytes are observable un-coalesced while the sink gets coalesced
 * seq chunks; graceful-first kill (`\x03` → group SIGTERM → group SIGKILL,
 * capped wait); records outlive killAll() until reset().
 */

const RING_CAP_BYTES = 4 * 1024 * 1024;
const COALESCE_MS = 16;
const FLUSH_NOW_BYTES = 64 * 1024; // pending burst above this flushes now
const MAX_CHUNK_BYTES = 262_144; // contract chunk ceiling (PtyDataNotice)
const MAX_WRITE_BYTES = 65_536; // contract write ceiling (PtyWriteRequest)
const PAUSE_UNACKED_BYTES = 100 * 1024;
const RESUME_UNACKED_BYTES = 10 * 1024;
const XOFF = "\x13";
const XON = "\x11";
const KILL_GRACE_MS = 500;
const EXIT_WAIT_CAP_MS = 2_000;

export type PtySessionState = "starting" | "running" | "completed" | "failed" | "killed";

const TERMINAL_STATES: ReadonlySet<PtySessionState> = new Set(["completed", "failed", "killed"]);

export interface PtySpawnSpec {
  runId: string;
  nodeId: string;
  agent: string;
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  cols?: number;
  rows?: number;
}
export interface PtySessionInfo {
  sessionId: string;
  runId: string;
  nodeId: string;
  agent: string;
  state: PtySessionState;
}
export interface PtyRegistryEvents {
  onState(info: PtySessionInfo, detail?: string): void;
  onAttached(sessionId: string, token: string, cols: number, rows: number): void;
  onDataChunk(sessionId: string, seq: number, bytes: Uint8Array, token?: string): void;
  /** Fired after every session record/ring has been released by reset(). */
  onReset?(): void;
}
export interface PtySessionHandle {
  readonly id: string;
  setState(state: PtySessionState, detail?: string): void;
  /** Raw, un-coalesced output stream (driver-side detection). */
  onBytes(cb: (chunk: string) => void): () => void;
  onExit(cb: (exitCode: number) => void): void;
  /** Keystrokes/bytes into the PTY (the driver's dispatch path). */
  write(bytes: Uint8Array): void;
  kill(): Promise<void>;
}

export interface PtyRegistry {
  spawn(spec: PtySpawnSpec): PtySessionHandle;
  attach(
    sessionId: string,
    beforeReplay?: (info: { token: string; cols: number; rows: number }) => void,
  ): string | null;
  detach(sessionId: string, token: string): void;
  write(sessionId: string, bytes: Uint8Array): void;
  resize(sessionId: string, cols: number, rows: number): void;
  ack(sessionId: string, bytes: number): void;
  kill(sessionId: string): void;
  killAll(): Promise<void>;
  /** Drop session records (next run): rings are memory — released, not killed. */
  reset(): void;
  sessions(): PtySessionInfo[];
  /** Bytes currently retained in a session's replay ring (tests/health). */
  ringBytes(sessionId: string): number;
}

interface RingEntry {
  seq: number;
  bytes: Uint8Array;
}
interface Sink {
  token: string;
}
export interface PtyRegistryOptions {
  driver?: PtyDriver;
}

export function createPtyRegistry(events: PtyRegistryEvents, options: PtyRegistryOptions = {}): PtyRegistry {
  const sessions = new Map<string, PtySession>();
  let nextId = 1;
  const driver = options.driver ?? new BunTerminalDriver();

  class PtySession {
    readonly id: string;
    readonly info: PtySessionInfo;
    private readonly pty: PtyHandle;
    private ring: RingEntry[] = [];
    private ringBytes = 0;
    private seq = 0;
    private pending: Uint8Array[] = [];
    private pendingBytes = 0;
    private flushTimer: ReturnType<typeof setTimeout> | null = null;
    private sink: Sink | null = null;
    private unacked = 0;
    private paused = false;
    private cols: number;
    private rows: number;
    private byteObservers = new Set<(chunk: string) => void>();
    private exitObservers = new Set<(code: number) => void>();
    private exited = false;
    private exitCode: number | null = null;
    private killInFlight: Promise<void> | null = null;
    private killPending = false;
    private readonly rawDecoder = new TextDecoder("utf-8");

    constructor(spec: PtySpawnSpec) {
      this.id = `pty-${spec.runId.slice(4)}-${nextId++}`;
      this.info = {
        sessionId: this.id,
        runId: spec.runId,
        nodeId: spec.nodeId,
        agent: spec.agent,
        state: "starting",
      };
      this.cols = spec.cols ?? 120;
      this.rows = spec.rows ?? 32;
      this.pty = driver.spawn({
        command: spec.command,
        args: spec.args,
        cwd: spec.cwd,
        env: spec.env,
        cols: this.cols,
        rows: this.rows,
      });
      this.pty.onData((bytes) => {
        const chunk = this.rawDecoder.decode(bytes, { stream: true });
        for (const cb of this.byteObservers) cb(chunk);
        this.enqueue(bytes);
      });
      this.pty.onExit((exitCode) => {
        this.exited = true;
        this.exitCode = exitCode;
        this.flush();
        for (const cb of [...this.exitObservers]) cb(exitCode);
      });
    }

    setState(state: PtySessionState, detail?: string): void {
      if (TERMINAL_STATES.has(this.info.state) || this.info.state === state) return;
      this.info.state = state;
      events.onState({ ...this.info }, detail);
    }

    onBytes(cb: (chunk: string) => void): () => void {
      this.byteObservers.add(cb);
      return () => this.byteObservers.delete(cb);
    }

    onExit(cb: (exitCode: number) => void): void {
      if (this.exitCode !== null) {
        cb(this.exitCode);
        return;
      }
      this.exitObservers.add(cb);
    }

    /** Release timers/observers when the registry drops the session record. */
    dispose(): void {
      if (this.flushTimer !== null) {
        clearTimeout(this.flushTimer);
        this.flushTimer = null;
      }
      this.pending = [];
      this.pendingBytes = 0;
      this.sink = null;
      this.ring = [];
      this.ringBytes = 0;
      this.byteObservers.clear();
      this.exitObservers.clear();
    }

    getRingBytes(): number {
      return this.ringBytes;
    }

    private safeWrite(data: string | Uint8Array): void {
      try {
        this.pty.write(data);
      } catch {
        /* an already-dead pty cannot be written */
      }
    }

    /** Track tty flow-control at SESSION scope: the line discipline is shared,
     *  so a paused PTY must un-pause on detach even though the unacked counter
     *  belonged to the (now gone) sink. */
    private enqueue(bytes: Uint8Array): void {
      if (bytes.byteLength === 0) return;
      const owned = new Uint8Array(bytes);
      this.pending.push(owned);
      this.pendingBytes += owned.byteLength;
      if (this.pendingBytes >= FLUSH_NOW_BYTES) {
        this.flush();
        return;
      }
      if (this.flushTimer === null) {
        this.flushTimer = setTimeout(() => this.flush(), COALESCE_MS);
      }
    }

    private flush(): void {
      if (this.flushTimer !== null) {
        clearTimeout(this.flushTimer);
        this.flushTimer = null;
      }
      if (this.pending.length === 0) return;
      const total = this.pendingBytes;
      let bytes: Uint8Array;
      if (this.pending.length === 1 && total <= MAX_CHUNK_BYTES) {
        bytes = this.pending[0]!;
      } else {
        bytes = new Uint8Array(total);
        let offset = 0;
        for (const part of this.pending) {
          bytes.set(part, offset);
          offset += part.byteLength;
        }
      }
      this.pending = [];
      this.pendingBytes = 0;
      if (bytes.byteLength <= MAX_CHUNK_BYTES) {
        this.emitChunk(bytes);
        return;
      }
      for (let offset = 0; offset < bytes.byteLength; offset += MAX_CHUNK_BYTES) {
        this.emitChunk(bytes.slice(offset, Math.min(offset + MAX_CHUNK_BYTES, bytes.byteLength)));
      }
    }

    private emitChunk(bytes: Uint8Array): void {
      this.seq += 1;
      const entry: RingEntry = { seq: this.seq, bytes };
      this.ring.push(entry);
      this.ringBytes += bytes.byteLength;
      while (this.ringBytes > RING_CAP_BYTES && this.ring.length > 1) {
        const dropped = this.ring.shift();
        this.ringBytes -= dropped?.bytes.byteLength ?? 0;
      }
      if (this.sink !== null) {
        const token = this.sink.token;
        events.onDataChunk(this.id, entry.seq, bytes, token);
        this.unacked += bytes.byteLength;
        if (!this.paused && this.unacked > PAUSE_UNACKED_BYTES) {
          this.paused = true;
          this.safeWrite(XOFF);
        }
      }
    }

    attach(beforeReplay?: (info: { token: string; cols: number; rows: number }) => void): string | null {
      // A kill IN FLIGHT means teardown; a COMPLETED kill stays replayable.
      if (this.killPending) return null;
      // Newest attach always wins (stale-attach completing late must not leave
      // a dead window's sink installed).
      this.sink = { token: `tok-${randomUUID()}` };
      if (this.paused) {
        this.paused = false;
        this.safeWrite(XON);
      }
      this.unacked = 0;
      const token = this.sink.token;
      events.onAttached(this.id, token, this.cols, this.rows);
      // Targeted attach notice MUST precede the ring replay bytes.
      beforeReplay?.({ token, cols: this.cols, rows: this.rows });
      for (const entry of this.ring) {
        events.onDataChunk(this.id, entry.seq, entry.bytes, token);
        this.unacked += entry.bytes.byteLength;
      }
      if (this.unacked > PAUSE_UNACKED_BYTES) {
        this.paused = true;
        this.safeWrite(XOFF);
      }
      return token;
    }

    detach(token: string): void {
      // Generation guard: a stale detach must not remove a newer sink.
      if (this.sink === null || this.sink.token !== token) return;
      this.sink = null;
      this.unacked = 0;
      if (this.paused) {
        this.paused = false;
        this.safeWrite(XON);
      }
    }

    ack(bytes: number): void {
      if (this.sink === null) return;
      this.unacked = Math.max(0, this.unacked - bytes);
      if (this.paused && this.unacked < RESUME_UNACKED_BYTES) {
        this.paused = false;
        this.safeWrite(XON);
      }
    }

    write(bytes: Uint8Array): void {
      // Keystrokes only flow while a view is attached; contract write max 64 KB.
      if (this.sink === null) return;
      if (bytes.byteLength === 0 || bytes.byteLength > MAX_WRITE_BYTES) return;
      this.safeWrite(bytes);
    }

    /** Driver-side dispatch path: NOT sink-guarded — the prompt is written
     *  right after spawn, long before any renderer attaches. */
    writeRaw(bytes: Uint8Array): void {
      this.safeWrite(bytes);
    }

    resize(cols: number, rows: number): void {
      this.cols = cols;
      this.rows = rows;
      try {
        this.pty.resize(cols, rows);
      } catch {
        /* a resize racing an exit is a no-op, never an error */
      }
    }

    kill(): Promise<void> {
      if (this.exited) return Promise.resolve();
      if (this.killInFlight !== null) return this.killInFlight;
      this.killPending = true;
      const inFlight = this.killGroup().finally(() => {
        this.killPending = !this.exited;
        if (this.killInFlight === inFlight) this.killInFlight = null;
      });
      this.killInFlight = inFlight;
      return inFlight;
    }

    private killGroup(): Promise<void> {
      if (this.exited) return Promise.resolve();
      return new Promise<void>((resolve) => {
        let settled = false;
        let termTimer: ReturnType<typeof setTimeout> | null = null;
        let killTimer: ReturnType<typeof setTimeout> | null = null;
        const finish = (): void => {
          if (settled) return;
          settled = true;
          if (capTimer !== null) clearTimeout(capTimer);
          if (termTimer !== null) clearTimeout(termTimer);
          if (killTimer !== null) clearTimeout(killTimer);
          this.exitObservers.delete(finish);
          resolve();
        };
        // Cap the wait: a stuck exit must not hold the run's settle path.
        const capTimer = setTimeout(finish, EXIT_WAIT_CAP_MS);
        this.exitObservers.add(finish);
        // Graceful-first: `\x03` through the line discipline reaches the
        // foreground process group as SIGINT.
        this.safeWrite("\x03");
        termTimer = setTimeout(() => {
          if (this.exited) return;
          this.pty.kill("SIGTERM");
          killTimer = setTimeout(() => {
            if (!this.exited) this.pty.kill("SIGKILL");
          }, KILL_GRACE_MS);
        }, KILL_GRACE_MS);
      });
    }
  }

  return {
    spawn(spec: PtySpawnSpec): PtySessionHandle {
      const session = new PtySession(spec);
      sessions.set(session.id, session);
      events.onState({ ...session.info });
      return {
        id: session.id,
        setState: (state, detail) => session.setState(state, detail),
        onBytes: (cb) => session.onBytes(cb),
        onExit: (cb) => session.onExit(cb),
        write: (bytes) => session.writeRaw(bytes),
        kill: () => session.kill(),
      };
    },
    attach(sessionId, beforeReplay) {
      return sessions.get(sessionId)?.attach(beforeReplay) ?? null;
    },
    detach(sessionId, token) {
      sessions.get(sessionId)?.detach(token);
    },
    write(sessionId, bytes) {
      sessions.get(sessionId)?.write(bytes);
    },
    resize(sessionId, cols, rows) {
      sessions.get(sessionId)?.resize(cols, rows);
    },
    ack(sessionId, bytes) {
      sessions.get(sessionId)?.ack(bytes);
    },
    kill(sessionId) {
      void sessions
        .get(sessionId)
        ?.kill()
        .then(() => {
          const session = sessions.get(sessionId);
          if (session) session.setState("killed");
        });
    },
    async killAll() {
      // Kill every live harness group but KEEP the session records so rings
      // stay replayable after the run settled. reset() releases them.
      await Promise.all([...sessions.values()].map((s) => s.kill()));
      for (const session of sessions.values()) session.setState("killed");
    },
    reset() {
      for (const session of sessions.values()) session.dispose();
      sessions.clear();
      events.onReset?.();
    },
    sessions() {
      return [...sessions.values()].map((s) => ({ ...s.info }));
    },
    ringBytes(sessionId) {
      return sessions.get(sessionId)?.getRingBytes() ?? 0;
    },
  };
}
