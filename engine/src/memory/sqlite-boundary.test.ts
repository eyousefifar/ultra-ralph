import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "bun:test";

const NODE_SQLITE = ["node", "sqlite"].join(":");
const BUN_SQLITE = ["bun", "sqlite"].join(":");
const ELECTRON = ["elec", "tron"].join("");

function importsModule(text: string, name: string, options?: string): boolean {
  const pattern = `(?:from\\s+|import\\s*\\(\\s*|require\\s*\\(\\s*)['"]${name}${options ?? ""}['"]`;
  return new RegExp(pattern).test(text);
}

function filesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(full));
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

describe("sqlite boundary", () => {
  const root = path.resolve(import.meta.dir, "../..");
  const all = filesUnder(root);
  const sources = all.filter((file) => !/\.test\.tsx?$/.test(file));
  const driver = path.join(root, "src", "memory", "driver.ts");
  // The run-role journal (Phase 5) may own its own SQLite file; vectors never
  // enter it. Everything else must stay on the memory driver seam.
  const allowed = new Set([driver, path.join(root, "src", "features", "sqlite-journal.ts")]);

  it("imports bun:sqlite only from the memory driver and the run journal", () => {
    const hits = sources.filter((file) => !allowed.has(file) && importsModule(readFileSync(file, "utf8"), BUN_SQLITE));
    expect(hits).toEqual([]);
  });

  it("never imports node:sqlite or Electron anywhere in the engine", () => {
    const hits = all.filter((file) => {
      const text = readFileSync(file, "utf8");
      if (importsModule(text, NODE_SQLITE) || importsModule(text, ELECTRON, "(?:\\/[^'\"]*)?")) return true;
      return importsModule(text, ["better", "sqlite3"].join("-")) || importsModule(text, "hnswlib");
    });
    expect(hits).toEqual([]);
  });

  it("does not build the stress corpus outside memory", () => {
    const memory = path.join(root, "src", "memory") + path.sep;
    const hits = sources.filter(
      (file) => !file.startsWith(memory) && readFileSync(file, "utf8").includes("buildStressCorpus"),
    );
    expect(hits).toEqual([]);
  });
});
