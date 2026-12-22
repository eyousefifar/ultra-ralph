import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFsModule } from "./index";
import { isWorkflowPackageDir, listPackageFiles, readPackageText, writePackageText } from "./package";
import { call, rejectsWithCode } from "./test-utils";

describe("package files", () => {
  let root = "";

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "ultra-package-"));
    fs.mkdirSync(path.join(root, "steps"));
    fs.mkdirSync(path.join(root, "assets"));
    fs.mkdirSync(path.join(root, ".git"));
    fs.mkdirSync(path.join(root, "node_modules"));
    fs.writeFileSync(path.join(root, "workflow.json"), '{"schema":"ultra.workflow/1"}');
    fs.writeFileSync(path.join(root, "steps", "a.md"), "# A\n");
    fs.writeFileSync(path.join(root, "assets", "logo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    fs.writeFileSync(path.join(root, ".git", "config"), "x");
    fs.writeFileSync(path.join(root, "node_modules", "x.md"), "x");
    fs.symlinkSync(path.join(root, "steps", "a.md"), path.join(root, "link.md"));
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("recognizes a package directory by its manifest", () => {
    expect(isWorkflowPackageDir(root)).toBe(true);
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), "ultra-bare-"));
    expect(isWorkflowPackageDir(bare)).toBe(false);
    fs.rmSync(bare, { recursive: true, force: true });
  });

  it("lists package files and skips git, node_modules, and symlinks", () => {
    expect(listPackageFiles(root)).toEqual(["assets/logo.png", "steps/a.md", "workflow.json"]);
  });

  it("reads a text file and refuses escapes, symlinks, and binary files", () => {
    expect(readPackageText(root, "steps/a.md")).toEqual({
      path: "steps/a.md",
      text: "# A\n",
    });
    expect(readPackageText(root, "../outside.md")).toMatchObject({
      reason: expect.any(String),
    });
    expect(readPackageText(root, "link.md")).toMatchObject({
      reason: expect.any(String),
    });
    expect(readPackageText(root, "assets/logo.png")).toMatchObject({
      reason: "this file is not a text package file",
    });
  });

  it("writes atomically, respects createOnly, and refuses an escape", () => {
    expect(writePackageText(root, "steps/new.md", "# New\n")).toEqual({
      ok: true,
      path: "steps/new.md",
    });
    expect(fs.readFileSync(path.join(root, "steps", "new.md"), "utf8")).toBe("# New\n");
    expect(writePackageText(root, "steps/new.md", "# Two\n", true)).toMatchObject({
      reason: "file already exists",
    });
    expect(writePackageText(root, "../escape.md", "x")).toMatchObject({
      path: "../escape.md",
    });
    expect(fs.readdirSync(path.join(root, "steps")).some((name) => name.includes(".tmp"))).toBe(false);
  });

  it("refuses an oversized text file", () => {
    expect(writePackageText(root, "steps/big.md", "x".repeat(512_001))).toMatchObject({
      reason: expect.stringContaining("larger than"),
    });
  });

  it("drives package handlers: open, list, read, write, compile, close", async () => {
    const mod = createFsModule();
    const real = fs.realpathSync(root);
    expect(await call(mod, "package.open", undefined)).toEqual({
      cancelled: true,
    });
    expect(await call(mod, "package.open", { root })).toEqual({ root: real });
    expect(await call(mod, "package.root", {})).toEqual({ root: real });
    expect(await call(mod, "package.list", undefined)).toEqual({
      root: real,
      paths: ["assets/logo.png", "steps/a.md", "workflow.json"],
    });
    expect(await call(mod, "package.read", { path: "steps/a.md" })).toEqual({
      path: "steps/a.md",
      text: "# A\n",
    });
    expect(await call(mod, "package.read", { path: "link.md" })).toMatchObject({
      reason: expect.any(String),
    });
    expect(
      await call(mod, "package.write", {
        path: "steps/new.md",
        text: "# New\n",
      }),
    ).toEqual({
      ok: true,
      path: "steps/new.md",
    });
    expect(
      await call(mod, "package.write", {
        path: "steps/new.md",
        text: "# Two\n",
        createOnly: true,
      }),
    ).toMatchObject({
      reason: "file already exists",
    });
    expect(await call(mod, "package.write", { path: "../escape.md", text: "x" })).toMatchObject({
      path: "../escape.md",
    });
    const compiled = await call(mod, "package.compile", {});
    expect(compiled).toMatchObject({ ok: false, issues: expect.any(Array) });
    expect(await call(mod, "package.close", {})).toEqual({ ok: true });
    expect(await call(mod, "package.root", {})).toEqual({ root: null });
    expect(await call(mod, "package.list", {})).toEqual({
      refused: "no package is open",
    });
    expect(await call(mod, "package.read", { path: "steps/a.md" })).toEqual({
      path: "steps/a.md",
      reason: "no package is open",
    });
    expect(await call(mod, "package.write", { path: "steps/a.md", text: "x" })).toEqual({
      path: "steps/a.md",
      reason: "no package is open",
    });
    expect(await call(mod, "package.compile", {})).toMatchObject({ ok: false });
    await rejectsWithCode(call(mod, "package.read", {}), "invalid_params");
  });

  it("refuses non-package directories and compiles a valid package", async () => {
    const mod = createFsModule();
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), "ultra-bare-pkg-"));
    try {
      expect(await call(mod, "package.open", { root: bare })).toEqual({
        refused: "that directory does not contain workflow.json",
      });
      const fixture = path.resolve("fixtures/workflows/word-count");
      const opened = await call(mod, "package.open", { root: fixture });
      expect(opened).toEqual({ root: fs.realpathSync(fixture) });
      const compiled = await call(mod, "package.compile", {});
      expect(compiled).toMatchObject({
        ok: true,
        lock: { workflow: { id: "ultra/word-count" } },
      });
    } finally {
      fs.rmSync(bare, { recursive: true, force: true });
    }
  });
});
