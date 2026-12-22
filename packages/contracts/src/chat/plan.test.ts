import { describe, expect, it } from "vitest";
import { CHAT_RULES, chatPrompt } from "./prompt";
import { chatStatus, isRunRequest, parseChatPlan } from "./plan";

describe("parseChatPlan", () => {
  it("accepts a plan and fills the optional lists", () => {
    const plan = parseChatPlan(
      '{"reply":"Laid down Researcher.","agents":[{"label":"Researcher","purpose":"Read.","body":"# Researcher\\n"}]}',
    );
    expect(plan?.reply).toBe("Laid down Researcher.");
    expect(plan?.agents).toHaveLength(1);
    expect(plan?.clear).toBe(false);
    expect(plan?.docs).toEqual([]);
  });

  it("reads a JSON object wrapped in a sentence", () => {
    const plan = parseChatPlan(
      'Here you go {"reply":"The canvas has 2 agents.","follows":["Explain this flow."]} thanks',
    );
    expect(plan?.reply).toBe("The canvas has 2 agents.");
    expect(plan?.follows).toEqual(["Explain this flow."]);
  });

  it("rejects an extra field and a ninth agent", () => {
    expect(parseChatPlan('{"reply":"No.","note":"x"}')).toBeNull();
    const agents = Array.from({ length: 9 }, (_, i) => ({
      label: `A${i}`,
      purpose: "Do it.",
      body: "# A\n",
    }));
    expect(parseChatPlan(JSON.stringify({ reply: "Too many.", agents }))).toBeNull();
  });
});

describe("run and status", () => {
  it("treats run phrases as a local refusal", () => {
    expect(isRunRequest("Please run it")).toBe(true);
    expect(isRunRequest("run the graph now")).toBe(true);
    expect(isRunRequest("explain this flow")).toBe(false);
  });

  it("names the wait copy from the sentence", () => {
    expect(chatStatus("Make a workflow for a post")).toBe("Laying down the workflow…");
    expect(chatStatus("Rewrite Checker so it rejects bare urls")).toBe("Rewriting the agent…");
    expect(chatStatus("What does this do?")).toBe("Reading the graph…");
  });
});

describe("chat prompt", () => {
  it("tells the harness not to call the next agent", () => {
    expect(CHAT_RULES).toContain("Do not tell an agent to call the next agent");
    const prompt = chatPrompt({
      kind: "chat-start",
      agent: "grok",
      text: "Explain this flow.",
      snapshot: {
        graph: "notes.graph",
        agents: [],
        edges: [],
        order: [],
        memory: "not connected",
        run: "idle",
      },
      pins: [],
    });
    expect(prompt).toContain("Do not paste a transcript");
    expect(prompt).toContain("Explain this flow.");
  });
});
