import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { writeJsonAtomic } from "../fs/atomic";
import { Value } from "@sinclair/typebox/value";
import { Type, type Static } from "@sinclair/typebox";
import { compilePackage } from "@shared/workflow/compiler";
import { serializeWorkflowLock, WORKFLOW_LOCKFILE, type WorkflowLockT } from "@shared/workflow/lockfile";
import type { WorkflowManifestT } from "@shared/contracts/workflow";
import { WorkflowVersion, WorkflowId } from "@shared/contracts/workflow";
import { WorkflowRunEvent, WorkflowRunManifest } from "@shared/contracts/workflow-run";
import {
  WorkflowCatalogEntry,
  WorkflowRunSummary,
  type WorkflowCatalogEntryT,
  type WorkflowLibraryItemT,
  type WorkflowRunSummaryT,
  type WorkflowRunViewT,
  type WorkflowArtifactContentT,
} from "@shared/contracts/workflow-ipc";
import { loadPublicKeyRing, verifyRelease } from "@shared/workflow/signing";
import { unpackPackage } from "@shared/workflow/archive";
import { collectArchiveFiles, extractArchiveToDirectory, packArchive } from "../features/archive";

const MAX_PACKAGE_FILES = 500;
const MAX_PACKAGE_BYTES = 25 * 1024 * 1024;
export const LIBRARY_FILE = "library.json";
const RUN_META = "run-meta.json";
const RUN_MANIFEST = "run.json";
const RUN_STATE = "state.json";
const RUN_EVENTS = "events.jsonl";

const SafeName = Type.String({
  minLength: 1,
  maxLength: 80,
  pattern: "^[A-Za-z0-9][A-Za-z0-9._:-]*$",
});
const FileHash = Type.String({ pattern: "^sha256:[a-f0-9]{64}$" });

export const LibraryRecord = Type.Object(
  {
    id: WorkflowId,
    version: WorkflowVersion,
    name: Type.String({ minLength: 1, maxLength: 120 }),
    description: Type.String({ maxLength: 4_000 }),
    domain: Type.Union([
      Type.Literal("code"),
      Type.Literal("web"),
      Type.Literal("media"),
      Type.Literal("motion"),
      Type.Literal("writing"),
      Type.Literal("custom"),
    ]),
    publisher: Type.String({ minLength: 1, maxLength: 80 }),
    irHash: Type.String({ pattern: "^sha256:[a-f0-9]{64}$" }),
    installedAt: Type.Integer({ minimum: 0 }),
    source: Type.Union([Type.Literal("catalog"), Type.Literal("local"), Type.Literal("archive")]),
    verified: Type.Boolean(),
    files: Type.Record(Type.String({ maxLength: 260 }), FileHash),
    packageDir: Type.String({ minLength: 1, maxLength: 4096 }),
  },
  { additionalProperties: false },
);
export type LibraryRecordT = Static<typeof LibraryRecord>;

const LibraryFile = Type.Object(
  {
    version: Type.Literal(1),
    items: Type.Array(LibraryRecord, { maxItems: 500 }),
  },
  { additionalProperties: false },
);

const RunMeta = Type.Object(
  {
    version: Type.Literal(1),
    runId: Type.String({ minLength: 1, maxLength: 80 }),
    workflowId: WorkflowId,
    workflowVersion: WorkflowVersion,
    packageDir: Type.String({ minLength: 1, maxLength: 4096 }),
    transport: Type.Union([Type.Literal("live"), Type.Literal("fake")]),
    sandbox: Type.Union([Type.Literal("host"), Type.Literal("vm")]),
    createdAt: Type.Integer({ minimum: 0 }),
  },
  { additionalProperties: false },
);
export type RunMetaT = Static<typeof RunMeta>;

export type InstallResult = { ok: true; item: WorkflowLibraryItemT } | { ok: false; reason: string };

export type LibraryPaths = {
  userDataDir: string;
  bundledRoot: string;
};

function isInside(root: string, full: string): boolean {
  const base = path.resolve(root);
  return full === base || full.startsWith(`${base}${path.sep}`);
}

function readFileNoSymlink(file: string): Buffer | null {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    return fs.readFileSync(file);
  } catch {
    return null;
  }
}

function readTextNoSymlink(file: string): string | null {
  const bytes = readFileNoSymlink(file);
  return bytes === null ? null : bytes.toString("utf8");
}

function realDir(dir: string): string | null {
  try {
    const real = fs.realpathSync(dir);
    return fs.statSync(real).isDirectory() ? real : null;
  } catch {
    // Bun's embedded /$bunfs assets are virtual directories that cannot be realpath'd.
    try {
      const resolved = path.resolve(dir);
      if (!resolved.startsWith("/$bunfs/")) return null;
      return fs.statSync(resolved).isDirectory() ? resolved : null;
    } catch {
      return null;
    }
  }
}

/**
 * Compile a package directory through an in-memory file map so embedded
 * `/$bunfs` bundled packages work as well as disk directories.
 */
function compileDir(dir: string): ReturnType<typeof compilePackage> {
  const collected = collectArchiveFiles(dir, {
    maxFiles: MAX_PACKAGE_FILES,
    maxBytes: MAX_PACKAGE_BYTES,
    skipRootFiles: [WORKFLOW_LOCKFILE],
  });
  if (!collected.ok) {
    return {
      ok: false,
      issues: [{ file: "(package)", field: "(root)", message: collected.reason }],
    };
  }
  const files: Record<string, Uint8Array> = {};
  for (const [rel, file] of Object.entries(collected.result.files)) files[rel] = file.data;
  return compilePackage(files);
}

function safeIdParts(id: string, version: string): { slug: string; dir: string } | null {
  if (!Value.Check(WorkflowId, id) || !Value.Check(WorkflowVersion, version)) return null;
  const [publisher, slug] = id.split("/");
  if (publisher === undefined || slug === undefined) return null;
  return { slug, dir: `${publisher}/${slug}/${version}` };
}

/** Copy a compiled package without symlinks into a fresh directory using Bun.Archive. */
async function copyPackage(sourceDir: string, destDir: string, lock: WorkflowLockT): Promise<string | null> {
  const source = realDir(sourceDir);
  if (source === null) return null;
  const collected = collectArchiveFiles(source, {
    maxFiles: MAX_PACKAGE_FILES,
    maxBytes: MAX_PACKAGE_BYTES,
    skipRootFiles: [WORKFLOW_LOCKFILE],
  });
  if (!collected.ok) return null;
  const entries: Record<string, { data: string | Uint8Array; mode: number }> = {
    ...collected.result.files,
    [WORKFLOW_LOCKFILE]: { data: serializeWorkflowLock(lock), mode: 0o644 },
  };
  const destParent = path.dirname(destDir);
  const temp = `${destDir}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const old = `${destDir}.old-${process.pid}-${Date.now()}`;
  let movedOld = false;
  try {
    fs.mkdirSync(destParent, { recursive: true });
    const bytes = await packArchive(entries, {
      format: "tar",
      compress: "gzip",
      maxEntries: MAX_PACKAGE_FILES,
      maxUncompressedBytes: MAX_PACKAGE_BYTES,
    });
    await extractArchiveToDirectory(bytes, temp, {
      maxEntries: MAX_PACKAGE_FILES,
      maxUncompressedBytes: MAX_PACKAGE_BYTES,
    });
    const existed = fs.existsSync(destDir);
    if (existed) {
      fs.renameSync(destDir, old);
      movedOld = true;
    }
    fs.renameSync(temp, destDir);
    if (movedOld) {
      try {
        fs.rmSync(old, { recursive: true, force: true });
      } catch {
        /* old backup cleanup is best effort once the new copy is in place */
      }
    }
    return destDir;
  } catch {
    fs.rmSync(temp, { recursive: true, force: true });
    if (movedOld && !fs.existsSync(destDir)) {
      try {
        fs.renameSync(old, destDir);
      } catch {
        /* leave the backup rather than deleting it */
      }
    }
    return null;
  }
}

function readManifest(dir: string): { manifest: WorkflowManifestT; lock: WorkflowLockT } | null {
  const compiled = compileDir(dir);
  if (!compiled.ok) return null;
  const text = readTextNoSymlink(path.join(dir, "workflow.json"));
  if (text === null) return null;
  try {
    const manifest = JSON.parse(text) as WorkflowManifestT;
    return { manifest, lock: compiled.lock };
  } catch {
    return null;
  }
}

function catalogEntry(
  manifest: WorkflowManifestT,
  _lock: WorkflowLockT,
  opts: { verified: boolean; bundled: boolean; installed: boolean },
): WorkflowCatalogEntryT | null {
  const harnesses = new Set<string>(manifest.requires?.harnesses ?? []);
  for (const step of manifest.steps) {
    if (step.type === "agent" && step.agent.harness !== undefined) harnesses.add(step.agent.harness);
  }
  const value = {
    id: manifest.id,
    version: manifest.version,
    name: manifest.name,
    description: manifest.description,
    domain: manifest.domain,
    publisher: manifest.id.split("/")[0],
    license: manifest.license,
    verified: opts.verified,
    bundled: opts.bundled,
    installed: opts.installed,
    inputs: manifest.inputs,
    outputs: manifest.outputs,
    steps: manifest.steps.map((step) => ({
      id: step.id,
      type: step.type,
      title: step.title,
      ...(step.type === "agent" && step.agent.harness !== undefined ? { harness: step.agent.harness } : {}),
    })),
    capabilities: manifest.capabilities,
    requiresTools: (manifest.requires?.tools ?? []).map((tool) => tool.name),
    setup: (manifest.setup?.steps ?? []).map((step) => ({
      id: step.id,
      title: step.title,
      run: step.run,
      args: step.args ?? [],
      optional: step.optional === true,
      ...(step.check === undefined ? {} : { check: step.check }),
    })),
    packageTools: (manifest.tools ?? []).map((tool) => tool.id),
    ...(manifest.platforms === undefined ? {} : { platforms: manifest.platforms }),
    requiresHarnesses: [...harnesses] as WorkflowCatalogEntryT["requiresHarnesses"],
  };
  return Value.Check(WorkflowCatalogEntry, value) ? value : null;
}

function publicLibraryItem(record: LibraryRecordT): WorkflowLibraryItemT {
  const { packageDir: _packageDir, files: _files, ...rest } = record;
  return rest;
}

function sameFileHashes(left: Readonly<Record<string, string>>, right: Readonly<Record<string, string>>): boolean {
  const leftKeys = Object.keys(left).sort();
  const rightKeys = Object.keys(right).sort();
  if (leftKeys.length !== rightKeys.length) return false;
  for (let i = 0; i < leftKeys.length; i += 1) {
    const key = leftKeys[i] as string;
    if (key !== rightKeys[i] || left[key] !== right[key]) return false;
  }
  return true;
}

export class WorkflowLibrary {
  private readonly paths: LibraryPaths;
  private readonly bundled = new Map<string, { dir: string; manifest: WorkflowManifestT; lock: WorkflowLockT }>();

  constructor(paths: LibraryPaths) {
    this.paths = paths;
    this.refreshBundled();
  }

  private get root(): string {
    return path.join(this.paths.userDataDir, "workflows");
  }

  private get packagesRoot(): string {
    return path.join(this.root, "packages");
  }

  private get libraryPath(): string {
    return path.join(this.root, LIBRARY_FILE);
  }

  private get runsRoot(): string {
    return path.join(this.paths.userDataDir, "workflow-runs");
  }

  runDir(runId: string): string | null {
    if (!Value.Check(SafeName, runId)) return null;
    const root = this.runsRoot;
    const dir = path.join(root, runId);
    if (!isInside(root, dir)) return null;
    try {
      const rootStat = fs.lstatSync(root);
      if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) return null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return null;
    }
    try {
      const stat = fs.lstatSync(dir);
      if (stat.isSymbolicLink() || !stat.isDirectory()) return null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return null;
    }
    return dir;
  }

  runsRootDir(): string {
    fs.mkdirSync(this.runsRoot, { recursive: true });
    return this.runsRoot;
  }

  private refreshBundled(): void {
    this.bundled.clear();
    const root = realDir(this.paths.bundledRoot);
    if (root === null) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(root, entry.name);
      const read = readManifest(dir);
      if (!read) continue;
      this.bundled.set(`${read.manifest.id}@${read.manifest.version}`, {
        dir,
        manifest: read.manifest,
        lock: read.lock,
      });
    }
  }

  private load(): LibraryRecordT[] {
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(this.libraryPath, "utf8"));
    } catch {
      return [];
    }
    if (!Value.Check(LibraryFile, parsed)) return [];
    return parsed.items.filter((item) => this.recordIsIntact(item));
  }

  /** An installed record is usable only while its manifest, id/version/IR, and
   *  every installed file hash still match the stored record. */
  private recordIsIntact(record: LibraryRecordT): boolean {
    const dir = realDir(record.packageDir);
    const root = realDir(this.packagesRoot);
    if (dir === null || root === null || !isInside(root, dir)) return false;
    const read = readManifest(dir);
    if (read === null) return false;
    return (
      read.manifest.id === record.id &&
      read.manifest.version === record.version &&
      read.lock.irHash === record.irHash &&
      sameFileHashes(read.lock.files, record.files)
    );
  }

  private save(items: LibraryRecordT[]): void {
    writeJsonAtomic(this.libraryPath, { version: 1, items } satisfies {
      version: 1;
      items: LibraryRecordT[];
    });
  }

  private findInstalled(id: string, version: string): LibraryRecordT | null {
    return this.load().find((item) => item.id === id && item.version === version) ?? null;
  }

  private async installCompiled(
    sourceDir: string,
    opts: { source: "catalog" | "local" | "archive"; verified: boolean },
    manifestOverride?: { manifest: WorkflowManifestT; lock: WorkflowLockT },
  ): Promise<InstallResult> {
    const read = manifestOverride ?? readManifest(sourceDir);
    if (!read) return { ok: false, reason: "package did not compile" };
    const { manifest, lock } = read;
    if (this.findInstalled(manifest.id, manifest.version) !== null) {
      return {
        ok: false,
        reason: `${manifest.id}@${manifest.version} is already installed`,
      };
    }
    const parts = safeIdParts(manifest.id, manifest.version);
    if (parts === null) return { ok: false, reason: "package identity is invalid" };
    const dest = path.join(this.packagesRoot, parts.dir);
    const copied = await copyPackage(sourceDir, dest, lock);
    if (copied === null)
      return {
        ok: false,
        reason: "package could not be copied into the library",
      };
    const record: LibraryRecordT = {
      id: manifest.id,
      version: manifest.version,
      name: manifest.name,
      description: manifest.description,
      domain: manifest.domain,
      publisher: manifest.id.split("/")[0] as string,
      irHash: lock.irHash,
      installedAt: Date.now(),
      source: opts.source,
      verified: opts.verified,
      files: lock.files,
      packageDir: copied,
    };
    const items = this.load();
    items.push(record);
    this.save(items);
    return { ok: true, item: publicLibraryItem(record) };
  }

  async installBundled(id: string, version: string): Promise<InstallResult> {
    const entry = this.bundled.get(`${id}@${version}`);
    if (entry === undefined) return { ok: false, reason: "workflow is not in the catalog" };
    return await this.installCompiled(
      entry.dir,
      { source: "catalog", verified: true },
      {
        manifest: entry.manifest,
        lock: entry.lock,
      },
    );
  }

  async installLocalDirectory(sourceDir: string): Promise<InstallResult> {
    const compiled = compileDir(sourceDir);
    if (!compiled.ok) {
      return {
        ok: false,
        reason: compiled.issues
          .slice(0, 3)
          .map((issue) => `${issue.file}: ${issue.message}`)
          .join("; "),
      };
    }
    return await this.installCompiled(sourceDir, {
      source: "local",
      verified: false,
    });
  }

  private publisherVerification(
    keyId: string,
    publicKeyPem: string,
  ): { ok: true; verified: boolean } | { ok: false; reason: string } {
    const ringPath = path.join(this.root, "trusted-publishers.json");
    if (!fs.existsSync(ringPath)) return { ok: true, verified: false };
    try {
      const ring = loadPublicKeyRing(fs.readFileSync(ringPath, "utf8"));
      if (ring.revoked?.includes(keyId)) {
        return {
          ok: false,
          reason: "the publisher key for this release has been revoked",
        };
      }
      return { ok: true, verified: ring.keys[keyId] === publicKeyPem };
    } catch {
      // A malformed trust store must never silently promote a publisher.
      return { ok: true, verified: false };
    }
  }

  async installSignedArchive(bytes: Uint8Array): Promise<InstallResult> {
    const verified = verifyRelease(bytes);
    if (!verified.ok) return { ok: false, reason: `release refused: ${verified.reason}` };
    const publisher = this.publisherVerification(verified.keyId, verified.publicKeyPem);
    if (!publisher.ok) return publisher;
    fs.mkdirSync(this.root, { recursive: true });
    const temp = fs.mkdtempSync(path.join(this.root, "incoming-"));
    try {
      const unpacked = unpackPackage(verified.archive, path.join(temp, "pkg"));
      if (!unpacked.ok) return { ok: false, reason: `archive refused: ${unpacked.reason}` };
      const dir = path.join(temp, "pkg");
      const compiled = compileDir(dir);
      if (!compiled.ok) return { ok: false, reason: "archived package did not compile" };
      if (compiled.lock.irHash !== unpacked.lock.irHash) {
        return {
          ok: false,
          reason: "archive lockfile does not match its contents",
        };
      }
      if (
        verified.meta.id !== compiled.lock.workflow.id ||
        verified.meta.version !== compiled.lock.workflow.version ||
        verified.meta.irHash !== compiled.lock.irHash
      ) {
        return {
          ok: false,
          reason: "signed metadata does not match the packaged workflow",
        };
      }
      return await this.installCompiled(
        dir,
        { source: "archive", verified: publisher.verified },
        {
          manifest: JSON.parse(fs.readFileSync(path.join(dir, "workflow.json"), "utf8")) as WorkflowManifestT,
          lock: compiled.lock,
        },
      );
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  }

  uninstall(id: string, version: string): { ok: true } | { ok: false; reason: string } {
    const items = this.load();
    const index = items.findIndex((item) => item.id === id && item.version === version);
    if (index === -1) return { ok: false, reason: "workflow is not installed" };
    const record = items[index] as LibraryRecordT;
    items.splice(index, 1);
    this.save(items);
    const parts = safeIdParts(id, version);
    if (parts !== null) {
      const expected = path.join(this.packagesRoot, parts.dir);
      if (
        isInside(this.packagesRoot, path.resolve(record.packageDir)) &&
        path.resolve(record.packageDir) === path.resolve(expected)
      ) {
        fs.rmSync(record.packageDir, { recursive: true, force: true });
      }
    }
    return { ok: true };
  }

  /** Installed package lookup. Returns a copy without exposing the path to callers. */
  resolveInstalled(id: string, version: string): { record: LibraryRecordT; packageDir: string } | null {
    const record = this.findInstalled(id, version);
    if (record === null || !this.recordIsIntact(record)) return null;
    const dir = realDir(record.packageDir);
    if (dir === null) return null;
    return { record, packageDir: dir };
  }

  listItems(): WorkflowLibraryItemT[] {
    return this.load().map(publicLibraryItem);
  }

  listCatalog(): WorkflowCatalogEntryT[] {
    const installed = new Set(this.load().map((item) => `${item.id}@${item.version}`));
    const entries: WorkflowCatalogEntryT[] = [];
    const seen = new Set<string>();
    for (const [key, item] of this.bundled) {
      const entry = catalogEntry(item.manifest, item.lock, {
        verified: true,
        bundled: true,
        installed: installed.has(key),
      });
      if (entry !== null) {
        entries.push(entry);
        seen.add(key);
      }
    }
    for (const record of this.load()) {
      const key = `${record.id}@${record.version}`;
      if (seen.has(key)) continue;
      const read = readManifest(record.packageDir);
      if (!read) continue;
      const entry = catalogEntry(read.manifest, read.lock, {
        verified: record.verified,
        bundled: false,
        installed: true,
      });
      if (entry !== null) entries.push(entry);
    }
    entries.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    return entries;
  }

  /** Mark one live checkpoint interrupted after its host process exits. */
  markRunInterrupted(runId: string): WorkflowRunViewT["manifest"] | null {
    const dir = this.runDir(runId);
    if (dir === null) return null;
    const manifest = this.readManifestFile(dir);
    if (manifest === null) return null;
    if (manifest.status !== "running" && manifest.status !== "queued") return manifest;
    const interrupted = {
      ...manifest,
      status: "interrupted" as const,
      finishedAt: Date.now(),
    };
    try {
      writeJsonAtomic(path.join(dir, RUN_MANIFEST), interrupted);
      const statePath = path.join(dir, RUN_STATE);
      const stateText = readTextNoSymlink(statePath);
      if (stateText === null) throw new Error("missing state");
      const parsed: unknown = JSON.parse(stateText);
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        const state = parsed as Record<string, unknown>;
        if (state.status === "running" || state.status === "queued") {
          state.status = "interrupted";
          state.finishedAt = Date.now();
          if (state.steps !== null && typeof state.steps === "object") {
            for (const step of Object.values(state.steps as Record<string, unknown>)) {
              if (step !== null && typeof step === "object") {
                const record = step as Record<string, unknown>;
                if (record.status === "running" || record.status === "checking") record.status = "ready";
              }
            }
          }
          writeJsonAtomic(statePath, state);
        }
      }
    } catch {
      /* leave the old manifest if the disk write fails */
      return manifest;
    }
    return Value.Check(WorkflowRunManifest, interrupted) ? interrupted : null;
  }

  /** On app start, a checkpoint still marked running/queued cannot be alive:
   *  the run-host process that owned it is gone. Mark it interrupted so the
   *  operator can see what happened instead of a permanently spinning run. */
  reconcileStaleRuns(): void {
    const root = this.runsRootDir();
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || !Value.Check(SafeName, entry.name)) continue;
      const dir = path.join(root, entry.name);
      const manifest = this.readManifestFile(dir);
      if (manifest === null) continue;
      const stale = manifest.status === "running" || manifest.status === "queued";
      const interrupted = stale
        ? {
            ...manifest,
            status: "interrupted" as const,
            finishedAt: Date.now(),
          }
        : manifest;
      if (stale) {
        try {
          writeJsonAtomic(path.join(dir, RUN_MANIFEST), interrupted);
        } catch {
          /* leave old manifest */
        }
      }
      try {
        const statePath = path.join(dir, RUN_STATE);
        const stateText = readTextNoSymlink(statePath);
        if (stateText === null) continue;
        const parsed: unknown = JSON.parse(stateText);
        if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
          const state = parsed as Record<string, unknown>;
          if (state.status === "running" || state.status === "queued") {
            state.status = "interrupted";
            state.finishedAt = Date.now();
            if (state.steps !== null && typeof state.steps === "object") {
              for (const step of Object.values(state.steps as Record<string, unknown>)) {
                if (step !== null && typeof step === "object") {
                  const record = step as Record<string, unknown>;
                  if (record.status === "running" || record.status === "checking") record.status = "ready";
                }
              }
            }
            writeJsonAtomic(statePath, state);
          }
        }
      } catch {
        /* no checkpoint or invalid; manifest is enough */
      }
    }
  }

  listRuns(limit = 100): WorkflowRunSummaryT[] {
    const root = this.runsRootDir();
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      return [];
    }
    const out: WorkflowRunSummaryT[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !Value.Check(SafeName, entry.name)) continue;
      const dir = path.join(root, entry.name);
      const manifest = this.readManifestFile(dir);
      if (manifest === null) continue;
      let updatedAt = manifest.createdAt;
      try {
        updatedAt = Math.floor(fs.statSync(path.join(dir, RUN_STATE)).mtimeMs);
      } catch {
        /* keep createdAt */
      }
      const summary: WorkflowRunSummaryT = {
        runId: manifest.runId,
        workflow: manifest.workflow,
        status: manifest.status,
        createdAt: manifest.createdAt,
        updatedAt,
        ...(manifest.finishedAt === undefined ? {} : { finishedAt: manifest.finishedAt }),
        ...(manifest.error === undefined ? {} : { errorCode: manifest.error.code }),
      };
      if (Value.Check(WorkflowRunSummary, summary)) out.push(summary);
    }
    out.sort((a, b) => b.createdAt - a.createdAt);
    return out.slice(0, limit);
  }

  private readManifestFile(dir: string): WorkflowRunViewT["manifest"] | null {
    const text = readTextNoSymlink(path.join(dir, RUN_MANIFEST));
    if (text === null) return null;
    try {
      const parsed: unknown = JSON.parse(text);
      return Value.Check(WorkflowRunManifest, parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  readRunView(runId: string): WorkflowRunViewT | null {
    const dir = this.runDir(runId);
    if (dir === null) return null;
    const manifest = this.readManifestFile(dir);
    if (manifest === null) return null;
    const events: WorkflowRunViewT["events"] = [];
    try {
      const text = readTextNoSymlink(path.join(dir, RUN_EVENTS));
      if (text === null) throw new Error("missing events");
      for (const line of text.split("\n")) {
        if (line.trim() === "") continue;
        try {
          const parsed: unknown = JSON.parse(line);
          if (Value.Check(WorkflowRunEvent, parsed)) events.push(parsed);
        } catch {
          /* ignore torn tail */
        }
        if (events.length >= 10_000) break;
      }
    } catch {
      /* no events yet */
    }
    return { manifest, events };
  }

  writeRunMeta(meta: RunMetaT): void {
    const dir = this.runDir(meta.runId);
    if (dir === null) throw new Error("unsafe run id");
    fs.mkdirSync(dir, { recursive: true });
    const stat = fs.lstatSync(dir);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("unsafe run directory");
    writeJsonAtomic(path.join(dir, RUN_META), meta);
  }

  readRunMeta(runId: string): RunMetaT | null {
    const dir = this.runDir(runId);
    if (dir === null) return null;
    const text = readTextNoSymlink(path.join(dir, RUN_META));
    if (text === null) return null;
    try {
      const parsed: unknown = JSON.parse(text);
      return Value.Check(RunMeta, parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  private locateArtifact(
    runId: string,
    name: string,
    maxBytes: number,
  ): {
    artifact: {
      name: string;
      mediaType: string;
      path: string;
      sha256: string;
      bytes: number;
    };
    bytes: Buffer;
  } | null {
    const dir = this.runDir(runId);
    if (dir === null) return null;
    const manifest = this.readManifestFile(dir);
    if (manifest === null) return null;
    const candidates: Array<{
      name: string;
      mediaType: string;
      path: string;
      sha256: string;
      bytes: number;
    }> = [];
    for (const record of Object.values(manifest.inputs)) candidates.push(record);
    for (const step of Object.values(manifest.steps)) for (const record of step.artifacts) candidates.push(record);
    for (const record of manifest.outputs) candidates.push(record);
    const artifact = candidates.find((item) => item.name === name);
    if (artifact === undefined) return null;
    if (!isInside(dir, path.resolve(dir, artifact.path))) return null;
    try {
      const realRoot = fs.realpathSync(dir);
      const full = fs.realpathSync(path.join(dir, artifact.path));
      if (!isInside(realRoot, full)) return null;
      const stat = fs.lstatSync(full);
      if (!stat.isFile() || stat.size > maxBytes) return null;
      const bytes = fs.readFileSync(full);
      const hash = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
      if (hash !== artifact.sha256) return null;
      return { artifact, bytes };
    } catch {
      return null;
    }
  }

  /** Raw artifact bytes for user-initiated export. Same confinement as readArtifact. */
  readArtifactBytes(runId: string, name: string): { bytes: Buffer; mediaType: string } | null {
    const located = this.locateArtifact(runId, name, 64 * 1024 * 1024);
    if (located === null) return null;
    return { bytes: located.bytes, mediaType: located.artifact.mediaType };
  }

  /** Read one artifact from a run manifest by artifact name. */
  readArtifact(runId: string, name: string): WorkflowArtifactContentT | null {
    const located = this.locateArtifact(runId, name, 8 * 1024 * 1024);
    if (located === null) return null;
    const { artifact, bytes } = located;
    const isText =
      artifact.mediaType.startsWith("text/") ||
      artifact.mediaType === "application/json" ||
      artifact.mediaType === "image/svg+xml";
    if (isText && bytes.byteLength <= 2_000_000) {
      return {
        name: artifact.name,
        mediaType: artifact.mediaType,
        sha256: artifact.sha256,
        bytes: artifact.bytes,
        text: bytes.toString("utf8"),
      };
    }
    if (bytes.byteLength <= 3_000_000) {
      return {
        name: artifact.name,
        mediaType: artifact.mediaType,
        sha256: artifact.sha256,
        bytes: artifact.bytes,
        base64: bytes.toString("base64"),
      };
    }
    return {
      name: artifact.name,
      mediaType: artifact.mediaType,
      sha256: artifact.sha256,
      bytes: artifact.bytes,
    };
  }
}
