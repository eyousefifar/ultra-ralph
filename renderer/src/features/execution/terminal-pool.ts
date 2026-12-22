import { Terminal, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import { Value } from "@sinclair/typebox/value";
import { PtyDataNotice, type PtyDataNoticeT } from "@shared/contracts/pty";
import { ptyStore } from "@/stores/pty-store";

/**
 * TerminalPool (docs/platform/terminal-ui.md §2–§4): one plain-TS owner of
 * every xterm instance in this window. React components are thin attach /
 * detach views; the Terminal NEVER lives in React state.
 *
 * Laws (docs + tauri-variant-retro.md):
 * - Write queue drained through `term.write` callbacks; ≥8 KB rendered is
 *   acked to the run-host, which parks the PTY (XOFF) above 100 KB unacked.
 *   xterm throws past a 50 MB un-handled watermark — the queue is the guard.
 * - Chunks are seq-numbered; a chunk at or below the entry's high-water mark
 *   is replay residue and is dropped (attach replays the host ring).
 * - Identity guards: a disposed entry drops late write callbacks silently; a
 *   second `open` for the same session disposes the first (StrictMode and
 *   fast tab switches resolve to exactly one live entry).
 * - WebGL renderer: lazy, visible terminals only, ≤3 retries then DOM.
 * - Theme: built from globals.css tokens ONLY — no literal colors here.
 */

const ACK_FLUSH_BYTES = 8 * 1024;
const SCROLLBACK = 10_000;
const WEBGL_RETRIES = 3;
const FIT_DEBOUNCE_MS = 32;

interface PoolEntry {
  term: Terminal;
  fit: FitAddon;
  queue: Uint8Array[];
  writing: boolean;
  pendingAck: number;
  lastSeq: number;
  disposed: boolean;
  webgl: WebglAddon | null;
  webglRetries: number;
}

declare global {
  interface Window {
    /** Dev/e2e only: read the rendered buffer text (renderer-independent) and
     *  drive typing through the same data path as physical keys. */
    __ultra?: {
      termText?: (sessionId: string) => string;
      termInput?: (sessionId: string, data: string) => void;
    };
  }
}

/** Token mapping from globals.css (the only place colors exist). */
export function terminalTheme(dark: boolean): ITheme {
  const css = (name: string): string => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const bg = css("--bg-code") || (dark ? "#0f1522" : "#f6f8fa");
  const fg = css("--foreground") || (dark ? "#e8ecf4" : "#1d1d1f");
  const accent = css("--accent-ink") || (dark ? "#7a96e8" : "#1e3a5f");
  const green = css("--status-green") || "#34c759";
  const red = css("--status-red") || "#ff3b30";
  const orange = css("--status-orange") || "#ff9500";
  const muted = css("--muted-foreground") || "#6e6e73";
  return {
    background: bg, // opaque — terminal panels are never transparent
    foreground: fg,
    cursor: accent,
    cursorAccent: bg,
    selectionBackground: accent,
    black: fg,
    red,
    green,
    blue: accent,
    yellow: orange,
    cyan: accent,
    white: fg,
    brightBlack: muted,
    brightRed: red,
    brightGreen: green,
    brightBlue: accent,
    brightYellow: orange,
    brightCyan: accent,
    brightWhite: fg,
  };
}

/** The last rendered screen, not the raw redraw stream. A TUI that exits from
 *  the alternate buffer leaves xterm blank; this snapshot keeps what the
 *  operator saw for the settled Execution tab. */
export function screenText(term: Terminal, maxLines = 200): string {
  const buffer = term.buffer.active;
  const lines: string[] = [];
  // Only walk the tail of the scrollback; the full buffer can hold 10k lines.
  const start = Math.max(0, buffer.length - maxLines - 100);
  for (let y = start; y < buffer.length; y += 1) {
    lines.push((buffer.getLine(y)?.translateToString(true) ?? "").replace(/\s+$/, ""));
  }
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines.slice(-maxLines).join("\n").slice(-16_000);
}

class TerminalPool {
  private entries = new Map<string, PoolEntry>();
  private snapshots = new Map<string, string>();
  private snapshotAt = new Map<string, number>();
  private encoder = new TextEncoder();
  private initialized = false;

  /** Idempotent; subscribes the raw byte channel once per window. */
  init(): void {
    if (this.initialized || typeof window === "undefined" || !window.ultra?.pty) return;
    this.initialized = true;
    window.ultra.pty.onData((raw) => {
      if (!Value.Check(PtyDataNotice, raw)) return;
      const notice = raw as PtyDataNoticeT;
      this.feed(notice.sessionId, notice.seq, notice.chunk);
    });
    if (window.ultra.flags.test) {
      // E2E reads the buffer, not the DOM (terminal-ui.md §4); typing goes
      // through term.input — the same onData path as physical keys.
      window.__ultra = {
        termText: (sessionId: string): string => {
          const entry = this.entries.get(sessionId);
          if (entry === undefined) return "";
          const buffer = entry.term.buffer.active;
          const lines: string[] = [];
          for (let y = 0; y < buffer.length; y++) {
            const line = buffer.getLine(y);
            if (line === undefined) continue;
            lines.push(line.translateToString(true));
          }
          return lines.join("\n");
        },
        termInput: (sessionId: string, data: string): void => {
          this.entries.get(sessionId)?.term.input(data);
        },
      };
    }
  }

  /** Create (or recreate) the terminal for `sessionId` inside `container` and
   *  attach to the host session — the ring replay fills it. */
  open(sessionId: string, container: HTMLElement): void {
    this.close(sessionId);
    this.init();
    if (!window.ultra) return;
    const term = new Terminal({
      scrollback: SCROLLBACK,
      convertEol: false,
      allowProposedApi: true,
      cursorBlink: false,
      theme: terminalTheme(document.documentElement.dataset.theme === "midnight"),
      // Font stack, not a color: the token rule covers colors only. Canvas
      // (WebGL) measurement cannot resolve CSS var() fonts.
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
      fontSize: 12,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    const unicode11 = new Unicode11Addon();
    term.loadAddon(unicode11);
    term.unicode.activeVersion = "11";
    term.loadAddon(new SearchAddon());
    term.loadAddon(new WebLinksAddon());
    const entry: PoolEntry = {
      term,
      fit,
      queue: [],
      writing: false,
      pendingAck: 0,
      lastSeq: 0,
      disposed: false,
      webgl: null,
      webglRetries: 0,
    };
    this.entries.set(sessionId, entry);
    term.open(container);
    // Keystrokes + mouse/binary reporting flow straight into the PTY while
    // this view owns the session — the harness's questions are answered here.
    term.onData((data) => {
      if (entry.disposed) return;
      window.ultra?.pty?.write(sessionId, this.encoder.encode(data));
    });
    term.onBinary((data) => {
      if (entry.disposed) return;
      window.ultra?.pty?.write(sessionId, this.encoder.encode(data));
    });
    window.ultra?.pty?.attach(sessionId);
    this.fit(sessionId);
    this.tryWebgl(sessionId);
  }

  /** Resize to the container (fit proposes; tiny sizes are rejected). */
  fit(sessionId: string): void {
    const entry = this.entries.get(sessionId);
    if (entry === undefined || entry.disposed) return;
    const proposal = entry.fit.proposeDimensions();
    if (proposal === undefined || proposal.cols < 2 || proposal.rows < 2) return;
    if (proposal.cols !== entry.term.cols || proposal.rows !== entry.term.rows) {
      entry.term.resize(proposal.cols, proposal.rows);
      window.ultra?.pty?.resize(sessionId, proposal.cols, proposal.rows);
    }
    this.tryWebgl(sessionId);
  }

  /** Last non-empty rendered screen for a session. Survives close so a settled
   *  tab can show the final frame after the CLI leaves the alternate screen. */
  snapshotOf(sessionId: string): string {
    return this.snapshots.get(sessionId) ?? "";
  }

  /** Swap every live terminal to a freshly token-mapped theme. */
  applyTheme(dark: boolean): void {
    const theme = terminalTheme(dark);
    for (const entry of this.entries.values()) {
      if (!entry.disposed) entry.term.options.theme = theme;
    }
  }

  /** Release the view: detach the host sink (with its generation token — the
   *  store hands it over) and dispose the terminal. The run-host ring keeps
   *  recording, so the next open replays everything missed. */
  close(sessionId: string): void {
    const entry = this.entries.get(sessionId);
    if (entry === undefined) return;
    this.entries.delete(sessionId);
    entry.disposed = true;
    const last = screenText(entry.term);
    const previous = this.snapshots.get(sessionId) ?? "";
    if (last.trim() !== "" && !(previous.length > 1_000 && last.length < previous.length / 3)) {
      this.remember(sessionId, last);
    }
    this.flushAck(sessionId, entry);
    const token = ptyStore.tokenOf(sessionId) ?? "";
    window.ultra?.pty?.detach(sessionId, token);
    try {
      entry.term.dispose();
    } catch {
      /* a dispose racing an in-flight write must not throw out of React */
    }
  }

  private feed(sessionId: string, seq: number, bytes: Uint8Array): void {
    const entry = this.entries.get(sessionId);
    if (entry === undefined || entry.disposed) return;
    if (seq <= entry.lastSeq) return; // replay residue from a previous attach
    entry.lastSeq = seq;
    entry.queue.push(bytes);
    if (!entry.writing) this.drain(sessionId, entry);
  }

  private drain(sessionId: string, entry: PoolEntry): void {
    if (entry.disposed) {
      entry.queue.length = 0;
      entry.writing = false;
      return;
    }
    const next = entry.queue.shift();
    if (next === undefined) {
      entry.writing = false;
      this.flushAck(sessionId, entry);
      return;
    }
    entry.writing = true;
    entry.term.write(next, () => {
      entry.pendingAck += next.byteLength;
      if (entry.pendingAck >= ACK_FLUSH_BYTES) this.flushAck(sessionId, entry);
      this.capture(sessionId, entry);
      this.drain(sessionId, entry);
    });
  }

  /** Throttled screen snapshot. The final alternate-screen clear must not erase
   *  the frame the operator was just looking at. */
  private capture(sessionId: string, entry: PoolEntry): void {
    if (entry.disposed) return;
    const now = Date.now();
    if (now - (this.snapshotAt.get(sessionId) ?? 0) < 100) return;
    const text = screenText(entry.term);
    if (text.trim() === "") return;
    // A TUI often repaints its splash/logo while shutting down. Keep the richer
    // conversation frame instead of replacing it with the tiny exit screen.
    const previous = this.snapshots.get(sessionId) ?? "";
    if (previous.length > 1_000 && text.length < previous.length / 3) return;
    this.remember(sessionId, text);
  }

  /** Bound the snapshot cache: a long-lived window can start many runs. */
  private remember(sessionId: string, text: string): void {
    if (!this.snapshots.has(sessionId) && this.snapshots.size >= 64) {
      const oldest = this.snapshots.keys().next().value;
      if (oldest !== undefined) {
        this.snapshots.delete(oldest);
        this.snapshotAt.delete(oldest);
      }
    }
    this.snapshotAt.set(sessionId, Date.now());
    this.snapshots.set(sessionId, text);
  }

  private flushAck(sessionId: string, entry: PoolEntry): void {
    if (entry.pendingAck <= 0) return;
    const acked = entry.pendingAck;
    entry.pendingAck = 0;
    window.ultra?.pty?.ack(sessionId, acked);
  }

  /** WebGL is lazy and visible-only; on context loss: dispose → ≤3 retries →
   *  the DOM fallback (the core renderer) keeps the terminal alive. */
  private tryWebgl(sessionId: string): void {
    const entry = this.entries.get(sessionId);
    if (entry === undefined || entry.disposed) return;
    if (entry.webgl !== null || entry.webglRetries >= WEBGL_RETRIES) return;
    const element = entry.term.element;
    if (element === undefined || element.clientWidth === 0 || element.clientHeight === 0) return;
    let addon: WebglAddon;
    try {
      addon = new WebglAddon();
    } catch {
      entry.webglRetries = WEBGL_RETRIES;
      return;
    }
    addon.onContextLoss(() => {
      if (entry.webgl !== addon) return;
      try {
        addon.dispose();
      } catch {
        /* already gone */
      }
      entry.webgl = null;
      entry.webglRetries += 1;
      if (entry.webglRetries < WEBGL_RETRIES) this.tryWebgl(sessionId);
    });
    try {
      entry.term.loadAddon(addon);
      entry.webgl = addon;
    } catch {
      entry.webglRetries += 1;
    }
  }
}

/** Per-window singleton. */
let pool: TerminalPool | null = null;

export function getTerminalPool(): TerminalPool {
  if (pool === null) pool = new TerminalPool();
  return pool;
}

export type { TerminalPool };
export { FIT_DEBOUNCE_MS };
