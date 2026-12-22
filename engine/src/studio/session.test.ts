import { describe, expect, it } from "vitest";
import { stripAnsi, studioInstruction, targetChanged } from "./session";

describe("studio session helpers", () => {
  it("stats a target only when mtime or size changed", () => {
    expect(targetChanged(null, null)).toBe(false);
    expect(targetChanged(null, { mtimeMs: 1, size: 2 })).toBe(true);
    expect(targetChanged({ mtimeMs: 1, size: 2 }, { mtimeMs: 1, size: 2 })).toBe(false);
    expect(targetChanged({ mtimeMs: 1, size: 2 }, { mtimeMs: 3, size: 2 })).toBe(true);
  });

  it("names the target and does not tell the CLI to write any other file", () => {
    const text = studioInstruction({
      target: "agent-1.md",
      document: "# Agent\n",
      files: [{ path: "skills/voice.md", text: "voice" }],
      memory: [],
      instruction: "shorten the opening",
    });
    expect(text).toContain("Edit only agent-1.md");
    expect(text).toContain("Do not write any other file");
    expect(text).toContain("# Agent");
    expect(text).toContain("skills/voice.md");
    expect(text).toContain("Memory:\n(none)");
    expect(text).toContain("shorten the opening");
  });

  it("strips ANSI for the transcript", () => {
    expect(stripAnsi("\u001b[31mready\u001b[0m")).toBe("ready");
  });
});
