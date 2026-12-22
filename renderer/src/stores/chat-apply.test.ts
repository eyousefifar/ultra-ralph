import { describe, expect, it } from "vitest";
import { hashPromptText } from "@shared/contracts/prompt";
import type { StudioFileT } from "@shared/contracts/studio";
import { agentRunPrompt } from "@shared/run-host/agent-prompt";
import type { ChatPlan } from "@shared/chat/plan";
import { undo } from "./graph-history";
import type { GraphEditState } from "./graph-model";
import { commitChatPlan } from "./chat-apply";

function blank(): GraphEditState {
  return {
    nodes: new Map(),
    edges: new Map(),
    order: [],
    name: "notes",
    authoredVersion: 0,
    selectedNodeIds: [],
    selectedEdgeIds: [],
    lastError: "",
    past: [],
    future: [],
    clip: null,
    dragSnap: null,
    applying: false,
    linking: false,
    connectSuppressed: false,
  };
}

function pinOf(text: string): { version: number; hash: string } {
  const body = text.endsWith("\n") ? text : `${text}\n`;
  return { version: 1, hash: hashPromptText(body) };
}

function plan(partial: Partial<ChatPlan> & Pick<ChatPlan, "reply">): ChatPlan {
  return { clear: false, agents: [], docs: [], follows: [], ...partial };
}

describe("commitChatPlan", () => {
  it("lays down two agents in one history step and pins a runnable procedure", () => {
    const state = blank();
    state.nodes.set("node-draft", {
      id: "node-draft",
      label: "Draft",
      agent: "claude",
      model: "",
      md: "draft.md",
      purpose: "Write.",
      position: { x: 12, y: 80 },
    });
    state.order.push("node-draft");
    const pinned = new Map<string, string>();
    const result = commitChatPlan(
      state,
      plan({
        reply: "Laid down Researcher and Checker.",
        agents: [
          {
            label: "Researcher",
            purpose: "Read the brief.",
            body: "# Researcher\n\nRead the brief.\n",
          },
          {
            label: "Checker",
            purpose: "Say whether it holds.",
            body: "# Checker\n\nSay whether it holds.\n",
          },
        ],
      }),
      {
        harness: "grok",
        pin: (id, body) => {
          pinned.set(id, body);
          return pinOf(body);
        },
      },
    );
    expect(state.past).toHaveLength(1);
    expect(state.order).toEqual([
      "node-draft",
      expect.stringMatching(/^node-new-/),
      expect.stringMatching(/^node-new-/),
    ]);
    const created = state.order.slice(1).map((id) => state.nodes.get(id)!);
    expect(created.map((node) => node.md)).toEqual(["researcher.md", "checker.md"]);
    expect(created[0]?.position).toEqual({ x: 12, y: 230 });
    expect(created[1]?.position).toEqual({ x: 212, y: 230 });
    expect(state.nodes.get("node-draft")?.position).toEqual({ x: 12, y: 80 });
    expect([...state.edges.values()].map((edge) => [edge.source, edge.target])).toEqual([
      [created[0]?.id, created[1]?.id],
    ]);
    const researcher = created[0]!;
    const studio: StudioFileT = {
      version: 1,
      agents: {
        [researcher.id]: {
          selected: 2,
          versions: [
            {
              version: 1,
              label: "frozen",
              hash: researcher.promptRef!.hash,
              text: pinned.get(researcher.id)!,
              createdAt: 0,
            },
            {
              version: 2,
              label: "draft",
              hash: researcher.promptRef!.hash,
              text: pinned.get(researcher.id)!,
              createdAt: 0,
            },
          ],
        },
      },
    };
    expect(agentRunPrompt(researcher, studio, () => "")).toContain("Read the brief.");
    expect(result.cards.some((card) => card.title === "Registered in order")).toBe(true);
    undo(state);
    expect(state.order).toEqual(["node-draft"]);
  });

  it("uses a free filename, lists a cite doc, and does not write a skill", () => {
    const state = blank();
    state.nodes.set("node-draft", {
      id: "node-draft",
      label: "Draft",
      agent: "grok",
      model: "",
      md: "draft.md",
      purpose: "Write.",
      position: { x: 12, y: 80 },
    });
    state.order.push("node-draft");
    const result = commitChatPlan(
      state,
      plan({
        reply: "Updated Draft.",
        agents: [
          {
            label: "Draft",
            purpose: "Write the post.",
            body: "# Draft\n\nWrite the post.\n",
          },
        ],
        docs: [
          {
            path: "docs/cite.md",
            body: "# Cite format\n\nEvery cite is a link and an id.\n",
            label: "Draft",
          },
          {
            path: "skills/pdf.md",
            body: "# pdf\n\nDo not write this.\n",
            label: "Draft",
          },
        ],
      }),
      {
        harness: "grok",
        pin: (_id, body) => pinOf(body),
      },
    );
    const draft = result.writes.find((write) => write.path === "draft.md");
    expect(draft?.text).toContain("## Reads");
    expect(draft?.text).toContain("- docs/cite.md");
    expect(draft?.text).not.toContain("skills/pdf.md");
    expect(result.writes.map((write) => write.path).sort()).toEqual(["docs/cite.md", "draft.md"]);
    expect(state.nodes.get("node-draft")?.position).toEqual({ x: 12, y: 80 });
    expect(state.past).toHaveLength(1);
  });
});
