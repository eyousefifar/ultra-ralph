import { describe, expect, it } from "bun:test";
import {
  DIFF_DEFAULT_MAX_INPUT_BYTES,
  DIFF_DEFAULT_MAX_OUTPUT_BYTES,
  DIFF_TRUNCATION_MARKER,
  DiffError,
  applyUnifiedPatch,
  diffForCheck,
  parseUnifiedPatch,
  textsEqual,
  unifiedDiff,
} from "./diff";

describe("diff utilities", () => {
  it("exposes default caps", () => {
    expect(DIFF_DEFAULT_MAX_INPUT_BYTES).toBe(1024 * 1024);
    expect(DIFF_DEFAULT_MAX_OUTPUT_BYTES).toBe(256 * 1024);
  });

  it("checks equality with optional Bun.diff ignore flags", () => {
    expect(textsEqual("same\n", "same\n")).toBe(true);
    expect(textsEqual("same\n", "different\n")).toBe(false);
    expect(textsEqual("A  \n", "a\n", { ignoreCase: true, ignoreWhitespace: true })).toBe(true);
    expect(textsEqual("a\r\n", "a\n", { stripTrailingCr: true })).toBe(true);
    expect(textsEqual("a\r\n", "a\n")).toBe(false);
    expect(() => textsEqual("a".repeat(11), "b", { maxInputBytes: 10 })).toThrow(DiffError);
  });

  it("produces unified diffs with expected/actual names by default", () => {
    expect(unifiedDiff("a\n", "a\n")).toBe("");
    const patch = unifiedDiff("a\nb\n", "a\nc\n");
    expect(patch).toContain("--- expected");
    expect(patch).toContain("+++ actual");
    expect(patch).toContain("@@ -1,2 +1,2 @@");
    expect(patch).toContain("-b");
    expect(patch).toContain("+c");

    const named = unifiedDiff("1\n2\n3\n4\n5\n", "1\n2\nX\n4\n5\n", {
      oldFileName: "a/file",
      newFileName: "b/file",
      context: 0,
    });
    expect(named).toContain("--- a/file");
    expect(named).toContain("+++ b/file");
    expect(named).toContain("@@");
    expect(named).not.toContain(" 3");
  });

  it("returns typed check results and truncates large output", () => {
    const equal = diffForCheck("same", "same");
    expect(equal).toEqual({
      ok: true,
      equal: true,
      diff: "",
      additions: 0,
      removals: 0,
      truncated: false,
    });

    const different = diffForCheck("keep\nold\n", "keep\nnew\n");
    expect(different.ok).toBe(true);
    if (!different.ok) throw new Error("expected ok diff");
    expect(different.equal).toBe(false);
    expect(different.additions).toBe(1);
    expect(different.removals).toBe(1);
    expect(different.truncated).toBe(false);
    expect(different.diff).toContain("-old");
    expect(different.diff).toContain("+new");

    const bigOld = Array.from({ length: 400 }, (_, i) => `old line ${i}`).join("\n");
    const bigNew = Array.from({ length: 400 }, (_, i) => `new line ${i}`).join("\n");
    const truncated = diffForCheck(bigOld, bigNew, { maxOutputBytes: 120 });
    expect(truncated.ok).toBe(true);
    if (!truncated.ok) throw new Error("expected ok diff");
    expect(truncated.truncated).toBe(true);
    expect(truncated.diff.endsWith(DIFF_TRUNCATION_MARKER)).toBe(true);
    expect(Buffer.byteLength(truncated.diff, "utf8")).toBeLessThanOrEqual(120);

    expect(() => unifiedDiff(bigOld, bigNew, { maxOutputBytes: 120 })).toThrow(DiffError);
    try {
      unifiedDiff(bigOld, bigNew, { maxOutputBytes: 120 });
    } catch (error) {
      expect((error as DiffError).code).toBe("output_too_large");
    }
  });

  it("caps inputs and reports errors without throwing in diffForCheck", () => {
    const large = "x".repeat(101);
    const result = diffForCheck(large, "x", { maxInputBytes: 100 });
    expect(result).toEqual({
      ok: false,
      code: "input_too_large",
      message: expect.stringContaining("input cap"),
    });
    expect(() => unifiedDiff(large, "x", { maxInputBytes: 100 })).toThrow(DiffError);
    expect(() => unifiedDiff(42 as never, "x")).toThrow(DiffError);
    expect(() => unifiedDiff("a", "b", { context: -1 })).toThrow(DiffError);
    expect(() => unifiedDiff("a", "b", { maxInputBytes: 0 })).toThrow(DiffError);

    const limited = diffForCheck("a\n", "b\n", { maxEditLength: 0 });
    expect(limited).toEqual({
      ok: false,
      code: "diff_too_large",
      message: expect.stringContaining("maxEditLength"),
    });
  });

  it("parses and applies unified patches with caps", () => {
    const source = "one\ntwo\nthree\n";
    const patch = unifiedDiff(source, "one\nTWO\nthree\n", {
      oldFileName: "f.txt",
    });
    const parsed = parseUnifiedPatch(patch);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.oldFileName).toBe("f.txt");
    expect(parsed[0]?.hunks).toHaveLength(1);
    expect(applyUnifiedPatch(source, patch)).toBe("one\nTWO\nthree\n");
    expect(applyUnifiedPatch(source, parsed[0]!)).toBe("one\nTWO\nthree\n");
    expect(applyUnifiedPatch(source, parsed[0]!.hunks)).toBe("one\nTWO\nthree\n");

    expect(() => parseUnifiedPatch("not a patch at all", { maxInputBytes: 5 })).toThrow(DiffError);
    try {
      parseUnifiedPatch("not a patch at all", { maxInputBytes: 5 });
    } catch (error) {
      expect((error as DiffError).code).toBe("input_too_large");
    }

    const malformed = "--- a\n+++ b\n@@ -1,1 +1,1 @@\n-x\n";
    expect(() => parseUnifiedPatch(malformed)).toThrow(DiffError);

    expect(() => applyUnifiedPatch("different\n", patch)).toThrow(DiffError);
    try {
      applyUnifiedPatch("different\n", patch);
    } catch (error) {
      expect((error as DiffError).code).toBe("patch_does_not_apply");
    }
    expect(() => applyUnifiedPatch("a", "garbage patch")).toThrow(DiffError);
  });
});
