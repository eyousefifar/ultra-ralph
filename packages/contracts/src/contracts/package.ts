import { Type, type Static } from "@sinclair/typebox";

export const PackagePathRequest = Type.Object(
  { path: Type.String({ minLength: 1, maxLength: 255 }) },
  { additionalProperties: false },
);
export type PackagePathRequestT = Static<typeof PackagePathRequest>;

export const PackageWriteRequest = Type.Object(
  {
    path: Type.String({ minLength: 1, maxLength: 255 }),
    text: Type.String({ maxLength: 512_000 }),
    createOnly: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);
export type PackageWriteRequestT = Static<typeof PackageWriteRequest>;

export const EmptyPackageRequest = Type.Object({}, { additionalProperties: false });
