import fs from "node:fs";
import path from "node:path";
import { Value } from "@sinclair/typebox/value";
import { ChatFile, type ChatFileT } from "@shared/contracts/chat";
import { atomicWriteText } from "./atomic";
import { graphDestination } from "./graph";
import { canonicalDirectory, destinationState } from "./paths";

export const MAX_CHAT_BYTES = 200_000;

/** `<graph-basename>.chat.json` beside the open graph. Refuses a symlink. */
export function chatDestination(root: string, graphName: string): string | null {
  if (!graphName.toLowerCase().endsWith(".graph")) return null;
  const graph = graphDestination(root, graphName);
  if (!graph) return null;
  const dest = `${graph.slice(0, -".graph".length)}.chat.json`;
  if (path.dirname(dest) !== path.dirname(graph)) return null;
  const rootReal = canonicalDirectory(root);
  if (!rootReal) return null;
  return destinationState(rootReal, dest) === "refused" ? null : dest;
}

export function emptyChatFile(): ChatFileT {
  return {
    version: 1,
    active: "c-new",
    threads: [{ id: "c-new", messages: [] }],
  };
}

export function readChatFile(root: string, graphName: string): ChatFileT {
  const dest = chatDestination(root, graphName);
  if (!dest || !fs.existsSync(dest)) return emptyChatFile();
  try {
    const stat = fs.lstatSync(dest);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_CHAT_BYTES) return emptyChatFile();
    const parsed: unknown = JSON.parse(fs.readFileSync(dest, "utf8"));
    if (!Value.Check(ChatFile, parsed)) return emptyChatFile();
    return parsed;
  } catch {
    return emptyChatFile();
  }
}

export function writeChatFile(root: string, graphName: string, payload: unknown): { ok: true } | { refused: string } {
  if (!Value.Check(ChatFile, payload)) return { refused: "chat file does not match the contract" };
  const text = JSON.stringify(payload);
  if (Buffer.byteLength(text, "utf8") > MAX_CHAT_BYTES) return { refused: "chat file is too large" };
  const dest = chatDestination(root, graphName);
  if (!dest) return { refused: "chat file is not a regular file beside the graph" };
  try {
    atomicWriteText(dest, text);
  } catch {
    return { refused: "chat file could not be written" };
  }
  return { ok: true };
}
