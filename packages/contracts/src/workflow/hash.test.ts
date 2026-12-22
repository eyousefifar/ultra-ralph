import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { hashFileMap, irHash, sha256Bytes, sha256File, sha256Text, stableJson } from "./hash";

describe("stable hashing", () => {
  it("normalizes object key order while preserving array order", () => {
    const first = { b: 1, a: [2, { d: 4, c: 3 }] };
    const second = { a: [2, { c: 3, d: 4 }], b: 1 };
    expect(stableJson(first)).toBe(stableJson(second));
    expect(stableJson([2, 1])).not.toBe(stableJson([1, 2]));
  });

  it("serializes undefined and non-finite values like JSON", () => {
    expect(stableJson({ a: 1, skipped: undefined })).toBe('{"a":1}');
    expect(stableJson([1, undefined, Number.NaN])).toBe("[1,null,null]");
  });

  it("hashes the known sha256 vector", () => {
    expect(sha256Bytes(Buffer.from("abc"))).toBe(
      "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(sha256Text("abc")).toBe(sha256Bytes(Buffer.from("abc")));
  });

  it("hashes file bytes", () => {
    const file = path.resolve(process.cwd(), "fixtures/workflows/hello/workflow.json");
    expect(sha256File(file)).toBe(sha256Text(fs.readFileSync(file, "utf8")));
  });

  it("hashes a package file map in sorted order", () => {
    const hashes = hashFileMap(
      new Map([
        ["steps/b.md", Buffer.from("b")],
        ["workflow.json", Buffer.from("a")],
      ]),
    );
    expect(Object.keys(hashes)).toEqual(["steps/b.md", "workflow.json"]);
    expect(hashes["workflow.json"]).toBe(sha256Text("a"));
  });

  it("produces the same IR hash for reordered keys", () => {
    expect(irHash({ steps: [], entry: "a" })).toBe(irHash({ entry: "a", steps: [] }));
    expect(irHash({ steps: [] })).toMatch(/^sha256:[a-f0-9]{64}$/);
  });
});
