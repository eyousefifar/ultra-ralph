import fs from "node:fs";
import path from "node:path";
import { Value } from "@sinclair/typebox/value";
import { StudioFile, type StudioFileT } from "@shared/contracts/studio";
import { atomicWriteText } from "./atomic";
import { graphDestination } from "./graph";
import { canonicalDirectory, destinationState } from "./paths";

export const MAX_STUDIO_BYTES = 1_000_000;

/** `<graph-basename>.studio.json` beside the open graph. Refuses a symlink. */
export function studioDestination(root: string, graphName: string): string | null {
  if (!graphName.toLowerCase().endsWith(".graph")) return null;
  const graph = graphDestination(root, graphName);
  if (!graph) return null;
  const dest = `${graph.slice(0, -".graph".length)}.studio.json`;
  if (path.dirname(dest) !== path.dirname(graph)) return null;
  const rootReal = canonicalDirectory(root);
  if (!rootReal) return null;
  return destinationState(rootReal, dest) === "refused" ? null : dest;
}

export function readStudioFile(root: string, graphName: string): { file: StudioFileT } | { refused: string } {
  const dest = studioDestination(root, graphName);
  if (!dest) return { refused: "studio file is not a regular file beside the graph" };
  if (!fs.existsSync(dest)) return { file: { version: 1, agents: {} } };
  let text: string;
  try {
    const stat = fs.lstatSync(dest);
    if (stat.isSymbolicLink() || !stat.isFile()) return { refused: "studio file is not a regular file" };
    if (stat.size > MAX_STUDIO_BYTES) return { refused: "studio file is too large" };
    text = fs.readFileSync(dest, "utf8");
  } catch {
    return { refused: "studio file could not be read" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { refused: "studio file is not valid JSON" };
  }
  if (!Value.Check(StudioFile, parsed)) return { refused: "studio file does not match the contract" };
  return { file: parsed };
}

/** Atomic temp + fsync + rename. An invalid payload writes nothing. */
export function writeStudioFile(root: string, graphName: string, payload: unknown): { ok: true } | { refused: string } {
  if (!Value.Check(StudioFile, payload)) return { refused: "studio file does not match the contract" };
  const text = JSON.stringify(payload);
  if (Buffer.byteLength(text, "utf8") > MAX_STUDIO_BYTES) return { refused: "studio file is too large" };
  const dest = studioDestination(root, graphName);
  if (!dest) return { refused: "studio file is not a regular file beside the graph" };
  try {
    atomicWriteText(dest, text);
  } catch {
    return { refused: "studio file could not be written" };
  }
  return { ok: true };
}
