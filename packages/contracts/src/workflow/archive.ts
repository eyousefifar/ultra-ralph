import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { isSafeRelativePath } from "../contracts/workflow";
import {
  MAX_PACKAGE_BYTES,
  compilePackage,
  type CompileIssue,
  type CompileOptions,
  type CompileSource,
  type InMemoryPackage,
} from "./compiler";
import { stableJson } from "./hash";
import { WORKFLOW_LOCKFILE, parseWorkflowLock, serializeWorkflowLock, type WorkflowLockT } from "./lockfile";

const BLOCK = 512;
const MAX_ENTRIES = 4096;
const MAX_TAR_BYTES = 64 * 1024 * 1024;
const EXCLUDED_DIRS = new Set([".git", "node_modules", ".ultra"]);
const UTF8 = new TextDecoder("utf-8", { fatal: true });

export type PackageMeta = {
  id: string;
  version: string;
  irHash: string;
  name: string;
  description: string;
};

export type PackOptions = CompileOptions;

export type PackResult =
  { ok: true; archive: Uint8Array; lock: WorkflowLockT; meta: PackageMeta } | { ok: false; issues: CompileIssue[] };

export type UnpackResult = { ok: true; files: string[]; lock: WorkflowLockT } | { ok: false; reason: string };

type Collected = { ok: true; files: Map<string, Uint8Array> } | { ok: false; issues: CompileIssue[] };

type TarEntry = { path: string; data: Uint8Array };

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isUint8Array(value: unknown): value is Uint8Array {
  if (value instanceof Uint8Array) return true;
  return ArrayBuffer.isView(value) && Object.prototype.toString.call(value) === "[object Uint8Array]";
}

function isExcludedRelPath(rel: string): boolean {
  return rel.split("/").some((part) => EXCLUDED_DIRS.has(part));
}

/** Collect package files exactly as the compiler will see them. */
function collectSource(source: CompileSource): Collected {
  if (typeof source === "string") {
    let root: string;
    try {
      const stat = fs.lstatSync(source);
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        return {
          ok: false,
          issues: [
            {
              file: "(package)",
              field: "(root)",
              message: "package path is not a directory",
            },
          ],
        };
      }
      root = fs.realpathSync(source);
    } catch {
      return {
        ok: false,
        issues: [
          {
            file: "(package)",
            field: "(root)",
            message: "package directory cannot be read",
          },
        ],
      };
    }
    const files = new Map<string, Uint8Array>();
    const walk = (abs: string, rel: string): void => {
      const entries = fs.readdirSync(abs, { withFileTypes: true });
      entries.sort((left, right) => compare(left.name, right.name));
      for (const entry of entries) {
        if (EXCLUDED_DIRS.has(entry.name)) continue;
        const childAbs = path.join(abs, entry.name);
        const childRel = rel === "" ? entry.name : `${rel}/${entry.name}`;
        const stat = fs.lstatSync(childAbs);
        if (stat.isSymbolicLink()) continue;
        if (stat.isDirectory()) {
          walk(childAbs, childRel);
          continue;
        }
        if (!stat.isFile() || childRel === WORKFLOW_LOCKFILE) continue;
        files.set(childRel, fs.readFileSync(childAbs));
      }
    };
    try {
      walk(root, "");
    } catch (error) {
      const detail = error instanceof Error ? error.message : "read failed";
      return {
        ok: false,
        issues: [
          {
            file: "(package)",
            field: "(root)",
            message: `package cannot be read: ${detail}`,
          },
        ],
      };
    }
    return { ok: true, files };
  }
  return collectMemory(source);
}

function collectMemory(input: InMemoryPackage): Collected {
  const files = new Map<string, Uint8Array>();
  const issues: CompileIssue[] = [];
  for (const [raw, value] of Object.entries(input)) {
    const rel = raw.startsWith("./") ? raw.slice(2) : raw;
    if (rel === WORKFLOW_LOCKFILE) continue;
    if (!isSafeRelativePath(rel)) {
      issues.push({
        file: raw,
        field: "(path)",
        message: `package path ${raw} is not safe`,
      });
      continue;
    }
    if (isExcludedRelPath(rel)) continue;
    if (files.has(rel)) {
      issues.push({
        file: rel,
        field: "(path)",
        message: `duplicate package path ${rel}`,
      });
      continue;
    }
    files.set(rel, typeof value === "string" ? Buffer.from(value, "utf8") : value);
  }
  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, files };
}

function toMemoryPackage(files: ReadonlyMap<string, Uint8Array>): InMemoryPackage {
  const record = Object.create(null) as Record<string, Uint8Array>;
  for (const [rel, bytes] of files) record[rel] = bytes;
  return record;
}

function writeOctalField(header: Uint8Array, offset: number, width: number, value: number): void {
  const digits = width - 1;
  if (!Number.isSafeInteger(value) || value < 0 || value > 8 ** digits - 1) {
    throw new Error(`tar numeric field overflow: ${value}`);
  }
  const text = `${value.toString(8).padStart(digits, "0")}\0`;
  header.set(Buffer.from(text, "ascii"), offset);
}

function ustarPath(rel: string): { name: string; prefix: string } | null {
  const bytes = Buffer.from(rel, "utf8");
  if (bytes.byteLength <= 100) return { name: rel, prefix: "" };
  const slashes: number[] = [];
  for (let index = 0; index < bytes.byteLength; index += 1) {
    if (bytes[index] === 0x2f) slashes.push(index);
  }
  for (let i = slashes.length - 1; i >= 0; i -= 1) {
    const slash = slashes[i] as number;
    const prefixBytes = bytes.subarray(0, slash);
    const nameBytes = bytes.subarray(slash + 1);
    if (
      prefixBytes.byteLength > 0 &&
      nameBytes.byteLength > 0 &&
      prefixBytes.byteLength <= 100 &&
      nameBytes.byteLength <= 100
    ) {
      return {
        prefix: UTF8.decode(prefixBytes),
        name: UTF8.decode(nameBytes),
      };
    }
  }
  return null;
}

function tarHeader(rel: string, size: number): Uint8Array {
  const split = ustarPath(rel);
  if (split === null) throw new Error(`path ${rel} cannot be represented in a ustar header`);
  const header = new Uint8Array(BLOCK);
  header.set(Buffer.from(split.name, "utf8"), 0);
  header.set(Buffer.from(split.prefix, "utf8"), 345);
  writeOctalField(header, 100, 8, 0o644);
  writeOctalField(header, 108, 8, 0);
  writeOctalField(header, 116, 8, 0);
  writeOctalField(header, 124, 12, size);
  writeOctalField(header, 136, 12, 0);
  header.fill(0x20, 148, 156);
  header[156] = 0x30; // '0' regular file
  header.set(Buffer.from("ustar\0", "ascii"), 257);
  header.set(Buffer.from("00", "ascii"), 263);
  writeOctalField(header, 329, 8, 0);
  writeOctalField(header, 337, 8, 0);
  let sum = 0;
  for (const byte of header) sum += byte;
  header.set(Buffer.from(`${sum.toString(8).padStart(6, "0")}\0 `, "ascii"), 148);
  return header;
}

function buildTar(entries: ReadonlyArray<TarEntry>): Uint8Array {
  let total = 1024;
  for (const entry of entries) {
    total += BLOCK + Math.ceil(entry.data.byteLength / BLOCK) * BLOCK;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const entry of entries) {
    out.set(tarHeader(entry.path, entry.data.byteLength), offset);
    offset += BLOCK;
    out.set(entry.data, offset);
    offset += Math.ceil(entry.data.byteLength / BLOCK) * BLOCK;
  }
  // Two zero blocks terminate the archive (out is already zeroed).
  return out;
}

/**
 * Deterministic `.ultra` package archive: sorted ustar entries with fixed
 * metadata (mtime 0, uid/gid 0, mode 0644), gzip level 9 with normalized
 * mtime/OS header bytes. Includes the compiled `workflow.lock.json`.
 */
export function packPackage(source: CompileSource, options: PackOptions = {}): PackResult {
  const collected = collectSource(source);
  if (!collected.ok) return collected;
  const maxBytes = options.maxPackageBytes ?? MAX_PACKAGE_BYTES;
  if (collected.files.size + 1 > MAX_ENTRIES) {
    return {
      ok: false,
      issues: [
        {
          file: "(package)",
          field: "files",
          message: `package has more than ${MAX_ENTRIES} files`,
        },
      ],
    };
  }
  const compiled = compilePackage(toMemoryPackage(collected.files), options);
  if (!compiled.ok) return compiled;
  const lock = compiled.lock;

  const manifestBytes = collected.files.get("workflow.json");
  if (manifestBytes === undefined) {
    return {
      ok: false,
      issues: [
        {
          file: "workflow.json",
          field: "(root)",
          message: "workflow.json is missing",
        },
      ],
    };
  }
  let manifest: { name?: unknown; description?: unknown };
  try {
    manifest = JSON.parse(Buffer.from(manifestBytes).toString("utf8")) as {
      name?: unknown;
      description?: unknown;
    };
  } catch {
    return {
      ok: false,
      issues: [
        {
          file: "workflow.json",
          field: "(root)",
          message: "workflow.json is not valid JSON",
        },
      ],
    };
  }

  const entries: TarEntry[] = [];
  for (const [rel, data] of collected.files) entries.push({ path: rel, data });
  entries.push({
    path: WORKFLOW_LOCKFILE,
    data: Buffer.from(serializeWorkflowLock(lock), "utf8"),
  });
  entries.sort((left, right) => compare(left.path, right.path));

  for (const entry of entries) {
    if (ustarPath(entry.path) === null) {
      return {
        ok: false,
        issues: [
          {
            file: entry.path,
            field: "(path)",
            message: `package path ${entry.path} cannot be stored in a ustar archive`,
          },
        ],
      };
    }
  }

  let tar: Uint8Array;
  try {
    tar = buildTar(entries);
  } catch (error) {
    const detail = error instanceof Error ? error.message : "tar build failed";
    return {
      ok: false,
      issues: [{ file: "(package)", field: "(archive)", message: detail }],
    };
  }
  const gzip = zlib.gzipSync(tar, { level: 9 });
  // Normalize gzip header fields that can vary by host/platform: MTIME and OS.
  if (gzip.byteLength >= 10 && gzip[0] === 0x1f && gzip[1] === 0x8b) {
    gzip.fill(0, 4, 8);
    gzip[9] = 0xff;
  }
  if (gzip.byteLength > maxBytes) {
    return {
      ok: false,
      issues: [
        {
          file: "(package)",
          field: "size",
          message: `archive is ${gzip.byteLength} bytes, above the ${maxBytes} byte cap`,
        },
      ],
    };
  }
  return {
    ok: true,
    archive: gzip,
    lock,
    meta: {
      id: lock.workflow.id,
      version: lock.workflow.version,
      irHash: lock.irHash,
      name: typeof manifest.name === "string" ? manifest.name : "",
      description: typeof manifest.description === "string" ? manifest.description : "",
    },
  };
}

function isZeroBlock(bytes: Uint8Array, offset: number): boolean {
  for (let index = 0; index < BLOCK; index += 1) {
    if (bytes[offset + index] !== 0) return false;
  }
  return true;
}

function allZero(bytes: Uint8Array, from: number): boolean {
  for (let index = from; index < bytes.byteLength; index += 1) {
    if (bytes[index] !== 0) return false;
  }
  return true;
}

function readCString(bytes: Uint8Array, offset: number, length: number): string | null {
  let end = offset;
  const limit = offset + length;
  while (end < limit && bytes[end] !== 0) end += 1;
  try {
    return UTF8.decode(bytes.subarray(offset, end));
  } catch {
    return null;
  }
}

function readOctal(bytes: Uint8Array, offset: number, length: number): number | null {
  if (bytes[offset] !== undefined && (bytes[offset] as number) & 0x80) return null;
  let text = "";
  for (let index = offset; index < offset + length; index += 1) {
    text += String.fromCharCode(bytes[index] as number);
  }
  text = text.replace(/\0/g, " ").trim();
  if (text === "") return 0;
  if (!/^[0-7]+$/.test(text)) return null;
  const value = Number.parseInt(text, 8);
  return Number.isSafeInteger(value) ? value : null;
}

function readTar(tar: Uint8Array): { ok: true; entries: TarEntry[] } | { ok: false; reason: string } {
  const entries: TarEntry[] = [];
  const seen = new Set<string>();
  let totalBytes = 0;
  let offset = 0;
  let terminated = false;
  while (offset < tar.byteLength) {
    if (offset + BLOCK > tar.byteLength) return { ok: false, reason: "tar archive is truncated" };
    if (isZeroBlock(tar, offset)) {
      if ((tar.byteLength - offset) % BLOCK !== 0)
        return {
          ok: false,
          reason: "tar archive has a partial trailing block",
        };
      if (!allZero(tar, offset))
        return {
          ok: false,
          reason: "tar archive has data after its terminator",
        };
      terminated = true;
      break;
    }
    if (entries.length >= MAX_ENTRIES)
      return {
        ok: false,
        reason: `tar archive contains more than ${MAX_ENTRIES} files`,
      };

    const header = tar.subarray(offset, offset + BLOCK);
    const storedChecksum = readOctal(header, 148, 8);
    if (storedChecksum === null) return { ok: false, reason: "tar header checksum is invalid" };
    let computedChecksum = 0;
    for (let index = 0; index < BLOCK; index += 1) {
      computedChecksum += index >= 148 && index < 156 ? 0x20 : (header[index] as number);
    }
    if (storedChecksum !== computedChecksum) return { ok: false, reason: "tar header checksum mismatch" };

    if (readCString(header, 257, 6) !== "ustar")
      return { ok: false, reason: "unsupported tar format (expected ustar)" };
    if (readCString(header, 263, 2) !== "00") return { ok: false, reason: "unsupported tar version" };

    const type = header[156] as number;
    if (type !== 0x30 && type !== 0x00) {
      const label = type === 0x32 ? "symlink" : type === 0x31 ? "hardlink" : "non-regular";
      return { ok: false, reason: `tar ${label} entries are not allowed` };
    }
    for (let index = 157; index < 257; index += 1) {
      if (header[index] !== 0) return { ok: false, reason: "tar link entries are not allowed" };
    }

    const name = readCString(header, 0, 100);
    const prefix = readCString(header, 345, 100);
    if (name === null || prefix === null) return { ok: false, reason: "tar path is not valid UTF-8" };
    const rel = prefix === "" ? name : `${prefix}/${name}`;
    if (!isSafeRelativePath(rel))
      return {
        ok: false,
        reason: `tar path ${JSON.stringify(rel)} is not a safe relative path`,
      };
    if (seen.has(rel))
      return {
        ok: false,
        reason: `tar archive contains duplicate path ${rel}`,
      };
    if (rel.includes("\0"))
      return {
        ok: false,
        reason: `tar path ${JSON.stringify(rel)} contains NUL`,
      };

    const size = readOctal(header, 124, 12);
    if (size === null) return { ok: false, reason: "tar entry size is invalid" };
    if (size > MAX_PACKAGE_BYTES)
      return {
        ok: false,
        reason: `tar entry ${rel} is larger than the package cap`,
      };
    totalBytes += size;
    if (totalBytes > MAX_PACKAGE_BYTES)
      return {
        ok: false,
        reason: "tar archive contents exceed the package size cap",
      };
    const padded = Math.ceil(size / BLOCK) * BLOCK;
    if (offset + BLOCK + padded > tar.byteLength) return { ok: false, reason: "tar archive is truncated" };
    const dataStart = offset + BLOCK;
    // Data is followed by padding up to the next block; hidden bytes are malformed.
    for (let index = dataStart + size; index < dataStart + padded; index += 1) {
      if (tar[index] !== 0) return { ok: false, reason: "tar entry padding is not zero" };
    }
    const data = tar.subarray(dataStart, dataStart + size);
    entries.push({ path: rel, data });
    seen.add(rel);
    offset = dataStart + padded;
  }
  if (!terminated) return { ok: false, reason: "tar archive is missing its terminator" };
  return { ok: true, entries };
}

function lockFilesEqual(left: Record<string, string>, right: Record<string, string>): boolean {
  return stableJson(left) === stableJson(right);
}

/**
 * Safely extract an `.ultra` archive. All tar metadata and package contents
 * are validated in memory before anything is written; extraction happens in a
 * sibling staging directory and is renamed into place only after validation.
 */
export function unpackPackage(archive: Uint8Array, destDir: string): UnpackResult {
  if (!isUint8Array(archive)) return { ok: false, reason: "archive must be a Uint8Array" };
  if (archive.byteLength === 0) return { ok: false, reason: "archive is empty" };
  if (archive.byteLength > MAX_PACKAGE_BYTES) {
    return {
      ok: false,
      reason: `archive is larger than the ${MAX_PACKAGE_BYTES} byte cap`,
    };
  }

  let tar: Buffer;
  try {
    tar = zlib.gunzipSync(Buffer.from(archive.buffer, archive.byteOffset, archive.byteLength), {
      maxOutputLength: MAX_TAR_BYTES,
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : "decompression failed";
    return { ok: false, reason: `archive is not valid gzip: ${detail}` };
  }
  if (tar.byteLength > MAX_TAR_BYTES) return { ok: false, reason: "archive expands beyond the tar size cap" };

  const parsed = readTar(tar);
  if (!parsed.ok) return parsed;
  const entries = parsed.entries;
  if (entries.length === 0) return { ok: false, reason: "archive contains no files" };

  const fileMap = new Map<string, Uint8Array>();
  for (const entry of entries) fileMap.set(entry.path, entry.data);

  let archiveLock: WorkflowLockT | null = null;
  const lockBytes = fileMap.get(WORKFLOW_LOCKFILE);
  if (lockBytes !== undefined) {
    let lockText: string;
    try {
      lockText = UTF8.decode(lockBytes);
    } catch {
      return { ok: false, reason: `${WORKFLOW_LOCKFILE} is not valid UTF-8` };
    }
    const parsedLock = parseWorkflowLock(lockText);
    if (!parsedLock.ok) {
      const detail = parsedLock.issues.map((issue) => `${issue.field}: ${issue.message}`).join("; ");
      return {
        ok: false,
        reason: `${WORKFLOW_LOCKFILE} is invalid: ${detail}`,
      };
    }
    archiveLock = parsedLock.lock;
  }

  const packageFiles = new Map<string, Uint8Array>();
  for (const [rel, bytes] of fileMap) {
    if (rel === WORKFLOW_LOCKFILE) continue;
    packageFiles.set(rel, bytes);
  }
  const compiled = compilePackage(toMemoryPackage(packageFiles));
  if (!compiled.ok) {
    const detail = compiled.issues.map((issue) => `${issue.file} ${issue.field}: ${issue.message}`).join("; ");
    return { ok: false, reason: `package failed to compile: ${detail}` };
  }
  const compiledLock = compiled.lock;
  if (archiveLock !== null) {
    if (compiledLock.workflow.id !== archiveLock.workflow.id) {
      return {
        ok: false,
        reason: `lock workflow id ${archiveLock.workflow.id} does not match compiled id ${compiledLock.workflow.id}`,
      };
    }
    if (compiledLock.workflow.version !== archiveLock.workflow.version) {
      return {
        ok: false,
        reason: `lock workflow version ${archiveLock.workflow.version} does not match compiled version ${compiledLock.workflow.version}`,
      };
    }
    if (compiledLock.irHash !== archiveLock.irHash) {
      return {
        ok: false,
        reason: `lock irHash ${archiveLock.irHash} does not match compiled irHash ${compiledLock.irHash}`,
      };
    }
    if (!lockFilesEqual(compiledLock.files, archiveLock.files)) {
      return {
        ok: false,
        reason: "lock file hashes do not match the extracted package files",
      };
    }
  }
  const lock = archiveLock ?? compiledLock;

  const dest = path.resolve(destDir);
  let destEmptyExisting = false;
  try {
    const stat = fs.lstatSync(dest);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      return { ok: false, reason: "destination exists and is not a directory" };
    }
    if (fs.readdirSync(dest).length > 0) {
      return { ok: false, reason: "destination directory is not empty" };
    }
    destEmptyExisting = true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") {
      const detail = error instanceof Error ? error.message : "stat failed";
      return { ok: false, reason: `destination cannot be checked: ${detail}` };
    }
  }

  const parent = path.dirname(dest);
  let stage: string | null = null;
  try {
    fs.mkdirSync(parent, { recursive: true });
    stage = fs.mkdtempSync(path.join(parent, ".ultra-unpack-"));
    const stageReal = fs.realpathSync(stage);
    const prefix = stageReal.endsWith(path.sep) ? stageReal : `${stageReal}${path.sep}`;
    const sortedEntries = [...entries].sort((left, right) => compare(left.path, right.path));
    for (const entry of sortedEntries) {
      const target = path.resolve(stageReal, entry.path);
      if (!target.startsWith(prefix)) throw new Error(`path ${entry.path} escapes the destination directory`);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const fd = fs.openSync(target, "wx", 0o644);
      try {
        fs.writeFileSync(fd, entry.data);
      } finally {
        fs.closeSync(fd);
      }
      const targetReal = fs.realpathSync(target);
      if (!targetReal.startsWith(prefix)) throw new Error(`path ${entry.path} escapes the destination directory`);
    }
    if (destEmptyExisting) {
      const stat = fs.lstatSync(dest);
      if (stat.isSymbolicLink() || !stat.isDirectory() || fs.readdirSync(dest).length > 0) {
        throw new Error("destination changed during extraction");
      }
      fs.rmdirSync(dest);
    }
    fs.renameSync(stage, dest);
    stage = null;
    return {
      ok: true,
      files: sortedEntries.map((entry) => entry.path),
      lock,
    };
  } catch (error) {
    if (stage !== null) {
      try {
        fs.rmSync(stage, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup of the staging directory.
      }
    }
    const detail = error instanceof Error ? error.message : "extraction failed";
    return { ok: false, reason: `extraction failed: ${detail}` };
  }
}
