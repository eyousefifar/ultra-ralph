import {
  MAX_LISTED_FILES,
  MAX_MARKDOWN_BYTES,
  deleteMarkdown,
  isSafeMarkdownPath,
  listMarkdown,
  readMarkdown,
  resolveMarkdown,
  statMarkdown,
  writeMarkdown,
} from "@shared/studio/project-files";
import { canonicalDirectory } from "./paths";

export { MAX_LISTED_FILES, MAX_MARKDOWN_BYTES, isSafeMarkdownPath, resolveMarkdown, statMarkdown };

export type ProjectReadResult = { path: string; text: string } | { path: string; reason: string };
export type ProjectWriteResult = { ok: true; path: string } | { path: string; reason: string };

export function listProjectMarkdown(root: string): { paths: string[] } | { refused: string } {
  const base = canonicalDirectory(root);
  if (!base) return { refused: "project is not a directory" };
  return { paths: listMarkdown(base) };
}

export function readProjectMarkdown(root: string, rel: string): ProjectReadResult {
  const base = canonicalDirectory(root);
  if (!base) return { path: rel, reason: "project is not a directory" };
  return readMarkdown(base, rel);
}

export function writeProjectMarkdown(root: string, rel: string, text: string, createOnly = false): ProjectWriteResult {
  const base = canonicalDirectory(root);
  if (!base) return { path: rel, reason: "project is not a directory" };
  try {
    return writeMarkdown(base, rel, text, createOnly);
  } catch {
    return { path: rel, reason: "file could not be written" };
  }
}

export function deleteProjectMarkdown(root: string, rel: string): ProjectWriteResult {
  const base = canonicalDirectory(root);
  if (!base) return { path: rel, reason: "project is not a directory" };
  return deleteMarkdown(base, rel);
}
