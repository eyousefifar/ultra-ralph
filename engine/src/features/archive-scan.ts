import { gunzipSync } from "node:zlib";
import {
  ArchiveError,
  TAR_BLOCK,
  ZIP_CENTRAL_SIGNATURE,
  ZIP_EOCD_MIN_SIZE,
  ZIP_EOCD_SIGNATURE,
  ZIP_LOCAL_SIGNATURE,
  ZIP_MAX_COMMENT,
  isGzipMagic,
  isSafeArchivePath,
  isZipMagic,
  type ArchiveFormat,
  type ResolvedLimits,
  type ScanEntry,
  type ScanResult,
} from "./archive-core";

const UTF8 = new TextDecoder("utf-8", { fatal: true });

function readCString(bytes: Uint8Array, offset: number, length: number): string | null {
  const limit = Math.min(bytes.byteLength, offset + length);
  let end = offset;
  while (end < limit && bytes[end] !== 0) end += 1;
  try {
    return UTF8.decode(bytes.subarray(offset, end));
  } catch {
    return null;
  }
}

function hasNonZero(bytes: Uint8Array, from: number, to: number): boolean {
  const limit = Math.min(bytes.byteLength, to);
  for (let i = Math.max(0, from); i < limit; i += 1) {
    if (bytes[i] !== 0) return true;
  }
  return false;
}

function isZeroBlock(bytes: Uint8Array, offset: number): boolean {
  for (let i = 0; i < TAR_BLOCK; i += 1) {
    if (bytes[offset + i] !== 0) return false;
  }
  return true;
}

function readTarOctal(bytes: Uint8Array, offset: number, length: number): number | null {
  const first = bytes[offset];
  if (first !== undefined && (first & 0x80) !== 0) return null;
  let text = "";
  for (let i = 0; i < length; i += 1) {
    text += String.fromCharCode(bytes[offset + i] as number);
  }
  text = text.replace(/\0/g, " ").trim();
  if (text === "") return 0;
  if (!/^[0-7]+$/.test(text)) return null;
  const value = Number.parseInt(text, 8);
  return Number.isSafeInteger(value) ? value : null;
}

function scanTar(tar: Uint8Array, limits: ResolvedLimits, format: ScanResult["format"]): ScanResult {
  const entries: ScanEntry[] = [];
  const seen = new Set<string>();
  let totalBytes = 0;
  let offset = 0;
  let terminated = false;

  while (offset < tar.byteLength) {
    if (offset + TAR_BLOCK > tar.byteLength) {
      throw new ArchiveError("invalid_archive", "tar archive is truncated");
    }
    if (isZeroBlock(tar, offset)) {
      if (hasNonZero(tar, offset + TAR_BLOCK, tar.byteLength)) {
        throw new ArchiveError("invalid_archive", "tar archive has data after its terminator");
      }
      terminated = true;
      break;
    }
    if (entries.length >= limits.maxEntries) {
      throw new ArchiveError("too_many_entries", `archive has more than ${limits.maxEntries} entries`);
    }

    const header = tar.subarray(offset, offset + TAR_BLOCK);
    const storedChecksum = readTarOctal(header, 148, 8);
    if (storedChecksum === null) {
      throw new ArchiveError("invalid_archive", "tar header checksum is invalid");
    }
    let computedChecksum = 0;
    for (let i = 0; i < TAR_BLOCK; i += 1) {
      computedChecksum += i >= 148 && i < 156 ? 0x20 : (header[i] as number);
    }
    if (storedChecksum !== computedChecksum) {
      throw new ArchiveError("invalid_archive", "tar header checksum mismatch");
    }

    const type = header[156] as number;
    const isDirectory = type === 0x35; // '5'
    const isRegular = type === 0x30 || type === 0x00; // '0' or NUL
    if (type === 0x31 || type === 0x32) {
      throw new ArchiveError("symlink_not_allowed", "tar symlink and hardlink entries are not allowed");
    }
    if (!isRegular && !isDirectory) {
      throw new ArchiveError("invalid_archive", "tar archive contains a non-regular entry");
    }
    if (hasNonZero(header, 157, 257)) {
      throw new ArchiveError("symlink_not_allowed", "tar link entries are not allowed");
    }

    const name = readCString(header, 0, 100);
    const prefix = readCString(header, 345, 155);
    if (name === null || prefix === null) {
      throw new ArchiveError("invalid_archive", "tar entry path is not valid UTF-8");
    }
    const rawPath = prefix === "" ? name : `${prefix}/${name}`;
    const isDirEntry = isDirectory || (isRegular && rawPath.endsWith("/"));
    if (isDirEntry && !isSafeArchivePath(rawPath, true)) {
      throw new ArchiveError(
        "unsafe_path",
        `tar directory path ${JSON.stringify(rawPath)} is not a safe relative path`,
      );
    }
    if (!isDirEntry && !isSafeArchivePath(rawPath)) {
      throw new ArchiveError("unsafe_path", `tar path ${JSON.stringify(rawPath)} is not a safe relative path`);
    }
    const rel = isDirEntry ? rawPath.replace(/\/$/, "") : rawPath;
    if (seen.has(rel)) {
      throw new ArchiveError("invalid_archive", `tar archive contains duplicate path ${rel}`);
    }
    seen.add(rel);

    const size = readTarOctal(header, 124, 12);
    if (size === null) {
      throw new ArchiveError("invalid_archive", `tar entry ${rel} has an invalid size`);
    }
    if (isDirEntry) {
      if (size !== 0) {
        throw new ArchiveError("invalid_archive", `tar directory ${rel} has a non-zero size`);
      }
      entries.push({ path: rel, size: 0, kind: "directory" });
      offset += TAR_BLOCK;
      continue;
    }

    totalBytes += size;
    if (totalBytes > limits.maxUncompressedBytes) {
      throw new ArchiveError(
        "too_large",
        `archive contents exceed the ${limits.maxUncompressedBytes} byte uncompressed cap`,
      );
    }
    const padded = Math.ceil(size / TAR_BLOCK) * TAR_BLOCK;
    if (offset + TAR_BLOCK + padded > tar.byteLength) {
      throw new ArchiveError("invalid_archive", `tar entry ${rel} is truncated`);
    }
    entries.push({ path: rel, size, kind: "file" });
    offset += TAR_BLOCK + padded;
  }

  if (!terminated) {
    throw new ArchiveError("invalid_archive", "tar archive is missing its terminator");
  }
  return { format, entries };
}

function readU16(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] as number) | ((bytes[offset + 1] as number) << 8);
}

function readU32(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] as number) |
      ((bytes[offset + 1] as number) << 8) |
      ((bytes[offset + 2] as number) << 16) |
      ((bytes[offset + 3] as number) << 24)) >>>
    0
  );
}

function readU64(bytes: Uint8Array, offset: number): number | null {
  const low = readU32(bytes, offset);
  const high = readU32(bytes, offset + 4);
  if (high > 0x1fffff) return null;
  const value = high * 0x1_0000_0000 + low;
  return Number.isSafeInteger(value) ? value : null;
}

interface ZipExtraFields {
  uncompressedSize?: number;
  compressedSize?: number;
  localHeaderOffset?: number;
  diskStart?: number;
  zip64: boolean;
}

function parseZipExtra(bytes: Uint8Array, start: number, length: number, need: ZipExtraFields): ZipExtraFields {
  const result: ZipExtraFields = { ...need };
  let cursor = start;
  const end = start + length;
  while (cursor + 4 <= end) {
    const id = readU16(bytes, cursor);
    const size = readU16(bytes, cursor + 2);
    cursor += 4;
    if (cursor + size > end) {
      throw new ArchiveError("invalid_archive", "zip extra field is truncated");
    }
    if (id === 0x0001) {
      result.zip64 = true;
      let field = cursor;
      const fieldEnd = cursor + size;
      const take64 = (): number => {
        if (field + 8 > fieldEnd) {
          throw new ArchiveError("invalid_archive", "zip64 extra field is truncated");
        }
        const value = readU64(bytes, field);
        field += 8;
        if (value === null) throw new ArchiveError("invalid_archive", "zip64 value is out of range");
        return value;
      };
      if (result.uncompressedSize !== undefined) result.uncompressedSize = take64();
      // Only apply zip64 sizes when the 32-bit field carries the marker.
      if (result.compressedSize !== undefined) result.compressedSize = take64();
      if (result.localHeaderOffset !== undefined) result.localHeaderOffset = take64();
      if (result.diskStart !== undefined) {
        if (field + 4 > fieldEnd) throw new ArchiveError("invalid_archive", "zip64 extra field is truncated");
        result.diskStart = readU32(bytes, field);
      }
    }
    cursor += size;
  }
  return result;
}

function scanZip(zip: Uint8Array, limits: ResolvedLimits): ScanResult {
  let eocd = -1;
  const minPos = Math.max(0, zip.byteLength - ZIP_EOCD_MIN_SIZE - ZIP_MAX_COMMENT);
  for (let i = zip.byteLength - ZIP_EOCD_MIN_SIZE; i >= minPos; i -= 1) {
    if (readU32(zip, i) !== ZIP_EOCD_SIGNATURE) continue;
    const commentLength = readU16(zip, i + 20);
    if (i + ZIP_EOCD_MIN_SIZE + commentLength === zip.byteLength) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ArchiveError("invalid_archive", "zip end-of-central-directory record is missing");

  const diskNumber = readU16(zip, eocd + 4);
  const centralDisk = readU16(zip, eocd + 6);
  const entriesOnDisk = readU16(zip, eocd + 8);
  const totalEntries = readU16(zip, eocd + 10);
  const centralSize = readU32(zip, eocd + 12);
  const centralOffset = readU32(zip, eocd + 16);
  if (diskNumber !== 0 || centralDisk !== 0 || entriesOnDisk !== totalEntries) {
    throw new ArchiveError("invalid_archive", "multi-disk zip archives are not supported");
  }
  if (totalEntries > limits.maxEntries) {
    throw new ArchiveError("too_many_entries", `archive has more than ${limits.maxEntries} entries`);
  }
  if (centralOffset + centralSize > zip.byteLength) {
    throw new ArchiveError("invalid_archive", "zip central directory is out of bounds");
  }

  const entries: ScanEntry[] = [];
  const seen = new Set<string>();
  let totalBytes = 0;
  let cursor = centralOffset;
  const centralEnd = centralOffset + centralSize;

  for (let index = 0; index < totalEntries; index += 1) {
    if (cursor + 46 > centralEnd) {
      throw new ArchiveError("invalid_archive", "zip central directory entry is truncated");
    }
    if (readU32(zip, cursor) !== ZIP_CENTRAL_SIGNATURE) {
      throw new ArchiveError("invalid_archive", "zip central directory entry has an invalid signature");
    }
    const flags = readU16(zip, cursor + 8);
    const uncompressedField = readU32(zip, cursor + 24);
    const compressedField = readU32(zip, cursor + 20);
    const nameLength = readU16(zip, cursor + 28);
    const extraLength = readU16(zip, cursor + 30);
    const commentLength = readU16(zip, cursor + 32);
    const diskStartField = readU16(zip, cursor + 34);
    const externalAttributes = readU32(zip, cursor + 38);
    const localOffsetField = readU32(zip, cursor + 42);
    const entryEnd = cursor + 46 + nameLength + extraLength + commentLength;
    if (entryEnd > centralEnd) {
      throw new ArchiveError("invalid_archive", "zip central directory entry is truncated");
    }

    let nameBytes: Uint8Array;
    try {
      nameBytes = zip.subarray(cursor + 46, cursor + 46 + nameLength);
    } catch {
      throw new ArchiveError("invalid_archive", "zip entry name is out of bounds");
    }
    let name: string;
    try {
      name = UTF8.decode(nameBytes);
    } catch {
      throw new ArchiveError("invalid_archive", "zip entry name is not valid UTF-8");
    }

    const needZip64 =
      uncompressedField === 0xffffffff ||
      compressedField === 0xffffffff ||
      localOffsetField === 0xffffffff ||
      diskStartField === 0xffff;
    let uncompressed = uncompressedField;
    let compressed = compressedField;
    let localOffset = localOffsetField;
    let diskStart = diskStartField;
    if (needZip64) {
      const parsed = parseZipExtra(zip, cursor + 46 + nameLength, extraLength, {
        uncompressedSize: uncompressedField === 0xffffffff ? 0 : undefined,
        compressedSize: compressedField === 0xffffffff ? 0 : undefined,
        localHeaderOffset: localOffsetField === 0xffffffff ? 0 : undefined,
        diskStart: diskStartField === 0xffff ? 0 : undefined,
        zip64: false,
      });
      if (!parsed.zip64) {
        throw new ArchiveError("invalid_archive", "zip64 extra field is missing");
      }
      if (uncompressedField === 0xffffffff) uncompressed = parsed.uncompressedSize as number;
      if (compressedField === 0xffffffff) compressed = parsed.compressedSize as number;
      if (localOffsetField === 0xffffffff) localOffset = parsed.localHeaderOffset as number;
      if (diskStartField === 0xffff) diskStart = parsed.diskStart as number;
    }
    if (diskStart !== 0) {
      throw new ArchiveError("invalid_archive", "multi-disk zip entries are not supported");
    }
    if (flags & 0x1) {
      throw new ArchiveError("invalid_archive", "encrypted zip entries are not supported");
    }

    const unixMode = (externalAttributes >>> 16) & 0xffff;
    const fileType = unixMode & 0o170000;
    if (fileType === 0o120000) {
      throw new ArchiveError("symlink_not_allowed", `zip symlink entry ${JSON.stringify(name)} is not allowed`);
    }
    if (fileType !== 0 && fileType !== 0o100000 && fileType !== 0o040000) {
      throw new ArchiveError("invalid_archive", `zip entry ${JSON.stringify(name)} has an unsupported file type`);
    }
    const isDirectory = fileType === 0o040000 || name.endsWith("/");
    if (isDirectory) {
      if (!isSafeArchivePath(name, true)) {
        throw new ArchiveError("unsafe_path", `zip directory path ${JSON.stringify(name)} is not a safe relative path`);
      }
      const rel = name.replace(/\/$/, "");
      if (seen.has(rel)) throw new ArchiveError("invalid_archive", `zip archive contains duplicate path ${rel}`);
      seen.add(rel);
      entries.push({ path: rel, size: 0, kind: "directory" });
    } else {
      if (!isSafeArchivePath(name)) {
        throw new ArchiveError("unsafe_path", `zip path ${JSON.stringify(name)} is not a safe relative path`);
      }
      if (seen.has(name)) throw new ArchiveError("invalid_archive", `zip archive contains duplicate path ${name}`);
      seen.add(name);
      totalBytes += uncompressed;
      if (totalBytes > limits.maxUncompressedBytes) {
        throw new ArchiveError(
          "too_large",
          `archive contents exceed the ${limits.maxUncompressedBytes} byte uncompressed cap`,
        );
      }
      entries.push({ path: name, size: uncompressed, kind: "file" });
    }

    // Validate the local header name too, so a mismatch cannot smuggle a
    // traversal path past the central directory check.
    if (localOffset + 30 > zip.byteLength) {
      throw new ArchiveError("invalid_archive", `zip local header for ${name} is out of bounds`);
    }
    if (readU32(zip, localOffset) !== ZIP_LOCAL_SIGNATURE) {
      throw new ArchiveError("invalid_archive", `zip local header for ${name} has an invalid signature`);
    }
    const localNameLength = readU16(zip, localOffset + 26);
    const localExtraLength = readU16(zip, localOffset + 28);
    if (localOffset + 30 + localNameLength + localExtraLength > zip.byteLength) {
      throw new ArchiveError("invalid_archive", `zip local header for ${name} is truncated`);
    }
    let localName: string;
    try {
      localName = UTF8.decode(zip.subarray(localOffset + 30, localOffset + 30 + localNameLength));
    } catch {
      throw new ArchiveError("invalid_archive", `zip local header name for ${name} is not valid UTF-8`);
    }
    if (localName !== name) {
      throw new ArchiveError("invalid_archive", `zip local header name does not match central entry ${name}`);
    }
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    if (dataStart + compressed > zip.byteLength) {
      throw new ArchiveError("invalid_archive", `zip entry ${name} is truncated`);
    }

    cursor = entryEnd;
  }

  return { format: "zip", entries };
}

export function scanArchive(bytes: Uint8Array, limits: ResolvedLimits): ScanResult {
  if (isZipMagic(bytes)) return scanZip(bytes, limits);
  if (isGzipMagic(bytes)) {
    // Tar headers and padding add at most a few KiB per entry on top of file data.
    const maxTarBytes = limits.maxUncompressedBytes + limits.maxEntries * 2048 + 4096;
    let tar: Uint8Array;
    try {
      tar = gunzipSync(bytes, { maxOutputLength: maxTarBytes });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ERR_BUFFER_TOO_LARGE") {
        throw new ArchiveError("too_large", `gzip archive expands beyond the ${maxTarBytes} byte scan cap`, {
          cause: error,
        });
      }
      throw new ArchiveError("invalid_archive", "gzip archive could not be decompressed", { cause: error });
    }
    return scanTar(tar, limits, "tar.gz");
  }
  if (bytes.byteLength < TAR_BLOCK) {
    throw new ArchiveError("invalid_archive", "unrecognized archive format");
  }
  return scanTar(bytes, limits, "tar");
}

/** Human-readable name of the archive format detected by magic bytes. */
export function detectArchiveFormat(bytes: Uint8Array): ArchiveFormat | "tar.gz" | null {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) return null;
  if (isZipMagic(bytes)) return "zip";
  if (isGzipMagic(bytes)) return "tar.gz";
  if (bytes.byteLength >= TAR_BLOCK && readCString(bytes, 257, 5) === "ustar") return "tar";
  if (bytes.byteLength >= TAR_BLOCK * 2 && bytes.byteLength % TAR_BLOCK === 0 && isZeroBlock(bytes, 0)) return "tar";
  return null;
}
