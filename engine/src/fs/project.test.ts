import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createFsModule } from "./index";
import { isPlainDirectory, isSafeGraphName } from "./paths";
import { call, rejectsWithCode } from "./test-utils";

const roots: string[] = [];

function tmp(prefix = "ultra-project-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of roots) fs.rmSync(dir, { recursive: true, force: true });
  roots.length = 0;
});

describe("project path safety", () => {
  it("recognizes plain directories and safe graph names", () => {
    const dir = tmp();
    expect(isPlainDirectory(dir)).toBe(true);
    const link = path.join(tmp(), "link");
    fs.symlinkSync(dir, link);
    expect(isPlainDirectory(link)).toBe(false);
    expect(isPlainDirectory(path.join(dir, "missing"))).toBe(false);
    expect(isSafeGraphName("notes.graph")).toBe(true);
    expect(isSafeGraphName("Notes.GRAPH")).toBe(true);
    expect(isSafeGraphName("../notes.graph")).toBe(false);
    expect(isSafeGraphName("nested/notes.graph")).toBe(false);
    expect(isSafeGraphName("notes.md")).toBe(false);
    expect(isSafeGraphName("notes.graph\0")).toBe(false);
  });

  it("validates project.use and rejects relative/symlinked project roots", async () => {
    const mod = createFsModule();
    const dir = tmp();
    expect(await call(mod, "project.use", { projectRoot: dir })).toEqual({
      ok: true,
    });
    const link = path.join(tmp(), "link");
    fs.symlinkSync(dir, link);
    expect(await call(mod, "project.use", { projectRoot: link })).toMatchObject({ refused: expect.any(String) });
    expect(
      await call(mod, "project.use", {
        projectRoot: path.join(dir, "missing"),
      }),
    ).toMatchObject({
      refused: expect.any(String),
    });
    await rejectsWithCode(call(mod, "project.use", {}), "invalid_params");
  });

  it("reads, writes, lists, and deletes markdown with all path laws", async () => {
    const mod = createFsModule();
    const root = tmp();
    fs.writeFileSync(path.join(root, "note.md"), "hello");
    fs.symlinkSync(path.join(root, "note.md"), path.join(root, "link.md"));

    expect(await call(mod, "project.list", { projectRoot: root })).toEqual({
      paths: ["note.md"],
    });
    expect(await call(mod, "project.read", { projectRoot: root, path: "link.md" })).toEqual({
      path: "link.md",
      reason: "symlinked path",
    });
    expect(
      await call(mod, "project.read", {
        projectRoot: root,
        path: "missing.md",
      }),
    ).toEqual({
      path: "missing.md",
      reason: "(this file is not in the project)",
    });
    expect(
      await call(mod, "project.write", {
        projectRoot: root,
        path: "big.md",
        text: "é".repeat(50_001),
      }),
    ).toEqual({
      path: "big.md",
      reason: "file exceeds 100000 bytes",
    });
    expect(fs.existsSync(path.join(root, "big.md"))).toBe(false);
    expect(
      await call(mod, "project.write", {
        projectRoot: root,
        path: "note.md",
        text: "new",
        createOnly: true,
      }),
    ).toEqual({ path: "note.md", reason: "file already exists" });
    expect(fs.readFileSync(path.join(root, "note.md"), "utf8")).toBe("hello");
    expect(
      await call(mod, "project.write", {
        projectRoot: root,
        path: "skills/voice.md",
        text: "# voice\n",
        createOnly: true,
      }),
    ).toEqual({ ok: true, path: "skills/voice.md" });
    expect(
      await call(mod, "project.delete", {
        projectRoot: root,
        path: "../note.md",
      }),
    ).toEqual({
      path: "../note.md",
      reason: "path is not a project markdown file",
    });
    expect(await call(mod, "project.delete", { projectRoot: root, path: "link.md" })).toEqual({
      path: "link.md",
      reason: "symlinked path",
    });
    expect(fs.existsSync(path.join(root, "note.md"))).toBe(true);
    expect(await call(mod, "project.delete", { projectRoot: root, path: "note.md" })).toEqual({
      ok: true,
      path: "note.md",
    });
    expect(fs.existsSync(path.join(root, "note.md"))).toBe(false);
  });

  it("lists at most 200 markdown files and skips node_modules", async () => {
    const mod = createFsModule();
    const root = tmp();
    fs.mkdirSync(path.join(root, "node_modules"));
    fs.writeFileSync(path.join(root, "node_modules", "skip.md"), "no");
    for (let i = 0; i < 205; i += 1) {
      fs.writeFileSync(path.join(root, `f${String(i).padStart(3, "0")}.md`), "x");
    }
    const result = (await call(mod, "project.list", { projectRoot: root })) as {
      paths: string[];
    };
    expect(result.paths).toHaveLength(200);
    expect(result.paths.some((item) => item.includes("node_modules"))).toBe(false);
  });

  it("refuses invalid project roots and malformed payloads", async () => {
    const mod = createFsModule();
    const file = path.join(tmp(), "file.txt");
    fs.writeFileSync(file, "x");
    expect(await call(mod, "project.list", { projectRoot: file })).toMatchObject({ refused: expect.any(String) });
    expect(await call(mod, "project.read", { projectRoot: file, path: "a.md" })).toMatchObject({
      reason: expect.any(String),
    });
    expect(
      await call(mod, "project.write", {
        projectRoot: file,
        path: "a.md",
        text: "x",
      }),
    ).toMatchObject({
      reason: expect.any(String),
    });
    expect(await call(mod, "project.delete", { projectRoot: file, path: "a.md" })).toMatchObject({
      reason: expect.any(String),
    });
    await rejectsWithCode(call(mod, "project.list", {}), "invalid_params");
    await rejectsWithCode(call(mod, "project.read", { projectRoot: tmp() }), "invalid_params");
  });
});
