import { HarnessTurnError, publicDetail, spawnOwned } from "./spawn";

export interface StreamPiece {
  chunk: string;
  done: boolean;
  failed: string | null;
}

/** Claude Code and Gemini CLI print one JSON object per line in stream-json mode. */
export function takeStreamText(line: string): StreamPiece {
  let msg: unknown;
  try {
    msg = JSON.parse(line);
  } catch {
    return { chunk: "", done: false, failed: null };
  }
  if (!msg || typeof msg !== "object") return { chunk: "", done: false, failed: null };
  const rec = msg as {
    type?: string;
    subtype?: string;
    is_error?: boolean;
    result?: unknown;
    message?: { content?: Array<{ type?: string; text?: string }> };
  };
  if (rec.type === "result") {
    if (rec.is_error === true || rec.subtype === "error")
      return { chunk: "", done: true, failed: "the CLI returned an error" };
    return {
      chunk: typeof rec.result === "string" ? rec.result : "",
      done: true,
      failed: null,
    };
  }
  if (rec.type === "assistant") {
    const text = (rec.message?.content ?? [])
      .filter((part) => part.type === "text")
      .map((part) => part.text ?? "")
      .join("");
    return { chunk: text, done: false, failed: null };
  }
  return { chunk: "", done: false, failed: null };
}

export function claudeArgs(access: "read" | "write", model = ""): string[] {
  // Read turns must not bypass permissions. `plan` keeps the turn read-only.
  const requested = model.trim();
  return [
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--permission-mode",
    access === "write" ? "bypassPermissions" : "plan",
    ...(requested === "" ? [] : ["--model", requested]),
  ];
}

export function geminiArgs(prompt: string, model = ""): string[] {
  const requested = model.trim();
  return ["-p", "--output-format", "stream-json", ...(requested === "" ? [] : ["-m", requested]), prompt];
}

export async function runStreamJson(input: {
  command: string;
  args: string[];
  cwd: string;
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
  timeoutMs: number;
  label: string;
  /** Prompt written to stdin (Claude). Gemini still uses argv. */
  stdin?: string;
}): Promise<string> {
  const { child, done } = spawnOwned(
    input.command,
    input.args,
    input.cwd,
    input.env ?? process.env,
    input.signal,
    input.timeoutMs,
  );
  child.stdin?.on("error", () => {
    /* the CLI may exit before reading stdin; the close handler is authoritative */
  });
  try {
    child.stdin?.end(input.stdin ?? "");
  } catch {
    /* a closed stdin is not a turn failure; the child's exit decides */
  }
  const result = await done;
  if (input.signal?.aborted) throw new HarnessTurnError("the turn was stopped");
  if (result.code === null) throw new HarnessTurnError(`${input.label} timed out`);
  let streamed = "";
  let finalText = "";
  let failed: string | null = null;
  for (const line of result.stdout.split("\n")) {
    const piece = takeStreamText(line.trim());
    if (piece.failed) failed = piece.failed;
    if (piece.done) finalText = piece.chunk;
    else streamed += piece.chunk;
  }
  if (result.code !== 0) {
    const detail = publicDetail(result.stderr);
    throw new HarnessTurnError(
      detail === "" ? `${input.label} exited ${result.code}` : `${input.label} exited ${result.code}: ${detail}`,
    );
  }
  if (failed && streamed.trim() === "" && finalText.trim() === "") throw new HarnessTurnError(failed);
  const text = streamed.trim() !== "" ? streamed : finalText;
  if (text.trim() === "") throw new HarnessTurnError(`${input.label} returned no text`);
  return text;
}
