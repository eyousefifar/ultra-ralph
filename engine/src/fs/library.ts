import fs from "node:fs";
import path from "node:path";
import { MAX_MARKDOWN_BYTES, isSafeMarkdownPath } from "@shared/studio/project-files";
import { canonicalDirectory, realFileInside } from "./paths";

const MAX_IMPORT_ENTRIES = 200;

export interface LibraryImportResult {
  files: Array<{ name: string; content: string }>;
  rejected: Array<{ name: string; reason: string }>;
}

/**
 * Read-only import of top-level `*.md` files from a plain directory.
 * Never recurses, never follows symlinks, and reports every rejected entry.
 */
export function importLibraryFromDir(dir: string): LibraryImportResult {
  const root = canonicalDirectory(dir);
  if (!root) {
    return {
      files: [],
      rejected: [{ name: dir, reason: "directory is not a plain directory" }],
    };
  }
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return {
      files: [],
      rejected: [{ name: dir, reason: "directory could not be read" }],
    };
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  const files: Array<{ name: string; content: string }> = [];
  const rejected: Array<{ name: string; reason: string }> = [];
  for (const entry of entries.slice(0, MAX_IMPORT_ENTRIES)) {
    const name = entry.name;
    if (!name.toLowerCase().endsWith(".md")) {
      rejected.push({ name, reason: "not a markdown file" });
      continue;
    }
    if (!isSafeMarkdownPath(name)) {
      rejected.push({ name, reason: "invalid markdown file name" });
      continue;
    }
    const full = path.join(root, name);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(full);
    } catch {
      rejected.push({ name, reason: "file could not be read" });
      continue;
    }
    if (stat.isSymbolicLink()) {
      rejected.push({ name, reason: "symlinked path" });
      continue;
    }
    if (!stat.isFile()) {
      rejected.push({ name, reason: "not a regular file" });
      continue;
    }
    if (stat.size > MAX_MARKDOWN_BYTES) {
      rejected.push({ name, reason: "file exceeds 100000 bytes" });
      continue;
    }
    if (!realFileInside(root, full)) {
      rejected.push({ name, reason: "path leaves the directory" });
      continue;
    }
    try {
      const content = fs.readFileSync(full, "utf8");
      if (Buffer.byteLength(content, "utf8") > MAX_MARKDOWN_BYTES) {
        rejected.push({ name, reason: "file exceeds 100000 bytes" });
        continue;
      }
      files.push({ name, content });
    } catch {
      rejected.push({ name, reason: "file could not be read" });
    }
  }
  return { files, rejected };
}
