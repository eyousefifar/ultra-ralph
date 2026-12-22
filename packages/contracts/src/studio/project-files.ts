import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { MISSING_FILE } from "./document";

export const MAX_MARKDOWN_BYTES = 100_000;
export const MAX_LISTED_FILES = 200;

export function isSafeMarkdownPath(rel: string): boolean {
  if (rel.length < 4 || rel.length > 240) return false;
  if (path.isAbsolute(rel) || rel.includes("\\") || rel.includes("\0")) return false;
  if (!rel.toLowerCase().endsWith(".md")) return false;
  const parts = rel.split("/");
  return parts.every((part) => part !== "" && part !== "." && part !== ".." && part !== "node_modules");
}

function projectRoot(root: string): string | null {
  try {
    const stat = fs.lstatSync(root);
    if (stat.isSymbolicLink() || !stat.isDirectory()) return null;
    return fs.realpathSync(root);
  } catch {
    return null;
  }
}

function inside(rootReal: string, candidate: string): boolean {
  const prefix = rootReal.endsWith(path.sep) ? rootReal : rootReal + path.sep;
  return candidate === rootReal || candidate.startsWith(prefix);
}

export function resolveMarkdown(root: string, rel: string): { full: string } | { reason: string } {
  if (!isSafeMarkdownPath(rel)) return { reason: "path is not a project markdown file" };
  const base = projectRoot(root);
  if (!base) return { reason: "project is not a directory" };
  const parts = rel.split("/");
  let current = base;
  for (let i = 0; i < parts.length; i += 1) {
    const next = path.join(current, parts[i]!);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(next);
    } catch {
      try {
        const parentReal = fs.realpathSync(current);
        if (!inside(base, parentReal)) return { reason: "path leaves the project" };
      } catch {
        return { reason: "path is not a project markdown file" };
      }
      return { full: path.join(current, ...parts.slice(i)) };
    }
    if (stat.isSymbolicLink()) return { reason: "symlinked path" };
    const last = i === parts.length - 1;
    if (last) {
      if (!stat.isFile()) return { reason: "not a regular file" };
      try {
        if (!inside(base, fs.realpathSync(next))) return { reason: "path leaves the project" };
      } catch {
        return { reason: "path is not a project markdown file" };
      }
      return { full: next };
    }
    if (!stat.isDirectory()) return { reason: "not a directory" };
    current = next;
  }
  return { reason: "path is not a project markdown file" };
}

export function listMarkdown(root: string): string[] {
  const base = projectRoot(root);
  if (!base) return [];
  const found: string[] = [];
  const walk = (dir: string, rel: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (found.length >= MAX_LISTED_FILES) return;
      if (entry.name === "node_modules") continue;
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      const child = path.join(dir, entry.name);
      let stat: fs.Stats;
      try {
        stat = fs.lstatSync(child);
      } catch {
        continue;
      }
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) {
        walk(child, childRel);
        continue;
      }
      if (!stat.isFile() || !childRel.toLowerCase().endsWith(".md")) continue;
      if (!isSafeMarkdownPath(childRel)) continue;
      try {
        if (!inside(base, fs.realpathSync(child))) continue;
      } catch {
        continue;
      }
      found.push(childRel);
    }
  };
  walk(base, "");
  found.sort((a, b) => a.localeCompare(b));
  return found.slice(0, MAX_LISTED_FILES);
}

export function readMarkdown(
  root: string,
  rel: string,
): { path: string; text: string } | { path: string; reason: string } {
  const resolved = resolveMarkdown(root, rel);
  if ("reason" in resolved) return { path: rel, reason: resolved.reason };
  if (!fs.existsSync(resolved.full)) return { path: rel, reason: MISSING_FILE };
  try {
    const stat = fs.lstatSync(resolved.full);
    if (stat.isSymbolicLink()) return { path: rel, reason: "symlinked path" };
    if (!stat.isFile()) return { path: rel, reason: "not a regular file" };
    if (stat.size > MAX_MARKDOWN_BYTES) return { path: rel, reason: "file exceeds 100000 bytes" };
    return { path: rel, text: fs.readFileSync(resolved.full, "utf8") };
  } catch {
    return { path: rel, reason: "file could not be read" };
  }
}

export function statMarkdown(root: string, rel: string): { mtimeMs: number; size: number } | null {
  const resolved = resolveMarkdown(root, rel);
  if ("reason" in resolved || !fs.existsSync(resolved.full)) return null;
  try {
    const stat = fs.lstatSync(resolved.full);
    if (stat.isSymbolicLink() || !stat.isFile()) return null;
    return { mtimeMs: stat.mtimeMs, size: stat.size };
  } catch {
    return null;
  }
}

/** Regular markdown file only. Chat undo is the caller. Symlinks and paths outside the project are refused. */
export function deleteMarkdown(
  root: string,
  rel: string,
): { ok: true; path: string } | { path: string; reason: string } {
  const resolved = resolveMarkdown(root, rel);
  if ("reason" in resolved) return { path: rel, reason: resolved.reason };
  if (!fs.existsSync(resolved.full)) return { path: rel, reason: MISSING_FILE };
  try {
    const stat = fs.lstatSync(resolved.full);
    if (stat.isSymbolicLink()) return { path: rel, reason: "symlinked path" };
    if (!stat.isFile()) return { path: rel, reason: "not a regular file" };
    fs.unlinkSync(resolved.full);
    return { ok: true, path: rel };
  } catch {
    return { path: rel, reason: "file could not be removed" };
  }
}

/** Atomic temp + fsync + rename. Oversize is a refusal, not a truncate. createOnly leaves an existing file alone. */
export function writeMarkdown(
  root: string,
  rel: string,
  text: string,
  createOnly = false,
): { ok: true; path: string } | { path: string; reason: string } {
  if (Buffer.byteLength(text, "utf8") > MAX_MARKDOWN_BYTES) return { path: rel, reason: "file exceeds 100000 bytes" };
  const resolved = resolveMarkdown(root, rel);
  if ("reason" in resolved) return { path: rel, reason: resolved.reason };
  if (createOnly && fs.existsSync(resolved.full)) return { path: rel, reason: "file already exists" };
  if (!fs.existsSync(resolved.full)) {
    try {
      fs.mkdirSync(path.dirname(resolved.full), { recursive: true });
    } catch {
      return { path: rel, reason: "file could not be written" };
    }
  }
  const again = resolveMarkdown(root, rel);
  if ("reason" in again) return { path: rel, reason: again.reason };
  const tmp = path.join(path.dirname(again.full), `.${path.basename(again.full)}.${process.pid}.${randomUUID()}.tmp`);
  const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW ?? 0);
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmp, flags, 0o600);
    fs.writeFileSync(fd, text, "utf8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    if (createOnly) {
      // link() fails with EEXIST instead of replacing a concurrent creator.
      fs.linkSync(tmp, again.full);
    } else {
      fs.renameSync(tmp, again.full);
    }
    return { ok: true, path: rel };
  } catch (error) {
    return {
      path: rel,
      reason: (error as NodeJS.ErrnoException).code === "EEXIST" ? "file already exists" : "file could not be written",
    };
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        /* already closed */
      }
    }
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* temp already renamed/linked or never created */
    }
  }
}
