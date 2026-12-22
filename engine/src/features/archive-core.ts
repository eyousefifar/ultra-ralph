/** Shared archive types, caps and path validation. */

export const ARCHIVE_DEFAULT_MAX_ENTRIES = 500;
export const ARCHIVE_DEFAULT_MAX_UNCOMPRESSED_BYTES = 25 * 1024 * 1024;
export const ARCHIVE_DEFAULT_MAX_ARCHIVE_BYTES = 32 * 1024 * 1024;

const MAX_PATH_LENGTH = 260;
export const TAR_BLOCK = 512;
export const ZIP_LOCAL_SIGNATURE = 0x04034b50;
export const ZIP_CENTRAL_SIGNATURE = 0x02014b50;
export const ZIP_EOCD_SIGNATURE = 0x06054b50;
export const ZIP_EOCD_MIN_SIZE = 22;
export const ZIP_MAX_COMMENT = 0xffff;

export type ArchiveFormat = "zip" | "tar";

export type ArchiveErrorCode =
  | "invalid_input"
  | "invalid_options"
  | "invalid_archive"
  | "pack_failed"
  | "too_large"
  | "too_many_entries"
  | "unsafe_path"
  | "symlink_not_allowed";

export class ArchiveError extends Error {
  readonly code: ArchiveErrorCode;

  constructor(code: ArchiveErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "ArchiveError";
    this.code = code;
  }
}

export interface ArchiveLimits {
  /** Maximum number of entries (files + directories). Default 500. */
  maxEntries?: number;
  /** Maximum total uncompressed file bytes. Default 25 MiB. */
  maxUncompressedBytes?: number;
  /** Maximum input archive size in bytes. Default 32 MiB. */
  maxArchiveBytes?: number;
}

export interface PackArchiveOptions extends ArchiveLimits {
  /** Output format. Default `"zip"`. */
  format?: ArchiveFormat;
  /**
   * Zip: `true`/`"deflate"` (default) or `false`/`"store"`.
   * Tar: `true`/`"gzip"` or `false` (default, uncompressed).
   */
  compress?: boolean | "gzip" | "deflate" | "store";
  /** Compression level; tar gzip and zip deflate accept 1-12. */
  level?: number;
}

export interface ExtractArchiveOptions extends ArchiveLimits {
  /** Optional `Bun.Glob` pattern(s) selecting which files to return. */
  glob?: string | readonly string[];
}

export interface ArchiveEntry {
  path: string;
  size: number;
}

export type ArchiveEntryInput = string | Uint8Array | { data: string | Uint8Array; mode?: number };

export interface CollectedArchiveFile {
  data: Uint8Array;
  mode: number;
}

export interface CollectedArchiveFiles {
  files: Record<string, CollectedArchiveFile>;
  count: number;
  bytes: number;
}

export interface CollectArchiveOptions {
  maxFiles?: number;
  maxBytes?: number;
  /** Top-level file names to skip (e.g. workflow.lock.json). */
  skipRootFiles?: readonly string[];
  /** Directory names skipped at any depth. */
  skipDirs?: readonly string[];
}

export const DEFAULT_SKIP_DIRS = [".git", "node_modules", ".ultra"] as const;

export interface ScanEntry extends ArchiveEntry {
  kind: "file" | "directory";
}

export interface ScanResult {
  format: ArchiveFormat | "tar.gz";
  entries: ScanEntry[];
}

export interface ResolvedLimits {
  maxEntries: number;
  maxUncompressedBytes: number;
  maxArchiveBytes: number;
}

export function positiveInt(value: number | undefined, fallback: number, name: string): number {
  const resolved = value ?? fallback;
  if (!Number.isSafeInteger(resolved) || resolved < 1) {
    throw new ArchiveError("invalid_options", `${name} must be a positive safe integer`);
  }
  return resolved;
}

export function resolveLimits(limits: ArchiveLimits = {}): ResolvedLimits {
  return {
    maxEntries: positiveInt(limits.maxEntries, ARCHIVE_DEFAULT_MAX_ENTRIES, "maxEntries"),
    maxUncompressedBytes: positiveInt(
      limits.maxUncompressedBytes,
      ARCHIVE_DEFAULT_MAX_UNCOMPRESSED_BYTES,
      "maxUncompressedBytes",
    ),
    maxArchiveBytes: positiveInt(limits.maxArchiveBytes, ARCHIVE_DEFAULT_MAX_ARCHIVE_BYTES, "maxArchiveBytes"),
  };
}

/**
 * Validate a relative archive path. Rejects absolute paths, drive letters,
 * backslashes, NULs, `.`/`..`, empty segments and `__proto__`.
 */
export function isSafeArchivePath(value: string, allowDirectory = false): boolean {
  if (typeof value !== "string") return false;
  let rel = value;
  if (allowDirectory && rel.endsWith("/")) rel = rel.slice(0, -1);
  if (rel.length === 0 || rel.length > MAX_PATH_LENGTH) return false;
  if (rel.startsWith("/") || rel.includes("\\") || rel.includes("\0")) return false;
  if (/^[A-Za-z]:/.test(rel)) return false;
  return rel.split("/").every((part) => part.length > 0 && part !== "." && part !== ".." && part !== "__proto__");
}

export function validateInputBytes(bytes: unknown, limits: ResolvedLimits): Uint8Array {
  if (!(bytes instanceof Uint8Array)) {
    throw new ArchiveError("invalid_input", "archive data must be a Uint8Array");
  }
  if (bytes.byteLength === 0) {
    throw new ArchiveError("invalid_archive", "archive is empty");
  }
  if (bytes.byteLength > limits.maxArchiveBytes) {
    throw new ArchiveError(
      "too_large",
      `archive is ${bytes.byteLength} bytes, above the ${limits.maxArchiveBytes} byte cap`,
    );
  }
  return bytes;
}

export function isZipMagic(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) return false;
  return (
    (bytes[2] === 0x03 && bytes[3] === 0x04) ||
    (bytes[2] === 0x05 && bytes[3] === 0x06) ||
    (bytes[2] === 0x07 && bytes[3] === 0x08)
  );
}

export function isGzipMagic(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
