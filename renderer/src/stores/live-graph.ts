import { runInAction } from "mobx";
import { agentRunPrompt } from "@shared/run-host/agent-prompt";
import { readPaths } from "@shared/studio/document";
import { graphStore } from "./graph-store";
import { studioStore } from "./studio-store";

export interface CompiledAuthored {
  prompts: Array<{ id: string; prompt: string; model?: string }>;
}

/** Final form of each pinned frozen version, in canvas order. No GraphDef. */
export function compiledAuthoredGraph(onRefuse: (reason: string) => void): CompiledAuthored | null {
  const order = graphStore.order.filter((id) => graphStore.nodes.has(id));
  if (order.length === 0) {
    onRefuse("the canvas has no agent nodes to run");
    return null;
  }
  for (const id of order) {
    const node = graphStore.node(id);
    if (node && node.label.length > 80) {
      onRefuse(
        `node label is ${node.label.length} characters (contract allows 80) — keep the label short and put the task in the node's prompt (Studio → freeze → pin the version)`,
      );
      return null;
    }
  }
  const studio = studioStore.toFile();
  return {
    prompts: order.map((id) => {
      const node = graphStore.node(id)!;
      const prompt = agentRunPrompt(node, studio, (path) => studioStore.bodyFor(path));
      return node.model !== "" ? { id, prompt, model: node.model } : { id, prompt };
    }),
  };
}

/** Load pinned read bodies before a review. Missing reads stay cached as refusals. */
export async function refreshPinnedReads(): Promise<void> {
  const jobs: Array<Promise<unknown>> = [];
  for (const id of graphStore.order) {
    const node = graphStore.node(id);
    if (!node?.promptRef) continue;
    const frozen = studioStore.documentFor(id)?.frozenByVersion(node.promptRef.version);
    if (!frozen || frozen.hash !== node.promptRef.hash) continue;
    for (const path of readPaths(frozen.text)) jobs.push(studioStore.primeRead(path));
  }
  await Promise.all(jobs);
}

/** Convenience for the refusal path: record the reason on the run store. */
export function refuseWith(record: (message: string) => void): (reason: string) => void {
  return (reason: string) => runInAction(() => record(reason));
}
