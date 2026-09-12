import { Type, type Static } from '@sinclair/typebox'

/** Skill id: `skill-` namespace + lowercase slug (inv.graph.ids convention). */
export const SkillId = Type.String({ pattern: '^skill-[a-z0-9]+(-[a-z0-9]+)*$', maxLength: 64 })

export const SkillSource = Type.Union([Type.Literal('builtin'), Type.Literal('imported')])

/** A library skill. Specs are validated with Value.Check at every ingress —
 *  imported files are untrusted content (inv.stack.boundaries). */
export const SkillSpec = Type.Object(
  {
    id: SkillId,
    name: Type.String({ minLength: 1, maxLength: 80 }),
    description: Type.String({ minLength: 1, maxLength: 300 }),
    /** Estimated token cost of the content (index lines cost a small constant). */
    tokens: Type.Integer({ minimum: 0 }),
    content: Type.String({ minLength: 1, maxLength: 100_000 }),
    source: SkillSource,
  },
  { additionalProperties: false },
)

export type SkillSpecT = Static<typeof SkillSpec>
export type SkillIdT = Static<typeof SkillId>

/** Closed envelope for the read-only directory import IPC (inv.row14). */
export const LibraryImportEnvelope = Type.Object(
  {
    files: Type.Array(
      Type.Object({ name: Type.String({ maxLength: 256 }), content: Type.String({ maxLength: 100_000 }) }, { additionalProperties: false }),
      { maxItems: 200 },
    ),
    rejected: Type.Array(
      Type.Object({ name: Type.String(), reason: Type.String({ maxLength: 300 }) }, { additionalProperties: false }),
      { maxItems: 500 },
    ),
  },
  { additionalProperties: false },
)
