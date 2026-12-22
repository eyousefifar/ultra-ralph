import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

/** Deterministic JSON normalization: object keys sorted, arrays kept in order. */
type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

function normalize(value: unknown): JsonValue {
  if (value === null) return null;
  switch (typeof value) {
    case "string":
    case "boolean":
      return value;
    case "number":
      return Number.isFinite(value) ? value : null;
    case "bigint":
      return value.toString();
    case "object": {
      if (Array.isArray(value)) return value.map(normalize);
      const record = value as Record<string, unknown>;
      const out = Object.create(null) as { [key: string]: JsonValue };
      for (const key of Object.keys(record).sort()) {
        const next = record[key];
        if (next === undefined || typeof next === "function" || typeof next === "symbol") continue;
        out[key] = normalize(next);
      }
      return out;
    }
    default:
      return null;
  }
}

/**
 * Stable JSON text. Two objects with the same values but different key insertion
 * order produce identical output. `space` is passed to JSON.stringify.
 */
export function stableJson(value: unknown, space = 0): string {
  return JSON.stringify(normalize(value), null, space) ?? "null";
}

export function sha256Bytes(bytes: Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

export function sha256Text(text: string): string {
  return sha256Bytes(Buffer.from(text, "utf8"));
}

/** Hash a file's bytes. Throws only when the file cannot be read. */
export function sha256File(file: string): string {
  return sha256Bytes(readFileSync(file));
}

/** Sorted `path -> sha256:...` map for a package's in-memory files. */
export function hashFileMap(files: ReadonlyMap<string, Uint8Array>): Record<string, string> {
  const out = Object.create(null) as Record<string, string>;
  for (const rel of [...files.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    out[rel] = sha256Bytes(files.get(rel) as Uint8Array);
  }
  return out;
}

/** The lockfile's `irHash`: content hash of the normalized resolved IR. */
export function irHash(ir: unknown): string {
  return sha256Text(stableJson(ir));
}
