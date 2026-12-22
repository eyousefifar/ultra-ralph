import fs from "node:fs";
import path from "node:path";
import { type ArtifactDeclT, isSafeRelativePath } from "@shared/contracts/workflow";
import type { ArtifactRecordT } from "@shared/contracts/workflow-run";
import { sha256Bytes } from "@shared/workflow/hash";
import { atomicWriteFile } from "../fs/atomic";

export { atomicWriteFile, writeJsonAtomic } from "../fs/atomic";

export const RUN_MANIFEST = "run.json";
export const RUN_EVENTS = "events.jsonl";
export const RUN_STATE = "state.json";
export const MAX_ARTIFACT_BYTES = 64 * 1024 * 1024;

export type StoredInput = string | Uint8Array;

export type ObservedArtifact = {
  decl: ArtifactDeclT;
  record: ArtifactRecordT;
  bytes: Uint8Array;
  /** Relative to the attempt workspace. */
  source: string;
};

export type ObserveResult =
  | { ok: true; artifacts: ObservedArtifact[] }
  | {
      ok: false;
      code: "invalid_output" | "permission_denied";
      message: string;
      detail?: string;
      artifacts: ObservedArtifact[];
    };

export type StageInputsResult =
  { ok: true; artifacts: ArtifactRecordT[] } | { ok: false; code: "contract_error"; message: string; detail?: string };

export function defaultOutputPath(stepId: string, name: string): string {
  return `.ultra/artifacts/${stepId}/${name}`;
}

/** Resolve a safe relative path under `root`; null means escape or unsafe syntax. */
export function resolveInside(root: string, rel: string): string | null {
  if (!isSafeRelativePath(rel)) return null;
  const base = path.resolve(root);
  const full = path.resolve(base, ...rel.split("/"));
  if (full === base || !full.startsWith(`${base}${path.sep}`)) return null;
  return full;
}

export function hasSymlinkComponent(root: string, rel: string): boolean {
  const parts = rel.split("/");
  let current = path.resolve(root);
  for (const part of parts) {
    current = path.join(current, part);
    try {
      if (fs.lstatSync(current).isSymbolicLink()) return true;
    } catch {
      return false;
    }
  }
  return false;
}

/** Read a bounded regular file without following a symlink at the leaf. */
export function readRegularFileNoSymlink(full: string, maxBytes = MAX_ARTIFACT_BYTES): Buffer | null {
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0);
  let fd: number | null = null;
  try {
    fd = fs.openSync(full, flags);
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > maxBytes) return null;
    return fs.readFileSync(fd);
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        /* already closed */
      }
    }
  }
}

export function readJsonFile<T>(file: string): T | null {
  const bytes = readRegularFileNoSymlink(file, 8 * 1024 * 1024);
  if (bytes === null) return null;
  try {
    return JSON.parse(bytes.toString("utf8")) as T;
  } catch {
    return null;
  }
}

/** The run workspace. All paths are relative to `runDir`; nothing escapes it. */
export class ArtifactStore {
  readonly runDir: string;

  constructor(runDir: string) {
    this.runDir = path.resolve(runDir);
  }

  prepare(): void {
    for (const dir of ["inputs", "work", "artifacts", "logs"]) {
      fs.mkdirSync(path.join(this.runDir, dir), { recursive: true });
    }
  }

  pathFor(rel: string): string | null {
    return resolveInside(this.runDir, rel);
  }

  exists(rel: string): boolean {
    const full = this.pathFor(rel);
    return full !== null && fs.existsSync(full);
  }

  read(rel: string): Buffer | null {
    const full = this.pathFor(rel);
    if (full === null || hasSymlinkComponent(this.runDir, rel)) return null;
    return readRegularFileNoSymlink(full);
  }

  write(rel: string, data: string | Uint8Array): string | null {
    const full = this.pathFor(rel);
    if (full === null || hasSymlinkComponent(this.runDir, path.dirname(rel))) return null;
    atomicWriteFile(full, data);
    return rel;
  }

  workDir(stepId: string, attempt: number): string {
    if (!Number.isInteger(attempt) || attempt < 1 || attempt > 1_000) {
      throw new Error(`invalid attempt ${attempt}`);
    }
    const rel = `work/${stepId}/attempt-${attempt}`;
    const full = this.pathFor(rel);
    if (full === null || hasSymlinkComponent(this.runDir, rel)) throw new Error(`unsafe step work path for ${stepId}`);
    fs.mkdirSync(full, { recursive: true });
    return full;
  }

  writeLog(stepId: string, attempt: number, text: string): string | null {
    const rel = `logs/${stepId}/${attempt}.log`;
    return this.write(rel, text);
  }

  stageInputs(
    declarations: readonly ArtifactDeclT[],
    values: Readonly<Record<string, StoredInput>>,
  ): StageInputsResult {
    const declared = new Set(declarations.map((decl) => decl.name));
    const extra = Object.keys(values).filter((name) => !declared.has(name));
    if (extra.length > 0) {
      return {
        ok: false,
        code: "contract_error",
        message: `run input ${extra[0] as string} is not declared by the workflow`,
      };
    }
    const artifacts: ArtifactRecordT[] = [];
    for (const decl of declarations) {
      const value = values[decl.name];
      if (value === undefined) {
        if (decl.required === false) continue;
        return {
          ok: false,
          code: "contract_error",
          message: `required run input ${decl.name} is missing`,
        };
      }
      if (!isSafeRelativePath(decl.name)) {
        return {
          ok: false,
          code: "contract_error",
          message: `input name ${decl.name} is invalid`,
        };
      }
      const bytes = typeof value === "string" ? Buffer.from(value, "utf8") : value;
      if (bytes.byteLength === 0) {
        return {
          ok: false,
          code: "contract_error",
          message: `run input ${decl.name} is empty`,
        };
      }
      if (bytes.byteLength > MAX_ARTIFACT_BYTES) {
        return {
          ok: false,
          code: "contract_error",
          message: `run input ${decl.name} is too large`,
        };
      }
      const rel = `inputs/${decl.name}`;
      if (this.write(rel, bytes) === null) {
        return {
          ok: false,
          code: "contract_error",
          message: `run input ${decl.name} could not be written`,
        };
      }
      artifacts.push({
        name: decl.name,
        mediaType: decl.mediaType,
        path: rel,
        sha256: sha256Bytes(bytes),
        stepId: "input",
        attempt: 0,
        bytes: bytes.byteLength,
      });
    }
    return { ok: true, artifacts };
  }

  /**
   * Read the declared outputs from an attempt workspace. Nothing is promoted:
   * checks must pass before `accept` writes the accepted artifact set.
   */
  observe(stepId: string, attempt: number, declarations: readonly ArtifactDeclT[]): ObserveResult {
    const workDir = this.workDir(stepId, attempt);
    const artifacts: ObservedArtifact[] = [];
    const seen = new Set<string>();
    for (const decl of declarations) {
      if (seen.has(decl.name)) {
        return {
          ok: false,
          code: "invalid_output",
          message: `duplicate output ${decl.name}`,
          artifacts,
        };
      }
      seen.add(decl.name);
      const source = decl.path ?? defaultOutputPath(stepId, decl.name);
      const full = resolveInside(workDir, source);
      if (full === null || hasSymlinkComponent(workDir, source)) {
        return {
          ok: false,
          code: "permission_denied",
          message: `output ${decl.name} path ${source} leaves the attempt workspace`,
          artifacts,
        };
      }
      let stat: fs.Stats;
      try {
        stat = fs.lstatSync(full);
      } catch {
        if (decl.required === false) continue;
        return {
          ok: false,
          code: "invalid_output",
          message: `declared output ${decl.name} is missing`,
          artifacts,
        };
      }
      if (stat.isSymbolicLink() || !stat.isFile()) {
        return {
          ok: false,
          code: "permission_denied",
          message: `output ${decl.name} is not a regular file`,
          artifacts,
        };
      }
      if (stat.size === 0) {
        return {
          ok: false,
          code: "invalid_output",
          message: `declared output ${decl.name} is empty`,
          artifacts,
        };
      }
      if (stat.size > MAX_ARTIFACT_BYTES) {
        return {
          ok: false,
          code: "invalid_output",
          message: `declared output ${decl.name} is too large`,
          artifacts,
        };
      }
      const bytes = readRegularFileNoSymlink(full);
      if (bytes === null) {
        return {
          ok: false,
          code: "permission_denied",
          message: `output ${decl.name} is not a readable regular file`,
          artifacts,
        };
      }
      if (decl.mediaType === "application/json") {
        try {
          JSON.parse(bytes.toString("utf8"));
        } catch (error) {
          const detail = error instanceof Error ? error.message : "invalid JSON";
          return {
            ok: false,
            code: "invalid_output",
            message: `output ${decl.name} is not valid JSON`,
            detail,
            artifacts,
          };
        }
      }
      const target = `artifacts/${stepId}/${decl.name}`;
      if (resolveInside(this.runDir, target) === null) {
        return {
          ok: false,
          code: "permission_denied",
          message: `artifact target for ${decl.name} is unsafe`,
          artifacts,
        };
      }
      artifacts.push({
        decl,
        bytes,
        source,
        record: {
          name: decl.name,
          mediaType: decl.mediaType,
          path: target,
          sha256: sha256Bytes(bytes),
          stepId,
          attempt,
          bytes: bytes.byteLength,
        },
      });
    }
    return { ok: true, artifacts };
  }

  /** Promote observed outputs to the accepted artifact set, atomically. */
  accept(observed: readonly ObservedArtifact[]): ArtifactRecordT[] {
    const records: ArtifactRecordT[] = [];
    for (const artifact of observed) {
      const full = this.pathFor(artifact.record.path);
      if (full === null || hasSymlinkComponent(this.runDir, artifact.record.path)) {
        throw new Error(`unsafe artifact target ${artifact.record.path}`);
      }
      atomicWriteFile(full, artifact.bytes);
      records.push(artifact.record);
    }
    return records;
  }

  verify(record: ArtifactRecordT): boolean {
    const bytes = this.read(record.path);
    return bytes !== null && sha256Bytes(bytes) === record.sha256;
  }
}
