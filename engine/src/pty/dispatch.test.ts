import { describe, expect, it } from "bun:test";
import { DispatchError, PromptDispatcher, sanitizePrompt } from "./dispatch";

async function waitFor(predicate: () => boolean, timeoutMs = 1_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("condition not met in time");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("sanitizePrompt", () => {
  it("keeps newlines, tabs and printable text including emoji", () => {
    const text = "line one\nline two\t(indented) 🚀 keep";
    expect(sanitizePrompt(text)).toBe(text);
  });

  it("strips C0 controls, DEL and C1 — the ESC dies so embedded sequences go inert", () => {
    // ESC removed → the leftover "[201~" is inert literal text inside the paste
    expect(sanitizePrompt("a\x1b[201~b\x07c\rd\x00e")).toBe("a[201~bcde");
    expect(sanitizePrompt("x\x9fy\x7fz")).toBe("xyz");
  });
});

function harness() {
  const written: string[] = [];
  const dispatcher = new PromptDispatcher((chunk) => written.push(chunk));
  return { written, dispatcher };
}

describe("PromptDispatcher", () => {
  it("tracks DECSET ?2004 across chunk boundaries", () => {
    const { dispatcher } = harness();
    expect(dispatcher.pasteEnabled()).toBe(false);
    dispatcher.observe("\x1b[?20");
    expect(dispatcher.pasteEnabled()).toBe(false);
    dispatcher.observe("04h");
    expect(dispatcher.pasteEnabled()).toBe(true);
    dispatcher.observe("\x1b[?2004l");
    expect(dispatcher.pasteEnabled()).toBe(false);
  });

  it("paste-dispatches, then sends Enter as a SEPARATE write, and certifies the echo", async () => {
    const { written, dispatcher } = harness();
    dispatcher.observe("banner\n"); // ready-gate satisfied
    const dispatched = dispatcher.dispatch("do the thing 🚀", {
      settleMs: 1,
      maxReadyWaitMs: 100,
      echoTimeoutMs: 500,
    });
    // the tty (or TUI) echoes the pasted prompt back as output
    await waitFor(() => written.length > 0);
    dispatcher.observe("tty-echo-bytes-arrive");
    await waitFor(() => written.filter((w) => w === "\r").length === 1);
    dispatcher.observe("tui-reacted-to-enter");
    await dispatched;
    expect(written[0]).toBe("\x1b[200~do the thing 🚀\x1b[201~");
    expect(written[1]).toBe("\r");
  });

  it("allows multiline prompts once ?2004 is seen", async () => {
    const { written, dispatcher } = harness();
    dispatcher.observe("\x1b[?2004h ok\n");
    const dispatched = dispatcher.dispatch("line one\nline two", {
      settleMs: 1,
      maxReadyWaitMs: 100,
      echoTimeoutMs: 500,
    });
    await waitFor(() => written.length > 0);
    dispatcher.observe("tty-echo-bytes-arrive");
    await waitFor(() => written.filter((w) => w === "\r").length === 1);
    dispatcher.observe("tui-reacted-to-enter");
    await dispatched;
    expect(written[0]).toContain("line one\nline two");
  });

  it("refuses multiline prompts when the harness never enabled ?2004", async () => {
    const { dispatcher } = harness();
    dispatcher.observe("no paste mode here\n");
    await expect(
      dispatcher.dispatch("line one\nline two", {
        settleMs: 1,
        maxReadyWaitMs: 100,
      }),
    ).rejects.toMatchObject({
      code: "refused-multiline" satisfies DispatchError["code"],
    });
  });

  it("fails when the harness produces no output at all", async () => {
    const { dispatcher } = harness();
    await expect(
      dispatcher.dispatch("x", {
        settleMs: 1,
        maxReadyWaitMs: 100,
        readyTimeoutMs: 50,
      }),
    ).rejects.toMatchObject({
      code: "no-output" satisfies DispatchError["code"],
    });
  });

  it("fails when no echo certifies the paste (both attempts)", async () => {
    const { dispatcher } = harness();
    dispatcher.observe("\x1b[?2004h banner\n");
    const promise = dispatcher.dispatch("hello", {
      settleMs: 1,
      maxReadyWaitMs: 100,
      echoTimeoutMs: 40,
    });
    // keep the byte count frozen: no echo ever arrives
    await expect(promise).rejects.toMatchObject({
      code: "no-echo" satisfies DispatchError["code"],
    });
  });

  it("re-sends Enter when the harness does not react to the first", async () => {
    const { written, dispatcher } = harness();
    dispatcher.observe("\x1b[?2004h banner\n");
    const promise = dispatcher.dispatch("hello", {
      settleMs: 1,
      maxReadyWaitMs: 100,
      echoTimeoutMs: 60,
    });
    await waitFor(() => written.some((w) => w.includes("hello")));
    dispatcher.observe("paste-echo-bytes-arrived");
    // the first \r goes unanswered; the RETRY is what the harness reacts to
    await waitFor(() => written.filter((w) => w === "\r").length === 2);
    dispatcher.observe("enter-reaction-bytes");
    await promise;
    expect(written.filter((w) => w === "\x1b[200~hello\x1b[201~").length).toBe(1); // one paste only
  });

  it("does not re-paste when the paste was echoed but Enter never reacts", async () => {
    const { written, dispatcher } = harness();
    dispatcher.observe("\x1b[?2004h banner\n");
    const promise = dispatcher.dispatch("hello", {
      settleMs: 1,
      maxReadyWaitMs: 100,
      echoTimeoutMs: 50,
    });
    await waitFor(() => written.some((w) => w.includes("hello")));
    dispatcher.observe("paste-echo-bytes-arrived");
    await expect(promise).rejects.toMatchObject({
      code: "no-echo" satisfies DispatchError["code"],
    });
    expect(written.filter((w) => w === "\x1b[200~hello\x1b[201~").length).toBe(1);
    expect(written.filter((w) => w === "\r").length).toBe(2);
  });

  it("aborts a pending dispatch promptly when signalled", async () => {
    const { written, dispatcher } = harness();
    const controller = new AbortController();
    const promise = dispatcher.dispatch("hello", {
      signal: controller.signal,
      readyTimeoutMs: 30_000,
    });
    controller.abort();
    await expect(promise).rejects.toMatchObject({
      code: "aborted" satisfies DispatchError["code"],
    });
    expect(written).toEqual([]);
  });
});
