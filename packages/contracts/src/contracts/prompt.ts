import { Type, type Static } from "@sinclair/typebox";

export const PromptVersionLabel = Type.Union([Type.Literal("draft"), Type.Literal("frozen"), Type.Literal("archived")]);

export const PromptVersion = Type.Object(
  {
    version: Type.Integer({ minimum: 1 }),
    label: PromptVersionLabel,
    /** 7-hex content hash (design status strip: "hash p3f9c1"). */
    hash: Type.String({ pattern: "^[a-f0-9]{7}$" }),
    text: Type.String({ minLength: 1, maxLength: 100_000 }),
    createdAt: Type.Integer({ minimum: 0 }),
  },
  { additionalProperties: false },
);

/** Canvas pin. The version rows live beside the graph, not on the node. */
export const PromptRef = Type.Object(
  {
    version: Type.Integer({ minimum: 1 }),
    hash: Type.String({ pattern: "^[a-f0-9]{7}$" }),
  },
  { additionalProperties: false },
);

export type PromptVersionT = Static<typeof PromptVersion>;
export type PromptRefT = Static<typeof PromptRef>;

/** 7-hex FNV-1a-style content hash (design status strip: "hash p3f9c1"). */
export function hashPromptText(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0").slice(0, 7);
}
