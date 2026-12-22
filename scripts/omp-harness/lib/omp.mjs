// Shared omp bridge for the opt-in harness shims. These shims exist so the
// app's real protocol adapters (Claude/Gemini stream-json, Codex app-server,
// Grok ACP) can be exercised against the GLM subscription in omp.
//
// Not product code: app/e2e/z-harnesses.spec.ts loads this bin directory only
// when the operator opts in. OMP_MODEL overrides the default.
import { spawn, spawnSync } from "node:child_process";

export const MODEL = process.env.OMP_MODEL ?? "zai/glm-5.4";
export const TURN_TIMEOUT_MS = Number(process.env.OMP_HARNESS_TIMEOUT_MS ?? 300_000);

/** One non-interactive omp turn. `--no-session` keeps test runs ephemeral. */
export function ask(prompt, options = {}) {
  const cwd = options.cwd ?? process.cwd();
  const args = ["--model", MODEL, "-p", "--mode", "text", "--no-session"];
  const readOnly = options.readOnly === true;
  if (readOnly) args.push("--auto-approve", "--tools", "read,glob,grep");
  else args.push("--auto-approve");
  args.push(prompt);
  const result = spawnSync("omp", args, {
    cwd,
    encoding: "utf8",
    timeout: options.timeoutMs ?? TURN_TIMEOUT_MS,
    maxBuffer: 32 * 1024 * 1024,
    env: process.env,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || "").trim().slice(-500);
    throw new Error(`omp exited ${result.status}${detail === "" ? "" : `: ${detail}`}`);
  }
  const text = (result.stdout ?? "").trim();
  if (text === "") throw new Error("omp returned no text");
  return text;
}

/** Interactive TUI used by graph live runs. stdio is inherited from the PTY. */
export function interactive(extra = []) {
  const child = spawn("omp", ["--model", MODEL, ...extra], {
    cwd: process.cwd(),
    stdio: "inherit",
    env: process.env,
  });
  const forward = (signal) => {
    try {
      child.kill(signal);
    } catch {
      /* already gone */
    }
  };
  process.on("SIGTERM", () => forward("SIGTERM"));
  process.on("SIGINT", () => forward("SIGINT"));
  child.on("exit", (code, signal) => {
    if (signal) process.kill(process.pid, signal);
    else process.exit(code ?? 1);
  });
}

/** Read all of stdin. Claude prints its prompt here. */
export function stdin() {
  return new Promise((resolve, reject) => {
    let text = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => {
      text += chunk;
    });
    process.stdin.on("end", () => resolve(text));
    process.stdin.on("error", reject);
  });
}
