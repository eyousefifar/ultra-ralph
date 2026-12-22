/** The object `parseChatPlan` accepts. Grok chat is constrained to this shape. */
export const CHAT_PLAN_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["reply"],
  properties: {
    reply: { type: "string", minLength: 1, maxLength: 2_000 },
    clear: { type: "boolean" },
    agents: {
      type: "array",
      maxItems: 8,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["label", "purpose", "body"],
        properties: {
          label: { type: "string", minLength: 1, maxLength: 80 },
          purpose: { type: "string", maxLength: 240 },
          body: { type: "string", minLength: 1, maxLength: 100_000 },
          harness: {
            type: "string",
            enum: ["zcode", "codex", "claude", "gemini", "grok", "omp"],
          },
        },
      },
    },
    docs: {
      type: "array",
      maxItems: 4,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["path", "body", "label"],
        properties: {
          path: { type: "string", minLength: 1, maxLength: 240 },
          body: { type: "string", minLength: 1, maxLength: 100_000 },
          label: { type: "string", minLength: 1, maxLength: 80 },
        },
      },
    },
    follows: {
      type: "array",
      maxItems: 3,
      items: { type: "string", minLength: 1, maxLength: 200 },
    },
  },
} as const;

/**
 * One-shot Grok prints an envelope. The plan is `structuredOutput`.
 * A plain reply is returned unchanged so the chat can show it and write nothing.
 */
export function planTextFromGrok(stdout: string): string {
  const trimmed = stdout.trim();
  if (trimmed === "") return "";
  try {
    const envelope = JSON.parse(trimmed) as {
      structuredOutput?: unknown;
      text?: unknown;
    };
    if (envelope && typeof envelope === "object") {
      if (envelope.structuredOutput && typeof envelope.structuredOutput === "object")
        return JSON.stringify(envelope.structuredOutput);
      if (typeof envelope.text === "string" && envelope.text.trim() !== "") return envelope.text;
    }
  } catch {
    /* the CLI printed the plan, or a sentence, with no envelope */
  }
  return trimmed;
}

/** Args for `grok --prompt-file`. No tools, one turn, JSON matching the plan schema. */
export function grokPlanArgs(promptFile: string, model = ""): string[] {
  return [
    "--prompt-file",
    promptFile,
    "--json-schema",
    JSON.stringify(CHAT_PLAN_SCHEMA),
    "--max-turns",
    "1",
    "--permission-mode",
    "dontAsk",
    "--no-plan",
    "--verbatim",
    "--disable-web-search",
    "--output-format",
    "json",
    ...(model.trim() === "" ? [] : ["--model", model.trim()]),
  ];
}
