export class BridgeError extends Error {
  readonly code: string;
  readonly status?: number;

  constructor(message: string, code = "bridge_error", status?: number) {
    super(message);
    this.name = "BridgeError";
    this.code = code;
    this.status = status;
  }

  static from(value: unknown, status?: number): BridgeError {
    if (value instanceof BridgeError) return value;
    if (value !== null && typeof value === "object") {
      const record = value as Record<string, unknown>;
      const nested = record.error;
      const source = nested !== null && typeof nested === "object" ? (nested as Record<string, unknown>) : record;
      const message =
        typeof source.message === "string" && source.message !== "" ? source.message : "engine request failed";
      const code = typeof source.code === "string" && source.code !== "" ? source.code : "engine_error";
      return new BridgeError(message, code, status);
    }
    if (typeof value === "string" && value !== "") return new BridgeError(value, "engine_error", status);
    return new BridgeError("engine request failed", "engine_error", status);
  }
}

export function errorText(error: unknown, fallback = "engine request failed"): string {
  if (error instanceof Error && error.message.trim() !== "") return error.message.trim().slice(0, 400);
  if (typeof error === "string" && error.trim() !== "") return error.trim().slice(0, 400);
  return fallback;
}
