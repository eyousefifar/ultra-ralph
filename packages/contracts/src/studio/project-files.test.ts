import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { deleteMarkdown, listMarkdown, readMarkdown, writeMarkdown } from "./project-files";

const roots: string[] = [];

function tmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ultra-md-"));
  roots.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of roots) fs.rmSync(dir, { recursive: true, force: true });
  roots.length = 0;
});

describe("project markdown files", () => {
  it("refuses a symlink and an oversize body, and createOnly does not overwrite", () => {
    const root = tmp();
    fs.writeFileSync(path.join(root, "note.md"), "hello");
    fs.symlinkSync(path.join(root, "note.md"), path.join(root, "link.md"));
    expect(readMarkdown(root, "link.md")).toEqual({
      path: "link.md",
      reason: "symlinked path",
    });
    expect(readMarkdown(root, "missing.md")).toEqual({
      path: "missing.md",
      reason: "(this file is not in the project)",
    });
    expect(writeMarkdown(root, "big.md", "x".repeat(100_001))).toEqual({
      path: "big.md",
      reason: "file exceeds 100000 bytes",
    });
    expect(fs.existsSync(path.join(root, "big.md"))).toBe(false);
    expect(writeMarkdown(root, "note.md", "new", true)).toEqual({
      path: "note.md",
      reason: "file already exists",
    });
    expect(fs.readFileSync(path.join(root, "note.md"), "utf8")).toBe("hello");
    expect(writeMarkdown(root, "skills/voice.md", "# voice\n", true)).toEqual({
      ok: true,
      path: "skills/voice.md",
    });
  });

  it("deletes a project markdown file and refuses a path that leaves the project", () => {
    const root = tmp();
    fs.writeFileSync(path.join(root, "note.md"), "hello");
    fs.symlinkSync(path.join(root, "note.md"), path.join(root, "link.md"));
    expect(deleteMarkdown(root, "../note.md")).toEqual({
      path: "../note.md",
      reason: "path is not a project markdown file",
    });
    expect(deleteMarkdown(root, "link.md")).toEqual({
      path: "link.md",
      reason: "symlinked path",
    });
    expect(fs.existsSync(path.join(root, "note.md"))).toBe(true);
    expect(deleteMarkdown(root, "note.md")).toEqual({
      ok: true,
      path: "note.md",
    });
    expect(fs.existsSync(path.join(root, "note.md"))).toBe(false);
  });

  it("lists at most 200 markdown files and skips node_modules", () => {
    const root = tmp();
    fs.mkdirSync(path.join(root, "node_modules"));
    fs.writeFileSync(path.join(root, "node_modules", "skip.md"), "no");
    for (let i = 0; i < 205; i++) fs.writeFileSync(path.join(root, `f${String(i).padStart(3, "0")}.md`), "x");
    const listed = listMarkdown(root);
    expect(listed).toHaveLength(200);
    expect(listed.some((item) => item.includes("node_modules"))).toBe(false);
  });
});
