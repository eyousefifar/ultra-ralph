import { describe, expect, it } from "vitest";
import { grokPlanArgs, planTextFromGrok } from "./grok-plan";

describe("grok plan output", () => {
  it("reads structuredOutput and leaves a sentence alone", () => {
    const plan = planTextFromGrok(
      JSON.stringify({
        text: '{"reply":"Laid down."}',
        structuredOutput: {
          reply: "Laid down.",
          agents: [{ label: "Idea", purpose: "Write.", body: "# Idea\n" }],
        },
      }),
    );
    expect(JSON.parse(plan).reply).toBe("Laid down.");
    expect(planTextFromGrok("I could not read a plan.")).toBe("I could not read a plan.");
  });

  it("asks for one turn and the plan schema", () => {
    const args = grokPlanArgs("/tmp/prompt.txt");
    expect(args).toContain("--prompt-file");
    expect(args).toContain("--max-turns");
    expect(args).toContain("1");
    expect(args).toContain("--json-schema");
    expect(args.join(" ")).toContain('"reply"');
    expect(args).toContain("dontAsk");
    expect(args).not.toContain("bypassPermissions");
    expect(grokPlanArgs("/tmp/prompt.txt", "grok-4.7")).toEqual([...args, "--model", "grok-4.7"]);
  });
});
