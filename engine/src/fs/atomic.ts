import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

function tempPath(dest: string): string {
  return path.join(path.dirname(dest), `.${path.basename(dest)}.${process.pid}.${randomUUID()}.tmp`);
}

function writeTemp(tmp: string, data: string | Uint8Array): void {
  const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW ?? 0);
  const fd = fs.openSync(tmp, flags, 0o600);
  try {
    fs.writeFileSync(fd, typeof data === "string" ? Buffer.from(data, "utf8") : data);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function removeTemp(tmp: string): void {
  try {
    fs.unlinkSync(tmp);
  } catch {
    /* temp may not exist */
  }
}

function atomicWrite(dest: string, data: string | Uint8Array, mode: "replace" | "exclusive"): void {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = tempPath(dest);
  try {
    writeTemp(tmp, data);
    if (mode === "exclusive") fs.linkSync(tmp, dest);
    else fs.renameSync(tmp, dest);
  } finally {
    removeTemp(tmp);
  }
}

/** Atomic write: exclusive temp file + fsync + rename. Never truncates the destination in place. */
export function atomicWriteFile(dest: string, data: string | Uint8Array): void {
  atomicWrite(dest, data, "replace");
}

/** Create `dest` atomically; fails with EEXIST instead of overwriting a race winner. */
export function atomicWriteFileExclusive(dest: string, data: string | Uint8Array): void {
  atomicWrite(dest, data, "exclusive");
}

export function atomicWriteText(dest: string, text: string): void {
  atomicWriteFile(dest, text);
}

export function writeJsonAtomic(dest: string, value: unknown): void {
  atomicWriteFile(dest, `${JSON.stringify(value, null, 2)}\n`);
}
