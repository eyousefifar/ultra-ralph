/**
 * Prompt dispatch into a live PTY (docs/platform/pty-engine.md §3).
 *
 * Laws proven in the Tauri variant (tauri-variant-retro.md):
 * - Ready-gate everything: bytes written to the master before the child
 *   attaches to the slave are silently discarded on macOS — never write before
 *   the first observed output (+ a settle grace while the TUI finishes booting).
 * - Track DECSET `?2004` from the output stream: only a bracketed-paste-aware
 *   line editor may receive multiline text. Without it, a raw newline would
 *   submit the prompt line-by-line — multiline dispatch is REFUSED then.
 * - The paste (`ESC[200~ … ESC[201~`) is ONE write; Enter (`\r`) is a separate
 *   write ~150 ms later — pasted blocks are buffered until a later key.
 * - Post-dispatch verification: new output must appear (the echo), else retry
 *   once, then give up with a dispatch error.
 */

const DECSET_2004 = /\x1b\[\?2004([hl])/g;

export class DispatchError extends Error {
  readonly code: "refused-multiline" | "no-output" | "no-echo" | "aborted";
  constructor(code: "refused-multiline" | "no-output" | "no-echo" | "aborted", message: string) {
    super(message);
    this.code = code;
  }
}

/** C0/C1 sanitizer: control characters would terminate the paste or inject
 *  keys. `\n` (submit structure inside the paste) and `\t` survive. */
export function sanitizePrompt(text: string): string {
  let out = "";
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (ch === "\n" || ch === "\t") out += ch;
    else if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    else out += ch;
  }
  return out;
}

export interface DispatchOptions {
  /** After the first output, wait until the stream is quiet this long before
   *  writing (TUIs boot in frames: alt-screen setup, tips, MCP init spinners —
   *  a paste into a still-initializing editor is LOST or unsubmitted). */
  settleMs?: number;
  /** Upper bound on the ready phase; a harness that never goes quiet
   *  (clock/spinner) still gets its paste at the cap. */
  maxReadyWaitMs?: number;
  /** How long to wait for the harness's first output at all. */
  readyTimeoutMs?: number;
  /** How long to wait for echo bytes after dispatch. */
  echoTimeoutMs?: number;
  /** Distinct bytes that must arrive post-dispatch to certify the echo. */
  minEchoBytes?: number;
  /** Cancel waiting when the session settles/aborts. */
  signal?: AbortSignal;
}

export const DEFAULT_DISPATCH: Required<Omit<DispatchOptions, "signal">> = {
  settleMs: 1_200,
  maxReadyWaitMs: 8_000,
  readyTimeoutMs: 30_000,
  echoTimeoutMs: 2_000,
  minEchoBytes: 16,
};

const ENTER_DELAY_MS = 150;

export class PromptDispatcher {
  private pasteMode = false;
  private sawOutput = false;
  private byteCount = 0;
  private lastByteAt = 0;
  private outputWaiters: Array<() => void> = [];
  /** Tail of the last chunk so a DECSET split across chunks is still seen. */
  private tail = "";

  constructor(private readonly write: (chunk: string) => void) {}

  /** Feed every raw output chunk (un-coalesced) from the session stream. */
  observe(chunk: string): void {
    this.byteCount += chunk.length;
    this.lastByteAt = Date.now();
    const scanned = this.tail + chunk;
    DECSET_2004.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = DECSET_2004.exec(scanned)) !== null) {
      this.pasteMode = match[1] === "h";
    }
    this.tail = scanned.length > 16 ? scanned.slice(-16) : scanned;
    this.sawOutput = true;
    const waiters = this.outputWaiters;
    this.outputWaiters = [];
    for (const w of waiters) w();
  }

  hasOutput(): boolean {
    return this.sawOutput;
  }

  pasteEnabled(): boolean {
    return this.pasteMode;
  }

  /** Resolves on first observed output; rejects when none arrives in time. */
  waitForReady(timeoutMs: number, signal?: AbortSignal): Promise<void> {
    if (this.sawOutput) return Promise.resolve();
    if (signal?.aborted) return Promise.reject(new DispatchError("aborted", "dispatch aborted"));
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cleanup = (): void => {
        if (timer !== undefined) clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        this.outputWaiters = this.outputWaiters.filter((w) => w !== wake);
      };
      const wake = (): void => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      };
      const onAbort = (): void => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new DispatchError("aborted", "dispatch aborted"));
      };
      timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new DispatchError("no-output", "dispatch: harness produced no output — nothing to ready-gate on"));
      }, timeoutMs);
      signal?.addEventListener("abort", onAbort, { once: true });
      this.outputWaiters.push(wake);
    });
  }

  private delay(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const finish = (): void => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", finish);
        resolve();
      };
      const timer = setTimeout(finish, ms);
      signal?.addEventListener("abort", finish, { once: true });
    });
  }

  /** Quiet-settle readiness: wait for the first output, then for the stream
   *  to go `settleMs` quiet — the TUI finished drawing and its editor accepts
   *  keys. Capped at `maxWaitMs` for harnesses that never stop drawing
   *  (clocks, ambient spinners). */
  private async waitForSettled(settleMs: number, maxWaitMs: number, signal?: AbortSignal): Promise<void> {
    const deadline = Date.now() + maxWaitMs;
    for (;;) {
      if (signal?.aborted) return;
      const quietFor = Date.now() - this.lastByteAt;
      if (this.byteCount > 0 && quietFor >= settleMs) return;
      if (Date.now() >= deadline) return;
      await this.delay(Math.min(Math.max(1, deadline - Date.now()), Math.max(1, settleMs - quietFor)), signal);
    }
  }

  /** Bytes observed since `mark` — the echo test. */
  private growth(mark: number): number {
    return this.byteCount - mark;
  }

  private async waitForEcho(mark: number, minBytes: number, timeoutMs: number, signal?: AbortSignal): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (this.growth(mark) >= minBytes) return true;
      if (signal?.aborted) return false;
      if (Date.now() >= deadline) return false;
      await new Promise<void>((resolve) => {
        let done = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const finish = (): void => {
          if (done) return;
          done = true;
          if (timer !== undefined) clearTimeout(timer);
          signal?.removeEventListener("abort", finish);
          this.outputWaiters = this.outputWaiters.filter((w) => w !== wake);
          resolve();
        };
        const wake = (): void => finish();
        timer = setTimeout(finish, Math.max(1, deadline - Date.now()));
        signal?.addEventListener("abort", finish, { once: true });
        this.outputWaiters.push(wake);
      });
    }
  }

  private paste(prompt: string): void {
    this.write(`\x1b[200~${sanitizePrompt(prompt)}\x1b[201~`);
  }

  /**
   * Ready-gated bracketed-paste dispatch with submission verification. Throws
   * DispatchError when the harness never produced output, refuses multiline
   * prompts without `?2004`, or when no echo certifies the paste landed.
   * Enter is RETRIED when nothing reacts: a `\r` swallowed by a still-
   * initializing TUI leaves the paste unsubmitted in the editor (observed on
   * grok, whose MCP init outlives the first frame by seconds).
   */
  async dispatch(prompt: string, options: DispatchOptions = {}): Promise<void> {
    const opts = { ...DEFAULT_DISPATCH, ...options };
    const signal = opts.signal;
    const throwIfAborted = (): void => {
      if (signal?.aborted) throw new DispatchError("aborted", "dispatch aborted");
    };
    throwIfAborted();
    await this.waitForReady(opts.readyTimeoutMs, signal);
    throwIfAborted();
    await this.waitForSettled(opts.settleMs, opts.maxReadyWaitMs, signal);
    throwIfAborted();
    const multiline = prompt.includes("\n");
    if (multiline && !this.pasteMode) {
      throw new DispatchError(
        "refused-multiline",
        "dispatch: prompt is multiline but the harness never enabled bracketed paste (?2004) — refusing to submit line-by-line",
      );
    }
    for (let attempt = 1; attempt <= 2; attempt++) {
      const pasteMark = this.byteCount;
      this.paste(prompt);
      await this.delay(ENTER_DELAY_MS, signal);
      throwIfAborted();
      // Certify the paste landed before judging Enter. Retrying the paste when
      // it did land would duplicate the prompt in the editor.
      if (!(await this.waitForEcho(pasteMark, opts.minEchoBytes, opts.echoTimeoutMs, signal))) continue;
      throwIfAborted();
      // Verify Submit separately: capture a fresh mark before each \r so the
      // paste echo cannot satisfy the Enter check. One blind retry covers a TUI
      // still finishing initialization.
      for (let enter = 1; enter <= 2; enter++) {
        const enterMark = this.byteCount;
        this.write("\r");
        if (await this.waitForEcho(enterMark, opts.minEchoBytes, opts.echoTimeoutMs, signal)) return;
        throwIfAborted();
      }
      throw new DispatchError("no-echo", "dispatch: Enter produced no reaction — dispatch not certified");
    }
    throw new DispatchError("no-echo", "dispatch: prompt paste produced no echo — dispatch not certified");
  }
}
