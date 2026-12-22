import { EngineReady, type EngineReadyT } from "@shared/contracts/engine";
import { Value } from "@sinclair/typebox/value";

export const READY_PREFIX = "ULTRA_ENGINE_READY ";

export function formatReadyLine(ready: EngineReadyT): string {
  if (!Value.Check(EngineReady, ready)) throw new Error("handshake: ready payload is not conformant");
  return `${READY_PREFIX}${JSON.stringify(ready)}\n`;
}

/** Parse one stdout line as the engine handshake. Returns null for other lines. */
export function parseReadyLine(line: string): EngineReadyT | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith(READY_PREFIX)) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed.slice(READY_PREFIX.length));
    return Value.Check(EngineReady, parsed) ? parsed : null;
  } catch {
    return null;
  }
}
