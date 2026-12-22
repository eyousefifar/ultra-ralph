import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import type { HandoffFrame } from "./run-engine-types";
import { handoffText } from "./handoff-copy";

export const MockScript = Type.Object(
  {
    version: Type.Literal(1),
    mode: Type.Union([
      Type.Literal("walk"),
      Type.Literal("checker-failed"),
      Type.Literal("finished"),
      Type.Literal("slow"),
    ]),
    afterMs: Type.Optional(Type.Integer({ minimum: 0, maximum: 60_000 })),
  },
  { additionalProperties: false },
);

export type MockScriptT = Static<typeof MockScript>;

export interface ScheduleNode {
  id: string;
  label: string;
}

export function loadMockScript(raw: unknown): MockScriptT {
  if (!Value.Check(MockScript, raw)) throw new Error("mock script does not match the handoff fixture");
  return raw;
}

function row(
  node: ScheduleNode,
  status: HandoffFrame["nodes"][number]["status"],
  checkerFailed = false,
): HandoffFrame["nodes"][number] {
  const text = handoffText(node.id, node.label, status, checkerFailed && status === "failed");
  return { id: node.id, status, sentence: text.sentence, body: text.body };
}

function checkerIndex(nodes: readonly ScheduleNode[]): number {
  const found = nodes.findIndex((node) => node.label.trim().toLowerCase() === "checker" || node.id === "node-checker");
  return found >= 0 ? found : nodes.length - 1;
}

/** Happy walk, checker-failed, finished, or a slow one-agent hold. */
export function framesFor(script: MockScriptT, nodes: readonly ScheduleNode[]): HandoffFrame[] {
  if (nodes.length === 0) return [{ nodes: [], settle: { status: "ok", phase: "finished" } }];
  if (script.mode === "finished") {
    return [
      {
        nodes: nodes.map((node) => row(node, "ok")),
        settle: { status: "ok", phase: "finished" },
      },
    ];
  }
  if (script.mode === "slow") {
    const first = nodes[0]!;
    const rest = nodes.slice(1);
    return [
      {
        nodes: [row(first, "running"), ...rest.map((node) => row(node, "queued"))],
      },
      {
        nodes: nodes.map((node, index) => row(node, index === 0 ? "ok" : "queued")),
        settle: { status: "ok", phase: "finished" },
      },
    ];
  }
  if (script.mode === "checker-failed") {
    const at = checkerIndex(nodes);
    return [
      {
        nodes: nodes.map((node, index) => {
          if (index < at) return row(node, "ok");
          if (index === at) return row(node, "failed", true);
          if (node.label.trim().toLowerCase() === "publish" || node.id === "node-publish") return row(node, "skipped");
          return row(node, "queued");
        }),
        settle: { status: "failed", phase: "checker-failed" },
      },
    ];
  }
  const frames: HandoffFrame[] = [];
  for (let i = 0; i < nodes.length; i += 1) {
    frames.push({
      nodes: nodes.map((node, index) => row(node, index < i ? "ok" : index === i ? "running" : "queued")),
    });
  }
  frames.push({
    nodes: nodes.map((node) => row(node, "ok")),
    settle: { status: "ok", phase: "finished" },
  });
  return frames;
}
