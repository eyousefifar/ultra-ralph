import { describe, expect, it } from "vitest";
import {
  ARTIFACT_TEXT_BUDGET,
  FEEDBACK_BYTE_BUDGET,
  type PromptSpec,
  assemblePrompt,
  clipText,
  clipUtf8,
} from "./prompt";

function spec(overrides: Partial<PromptSpec> = {}): PromptSpec {
  return {
    step: {
      id: "design",
      title: "Design the page",
      type: "agent",
      role: "You are a product designer.",
      objective: "Produce one reviewable design.",
    },
    procedure: "Follow the house style.\n\n## Reads\n- brand.md",
    inputs: [
      {
        name: "brief",
        mediaType: "text/markdown",
        path: "inputs/brief.md",
        text: "A short brief.",
      },
      {
        name: "logo",
        mediaType: "image/png",
        path: "inputs/logo.png",
        bytes: 2048,
      },
    ],
    outputs: [
      {
        name: "design",
        mediaType: "application/json",
        path: "design.json",
        schema: "schemas/design.json",
      },
    ],
    checks: [
      {
        id: "schema",
        summary: "The design matches its schema.",
        blocking: true,
      },
    ],
    tools: [{ id: "browser", kind: "host", description: "Preview the page." }],
    constraints: ["No external fonts."],
    memory: [{ name: "brand", text: "Blue is primary." }],
    ...overrides,
  };
}

describe("prompt assembly", () => {
  it("emits sections in the documented order", () => {
    const prompt = assemblePrompt(spec());
    const headings = [
      "## Role",
      "## Objective",
      "## Inputs",
      "## Procedure",
      "## Tools",
      "## Acceptance",
      "## Constraints",
      "## Memory",
    ];
    const positions = headings.map((heading) => prompt.indexOf(heading));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  });

  it("inlines text artifacts, keeps binary paths, and states the acceptance contract", () => {
    const prompt = assemblePrompt(spec());
    expect(prompt).toContain("A short brief.");
    expect(prompt).toContain("inputs/logo.png");
    expect(prompt).toContain("2048 bytes");
    expect(prompt).toContain("design.json");
    expect(prompt).toContain("schemas/design.json");
    expect(prompt).toContain("`schema` (blocking)");
    expect(prompt).toContain("No external fonts.");
  });

  it("never clips acceptance paths or check criteria", () => {
    const prompt = assemblePrompt(
      spec({
        inputs: [
          {
            name: "brief",
            mediaType: "text/markdown",
            path: "inputs/brief.md",
            text: "x".repeat(100_000),
          },
        ],
      }),
    );
    expect(prompt).toContain("… [truncated]");
    expect(prompt).toContain("schemas/design.json");
    expect(prompt).toContain("The design matches its schema.");
    expect(prompt).not.toContain("x".repeat(ARTIFACT_TEXT_BUDGET + 1));
  });

  it("includes bounded retry feedback and no transcript", () => {
    const prompt = assemblePrompt(
      spec({
        retry: {
          attempt: 2,
          checkId: "schema",
          message: "The output was not valid JSON.",
          detail: "d".repeat(20_000),
        },
      }),
    );
    expect(prompt).toContain("## Retry feedback");
    expect(prompt).toContain("Check `schema` failed");
    expect(prompt).toContain("… [truncated]");
    expect(prompt).not.toContain("TRANSCRIPT");
    expect(Buffer.byteLength(prompt, "utf8")).toBeLessThan(20_000);
  });

  it("is deterministic", () => {
    expect(assemblePrompt(spec())).toBe(assemblePrompt(spec()));
    expect(assemblePrompt(spec({ retry: undefined }))).not.toContain("## Retry feedback");
  });

  it("clips text and UTF-8 within the requested bound", () => {
    expect(clipText("abcdef", 4)).toHaveLength(4);
    expect(clipText("abcdef", 100)).toBe("abcdef");
    expect(clipText("abcdef", 0)).toBe("");
    const clipped = clipUtf8("é".repeat(100), 40);
    expect(Buffer.byteLength(clipped, "utf8")).toBeLessThanOrEqual(40);
    expect(clipUtf8("abc", 8)).toBe("abc");
    expect(clipUtf8("abcdef", 3)).toHaveLength(3);
    expect(FEEDBACK_BYTE_BUDGET).toBe(8_000);
  });
});
