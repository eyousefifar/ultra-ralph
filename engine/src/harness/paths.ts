import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { HARNESS_BIN, type HarnessAgent } from "./resolve";
import { which } from "./which";

/**
 * macOS GUI apps inherit launchd's minimal PATH, not the user's login-shell
 * PATH. A packaged app therefore cannot find Homebrew/npm/user-installed
 * harness CLIs unless we broaden PATH explicitly. This runs once before the
 * window and the run-host fork, so every resolver sees the same environment.
 */

const COMMON_DIRS = [
  "/opt/homebrew/bin",
  "/opt/homebrew/sbin",
  "/usr/local/bin",
  "/usr/local/sbin",
  "/usr/bin",
  "/bin",
  path.join(os.homedir(), ".local", "bin"),
  path.join(os.homedir(), ".cargo", "bin"),
  path.join(os.homedir(), ".bun", "bin"),
];

/** The login shell's PATH, or '' when the shell is unavailable/slow. */
export function loginShellPath(env: NodeJS.ProcessEnv = process.env): string {
  // Tests must stay fast and hermetic; the fake routes are env overrides.
  if (env.ULTRA_TEST === "1") return "";
  const shell = env.SHELL || (process.platform === "darwin" ? "/bin/zsh" : "/bin/sh");
  try {
    const output = execFileSync(shell, ["-ilc", 'printf %s "$PATH"'], {
      encoding: "utf8",
      timeout: 1_500,
      stdio: ["ignore", "pipe", "ignore"],
      env,
    }).trim();
    // Login scripts occasionally print banners. Keep the last PATH-shaped line.
    const lines = output
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.includes(":"));
    return lines.at(-1) ?? "";
  } catch {
    return "";
  }
}

/** Deduplicated PATH with the login shell first, then the process PATH, then common bins. */
export function broadenPath(env: NodeJS.ProcessEnv = process.env): string {
  const parts = [...loginShellPath(env).split(":"), ...(env.PATH ?? "").split(":"), ...COMMON_DIRS];
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const part of parts) {
    if (part === "" || seen.has(part)) continue;
    seen.add(part);
    kept.push(part);
  }
  return kept.join(":");
}

/** Mutate the process environment once, before any window or utility fork. */
export function installHarnessPath(): void {
  // E2E tests set PATH/ULTRA_LIVE_CLI deliberately; broadening would make a
  // "missing route" test find a real binary on the developer machine.
  if (process.env.ULTRA_TEST === "1") return;
  process.env.PATH = broadenPath(process.env);
}

export interface HarnessStatus {
  agent: HarnessAgent;
  binary: string;
  found: boolean;
  path: string | null;
  source: "env" | "path";
}

export function listHarnesses(env: NodeJS.ProcessEnv = process.env): HarnessStatus[] {
  return (Object.keys(HARNESS_BIN) as HarnessAgent[]).map((agent) => {
    const binary = HARNESS_BIN[agent];
    const override = env[`ULTRA_LIVE_CLI_${agent.toUpperCase()}`];
    if (override) {
      const exists = fs.existsSync(override);
      return {
        agent,
        binary,
        found: exists,
        path: exists ? override : null,
        source: "env",
      };
    }
    const found = which(binary, env);
    return {
      agent,
      binary,
      found: found !== null,
      path: found,
      source: "path",
    };
  });
}
