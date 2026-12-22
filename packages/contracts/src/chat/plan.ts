import { Value } from "@sinclair/typebox/value";
import { Type, type Static } from "@sinclair/typebox";
import { AgentKind } from "../contracts/graph";

const ChatAgent = Type.Object(
  {
    label: Type.String({ minLength: 1, maxLength: 80 }),
    purpose: Type.String({ maxLength: 240 }),
    body: Type.String({ minLength: 1, maxLength: 100_000 }),
    harness: Type.Optional(AgentKind),
  },
  { additionalProperties: false },
);

const ChatDoc = Type.Object(
  {
    path: Type.String({ minLength: 1, maxLength: 240 }),
    body: Type.String({ minLength: 1, maxLength: 100_000 }),
    label: Type.String({ minLength: 1, maxLength: 80 }),
  },
  { additionalProperties: false },
);

export const ChatPlanSchema = Type.Object(
  {
    reply: Type.String({ minLength: 1, maxLength: 2_000 }),
    clear: Type.Optional(Type.Boolean()),
    agents: Type.Optional(Type.Array(ChatAgent, { maxItems: 8 })),
    docs: Type.Optional(Type.Array(ChatDoc, { maxItems: 4 })),
    follows: Type.Optional(
      Type.Array(Type.String({ minLength: 1, maxLength: 200 }), {
        maxItems: 3,
      }),
    ),
  },
  { additionalProperties: false },
);

export type ChatPlan = {
  reply: string;
  clear: boolean;
  agents: Static<typeof ChatAgent>[];
  docs: Static<typeof ChatDoc>[];
  follows: string[];
};

export function isRunRequest(text: string): boolean {
  return /\b(run it|start the run|run the graph|run this)\b/i.test(text.trim());
}

export function chatStatus(text: string): string {
  const raw = text.trim().toLowerCase();
  if (/\bstart over\b|\breplace the\b|\bclear the (canvas|graph)\b/.test(raw)) return "Starting over…";
  if (/\badd a\b/.test(raw) && /\bdoc\b/.test(raw)) return "Adding the doc…";
  if (/\b(rewrite|update|change|tighten)\b/.test(raw)) return "Rewriting the agent…";
  if (/\bworkflow\b/.test(raw)) return "Laying down the workflow…";
  return "Reading the graph…";
}

function extractObject(text: string): unknown {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    /* the model may wrap the object in a sentence */
  }
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(trimmed.slice(start, end + 1));
  } catch {
    return null;
  }
}

/** One plan object, or null when the reply is not that object. */
export function parseChatPlan(text: string): ChatPlan | null {
  const raw = extractObject(text);
  if (!Value.Check(ChatPlanSchema, raw)) return null;
  return {
    reply: raw.reply,
    clear: raw.clear === true,
    agents: raw.agents ?? [],
    docs: raw.docs ?? [],
    follows: raw.follows ?? [],
  };
}
