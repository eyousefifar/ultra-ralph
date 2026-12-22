import fs from "node:fs";
import path from "node:path";
import {
  ARCHIVE_DEFAULT_MAX_ENTRIES,
  ARCHIVE_DEFAULT_MAX_UNCOMPRESSED_BYTES,
  DEFAULT_SKIP_DIRS,
  ArchiveError,
  errorMessage,
  isSafeArchivePath,
  positiveInt,
  resolveLimits,
  validateInputBytes,
  type ArchiveEntry,
  type ArchiveEntryInput,
  type ArchiveFormat,
  type ArchiveLimits,
  type CollectArchiveOptions,
  type CollectedArchiveFiles,
  type ExtractArchiveOptions,
  type PackArchiveOptions,
} from "./archive-core";
import { scanArchive } from "./archive-scan";

export * from "./archive-core";
export { detectArchiveFormat } from "./archive-scan";

function normalizePackOptions(
  formatOrOptions: ArchiveFormat | PackArchiveOptions | undefined,
): PackArchiveOptions & { format: ArchiveFormat } {
  let options: PackArchiveOptions;
  if (formatOrOptions === undefined) options = {};
  else if (typeof formatOrOptions === "string") options = { format: formatOrOptions };
  else if (typeof formatOrOptions === "object" && formatOrOptions !== null) options = formatOrOptions;
  else throw new ArchiveError("invalid_options", "pack options must be a format string or options object");

  const format = options.format ?? "zip";
  if (format !== "zip" && format !== "tar") {
    throw new ArchiveError("invalid_options", `unsupported archive format ${JSON.stringify(format)}`);
  }
  if (options.compress !== undefined) {
    const allowed =
      format === "zip"
        ? options.compress === true ||
          options.compress === false ||
          options.compress === "deflate" ||
          options.compress === "store"
        : options.compress === true || options.compress === false || options.compress === "gzip";
    if (!allowed) {
      throw new ArchiveError(
        "invalid_options",
        `compression ${JSON.stringify(options.compress)} is not valid for ${format}`,
      );
    }
  }
  if (options.level !== undefined) {
    if (!Number.isSafeInteger(options.level) || options.level < 1 || options.level > 12) {
      throw new ArchiveError("invalid_options", "compression level must be an integer from 1 to 12");
    }
  }
  return { ...options, format };
}

/**
 * Pack a set of regular files into a zip or tar (`tar.gz` when `compress` is
 * `"gzip"`/`true` for tar) entirely in memory. Paths, entry count and total
 * uncompressed size are validated before `Bun.Archive` runs.
 */
export async function packArchive(
  files: Readonly<Record<string, ArchiveEntryInput>>,
  formatOrOptions: ArchiveFormat | PackArchiveOptions = "zip",
): Promise<Uint8Array> {
  if (typeof files !== "object" || files === null || Array.isArray(files)) {
    throw new ArchiveError("invalid_input", "files must be an object mapping paths to contents");
  }
  const options = normalizePackOptions(formatOrOptions);
  const limits = resolveLimits(options);
  const entries = Object.entries(files);
  if (entries.length > limits.maxEntries) {
    throw new ArchiveError("too_many_entries", `cannot pack more than ${limits.maxEntries} entries`);
  }

  const payload: Record<string, string | Uint8Array | Bun.ArchiveEntryInit> = {};
  let totalBytes = 0;
  for (const [path, value] of entries) {
    if (!isSafeArchivePath(path)) {
      throw new ArchiveError("unsafe_path", `archive path ${JSON.stringify(path)} is not a safe relative path`);
    }
    const wrapped = typeof value === "object" && value !== null && !(value instanceof Uint8Array);
    const data = wrapped ? value.data : value;
    if (typeof data !== "string" && !(data instanceof Uint8Array)) {
      throw new ArchiveError("invalid_input", `archive entry ${path} must be a string or Uint8Array`);
    }
    if (
      wrapped &&
      value.mode !== undefined &&
      (!Number.isSafeInteger(value.mode) || value.mode < 0 || value.mode > 0o777)
    ) {
      throw new ArchiveError("invalid_input", `archive entry ${path} has an invalid mode`);
    }
    const size = typeof data === "string" ? Buffer.byteLength(data, "utf8") : data.byteLength;
    totalBytes += size;
    if (totalBytes > limits.maxUncompressedBytes) {
      throw new ArchiveError(
        "too_large",
        `archive contents exceed the ${limits.maxUncompressedBytes} byte uncompressed cap`,
      );
    }
    payload[path] = wrapped ? { data, ...(value.mode !== undefined ? { mode: value.mode } : {}) } : data;
  }

  try {
    let archive: Bun.Archive;
    if (options.format === "zip") {
      const compress = options.compress === false || options.compress === "store" ? "store" : "deflate";
      archive = new Bun.Archive(payload, {
        format: "zip",
        compress,
        ...(options.level !== undefined ? { level: options.level } : {}),
      });
    } else {
      const gzip = options.compress === true || options.compress === "gzip";
      archive = new Bun.Archive(payload, {
        format: "tar",
        ...(gzip ? { compress: "gzip" as const } : {}),
        ...(options.level !== undefined ? { level: options.level } : {}),
      });
    }
    const bytes = await archive.bytes();
    if (bytes.byteLength > limits.maxArchiveBytes) {
      throw new ArchiveError(
        "too_large",
        `packed archive is ${bytes.byteLength} bytes, above the ${limits.maxArchiveBytes} byte cap`,
      );
    }
    return bytes;
  } catch (error) {
    if (error instanceof ArchiveError) throw error;
    throw new ArchiveError("pack_failed", `archive could not be packed: ${errorMessage(error)}`, { cause: error });
  }
}

/**
 * Validate an archive and return metadata for its regular-file entries without
 * extracting contents. Rejects symlinks, unsafe paths and cap violations.
 */
export function archiveEntries(bytes: Uint8Array, limits: ArchiveLimits = {}): ArchiveEntry[] {
  const resolved = resolveLimits(limits);
  const data = validateInputBytes(bytes, resolved);
  const scan = scanArchive(data, resolved);
  return scan.entries.filter((entry) => entry.kind === "file").map((entry) => ({ path: entry.path, size: entry.size }));
}

/**
 * Validate and extract archive contents into memory. Symlinks, hardlinks,
 * unsafe paths, too many entries and decompression bombs are rejected before
 * `Bun.Archive.files()` materializes files.
 */
async function readFileBounded(file: File, remaining: number): Promise<Uint8Array> {
  const reader = file.stream().getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value === undefined) continue;
      total += value.byteLength;
      if (total > remaining) {
        await reader.cancel().catch(() => undefined);
        throw new ArchiveError("too_large", `archive contents exceed the ${remaining} byte remaining uncompressed cap`);
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* already released */
    }
  }
  if (chunks.length === 1) return chunks[0]!;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function extractBounded(
  data: Uint8Array,
  limits: ReturnType<typeof resolveLimits>,
  glob?: string | readonly string[],
): Promise<Map<string, Uint8Array>> {
  const scan = scanArchive(data, limits);
  const scannedFiles = new Map<string, number>();
  for (const entry of scan.entries) {
    if (entry.kind === "file") scannedFiles.set(entry.path, entry.size);
  }

  let files: Map<string, File>;
  try {
    const archive = new Bun.Archive(data);
    files = await archive.files(glob);
  } catch (error) {
    if (error instanceof ArchiveError) throw error;
    throw new ArchiveError("invalid_archive", `archive could not be read: ${errorMessage(error)}`, { cause: error });
  }
  if (files.size > limits.maxEntries) {
    throw new ArchiveError("too_many_entries", `archive has more than ${limits.maxEntries} entries`);
  }

  const result = new Map<string, Uint8Array>();
  let totalBytes = 0;
  for (const [path, file] of files) {
    if (!isSafeArchivePath(path)) {
      throw new ArchiveError("unsafe_path", `archive path ${JSON.stringify(path)} is not a safe relative path`);
    }
    if (!scannedFiles.has(path)) {
      throw new ArchiveError("invalid_archive", `archive returned an unscanned entry ${JSON.stringify(path)}`);
    }
    const remaining = limits.maxUncompressedBytes - totalBytes;
    if (file.size > remaining) {
      throw new ArchiveError(
        "too_large",
        `archive contents exceed the ${limits.maxUncompressedBytes} byte uncompressed cap`,
      );
    }
    let content: Uint8Array;
    try {
      content = await readFileBounded(file, remaining);
    } catch (error) {
      if (error instanceof ArchiveError) throw error;
      throw new ArchiveError("invalid_archive", `archive entry ${path} could not be read`, { cause: error });
    }
    totalBytes += content.byteLength;
    result.set(path, content);
  }
  return result;
}

export async function extractArchive(
  bytes: Uint8Array,
  options: ExtractArchiveOptions = {},
): Promise<Map<string, Uint8Array>> {
  const limits = resolveLimits(options);
  const data = validateInputBytes(bytes, limits);
  return extractBounded(data, limits, options.glob);
}

/** Collect regular files without following symlinks, preserving permission bits. */
export function collectArchiveFiles(
  root: string,
  options: CollectArchiveOptions = {},
): { ok: true; result: CollectedArchiveFiles } | { ok: false; reason: string } {
  const maxFiles = positiveInt(options.maxFiles, ARCHIVE_DEFAULT_MAX_ENTRIES, "maxFiles");
  const maxBytes = positiveInt(options.maxBytes, ARCHIVE_DEFAULT_MAX_UNCOMPRESSED_BYTES, "maxBytes");
  const skipDirs = new Set(options.skipDirs ?? DEFAULT_SKIP_DIRS);
  const skipRoot = new Set(options.skipRootFiles ?? []);
  let realRoot: string;
  try {
    const stat = fs.lstatSync(root);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      return { ok: false, reason: "package path is not a directory" };
    }
    try {
      realRoot = fs.realpathSync(root);
    } catch {
      // Bun's embedded /$bunfs assets are virtual directories that cannot be realpath'd.
      const resolved = path.resolve(root);
      if (!resolved.startsWith("/$bunfs/")) throw new Error("package directory cannot be resolved");
      realRoot = resolved;
    }
  } catch {
    return { ok: false, reason: "package directory cannot be read" };
  }
  const files: CollectedArchiveFiles["files"] = {};
  let count = 0;
  let bytes = 0;
  const walk = (dir: string, prefix: string): boolean => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return false;
    }
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      if (skipDirs.has(entry.name)) continue;
      const abs = path.join(dir, entry.name);
      const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      if (prefix === "" && skipRoot.has(entry.name)) continue;
      let stat: fs.Stats;
      try {
        stat = fs.lstatSync(abs);
      } catch {
        return false;
      }
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) {
        if (!walk(abs, rel)) return false;
        continue;
      }
      if (!stat.isFile()) continue;
      count += 1;
      bytes += stat.size;
      if (count > maxFiles || bytes > maxBytes) return false;
      if (!isSafeArchivePath(rel)) return false;
      try {
        files[rel] = {
          data: new Uint8Array(fs.readFileSync(abs)),
          mode: stat.mode & 0o777,
        };
      } catch {
        return false;
      }
    }
    return true;
  };
  if (!walk(realRoot, "")) {
    return { ok: false, reason: "package copy failed or exceeded limits" };
  }
  return { ok: true, result: { files, count, bytes } };
}

/**
 * Validate and extract archive contents into an existing/empty directory with
 * `Bun.Archive.extract`. Validation happens before any file is written.
 */
export async function extractArchiveToDirectory(
  bytes: Uint8Array,
  destination: string,
  options: ArchiveLimits = {},
): Promise<number> {
  if (typeof destination !== "string" || destination.trim() === "") {
    throw new ArchiveError("invalid_options", "destination must be a non-empty string");
  }
  const limits = resolveLimits(options);
  const data = validateInputBytes(bytes, limits);
  // Validate + read every entry under real byte caps before touching the
  // destination. Bun.Archive.extract() trusts header sizes and can expand a
  // lying archive past the declared cap.
  const files = await extractBounded(data, limits);
  const target = path.resolve(destination);
  const parent = path.dirname(target);
  fs.mkdirSync(parent, { recursive: true });
  const temp = fs.mkdtempSync(path.join(parent, ".ultra-extract-"));
  try {
    for (const [rel, content] of files) {
      const full = path.join(temp, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content, { mode: 0o644 });
    }
    try {
      fs.rmSync(target, { recursive: true, force: true });
    } catch {
      /* destination may not exist */
    }
    fs.renameSync(temp, target);
    return files.size;
  } catch (error) {
    try {
      fs.rmSync(temp, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
    if (error instanceof ArchiveError) throw error;
    throw new ArchiveError("invalid_archive", `archive could not be extracted: ${errorMessage(error)}`, {
      cause: error,
    });
  }
}
