import { Type, type Static } from '@sinclair/typebox'

export const ProjectPath = Type.String({ minLength: 1, maxLength: 240 })

export const ProjectReadRequest = Type.Object(
  { path: ProjectPath },
  { additionalProperties: false },
)

export const ProjectWriteRequest = Type.Object(
  {
    path: ProjectPath,
    text: Type.String({ maxLength: 100_000 }),
    createOnly: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
)

export type ProjectReadRequestT = Static<typeof ProjectReadRequest>
export type ProjectWriteRequestT = Static<typeof ProjectWriteRequest>
