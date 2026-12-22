/**
 * Bun.Terminal driver behind the `PtyDriver` seam (ADR-R5).
 *
 * Bun.spawn with `terminal: { cols, rows, data }` gives the child a real PTY;
 * input/resize go through `proc.terminal`, output arrives in the `data`
 * callback as raw bytes. The child is spawned as a process-group leader on
 * POSIX, so `process.kill(-pid, signal)` reaps the whole group (verified on
 * Linux/macOS Bun 1.5). No node-pty/@lydell/node-pty dependency exists here.
 */

export interface PtySpawnOptions {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  cols: number;
  rows: number;
}

export interface PtyHandle {
  readonly pid: number | undefined;
  write(data: string | Uint8Array): void;
  resize(cols: number, rows: number): void;
  kill(signal?: NodeJS.Signals): void;
  onData(cb: (data: Uint8Array) => void): () => void;
  onExit(cb: (code: number) => void): () => void;
}

export interface PtyDriver {
  spawn(options: PtySpawnOptions): PtyHandle;
}

function toBytes(data: unknown): Uint8Array {
  if (data instanceof Uint8Array) return new Uint8Array(data);
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (typeof data === "string") return new TextEncoder().encode(data);
  if (ArrayBuffer.isView(data)) {
    const view = data as ArrayBufferView;
    return new Uint8Array(view.buffer, view.byteOffset, view.byteLength).slice();
  }
  return new Uint8Array(0);
}

interface BunTerminalLike {
  write(data: string | Uint8Array): unknown;
  resize(cols: number, rows: number): unknown;
  close?(): unknown;
}

export class BunTerminalDriver implements PtyDriver {
  spawn(options: PtySpawnOptions): PtyHandle {
    const dataListeners = new Set<(data: Uint8Array) => void>();
    const exitListeners = new Set<(code: number) => void>();
    let exited = false;

    const proc = Bun.spawn([options.command, ...options.args], {
      cwd: options.cwd,
      env: options.env,
      terminal: {
        cols: options.cols,
        rows: options.rows,
        data(_term, data) {
          const bytes = toBytes(data);
          for (const listener of dataListeners) listener(bytes);
        },
      },
    });
    const terminal = (proc as unknown as { terminal?: BunTerminalLike }).terminal;

    const finish = (code: number): void => {
      if (exited) return;
      exited = true;
      for (const listener of [...exitListeners]) listener(code);
      exitListeners.clear();
      dataListeners.clear();
      try {
        terminal?.close?.();
      } catch {
        /* already closed */
      }
    };
    void proc.exited.then(
      () => finish(proc.exitCode ?? (proc.signalCode !== null ? 1 : 0)),
      () => finish(1),
    );

    return {
      pid: proc.pid,
      write(data) {
        if (exited || terminal === undefined) return;
        try {
          terminal.write(data);
        } catch {
          /* a write racing an exit is a no-op */
        }
      },
      resize(cols, rows) {
        if (exited || terminal === undefined) return;
        try {
          terminal.resize(cols, rows);
        } catch {
          /* a resize racing an exit is a no-op */
        }
      },
      kill(signal = "SIGTERM") {
        const pid = proc.pid;
        if (process.platform !== "win32" && typeof pid === "number") {
          try {
            process.kill(-pid, signal);
            return;
          } catch {
            /* group may already be gone; fall through to the direct kill */
          }
        }
        try {
          proc.kill(signal);
        } catch {
          /* ESRCH: already gone */
        }
      },
      onData(cb) {
        dataListeners.add(cb);
        return () => dataListeners.delete(cb);
      },
      onExit(cb) {
        if (exited) {
          cb(proc.exitCode ?? 1);
          return () => {};
        }
        exitListeners.add(cb);
        return () => exitListeners.delete(cb);
      },
    };
  }
}
