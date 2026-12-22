import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "bun:test";
import { assertAllowedCwd } from "./spawn-cwd";

describe("assertAllowedCwd", () => {
  const cleanup: string[] = [];

  afterEach(() => {
    for (const dir of cleanup.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("allows cwd when it is the workspace itself", () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "ultra-ws-"));
    cleanup.push(workspace);
    expect(() => assertAllowedCwd(workspace, workspace)).not.toThrow();
  });

  it("refuses cwd that is an os.tmpdir sibling outside the workspace", () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "ultra-ws-"));
    const sibling = fs.mkdtempSync(path.join(os.tmpdir(), "ultra-out-"));
    cleanup.push(workspace, sibling);
    expect(() => assertAllowedCwd(workspace, sibling)).toThrow(/cwd/i);
  });

  it("refuses cwd that is a symlink inside the workspace pointing at a directory outside", () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "ultra-ws-"));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "ultra-out-"));
    cleanup.push(workspace, outside);
    const link = path.join(workspace, "escape");
    fs.symlinkSync(outside, link);
    expect(() => assertAllowedCwd(workspace, link)).toThrow(/cwd/i);
  });
});
