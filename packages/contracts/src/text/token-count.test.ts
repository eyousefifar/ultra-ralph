import { describe, expect, it } from "vitest";
import { countTokens } from "./token-count";

describe("countTokens", () => {
  it("is 0 for empty text and rounds up a partial token", () => {
    expect(countTokens("")).toBe(0);
    expect(countTokens("abcd")).toBe(1);
    expect(countTokens("abcde")).toBe(2);
    expect(countTokens("a\nb\nc\nd")).toBe(2);
  });
});
