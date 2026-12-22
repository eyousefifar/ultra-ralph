import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { packPackage, unpackPackage } from "./archive";
import { compilePackage, type InMemoryPackage } from "./compiler";

const FIXTURE = path.resolve(process.cwd(), "fixtures/workflows/hello");

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ultra-archive-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function helloFiles(): Record<string, string> {
  return {
    "workflow.json": fs.readFileSync(path.join(FIXTURE, "workflow.json"), "utf8"),
    "steps/greet.md": fs.readFileSync(path.join(FIXTURE, "steps/greet.md"), "utf8"),
    "schemas/greeting.json": fs.readFileSync(path.join(FIXTURE, "schemas/greeting.json"), "utf8"),
  };
}

function header(name: string, size: number, type = "0", link = ""): Buffer {
  const block = Buffer.alloc(512);
  block.write(name, 0, 100, "utf8");
  block.write("0000644\0", 100, "ascii");
  block.write("0000000\0", 108, "ascii");
  block.write("0000000\0", 116, "ascii");
  block.write(`${size.toString(8).padStart(11, "0")}\0`, 124, "ascii");
  block.write("00000000000\0", 136, "ascii");
  block.write("        ", 148, "ascii");
  block[156] = type.charCodeAt(0);
  if (link !== "") block.write(link, 157, 100, "utf8");
  block.write("ustar\0", 257, "ascii");
  block.write("00", 263, "ascii");
  block.write("0000000\0", 329, "ascii");
  block.write("0000000\0", 337, "ascii");
  let sum = 0;
  for (const byte of block) sum += byte;
  block.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "ascii");
  return block;
}

function craftTar(entries: Array<{ name: string; data?: string; type?: string; link?: string }>): Buffer {
  const chunks: Buffer[] = [];
  for (const entry of entries) {
    const data = Buffer.from(entry.data ?? "", "utf8");
    chunks.push(header(entry.name, data.byteLength, entry.type ?? "0", entry.link ?? ""));
    chunks.push(data);
    const pad = (512 - (data.byteLength % 512)) % 512;
    if (pad > 0) chunks.push(Buffer.alloc(pad));
  }
  chunks.push(Buffer.alloc(1024));
  return Buffer.concat(chunks);
}

function craftArchive(entries: Array<{ name: string; data?: string; type?: string; link?: string }>): Uint8Array {
  return new Uint8Array(zlib.gzipSync(craftTar(entries), { level: 9 }));
}

function compiledIssue(result: ReturnType<typeof compilePackage>): string {
  if (result.ok) return "";
  return result.issues.map((issue) => issue.message).join("; ");
}

describe("workflow archive packing", () => {
  it("produces byte-identical archives for the same package and key order", () => {
    const files = helloFiles();
    const first = packPackage(files);
    const second = packPackage(files);
    const reversedRecord: Record<string, string> = {};
    for (const key of Object.keys(files).reverse()) reversedRecord[key] = files[key] as string;
    const reversed: InMemoryPackage = reversedRecord;
    const third = packPackage(reversed);
    if (!first.ok) throw new Error(compiledIssue(first));
    if (!second.ok) throw new Error(compiledIssue(second));
    if (!third.ok) throw new Error(compiledIssue(third));
    expect(Buffer.compare(Buffer.from(first.archive), Buffer.from(second.archive))).toBe(0);
    expect(Buffer.compare(Buffer.from(first.archive), Buffer.from(third.archive))).toBe(0);
    // Gzip header metadata is normalized (mtime zeroed, OS fixed).
    expect(Array.from(first.archive.subarray(4, 8))).toEqual([0, 0, 0, 0]);
    expect(first.archive[9]).toBe(0xff);
    expect(first.meta).toEqual({
      id: "ultra/hello",
      version: "0.1.0",
      irHash: first.lock.irHash,
      name: "Hello",
      description: "Minimal valid workflow package used by compiler fixtures.",
    });
    expect(Object.keys(first.lock.files).sort()).toEqual(["schemas/greeting.json", "steps/greet.md", "workflow.json"]);
  });

  it("includes workflow.lock.json in the archive and accepts binary file maps", () => {
    const files = helloFiles();
    const packed = packPackage({
      ...files,
      "assets/blob.bin": new Uint8Array([0, 1, 2, 255]),
    });
    if (!packed.ok) throw new Error(compiledIssue(packed));
    const tar = zlib.gunzipSync(Buffer.from(packed.archive));
    expect(tar.includes(Buffer.from("workflow.lock.json"))).toBe(true);
    expect(tar.includes(Buffer.from("assets/blob.bin"))).toBe(true);
  });

  it("refuses invalid packages with compiler issues", () => {
    const files = helloFiles();
    const manifest = JSON.parse(files["workflow.json"] as string) as Record<string, unknown>;
    manifest.entry = "missing";
    files["workflow.json"] = JSON.stringify(manifest);
    const packed = packPackage(files);
    expect(packed.ok).toBe(false);
    if (packed.ok) throw new Error("expected refusal");
    expect(packed.issues.length).toBeGreaterThan(0);
    expect(packed.issues.some((issue) => issue.message.includes("missing"))).toBe(true);
  });

  it("refuses packages above the configured size cap", () => {
    const packed = packPackage(helloFiles(), { maxPackageBytes: 64 });
    expect(packed.ok).toBe(false);
    if (packed.ok) throw new Error("expected refusal");
    expect(packed.issues.some((issue) => issue.field === "size")).toBe(true);
  });

  it("excludes .git, node_modules, .ultra and the old lockfile from directory sources", () => {
    const root = tempDir();
    const source = path.join(root, "pkg");
    fs.cpSync(FIXTURE, source, { recursive: true });
    fs.writeFileSync(path.join(source, "workflow.lock.json"), '{"stale":true}\n');
    fs.mkdirSync(path.join(source, ".ultra"), { recursive: true });
    fs.writeFileSync(path.join(source, ".ultra", "state.json"), "{}");
    fs.mkdirSync(path.join(source, "node_modules", "x"), { recursive: true });
    fs.writeFileSync(path.join(source, "node_modules", "x", "index.js"), "throw 1");
    fs.mkdirSync(path.join(source, ".git"), { recursive: true });
    fs.writeFileSync(path.join(source, ".git", "config"), "x");
    const packed = packPackage(source);
    if (!packed.ok) throw new Error(compiledIssue(packed));
    const tar = zlib.gunzipSync(Buffer.from(packed.archive));
    expect(tar.includes(Buffer.from(".ultra/state.json"))).toBe(false);
    expect(tar.includes(Buffer.from("node_modules/x/index.js"))).toBe(false);
    expect(tar.includes(Buffer.from(".git/config"))).toBe(false);
    expect(
      Object.keys(packed.lock.files).some((file) => file.startsWith(".ultra") || file.startsWith("node_modules")),
    ).toBe(false);
  });
});

describe("workflow archive unpacking", () => {
  it("round-trips a package through extraction and recompilation", () => {
    const packed = packPackage(helloFiles());
    if (!packed.ok) throw new Error(compiledIssue(packed));
    const dest = path.join(tempDir(), "unpacked");
    const unpacked = unpackPackage(packed.archive, dest);
    if (!unpacked.ok) throw new Error(unpacked.reason);
    expect(unpacked.lock.irHash).toBe(packed.lock.irHash);
    expect(unpacked.files).toEqual(["schemas/greeting.json", "steps/greet.md", "workflow.json", "workflow.lock.json"]);
    const compiled = compilePackage(dest);
    if (!compiled.ok) throw new Error(compiledIssue(compiled));
    expect(compiled.lock).toEqual(packed.lock);
    const repacked = packPackage(dest);
    if (!repacked.ok) throw new Error(compiledIssue(repacked));
    expect(Buffer.compare(Buffer.from(repacked.archive), Buffer.from(packed.archive))).toBe(0);
  });

  it("refuses tampered and truncated archives", () => {
    const packed = packPackage(helloFiles());
    if (!packed.ok) throw new Error(compiledIssue(packed));
    const dest = path.join(tempDir(), "unpacked");

    const truncated = packed.archive.slice(0, packed.archive.byteLength - 12);
    const truncResult = unpackPackage(truncated, dest);
    expect(truncResult.ok).toBe(false);

    const flipped = new Uint8Array(packed.archive);
    const middle = Math.floor(flipped.byteLength / 2);
    flipped[middle] = (flipped[middle] as number) ^ 0xff;
    const flipResult = unpackPackage(flipped, dest);
    expect(flipResult.ok).toBe(false);

    const tar = zlib.gunzipSync(Buffer.from(packed.archive));
    tar[0] = (tar[0] as number) ^ 0x01;
    const badHeader = new Uint8Array(zlib.gzipSync(tar));
    const headerResult = unpackPackage(badHeader, dest);
    expect(headerResult.ok).toBe(false);
    if (!headerResult.ok) expect(headerResult.reason).toContain("checksum");
    expect(fs.existsSync(dest)).toBe(false);
  });

  it("refuses path traversal entries without writing outside the destination", () => {
    const root = tempDir();
    const dest = path.join(root, "out");
    const crafted = craftArchive([
      { name: "workflow.json", data: helloFiles()["workflow.json"] as string },
      { name: "../evil", data: "pwned" },
    ]);
    const result = unpackPackage(crafted, dest);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected refusal");
    expect(result.reason).toContain("safe relative path");
    expect(fs.existsSync(path.join(root, "evil"))).toBe(false);
    expect(fs.existsSync(dest)).toBe(false);
  });

  it("refuses symlink and link entries", () => {
    const root = tempDir();
    const dest = path.join(root, "out");
    const symlink = craftArchive([
      { name: "workflow.json", data: helloFiles()["workflow.json"] as string },
      { name: "link", data: "", type: "2", link: "workflow.json" },
    ]);
    const symlinkResult = unpackPackage(symlink, dest);
    expect(symlinkResult.ok).toBe(false);
    if (!symlinkResult.ok) expect(symlinkResult.reason).toContain("symlink");

    const linked = craftArchive([
      { name: "workflow.json", data: helloFiles()["workflow.json"] as string },
      { name: "link", data: "", link: "workflow.json" },
    ]);
    const linkResult = unpackPackage(linked, dest);
    expect(linkResult.ok).toBe(false);
    if (!linkResult.ok) expect(linkResult.reason).toContain("link");
    expect(fs.existsSync(dest)).toBe(false);
  });

  it("refuses extracting over a non-empty destination directory", () => {
    const packed = packPackage(helloFiles());
    if (!packed.ok) throw new Error(compiledIssue(packed));
    const dest = tempDir();
    fs.writeFileSync(path.join(dest, "keep.txt"), "keep");
    const result = unpackPackage(packed.archive, dest);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("not empty");
    expect(fs.readFileSync(path.join(dest, "keep.txt"), "utf8")).toBe("keep");
  });

  it("refuses an archive whose lockfile does not match its contents", () => {
    const files = helloFiles();
    const compiled = compilePackage(files);
    if (!compiled.ok) throw new Error(compiledIssue(compiled));
    const badLock = {
      ...compiled.lock,
      workflow: { id: compiled.lock.workflow.id, version: "9.9.9" },
    };
    const crafted = craftArchive([
      ...Object.entries(files).map(([name, data]) => ({ name, data })),
      { name: "workflow.lock.json", data: `${JSON.stringify(badLock)}\n` },
    ]);
    const dest = path.join(tempDir(), "out");
    const result = unpackPackage(crafted, dest);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("lock");
    expect(fs.existsSync(dest)).toBe(false);
  });

  it("refuses archives with entries that fail compilation", () => {
    const crafted = craftArchive([{ name: "readme.md", data: "not a workflow" }]);
    const dest = path.join(tempDir(), "out");
    const result = unpackPackage(crafted, dest);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("compile");
    expect(fs.existsSync(dest)).toBe(false);
  });
});
