import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createFsModule } from "./index";
import { importLibraryFromDir } from "./library";
import { call, rejectsWithCode } from "./test-utils";

const roots: string[] = [];

function tmp(prefix = "ultra-library-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of roots) fs.rmSync(dir, { recursive: true, force: true });
  roots.length = 0;
});

describe("library import", () => {
  it("imports top-level markdown and reports every rejected entry", () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, "b.md"), "# B\n");
    fs.writeFileSync(path.join(dir, "a.md"), "# A\n");
    fs.writeFileSync(path.join(dir, "note.txt"), "no");
    fs.writeFileSync(path.join(dir, "big.md"), "x".repeat(100_001));
    fs.symlinkSync(path.join(dir, "a.md"), path.join(dir, "link.md"));
    fs.mkdirSync(path.join(dir, "nested"));
    fs.writeFileSync(path.join(dir, "nested", "hidden.md"), "# Hidden\n");
    fs.mkdirSync(path.join(dir, "folder.md"));
    const result = importLibraryFromDir(dir);
    expect(result.files).toEqual([
      { name: "a.md", content: "# A\n" },
      { name: "b.md", content: "# B\n" },
    ]);
    const reasons = Object.fromEntries(result.rejected.map((item) => [item.name, item.reason]));
    expect(reasons["note.txt"]).toBe("not a markdown file");
    expect(reasons["big.md"]).toBe("file exceeds 100000 bytes");
    expect(reasons["link.md"]).toBe("symlinked path");
    expect(reasons["nested"]).toBe("not a markdown file");
    expect(reasons["folder.md"]).toBe("not a regular file");
    expect(result.files.some((file) => file.name.includes("hidden"))).toBe(false);
  });

  it("requires a plain directory", () => {
    const file = path.join(tmp(), "file.txt");
    fs.writeFileSync(file, "x");
    expect(importLibraryFromDir(file)).toEqual({
      files: [],
      rejected: [{ name: file, reason: "directory is not a plain directory" }],
    });
    const dir = tmp();
    const link = path.join(tmp(), "link");
    fs.symlinkSync(dir, link);
    expect(importLibraryFromDir(link)).toEqual({
      files: [],
      rejected: [{ name: link, reason: "directory is not a plain directory" }],
    });
  });

  it("caps entries at 200 and sorts names", () => {
    const dir = tmp();
    for (let i = 0; i < 205; i += 1) {
      fs.writeFileSync(path.join(dir, `f${String(i).padStart(3, "0")}.md`), "x");
    }
    const result = importLibraryFromDir(dir);
    expect(result.files).toHaveLength(200);
    expect(result.files[0]?.name).toBe("f000.md");
    expect(result.files[199]?.name).toBe("f199.md");
    expect(result.rejected).toEqual([]);
  });

  it("is exposed through the RPC module", async () => {
    const mod = createFsModule();
    const dir = tmp();
    fs.writeFileSync(path.join(dir, "one.md"), "# One\n");
    expect(await call(mod, "library.importFromDir", { dir })).toEqual({
      files: [{ name: "one.md", content: "# One\n" }],
      rejected: [],
    });
    await rejectsWithCode(call(mod, "library.importFromDir", {}), "invalid_params");
  });
});
