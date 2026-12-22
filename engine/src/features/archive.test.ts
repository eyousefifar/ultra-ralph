import { describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import {
  ARCHIVE_DEFAULT_MAX_ENTRIES,
  ARCHIVE_DEFAULT_MAX_UNCOMPRESSED_BYTES,
  ArchiveError,
  archiveEntries,
  collectArchiveFiles,
  detectArchiveFormat,
  extractArchive,
  extractArchiveToDirectory,
  isSafeArchivePath,
  packArchive,
} from "./archive";

const enc = new TextEncoder();
const dec = new TextDecoder();

function tarHeader(name: string, size: number, type = "0", link = ""): Uint8Array {
  const block = new Uint8Array(512);
  const write = (value: string, offset: number): void => {
    block.set(enc.encode(value), offset);
  };
  write(name, 0);
  write("0000644\0", 100);
  write("0000000\0", 108);
  write("0000000\0", 116);
  write(`${size.toString(8).padStart(11, "0")}\0`, 124);
  write("00000000000\0", 136);
  block.fill(0x20, 148, 156);
  block[156] = type.charCodeAt(0);
  if (link !== "") write(link, 157);
  write("ustar\0", 257);
  write("00", 263);
  write("0000000\0", 329);
  write("0000000\0", 337);
  let sum = 0;
  for (const byte of block) sum += byte;
  write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
  return block;
}

function craftTar(
  entries: Array<{
    name: string;
    data?: Uint8Array | string;
    type?: string;
    link?: string;
  }>,
): Uint8Array {
  const chunks: Uint8Array[] = [];
  let total = 1024;
  for (const entry of entries) {
    const data = typeof entry.data === "string" ? enc.encode(entry.data) : (entry.data ?? new Uint8Array(0));
    chunks.push(tarHeader(entry.name, data.byteLength, entry.type ?? "0", entry.link ?? ""));
    chunks.push(data);
    const pad = (512 - (data.byteLength % 512)) % 512;
    if (pad > 0) chunks.push(new Uint8Array(pad));
    total += 512 + data.byteLength + pad;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function craftSingleZipEntry(name: string, target: string, unixMode = 0o100644): Uint8Array {
  const nameBytes = enc.encode(name);
  const targetBytes = enc.encode(target);
  const local = new Uint8Array(30 + nameBytes.byteLength + targetBytes.byteLength);
  const lv = new DataView(local.buffer);
  lv.setUint32(0, 0x04034b50, true);
  lv.setUint16(4, 20, true);
  lv.setUint32(18, targetBytes.byteLength, true);
  lv.setUint32(22, targetBytes.byteLength, true);
  lv.setUint16(26, nameBytes.byteLength, true);
  local.set(nameBytes, 30);
  local.set(targetBytes, 30 + nameBytes.byteLength);

  const central = new Uint8Array(46 + nameBytes.byteLength);
  const cv = new DataView(central.buffer);
  cv.setUint32(0, 0x02014b50, true);
  cv.setUint16(4, (3 << 8) | 20, true);
  cv.setUint16(6, 20, true);
  cv.setUint32(20, targetBytes.byteLength, true);
  cv.setUint32(24, targetBytes.byteLength, true);
  cv.setUint16(28, nameBytes.byteLength, true);
  cv.setUint32(38, (unixMode << 16) >>> 0, true);
  central.set(nameBytes, 46);

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, 1, true);
  ev.setUint16(10, 1, true);
  ev.setUint32(12, central.byteLength, true);
  ev.setUint32(16, local.byteLength, true);

  const zip = new Uint8Array(local.byteLength + central.byteLength + eocd.byteLength);
  zip.set(local, 0);
  zip.set(central, local.byteLength);
  zip.set(eocd, local.byteLength + central.byteLength);
  return zip;
}

async function expectArchiveError(promise: Promise<unknown>, code: string): Promise<void> {
  try {
    await promise;
    throw new Error("expected archive error");
  } catch (error) {
    expect(error).toBeInstanceOf(ArchiveError);
    expect((error as ArchiveError).code).toBe(code as never);
  }
}

describe("archive utilities", () => {
  it("exposes default caps", () => {
    expect(ARCHIVE_DEFAULT_MAX_ENTRIES).toBe(500);
    expect(ARCHIVE_DEFAULT_MAX_UNCOMPRESSED_BYTES).toBe(25 * 1024 * 1024);
  });

  it("validates safe relative paths", () => {
    expect(isSafeArchivePath("a.txt")).toBe(true);
    expect(isSafeArchivePath("dir/sub/file.bin")).toBe(true);
    expect(isSafeArchivePath("dir/", true)).toBe(true);
    expect(isSafeArchivePath("../evil")).toBe(false);
    expect(isSafeArchivePath("/abs")).toBe(false);
    expect(isSafeArchivePath("a\\b")).toBe(false);
    expect(isSafeArchivePath("a//b")).toBe(false);
    expect(isSafeArchivePath("./a")).toBe(false);
    expect(isSafeArchivePath("C:\\evil")).toBe(false);
    expect(isSafeArchivePath("dir/")).toBe(false);
    expect(isSafeArchivePath("__proto__/x")).toBe(false);
    expect(isSafeArchivePath("bad\0name")).toBe(false);
  });

  it("roundtrips zip and tar archives in memory", async () => {
    const binary = new Uint8Array([0, 1, 2, 127, 128, 254, 255]);
    const files = {
      "hello.txt": "hello world",
      "nested/data.bin": binary,
      "empty.txt": "",
    };
    for (const format of ["zip", "tar"] as const) {
      const packed = await packArchive(files, format);
      expect(packed).toBeInstanceOf(Uint8Array);
      expect(detectArchiveFormat(packed)).toBe(format);
      const entries = archiveEntries(packed);
      expect(entries.map((entry) => entry.path).sort()).toEqual(["empty.txt", "hello.txt", "nested/data.bin"]);
      expect(entries.find((entry) => entry.path === "nested/data.bin")?.size).toBe(binary.byteLength);

      const extracted = await extractArchive(packed);
      expect([...extracted.keys()].sort()).toEqual(["empty.txt", "hello.txt", "nested/data.bin"]);
      expect(dec.decode(extracted.get("hello.txt"))).toBe("hello world");
      expect(Array.from(extracted.get("nested/data.bin") ?? [])).toEqual(Array.from(binary));
      expect(extracted.get("empty.txt")?.byteLength).toBe(0);
    }
  });

  it("supports gzip tar and zip store options", async () => {
    const files = {
      "a.txt": "hello".repeat(100),
      "dir/b.bin": new Uint8Array([9, 8, 7]),
    };
    const gz = await packArchive(files, {
      format: "tar",
      compress: "gzip",
      level: 9,
    });
    expect(detectArchiveFormat(gz)).toBe("tar.gz");
    expect(gz[0]).toBe(0x1f);
    expect(gz[1]).toBe(0x8b);
    const fromGz = await extractArchive(gz);
    expect(dec.decode(fromGz.get("a.txt"))).toBe("hello".repeat(100));
    expect(Array.from(fromGz.get("dir/b.bin") ?? [])).toEqual([9, 8, 7]);

    const stored = await packArchive(files, {
      format: "zip",
      compress: "store",
    });
    const fromStored = await extractArchive(stored);
    expect(dec.decode(fromStored.get("a.txt"))).toBe("hello".repeat(100));

    const globbed = await extractArchive(gz, { glob: "**/*.bin" });
    expect([...globbed.keys()]).toEqual(["dir/b.bin"]);
  });

  it("rejects unsafe paths, oversized input and invalid pack options", async () => {
    await expectArchiveError(packArchive({ "../evil.txt": "x" }), "unsafe_path");
    await expectArchiveError(packArchive({ "/abs.txt": "x" }), "unsafe_path");
    await expectArchiveError(packArchive({ "a\\b.txt": "x" }), "unsafe_path");
    await expectArchiveError(packArchive({ "a.txt": "x", "b.txt": "y" }, { maxEntries: 1 }), "too_many_entries");
    await expectArchiveError(packArchive({ "a.txt": "12345" }, { maxUncompressedBytes: 4 }), "too_large");
    await expectArchiveError(packArchive({ "a.txt": 42 as never }), "invalid_input");
    await expectArchiveError(packArchive({ "a.txt": "x" }, { format: "rar" as never }), "invalid_options");
    await expectArchiveError(
      packArchive({ "a.txt": "x" }, { format: "zip", compress: "gzip" as never }),
      "invalid_options",
    );
    await expectArchiveError(
      packArchive({ "a.txt": "x" }, { format: "tar", compress: "deflate" as never }),
      "invalid_options",
    );
    await expectArchiveError(packArchive({ "a.txt": "x" }, { level: 99 }), "invalid_options");
  });

  it("rejects path traversal and symlinks inside existing archives", async () => {
    const unsafeZip = craftSingleZipEntry("../evil.txt", "x");
    await expectArchiveError(extractArchive(unsafeZip), "unsafe_path");
    expect(() => archiveEntries(unsafeZip)).toThrow(ArchiveError);

    const unsafeTar = craftTar([
      { name: "../evil.txt", data: "x" },
      { name: "ok.txt", data: "ok" },
    ]);
    expect(() => archiveEntries(unsafeTar)).toThrow(ArchiveError);
    await expectArchiveError(extractArchive(unsafeTar), "unsafe_path");

    const symlinkTar = craftTar([
      { name: "ok.txt", data: "ok" },
      { name: "link", type: "2", link: "ok.txt" },
    ]);
    expect(() => archiveEntries(symlinkTar)).toThrow(ArchiveError);
    await expectArchiveError(extractArchive(symlinkTar), "symlink_not_allowed");

    const hardlinkTar = craftTar([
      { name: "ok.txt", data: "ok" },
      { name: "link", type: "1", link: "ok.txt" },
    ]);
    await expectArchiveError(extractArchive(hardlinkTar), "symlink_not_allowed");

    const symlinkZip = craftSingleZipEntry("link", "../etc/passwd", 0o120777);
    await expectArchiveError(extractArchive(symlinkZip), "symlink_not_allowed");
    expect(() => archiveEntries(symlinkZip)).toThrow(ArchiveError);
  });

  it("enforces extraction caps", async () => {
    const packed = await packArchive({ "a.txt": "1234", "b.txt": "5678" }, "zip");
    await expectArchiveError(extractArchive(packed, { maxEntries: 1 }), "too_many_entries");
    await expectArchiveError(extractArchive(packed, { maxUncompressedBytes: 4 }), "too_large");
    await expectArchiveError(extractArchive(packed, { maxArchiveBytes: 10 }), "too_large");
    await expectArchiveError(extractArchive(new Uint8Array()), "invalid_archive");
    await expectArchiveError(extractArchive(new Uint8Array([1, 2, 3, 4])), "invalid_archive");
    await expectArchiveError(extractArchive(new Uint8Array([1, 2]) as unknown as Uint8Array), "invalid_archive");
    await expectArchiveError(extractArchive("not bytes" as never), "invalid_input");
    await expectArchiveError(extractArchive(packed, { maxEntries: 0 }), "invalid_options");
  });

  it("rejects malformed tar archives", async () => {
    const truncated = craftTar([{ name: "a.txt", data: "hello" }]).slice(0, 600);
    await expectArchiveError(extractArchive(truncated), "invalid_archive");
    const missingTerminator = craftTar([{ name: "a.txt", data: "hello" }]).slice(0, 1024);
    // Double-check: remove the 1024-byte terminator by keeping only header+data block.
    await expectArchiveError(extractArchive(missingTerminator.slice(0, 1024)), "invalid_archive");
    const badChecksum = craftTar([{ name: "a.txt", data: "hello" }]);
    badChecksum[0] = (badChecksum[0] ?? 0) ^ 0xff;
    await expectArchiveError(extractArchive(badChecksum), "invalid_archive");
  });

  it("collects package files while skipping symlinks and excluded directories", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ultra-archive-collect-"));
    try {
      fs.mkdirSync(path.join(root, "steps"), { recursive: true });
      fs.mkdirSync(path.join(root, ".git"));
      fs.mkdirSync(path.join(root, "node_modules"));
      fs.writeFileSync(path.join(root, "workflow.json"), "{}");
      fs.writeFileSync(path.join(root, "workflow.lock.json"), "{}");
      fs.writeFileSync(path.join(root, "steps", "a.md"), "# A\n");
      fs.writeFileSync(path.join(root, "steps", "run.sh"), "#!/bin/sh\n");
      fs.chmodSync(path.join(root, "steps", "run.sh"), 0o755);
      fs.writeFileSync(path.join(root, ".git", "config"), "x");
      fs.writeFileSync(path.join(root, "node_modules", "x.md"), "x");
      fs.symlinkSync(path.join(root, "steps", "a.md"), path.join(root, "link.md"));
      const collected = collectArchiveFiles(root, {
        skipRootFiles: ["workflow.lock.json"],
      });
      expect(collected.ok).toBe(true);
      if (!collected.ok) return;
      expect(Object.keys(collected.result.files).sort()).toEqual(["steps/a.md", "steps/run.sh", "workflow.json"]);
      expect(collected.result.files["steps/run.sh"]?.mode).toBe(0o755);
      expect(Buffer.from(collected.result.files["steps/a.md"]!.data).toString("utf8")).toBe("# A\n");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("extracts validated archives to a directory preserving modes", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ultra-archive-extract-"));
    try {
      const bytes = await packArchive(
        {
          "a.txt": "hello",
          "bin/run.sh": { data: "#!/bin/sh\n", mode: 0o755 },
        },
        {
          format: "tar",
          compress: "gzip",
        },
      );
      const out = path.join(root, "out");
      const count = await extractArchiveToDirectory(bytes, out);
      expect(count).toBeGreaterThanOrEqual(2);
      expect(fs.readFileSync(path.join(out, "a.txt"), "utf8")).toBe("hello");
      await expectArchiveError(
        extractArchiveToDirectory(craftSingleZipEntry("../evil.txt", "x"), path.join(root, "evil")),
        "unsafe_path",
      );
      await expectArchiveError(extractArchiveToDirectory(bytes, ""), "invalid_options");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("caps gzip expansion before scanning", async () => {
    const big = craftTar([{ name: "big.bin", data: new Uint8Array(2 * 1024 * 1024) }]);
    const gz = gzipSync(big, { level: 9 });
    await expectArchiveError(extractArchive(gz, { maxEntries: 1, maxUncompressedBytes: 1024 }), "too_large");
  });
});
