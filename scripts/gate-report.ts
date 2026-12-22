// Source / provider / release honesty gates for the Tauri rewrite. Missing
// prereqs print INCOMPLETE and exit non-zero instead of skip-as-green. Prereq
// booleans are injectable so unit tests never touch the machine.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

export interface GatePrereqs {
  packagedExists: boolean;
  signed: boolean;
  liveCliConfigured: boolean;
}

export type GateName = "source" | "providers" | "release";

export interface GateReport {
  exitCode: number;
  stdout: string;
}

const INCOMPLETE_EXIT = 2;

const PACKAGED_APP = path.resolve(
  process.env.ULTRA_PACKAGED_APP ?? "src-tauri/target/release/bundle/macos/Ultra Ralph.app",
);
const PACKAGED_BIN = path.join(PACKAGED_APP, "Contents/MacOS/ultra-shell");

function providerLine(prereqs: GatePrereqs): string {
  return prereqs.liveCliConfigured ? "ready" : "INCOMPLETE: no live CLI installed or configured";
}

function releaseLine(prereqs: GatePrereqs): string {
  if (!prereqs.packagedExists) return "INCOMPLETE: packaged app is missing";
  if (!prereqs.signed) return "INCOMPLETE: packaged app is unsigned";
  return "ready";
}

export function reportGate(gate: GateName, prereqs: GatePrereqs): GateReport {
  const lines = [`SOURCE: ready`, `PROVIDER: ${providerLine(prereqs)}`, `RELEASE: ${releaseLine(prereqs)}`];

  if (gate === "source") {
    return { exitCode: 0, stdout: lines.join("\n") };
  }

  if (gate === "providers") {
    if (!prereqs.liveCliConfigured) {
      lines.push("INCOMPLETE: no live CLI installed or configured");
      return { exitCode: INCOMPLETE_EXIT, stdout: lines.join("\n") };
    }
    return { exitCode: 0, stdout: lines.join("\n") };
  }

  if (!prereqs.packagedExists) {
    lines.push("INCOMPLETE: packaged app is missing");
    return { exitCode: INCOMPLETE_EXIT, stdout: lines.join("\n") };
  }
  if (!prereqs.signed) {
    lines.push("INCOMPLETE: packaged app is unsigned");
    return { exitCode: INCOMPLETE_EXIT, stdout: lines.join("\n") };
  }
  return { exitCode: 0, stdout: lines.join("\n") };
}

/** The binaries the app can actually launch (mirrors HARNESS_BIN plus zcode). */
const HARNESS_BINARIES = ["droid", "zcode", "grok", "codex", "claude", "gemini"] as const;

/** Common install roots a GUI app broadens onto PATH at startup. */
const COMMON_BIN_DIRS = [
  "/opt/homebrew/bin",
  "/usr/local/bin",
  path.join(process.env.HOME ?? "", ".local", "bin"),
  path.join(process.env.HOME ?? "", ".cargo", "bin"),
  path.join(process.env.HOME ?? "", ".bun", "bin"),
].filter((dir) => dir !== "");

function executable(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function installedHarness(env: NodeJS.ProcessEnv): string | null {
  const dirs = [...(env.PATH ?? "").split(":"), ...COMMON_BIN_DIRS];
  for (const binary of HARNESS_BINARIES) {
    for (const dir of dirs) {
      if (dir !== "" && executable(path.join(dir, binary))) return binary;
    }
  }
  return null;
}

function probeLiveCli(env: NodeJS.ProcessEnv): boolean {
  if (env.ULTRA_LIVE_CLI) return true;
  if (Object.keys(env).some((key) => key.startsWith("ULTRA_LIVE_CLI_") && Boolean(env[key]))) return true;
  // An installed harness is a real provider route; the app discovers the same
  // binaries in main. Reporting INCOMPLETE here hid droid/grok/codex on this host.
  return installedHarness(env) !== null;
}

function probeSigned(appBundle: string): boolean {
  const result = spawnSync("codesign", ["--verify", "--deep", "--strict", appBundle], { encoding: "utf8" });
  return result.status === 0;
}

function probePrereqs(gate: GateName): GatePrereqs {
  const packagedExists = fs.existsSync(PACKAGED_BIN);
  const liveCliConfigured = probeLiveCli(process.env);
  // codesign only when the release gate needs a signature answer
  const signed = gate === "release" && packagedExists ? probeSigned(PACKAGED_APP) : false;
  return { packagedExists, signed, liveCliConfigured };
}

function runReleaseTests(): number {
  const result = spawnSync("bun", ["x", "playwright", "test", "--project=browser"], { stdio: "inherit" });
  return result.status ?? 1;
}

function parseGate(arg: string | undefined): GateName {
  if (arg === "providers" || arg === "release" || arg === "source") return arg;
  return "source";
}

function invokedAsCli(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  const base = path.basename(entry);
  return base === "gate-report.ts" || base === "gate-report";
}

if (invokedAsCli()) {
  const gate = parseGate(process.argv[2]);
  const report = reportGate(gate, probePrereqs(gate));
  process.stdout.write(`${report.stdout}\n`);
  if (report.exitCode !== 0) process.exit(report.exitCode);
  if (gate === "release") process.exit(runReleaseTests());
  process.exit(0);
}
