import fs from "node:fs";
import path from "node:path";

/** A directory entry that is itself a directory, not a symlink. */
export function isPlainDirectory(dir: string): boolean {
  try {
    const stat = fs.lstatSync(dir);
    return !stat.isSymbolicLink() && stat.isDirectory();
  } catch {
    return false;
  }
}

/** Real path of a plain directory, or null when it is missing, a symlink, or not a directory. */
export function canonicalDirectory(dir: string): string | null {
  if (!isPlainDirectory(dir)) return null;
  try {
    return fs.realpathSync(dir);
  } catch {
    return null;
  }
}

/** A single top-level graph name: relative, no `..` segment, ends in `.graph`. */
export function isSafeGraphName(name: string): boolean {
  if (name.length < 1 || name.length > 255) return false;
  if (name.includes("/") || name.includes("\\") || name.includes("\0")) return false;
  if (name === "." || name === "..") return false;
  if (path.basename(name) !== name) return false;
  return name.toLowerCase().endsWith(".graph");
}

export function insideReal(rootReal: string, candidate: string): boolean {
  const prefix = rootReal.endsWith(path.sep) ? rootReal : rootReal + path.sep;
  return candidate === rootReal || candidate.startsWith(prefix);
}

/** lstat a regular file and keep its real path under the project root. */
export function realFileInside(rootReal: string, full: string): boolean {
  try {
    const stat = fs.lstatSync(full);
    if (stat.isSymbolicLink() || !stat.isFile()) return false;
    return insideReal(rootReal, fs.realpathSync(full));
  } catch {
    return false;
  }
}

/** Classify a destination path: missing, an existing safe regular file, or refused. */
export function destinationState(rootReal: string, full: string): "missing" | "ok" | "refused" {
  try {
    const stat = fs.lstatSync(full);
    if (stat.isSymbolicLink() || !stat.isFile()) return "refused";
    return insideReal(rootReal, fs.realpathSync(full)) ? "ok" : "refused";
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "refused";
  }
}
