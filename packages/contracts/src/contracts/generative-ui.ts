import { Type, type Static } from "@sinclair/typebox";

/**
 * Host-rendered generative UI contracts.
 *
 * A harness emits a bounded UI tree over a curated component catalog. The host
 * validates the tree and renders it with its own React/Tailwind components; no
 * generated JavaScript or CSS runs in the app renderer. Arbitrary HTML remains
 * the separate, fully sandboxed `ui_open` escape hatch.
 */

export const UiElementId = Type.String({
  minLength: 1,
  maxLength: 64,
  pattern: "^[A-Za-z][A-Za-z0-9_-]*$",
});
export const UiSurfaceId = Type.String({
  minLength: 1,
  maxLength: 80,
  pattern: "^ui-[a-z0-9]+$",
});

export const UiElement = Type.Object(
  {
    type: Type.String({ minLength: 1, maxLength: 60 }),
    props: Type.Optional(Type.Record(Type.String({ maxLength: 80 }), Type.Unknown())),
    children: Type.Optional(Type.Array(UiElementId, { maxItems: 100 })),
  },
  { additionalProperties: false },
);

export const UiSurfaceSpec = Type.Object(
  {
    version: Type.Literal(1),
    title: Type.String({ minLength: 1, maxLength: 120 }),
    root: UiElementId,
    elements: Type.Record(UiElementId, UiElement),
  },
  { additionalProperties: false },
);
export type UiSurfaceSpecT = Static<typeof UiSurfaceSpec>;

export const UiRenderInput = Type.Object(
  {
    surfaceId: Type.Optional(UiSurfaceId),
    spec: UiSurfaceSpec,
  },
  { additionalProperties: false },
);
export type UiRenderInputT = Static<typeof UiRenderInput>;

export const UiRenderResult = Type.Object(
  {
    surfaceId: UiSurfaceId,
    revision: Type.Integer({ minimum: 1 }),
  },
  { additionalProperties: false },
);
export type UiRenderResultT = Static<typeof UiRenderResult>;

export const UiWaitEvent = Type.Object(
  {
    surfaceId: UiSurfaceId,
    type: Type.Union([Type.Literal("action"), Type.Literal("close"), Type.Literal("timeout")]),
    action: Type.Optional(Type.String({ minLength: 1, maxLength: 80 })),
    values: Type.Optional(Type.Record(Type.String({ maxLength: 80 }), Type.Unknown())),
    at: Type.Integer({ minimum: 0 }),
  },
  { additionalProperties: false },
);
export type UiWaitEventT = Static<typeof UiWaitEvent>;

export const UiWaitInput = Type.Object(
  {
    surfaceId: UiSurfaceId,
    timeoutMs: Type.Optional(Type.Integer({ minimum: 1, maximum: 300_000 })),
  },
  { additionalProperties: false },
);
export type UiWaitInputT = Static<typeof UiWaitInput>;

export const UiCloseSurfaceInput = Type.Object({ surfaceId: UiSurfaceId }, { additionalProperties: false });

/** Structured question fields for `ask_user` and built-in gates. */
export const QuestionFieldKind = Type.Union([
  Type.Literal("text"),
  Type.Literal("textarea"),
  Type.Literal("number"),
  Type.Literal("boolean"),
  Type.Literal("select"),
  Type.Literal("multiselect"),
  Type.Literal("file"),
  Type.Literal("image"),
  Type.Literal("color"),
  Type.Literal("date"),
  Type.Literal("confirm"),
  Type.Literal("path"),
]);
export type QuestionFieldKindT = Static<typeof QuestionFieldKind>;

export const QuestionOption = Type.Object(
  {
    value: Type.String({ minLength: 1, maxLength: 120 }),
    label: Type.String({ minLength: 1, maxLength: 160 }),
  },
  { additionalProperties: false },
);

export const QuestionField = Type.Object(
  {
    id: Type.String({
      minLength: 1,
      maxLength: 64,
      pattern: "^[A-Za-z][A-Za-z0-9_-]*$",
    }),
    label: Type.String({ minLength: 1, maxLength: 160 }),
    kind: QuestionFieldKind,
    required: Type.Optional(Type.Boolean()),
    help: Type.Optional(Type.String({ maxLength: 400 })),
    placeholder: Type.Optional(Type.String({ maxLength: 200 })),
    defaultValue: Type.Optional(Type.Unknown()),
    options: Type.Optional(Type.Array(QuestionOption, { maxItems: 60 })),
    maxLength: Type.Optional(Type.Integer({ minimum: 1, maximum: 100_000 })),
    min: Type.Optional(Type.Number()),
    max: Type.Optional(Type.Number()),
  },
  { additionalProperties: false },
);
export type QuestionFieldT = Static<typeof QuestionField>;

export const AskUserInput = Type.Object(
  {
    title: Type.String({ minLength: 1, maxLength: 160 }),
    description: Type.Optional(Type.String({ maxLength: 2_000 })),
    fields: Type.Array(QuestionField, { minItems: 1, maxItems: 30 }),
  },
  { additionalProperties: false },
);
export type AskUserInputT = Static<typeof AskUserInput>;

export const AskUserResult = Type.Object(
  {
    values: Type.Record(Type.String({ maxLength: 64 }), Type.Unknown()),
  },
  { additionalProperties: false },
);
export type AskUserResultT = Static<typeof AskUserResult>;

/** Runtime validation is two-stage: structural contract + catalog prop schema. */
export function surfaceIssues(spec: UiSurfaceSpecT): string[] {
  const issues: string[] = [];
  const ids = new Set(Object.keys(spec.elements));
  if (!ids.has(spec.root)) issues.push(`root ${spec.root} is not an element`);
  let count = 0;
  for (const [id, element] of Object.entries(spec.elements)) {
    count += 1;
    if (count > 200) {
      issues.push("surface has too many elements");
      break;
    }
    for (const child of element.children ?? []) {
      if (!ids.has(child)) issues.push(`element ${id} references missing child ${child}`);
    }
  }
  // Reject cycles so the declarative renderer cannot recurse forever.
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (id: string): void => {
    if (visiting.has(id)) {
      issues.push(`surface element cycle includes ${id}`);
      return;
    }
    if (visited.has(id) || !ids.has(id)) return;
    visiting.add(id);
    visited.add(id);
    for (const child of spec.elements[id]?.children ?? []) visit(child);
    visiting.delete(id);
  };
  visit(spec.root);
  for (const id of ids) visit(id);
  return issues;
}
