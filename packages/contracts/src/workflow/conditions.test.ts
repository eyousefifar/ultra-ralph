import { describe, expect, it } from "vitest";
import type { ConditionT } from "../contracts/workflow";
import { evaluateCondition } from "./conditions";

const artifacts = {
  review: {
    decision: "approve",
    score: 8,
    tags: ["desktop", "mobile"],
    nested: { ok: true },
    title: "Hello world",
    zero: 0,
  },
};

function condition(op: ConditionT["op"], artifactPath = "decision", value?: unknown): ConditionT {
  return value === undefined
    ? { artifact: "review", path: artifactPath, op }
    : { artifact: "review", path: artifactPath, op, value };
}

describe("condition evaluation", () => {
  it("evaluates equality, inequality, and nested paths", () => {
    expect(evaluateCondition(condition("eq", "decision", "approve"), artifacts)).toBe(true);
    expect(evaluateCondition(condition("ne", "decision", "reject"), artifacts)).toBe(true);
    expect(evaluateCondition(condition("eq", "nested.ok", true), artifacts)).toBe(true);
    expect(evaluateCondition(condition("eq", "nested.ok", false), artifacts)).toBe(false);
  });

  it("evaluates numeric comparisons only for numbers", () => {
    expect(evaluateCondition(condition("gt", "score", 7), artifacts)).toBe(true);
    expect(evaluateCondition(condition("gte", "score", 8), artifacts)).toBe(true);
    expect(evaluateCondition(condition("lt", "score", 8), artifacts)).toBe(false);
    expect(evaluateCondition(condition("lte", "zero", 0), artifacts)).toBe(true);
    expect(evaluateCondition(condition("gt", "decision", 0), artifacts)).toBe(false);
  });

  it("evaluates membership, existence, and regex matches", () => {
    expect(evaluateCondition(condition("in", "decision", ["approve", "revise"]), artifacts)).toBe(true);
    expect(evaluateCondition(condition("in", "decision", ["reject"]), artifacts)).toBe(false);
    expect(evaluateCondition(condition("exists", "nested.ok"), artifacts)).toBe(true);
    expect(evaluateCondition(condition("exists", "nested.missing"), artifacts)).toBe(false);
    expect(evaluateCondition(condition("matches", "title", "^Hello"), artifacts)).toBe(true);
    expect(evaluateCondition(condition("matches", "title", "goodbye"), artifacts)).toBe(false);
  });

  it("returns false for missing artifacts, missing paths, and invalid patterns", () => {
    const missing = {
      artifact: "unknown",
      path: "decision",
      op: "exists" as const,
    };
    expect(evaluateCondition(missing, artifacts)).toBe(false);
    expect(evaluateCondition(condition("eq", "missing", "x"), artifacts)).toBe(false);
    expect(evaluateCondition(condition("matches", "title", "("), artifacts)).toBe(false);
    expect(evaluateCondition(condition("in", "decision", "approve"), artifacts)).toBe(false);
  });

  it("never evaluates the value as code", () => {
    expect(evaluateCondition(condition("eq", "title", "process.exit(1)"), artifacts)).toBe(false);
    expect(evaluateCondition(condition("eq", "title", "Hello world"), artifacts)).toBe(true);
  });
});
