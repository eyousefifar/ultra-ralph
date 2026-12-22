import type { StudioFileT } from "../contracts/studio";
import { finalForm, proseOf, readPaths } from "../studio/document";

export interface PromptNode {
  id: string;
  label: string;
  md: string;
  promptRef?: { version: number; hash: string };
}

/** Studio final form of the pinned frozen version. No pin: markdown filename, or the label. */
export function agentRunPrompt(
  node: PromptNode,
  studio: StudioFileT | null,
  readFile: (path: string) => string,
): string {
  const fallback = node.md.trim() !== "" ? node.md.trim() : node.label;
  const pin = node.promptRef;
  if (!pin || !studio) return fallback;
  const doc = studio.agents[node.id];
  if (!doc) return fallback;
  const frozen = doc.versions.find(
    (row) => row.version === pin.version && row.hash === pin.hash && row.label === "frozen",
  );
  if (!frozen) return fallback;
  const files = readPaths(frozen.text).map((path) => ({
    path,
    text: readFile(path),
  }));
  const form = finalForm(proseOf(frozen.text), files);
  return form.trim() === "" ? fallback : form;
}
