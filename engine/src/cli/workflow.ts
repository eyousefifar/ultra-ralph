import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { WorkflowManifestT } from "@shared/contracts/workflow";
import { compilePackage } from "@shared/workflow/compiler";
import { serializeWorkflowLock, WORKFLOW_LOCKFILE, type WorkflowLockT } from "@shared/workflow/lockfile";
import { packPackage } from "@shared/workflow/archive";
import { generatePublisherKeyPair, signRelease, verifyRelease } from "@shared/workflow/signing";
import {
  mergeRelease,
  parseRegistryIndex,
  serializeRegistryIndex,
  yankRelease,
  type RegistryIndex,
  type RegistryReleaseInput,
} from "@shared/workflow/registry";
import { createCheckRunner } from "../workflow/checks";
import { hostChildEnv } from "../workflow/child-env";
import { FakeStepExecutor, type StepExecutor } from "../workflow/executor";
import { PackageStepExecutor } from "../workflow/package-executor";
import { WorkflowRuntime } from "../workflow/runtime";

function usage(): never {
  console.error(`usage:
  workflow compile <package-dir> [--write-lock]
  workflow run <package-dir> [--keep]
  workflow test <package-dir>
  workflow keygen <key-dir>
  workflow pack <package-dir> --key <private.pem> --out <release.ultra> [--published-at <ms>]
  workflow verify <release.ultra>
  workflow publish <package-dir> --key <private.pem> --out <dist-dir> [--registry <index.json>] [--published-at <ms>]
  workflow yank <index.json> <id@version> [reason]`);
  process.exit(2);
}

function readPackageFiles(root: string): Record<string, string | Uint8Array> {
  const files: Record<string, string | Uint8Array> = {};
  const walk = (dir: string, prefix: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === ".git" || entry.name === ".ultra") continue;
      if (entry.name === WORKFLOW_LOCKFILE && prefix === "") continue;
      const abs = path.join(dir, entry.name);
      const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        walk(abs, rel);
        continue;
      }
      if (!entry.isFile()) continue;
      const buf = fs.readFileSync(abs);
      files[rel] = buf.includes(0) ? new Uint8Array(buf) : buf.toString("utf8");
    }
  };
  walk(root, "");
  return files;
}

function writeLock(root: string, lock: WorkflowLockT): void {
  const target = path.join(root, WORKFLOW_LOCKFILE);
  const tmp = `${target}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, serializeWorkflowLock(lock), "utf8");
  fs.renameSync(tmp, target);
}

function writeAtomic(file: string, data: string | Uint8Array): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

function flagValue(flags: string[], name: string): string | undefined {
  const index = flags.indexOf(name);
  if (index === -1) return undefined;
  return flags[index + 1];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function manifestOf(root: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(path.join(root, "workflow.json"), "utf8"));
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function sha256Prefixed(bytes: Uint8Array): string {
  return `sha256:${crypto.createHash("sha256").update(bytes).digest("hex")}`;
}

function releaseInput(
  root: string,
  archive: Uint8Array,
  release: Uint8Array,
  releaseUrl: string,
  publishedAt: number,
): { ok: true; input: RegistryReleaseInput; meta: Record<string, unknown> } | { ok: false; reason: string } {
  const compiled = compilePackage(root);
  if (!compiled.ok) {
    return {
      ok: false,
      reason: compiled.issues.map((issue) => `${issue.file}: ${issue.message}`).join("; "),
    };
  }
  const manifest = manifestOf(root);
  const domain = manifest.domain;
  if (
    domain !== "code" &&
    domain !== "web" &&
    domain !== "media" &&
    domain !== "motion" &&
    domain !== "writing" &&
    domain !== "custom"
  ) {
    return { ok: false, reason: "manifest domain is invalid" };
  }
  const id = compiled.lock.workflow.id;
  const meta = {
    id,
    version: compiled.lock.workflow.version,
    name: typeof manifest.name === "string" ? manifest.name : id,
    description: typeof manifest.description === "string" ? manifest.description : "",
    publisher: id.split("/")[0] as string,
    domain,
    license: typeof manifest.license === "string" ? manifest.license : "free",
    irHash: compiled.lock.irHash,
    publishedAt,
    archiveSha256: sha256Prefixed(archive),
    releaseSha256: sha256Prefixed(release),
  };
  const input: RegistryReleaseInput = {
    id,
    version: compiled.lock.workflow.version,
    name: meta.name,
    description: meta.description,
    publisher: meta.publisher,
    domain,
    license: meta.license,
    verified: true,
    irHash: compiled.lock.irHash,
    archiveSha256: meta.archiveSha256,
    releaseUrl,
    publishedAt,
    capabilities: compiled.lock.ir.capabilities as unknown as RegistryReleaseInput["capabilities"],
    permissions: Object.keys(compiled.lock.ir.capabilities),
  };
  return { ok: true, input, meta };
}

function signedRelease(
  root: string,
  keyPath: string,
  publishedAt: number,
):
  | {
      ok: true;
      release: Uint8Array;
      archive: Uint8Array;
      meta: Record<string, unknown>;
    }
  | { ok: false; reason: string } {
  const packed = packPackage(root);
  if (!packed.ok) {
    return {
      ok: false,
      reason: packed.issues.map((issue) => `${issue.file}: ${issue.message}`).join("; "),
    };
  }
  let privateKeyPem: string;
  try {
    privateKeyPem = fs.readFileSync(keyPath, "utf8");
  } catch {
    return { ok: false, reason: `could not read private key at ${keyPath}` };
  }
  const compiled = compilePackage(root);
  if (!compiled.ok) return { ok: false, reason: "package did not compile" };
  const manifest = manifestOf(root);
  const meta = {
    id: compiled.lock.workflow.id,
    version: compiled.lock.workflow.version,
    irHash: compiled.lock.irHash,
    name: typeof manifest.name === "string" ? manifest.name : compiled.lock.workflow.id,
    description: typeof manifest.description === "string" ? manifest.description : "",
    publisher: compiled.lock.workflow.id.split("/")[0] as string,
    domain: typeof manifest.domain === "string" ? manifest.domain : "custom",
    license: typeof manifest.license === "string" ? manifest.license : "free",
    publishedAt,
  };
  try {
    const release = signRelease(packed.archive, privateKeyPem, meta);
    return { ok: true, release, archive: packed.archive, meta };
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : "signing failed",
    };
  }
}

async function main(): Promise<void> {
  const [command, target, ...flags] = process.argv.slice(2);
  if (command === undefined || target === undefined) usage();

  if (command === "keygen") {
    const dir = path.resolve(target);
    const privatePath = path.join(dir, "private.pem");
    const publicPath = path.join(dir, "public.pem");
    if (fs.existsSync(privatePath) || fs.existsSync(publicPath)) {
      console.error("refusing to overwrite an existing publisher key");
      process.exit(1);
    }
    const pair = generatePublisherKeyPair();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(privatePath, pair.privateKeyPem, { mode: 0o600 });
    fs.writeFileSync(publicPath, pair.publicKeyPem, { mode: 0o644 });
    console.log(`keyId ${pair.keyId}`);
    console.log(`private ${privatePath}`);
    console.log(`public ${publicPath}`);
    return;
  }

  if (command === "verify") {
    const bytes = new Uint8Array(fs.readFileSync(path.resolve(target)));
    const verified = verifyRelease(bytes);
    if (!verified.ok) {
      console.error(`refused: ${verified.reason}`);
      process.exit(1);
    }
    console.log(`verified ${String(verified.meta.id)}@${String(verified.meta.version)}`);
    console.log(`keyId ${verified.keyId}`);
    console.log(`irHash ${String(verified.meta.irHash)}`);
    return;
  }

  if (command === "yank") {
    const indexFile = path.resolve(target);
    const spec = flags[0];
    const reason = flags[1];
    const at = spec?.lastIndexOf("@") ?? -1;
    const id = at > 0 ? spec?.slice(0, at) : undefined;
    const version = at > 0 ? spec?.slice(at + 1) : undefined;
    if (id === undefined || version === undefined) usage();
    const parsed = parseRegistryIndex(fs.readFileSync(indexFile, "utf8"));
    if (!parsed.ok) {
      console.error(`index refused: ${parsed.reason}`);
      process.exit(1);
    }
    try {
      const next = yankRelease(parsed.index, id, version, reason);
      writeAtomic(indexFile, serializeRegistryIndex(next));
      console.log(`yanked ${id}@${version}`);
    } catch (error) {
      console.error(error instanceof Error ? error.message : "yank failed");
      process.exit(1);
    }
    return;
  }

  const root = path.resolve(target);

  if (command === "compile") {
    const compiled = compilePackage(root);
    if (!compiled.ok) {
      for (const issue of compiled.issues) console.error(`${issue.file} ${issue.field}: ${issue.message}`);
      process.exit(1);
    }
    if (flags.includes("--write-lock")) writeLock(root, compiled.lock);
    console.log(`${compiled.lock.workflow.id}@${compiled.lock.workflow.version}`);
    console.log(`irHash ${compiled.lock.irHash}`);
    console.log(`files ${Object.keys(compiled.lock.files).length}`);
    return;
  }

  if (command === "pack") {
    const keyPath = flagValue(flags, "--key");
    const outPath = flagValue(flags, "--out");
    if (keyPath === undefined || outPath === undefined) usage();
    const publishedAt = Number(flagValue(flags, "--published-at") ?? Date.now());
    if (!Number.isFinite(publishedAt) || publishedAt < 0) {
      console.error("--published-at must be a non-negative number");
      process.exit(1);
    }
    const signed = signedRelease(root, path.resolve(keyPath), Math.floor(publishedAt));
    if (!signed.ok) {
      console.error(signed.reason);
      process.exit(1);
    }
    const out = path.resolve(outPath);
    writeAtomic(out, signed.release);
    console.log(`packed ${String(signed.meta.id)}@${String(signed.meta.version)}`);
    console.log(`release ${out}`);
    console.log(`sha256 ${sha256Prefixed(signed.release)}`);
    return;
  }

  if (command === "publish") {
    const keyPath = flagValue(flags, "--key");
    const outDir = flagValue(flags, "--out");
    if (keyPath === undefined || outDir === undefined) usage();
    const publishedAt = Number(flagValue(flags, "--published-at") ?? Date.now());
    if (!Number.isFinite(publishedAt) || publishedAt < 0) {
      console.error("--published-at must be a non-negative number");
      process.exit(1);
    }
    const signed = signedRelease(root, path.resolve(keyPath), Math.floor(publishedAt));
    if (!signed.ok) {
      console.error(signed.reason);
      process.exit(1);
    }
    const id = String(signed.meta.id);
    const version = String(signed.meta.version);
    const [publisher, slug] = id.split("/");
    const releaseRel = `releases/${publisher}/${slug}/${version}.ultra`;
    const dist = path.resolve(outDir);
    const registryFile = flagValue(flags, "--registry") ?? path.join(dist, "index.json");
    let index: RegistryIndex | null = null;
    if (fs.existsSync(registryFile)) {
      const parsed = parseRegistryIndex(fs.readFileSync(registryFile, "utf8"));
      if (!parsed.ok) {
        console.error(`registry index refused: ${parsed.reason}`);
        process.exit(1);
      }
      index = parsed.index;
    }
    const entry = releaseInput(root, signed.archive, signed.release, releaseRel, Math.floor(publishedAt));
    if (!entry.ok) {
      console.error(entry.reason);
      process.exit(1);
    }
    let next: RegistryIndex;
    try {
      next = mergeRelease(index, entry.input);
    } catch (error) {
      console.error(error instanceof Error ? error.message : "registry merge failed");
      process.exit(1);
    }
    writeAtomic(path.join(dist, releaseRel), signed.release);
    writeAtomic(registryFile, serializeRegistryIndex(next));
    console.log(`published ${id}@${version}`);
    console.log(`release ${path.join(dist, releaseRel)}`);
    console.log(`index ${registryFile}`);
    return;
  }

  if (command !== "run" && command !== "test") usage();

  const compiled = compilePackage(root);
  if (!compiled.ok) {
    for (const issue of compiled.issues) console.error(`${issue.file} ${issue.field}: ${issue.message}`);
    process.exit(1);
  }
  const runDir = fs.mkdtempSync(path.join(os.tmpdir(), "ultra-workflow-run-"));
  const files = readPackageFiles(root);
  const manifest = manifestOf(root) as unknown as WorkflowManifestT;
  const fake = new FakeStepExecutor();
  const pkg = new PackageStepExecutor({ packageRoot: root, manifest });
  const executor: StepExecutor = {
    execute(request) {
      if (request.step.type === "tool") return pkg.execute(request);
      return fake.execute(request);
    },
  };
  const capabilities = isRecord(manifest.capabilities) ? manifest.capabilities : {};
  const secrets = Array.isArray(capabilities.secrets)
    ? capabilities.secrets.filter((item): item is string => typeof item === "string")
    : [];
  const allowedExec = Array.isArray(capabilities.exec)
    ? capabilities.exec.filter((item): item is string => typeof item === "string")
    : [];
  const runtime = new WorkflowRuntime({
    lock: compiled.lock,
    runDir,
    executor,
    checks: createCheckRunner({
      files,
      env: hostChildEnv(process.env, secrets),
      allowedExec,
    }),
    readFile: (rel) => {
      const value = files[rel];
      return typeof value === "string" ? value : null;
    },
  });
  const result = await runtime.run();
  console.log(`status ${result.status}`);
  console.log(`run ${result.runDir}`);
  if (result.error) console.error(`${result.error.code}: ${result.error.message}`);
  for (const artifact of result.manifest.outputs) {
    console.log(`artifact ${artifact.name} ${artifact.path} ${artifact.sha256.slice(0, 12)}`);
  }
  if (!flags.includes("--keep")) fs.rmSync(runDir, { recursive: true, force: true });
  if (result.status === "waiting") {
    const gate = result.manifest.pendingGate;
    console.log(`waiting at gate ${gate?.stepId ?? "unknown"}`);
  }
  if (result.status !== "done") process.exit(1);
}

void main();
