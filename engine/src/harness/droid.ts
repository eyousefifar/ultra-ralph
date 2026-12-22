import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { HarnessTurnError, publicDetail, spawnOwned } from "./spawn";

/** Factory's own default is gpt-6.1-sol. This machine's GLM config is glm-5.3-flash. */
export const DROID_MODEL = "glm-5.3-flash";

export interface DroidResult {
  type?: string;
  subtype?: string;
  is_error?: boolean;
  result?: unknown;
}

/** Last JSON result object on stdout. Factory prints one object for `-o json`. */
export function parseDroidResult(stdout: string): string {
  const lines = stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    let msg: DroidResult;
    try {
      msg = JSON.parse(lines[i]!) as DroidResult;
    } catch {
      continue;
    }
    if (msg.type !== "result") continue;
    if (
      msg.subtype !== "success" ||
      msg.is_error === true ||
      typeof msg.result !== "string" ||
      msg.result.trim() === ""
    ) {
      throw new HarnessTurnError("droid exec did not return a result");
    }
    return msg.result;
  }
  throw new HarnessTurnError("droid exec did not return JSON");
}

export async function runDroid(input: {
  command: string;
  cwd: string;
  prompt: string;
  model: string;
  access: "read" | "write";
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
  timeoutMs: number;
}): Promise<string> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ultra-droid-"));
  const file = path.join(dir, "prompt.txt");
  fs.writeFileSync(file, input.prompt, "utf8");
  const model = input.model.trim() === "" ? DROID_MODEL : input.model.trim();
  const args = ["exec"];
  if (input.access === "write") args.push("--skip-permissions-unsafe");
  args.push("-m", model, "-o", "json", "-f", file, "--cwd", input.cwd);
  try {
    const { done } = spawnOwned(
      input.command,
      args,
      input.cwd,
      input.env ?? process.env,
      input.signal,
      input.timeoutMs,
    );
    const result = await done;
    if (input.signal?.aborted) throw new HarnessTurnError("the turn was stopped");
    if (result.code === null) throw new HarnessTurnError("droid exec timed out");
    if (result.code !== 0) {
      const detail = publicDetail(result.stderr);
      throw new HarnessTurnError(
        detail === "" ? `droid exec exited ${result.code}` : `droid exec exited ${result.code}: ${detail}`,
      );
    }
    return parseDroidResult(result.stdout);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
