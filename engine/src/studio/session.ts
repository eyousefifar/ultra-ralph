import { Value } from "@sinclair/typebox/value";
import { StudioHostControl, StudioNotice, type StudioHostStartT, type StudioNoticeT } from "@shared/contracts/studio";
import { readMarkdown, statMarkdown } from "@shared/studio/project-files";
import { resolveAgentRoute } from "../harness/resolve";
import { runHarnessTurn } from "../harness/turn";
import { DEFAULT_DISPATCH, DispatchError, PromptDispatcher } from "../pty/dispatch";
import { createPtyRegistry } from "../pty/registry";

const registry = createPtyRegistry({
  onState() {},
  onAttached() {},
  onDataChunk() {},
});

export type StudioNotify = (notice: StudioNoticeT) => void;

let notifier: StudioNotify = () => {};
let env: Record<string, string | undefined> = process.env;

/** Wire the session's notice sink and child environment. */
export function configureStudioSession(options: {
  notify?: StudioNotify;
  env?: Record<string, string | undefined>;
}): void {
  if (options.notify !== undefined) notifier = options.notify;
  if (options.env !== undefined) env = options.env;
}

interface PtySession {
  kind: "pty";
  generation: number;
  target: string;
  projectRoot: string;
  unsub: () => void;
  kill: () => Promise<void>;
  dispatcher: PromptDispatcher;
  lastByteAt: number;
  chain: Promise<void>;
}

interface HarnessSession {
  kind: "harness";
  generation: number;
  target: string;
  projectRoot: string;
  agent: string;
  command: string;
  model: string;
  abort: AbortController;
  chain: Promise<void>;
}

type LiveSession = PtySession | HarnessSession;

let generation = 0;
let session: LiveSession | null = null;

export function stripAnsi(text: string): string {
  return text.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g, "");
}

export function targetChanged(
  before: { mtimeMs: number; size: number } | null,
  after: { mtimeMs: number; size: number } | null,
): boolean {
  if (!after) return false;
  if (!before) return true;
  return before.mtimeMs !== after.mtimeMs || before.size !== after.size;
}

export function studioInstruction(input: {
  target: string;
  document: string;
  files: { path: string; text: string }[];
  memory: { name: string; text: string }[];
  instruction: string;
}): string {
  const files = input.files.map((file) => `---\n${file.path}\n\n${file.text.trim()}`).join("\n\n");
  const memory = input.memory.length
    ? input.memory.map((item) => `---\n${item.name}\n\n${item.text.trim()}`).join("\n\n")
    : "(none)";
  return [
    `Edit only ${input.target}. Do not write any other file.`,
    `Agent document:\n${input.document}`,
    files,
    `Memory:\n${memory}`,
    input.instruction,
  ]
    .filter((part) => part !== "")
    .join("\n\n");
}

function post(notice: unknown): void {
  if (!Value.Check(StudioNotice, notice)) return;
  notifier(notice as StudioNoticeT);
}

function postText(text: string): void {
  const clean = stripAnsi(text)
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
    .trim();
  if (!clean) return;
  post({ kind: "text", text: clean.slice(0, 8_000) });
}

function envRecord(): Record<string, string> {
  const record: Record<string, string> = {};
  for (const [key, value] of Object.entries({ ...process.env, ...env })) {
    if (typeof value === "string") record[key] = value;
  }
  return record;
}

/** Paste readiness caps at 8s. A live model can keep printing long after the
 *  paste, and the file is often written at the end of that stream. */
const FILE_QUIET_CAP_MS = 180_000;

async function waitQuiet(lastByteAt: () => number, isActive: () => boolean): Promise<void> {
  const deadline = Date.now() + FILE_QUIET_CAP_MS;
  for (;;) {
    if (!isActive()) return;
    const quietFor = Date.now() - lastByteAt();
    if (quietFor >= DEFAULT_DISPATCH.settleMs) return;
    if (Date.now() >= deadline) return;
    const wait = Math.min(50, Math.max(1, DEFAULT_DISPATCH.settleMs - quietFor), Math.max(1, deadline - Date.now()));
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
}

async function publishTarget(
  root: string,
  target: string,
  before: { mtimeMs: number; size: number } | null,
): Promise<void> {
  const after = statMarkdown(root, target);
  if (!targetChanged(before, after)) return;
  const read = readMarkdown(root, target);
  if ("text" in read) post({ kind: "file-changed", path: target, text: read.text });
  else postText(read.reason);
}

async function reloadTarget(live: PtySession, before: { mtimeMs: number; size: number } | null): Promise<void> {
  await waitQuiet(
    () => live.lastByteAt,
    () => session === live,
  );
  if (session !== live) return;
  await publishTarget(live.projectRoot, live.target, before);
}

function enqueue(job: () => Promise<void>): void {
  const current = session;
  if (!current) return;
  current.chain = current.chain.then(job, job);
}

async function harnessTurn(live: HarnessSession, prompt: string): Promise<void> {
  const before = statMarkdown(live.projectRoot, live.target);
  try {
    const text = await runHarnessTurn({
      agent: live.agent,
      command: live.command,
      cwd: live.projectRoot,
      prompt,
      model: live.model,
      access: "write",
      signal: live.abort.signal,
      env,
      timeoutMs: 300_000,
    });
    if (session !== live) return;
    postText(text);
    await publishTarget(live.projectRoot, live.target, before);
  } catch (err) {
    if (session !== live) return;
    postText(err instanceof Error ? err.message : String(err));
  }
}

export async function endStudioSession(announce = true): Promise<void> {
  generation += 1;
  const current = session;
  session = null;
  if (!current) {
    if (announce) post({ kind: "ended" });
    return;
  }
  if (current.kind === "pty") {
    current.unsub();
    await current.kill();
    registry.reset();
  } else {
    current.abort.abort();
    await current.chain;
  }
  if (announce) post({ kind: "ended" });
}

function beginHarness(req: StudioHostStartT, agent: string, command: string, gen: number): void {
  const live: HarnessSession = {
    kind: "harness",
    generation: gen,
    target: req.target,
    projectRoot: req.projectRoot,
    agent,
    command,
    model: req.model?.trim() ?? "",
    abort: new AbortController(),
    chain: Promise.resolve(),
  };
  session = live;
  enqueue(() => harnessTurn(live, studioInstruction(req)));
}

function beginPty(req: StudioHostStartT, command: string, args: string[], gen: number): void {
  let handle: ReturnType<typeof registry.spawn>;
  try {
    handle = registry.spawn({
      runId: "run-studio",
      nodeId: "node-studio",
      agent: req.agent,
      command,
      args,
      cwd: req.projectRoot,
      env: envRecord(),
    });
  } catch (err) {
    postText(`The route is missing for ${req.agent}. Nothing was written. ${String(err).slice(0, 200)}`);
    post({ kind: "ended" });
    return;
  }
  if (gen !== generation) {
    void handle.kill();
    return;
  }
  const dispatcher = new PromptDispatcher((chunk) => handle.write(new TextEncoder().encode(chunk)));
  const live: PtySession = {
    kind: "pty",
    generation: gen,
    target: req.target,
    projectRoot: req.projectRoot,
    unsub: () => {},
    kill: () => handle.kill(),
    dispatcher,
    lastByteAt: Date.now(),
    chain: Promise.resolve(),
  };
  live.unsub = handle.onBytes((chunk) => {
    if (session !== live) return;
    live.lastByteAt = Date.now();
    dispatcher.observe(chunk);
    postText(chunk);
  });
  session = live;
  enqueue(async () => {
    const before = statMarkdown(req.projectRoot, req.target);
    try {
      await dispatcher.dispatch(studioInstruction(req));
    } catch (err) {
      if (session !== live) return;
      postText(err instanceof DispatchError ? err.message : String(err));
      return;
    }
    if (session !== live) return;
    await reloadTarget(live, before);
  });
}

function begin(req: StudioHostStartT): void {
  void endStudioSession(false).then(() => {
    const gen = generation;
    if (gen !== generation) return;
    const route = resolveAgentRoute(env, req.agent);
    if (route.kind === "missing") {
      postText(`The route is missing for ${req.agent}. Nothing was written.`);
      post({ kind: "ended" });
      return;
    }
    if (route.kind === "harness") {
      beginHarness(req, route.agent, route.command, gen);
      return;
    }
    beginPty(req, route.command, route.args, gen);
  });
}

function followUp(text: string): void {
  const live = session;
  if (!live) {
    postText("The studio session is not running. Nothing was written.");
    post({ kind: "ended" });
    return;
  }
  if (live.kind === "harness") {
    enqueue(() => harnessTurn(live, `Edit only ${live.target}. Do not write any other file.\n\n${text}`));
    return;
  }
  enqueue(async () => {
    const before = statMarkdown(live.projectRoot, live.target);
    const paste = `Edit only ${live.target}. Do not write any other file.\n\n${text}`;
    try {
      await live.dispatcher.dispatch(paste);
    } catch (err) {
      if (session !== live) return;
      const message = err instanceof DispatchError ? err.message : String(err);
      postText(message);
      return;
    }
    if (session !== live) return;
    await reloadTarget(live, before);
  });
}

/** Returns true when `msg` is a studio host control message. */
export function acceptStudioHostMessage(msg: unknown): boolean {
  if (!Value.Check(StudioHostControl, msg)) return false;
  if (msg.kind === "studio-end") {
    void endStudioSession(true);
    return true;
  }
  if (msg.kind === "studio-start") {
    begin(msg);
    return true;
  }
  followUp(msg.text);
  return true;
}
