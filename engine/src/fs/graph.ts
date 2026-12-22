import fs from "node:fs";
import path from "node:path";
import { canvasGraphRefusal, emptyCanvasGraph, type CanvasGraphT } from "@shared/contracts/graph";
import { atomicWriteText } from "./atomic";
import { canonicalDirectory, destinationState, isSafeGraphName, realFileInside } from "./paths";

export const MAX_GRAPH_BYTES = 1_000_000;
const MAX_GRAPH_LIST = 200;

/** Resolved path of a top-level graph. Refuses symlinks and paths that leave the project. */
export function graphDestination(root: string, name: string): string | null {
  if (!isSafeGraphName(name)) return null;
  const rootReal = canonicalDirectory(root);
  if (!rootReal) return null;
  const full = path.join(rootReal, name);
  if (path.dirname(full) !== rootReal) return null;
  const state = destinationState(rootReal, full);
  if (state === "refused") return null;
  return full;
}

/** True when `name` is a safe top-level graph that exists as a regular file inside root. */
export function graphFileExists(root: string, name: string): boolean {
  if (!isSafeGraphName(name)) return false;
  const rootReal = canonicalDirectory(root);
  if (!rootReal) return false;
  const full = path.join(rootReal, name);
  if (path.dirname(full) !== rootReal) return false;
  return realFileInside(rootReal, full);
}

export function readGraphFile(root: string, name: string): CanvasGraphT | { refused: string } {
  const dest = graphDestination(root, name);
  if (!dest || !fs.existsSync(dest)) return { refused: "graph file is not in the project" };
  let text: string;
  try {
    const stat = fs.lstatSync(dest);
    if (stat.isSymbolicLink() || !stat.isFile()) return { refused: "graph file is not a regular file" };
    if (stat.size > MAX_GRAPH_BYTES) return { refused: "graph file is too large" };
    text = fs.readFileSync(dest, "utf8");
  } catch {
    return { refused: "graph file could not be read" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { refused: "graph file is not valid JSON" };
  }
  const reason = canvasGraphRefusal(parsed);
  if (reason) return { refused: reason };
  return parsed as CanvasGraphT;
}

/** Atomic write: temp + fsync + rename. A refusal writes nothing. */
export function writeGraphFile(root: string, name: string, graph: unknown): { ok: true } | { refused: string } {
  const reason = canvasGraphRefusal(graph);
  if (reason) return { refused: reason };
  const dest = graphDestination(root, name);
  if (!dest) return { refused: "graph path is not a regular file inside the project" };
  const data = JSON.stringify(graph, null, 2);
  if (Buffer.byteLength(data, "utf8") > MAX_GRAPH_BYTES) return { refused: "graph file is too large" };
  try {
    atomicWriteText(dest, data);
  } catch {
    return { refused: "graph file could not be written" };
  }
  return { ok: true };
}

export function emptyGraphForFolder(root: string): {
  name: string;
  graph: CanvasGraphT;
} {
  const base = path.basename(root).replace(/[/\\]/g, "").slice(0, 74) || "graph";
  const candidate = `${base}.graph`;
  const name = isSafeGraphName(candidate) ? candidate : "graph.graph";
  return { name, graph: emptyCanvasGraph(base) };
}

/** Top-level `*.graph` names. Non-recursive, symlink-refusing, capped at 200. */
export function listTopLevelGraphs(root: string): string[] {
  const rootReal = canonicalDirectory(root);
  if (!rootReal) return [];
  let entries: string[];
  try {
    entries = fs.readdirSync(rootReal);
  } catch {
    return [];
  }
  const names: string[] = [];
  for (const name of entries) {
    if (name === "node_modules") continue;
    if (!isSafeGraphName(name)) continue;
    if (!realFileInside(rootReal, path.join(rootReal, name))) continue;
    names.push(name);
  }
  names.sort((a, b) => a.localeCompare(b));
  return names.slice(0, MAX_GRAPH_LIST);
}
