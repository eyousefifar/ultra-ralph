import { Value, type ValueError } from "@sinclair/typebox/value";
import type { TSchema } from "@sinclair/typebox";
import { ProtocolError } from "./types";

/** Validate `value` against a TypeBox schema, throwing `invalid_params`. */
export function expectValue<T>(schema: TSchema, value: unknown, what: string): T {
  if (Value.Check(schema, value)) return value as T;
  const first: ValueError | undefined = Value.Errors(schema, value).First();
  const detail =
    first === undefined
      ? "does not match the contract"
      : `${first.path === "" ? "value" : first.path} ${first.message}`;
  throw new ProtocolError("invalid_params", `${what}: ${detail}`.slice(0, 500));
}

export function protocolError(error: unknown): ProtocolError {
  if (error instanceof ProtocolError) return error;
  if (error instanceof Error) return new ProtocolError("internal", error.message.slice(0, 500) || "internal error");
  return new ProtocolError("internal", String(error).slice(0, 500) || "internal error");
}
