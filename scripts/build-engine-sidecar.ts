#!/usr/bin/env bun
/**
 * Compile the Bun engine into a standalone sidecar binary for the host target
 * triple and place it where Tauri's `externalBin` expects it:
 *
 *   src-tauri/binaries/ultra-engine-<target-triple>[.exe]
 *
 * Usage (from the repo root):
 *   bun run scripts/build-engine-sidecar.ts
 *   ULTRA_TARGET_TRIPLE=aarch64-apple-darwin bun run scripts/build-engine-sidecar.ts
 *
 * Bun's `--compile` is host-only; CI must run this on each target OS/arch
 * runner before `tauri build` / `tauri dev`.
 */
import { chmodSync, existsSync, mkdirSync, statSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "..");

function usage(): void {
  console.log(`Usage: bun run scripts/build-engine-sidecar.ts [--help]

Compiles engine/src/main.ts with:
  bun build engine/src/main.ts --compile --trim --asset fixtures --asset engine/migrations --outfile <out>

Environment:
  ULTRA_TARGET_TRIPLE  Override the host triple reported by \`rustc -vV\`.

Output:
  src-tauri/binaries/ultra-engine-<triple>[.exe]
`);
}

function hostTriple(): string {
  const override = process.env.ULTRA_TARGET_TRIPLE?.trim();
  if (override) return override;
  const proc = Bun.spawnSync(["rustc", "-vV"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) {
    throw new Error(`rustc -vV failed: ${proc.stderr.toString().trim()}`);
  }
  const hostLine = proc.stdout
    .toString()
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.startsWith("host:"));
  const triple = hostLine?.slice("host:".length).trim();
  if (!triple) throw new Error("could not parse host triple from `rustc -vV`");
  return triple;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    usage();
    return;
  }

  const triple = hostTriple();
  const exe = triple.includes("windows") ? ".exe" : "";
  const entry = path.join(ROOT, "engine", "src", "main.ts");
  if (!existsSync(entry)) {
    throw new Error(`engine entry not found: ${entry}`);
  }

  const outDir = path.join(ROOT, "src-tauri", "binaries");
  mkdirSync(outDir, { recursive: true });
  const outfile = path.join(outDir, `ultra-engine-${triple}${exe}`);

  const buildArgs = ["build", "engine/src/main.ts", "--compile", "--trim"];
  for (const asset of ["fixtures", "engine/migrations"]) {
    if (existsSync(path.join(ROOT, asset))) {
      buildArgs.push("--asset", asset);
    } else {
      console.warn(`[build-engine-sidecar] skipping missing asset path: ${asset}`);
    }
  }
  buildArgs.push("--outfile", outfile);

  console.log(`$ bun ${buildArgs.join(" ")}`);
  const proc = Bun.spawn(["bun", ...buildArgs], {
    cwd: ROOT,
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  });
  const exitCode = await proc.exited;
  if (exitCode !== 0) {
    throw new Error(`bun build failed with exit code ${exitCode}`);
  }
  if (!existsSync(outfile)) {
    throw new Error(`bun build reported success but ${outfile} does not exist`);
  }

  if (!exe) chmodSync(outfile, 0o755);
  const size = statSync(outfile).size;
  const mib = (size / (1024 * 1024)).toFixed(1);
  console.log(`[build-engine-sidecar] triple: ${triple}`);
  console.log(`[build-engine-sidecar] wrote ${outfile} (${size} bytes, ${mib} MiB)`);
}

main().catch((error: unknown) => {
  console.error(`[build-engine-sidecar] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
