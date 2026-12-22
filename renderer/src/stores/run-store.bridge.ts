import { graphStore } from "./graph-store";
import { projectStore } from "./project-store";
import { runStore } from "./run-store";
import { studioStore } from "./studio-store";
import { getHydrated } from "./persistence";

/** Test bridge. Installed only when the ULTRA_TEST harness flag is set. */
export function installTestBridge(): void {
  (window as unknown as { __ultraTest: object }).__ultraTest = {
    stats: () => ({
      currentRunId: runStore.currentRunId,
      finished: runStore.finished,
      running: runStore.running,
      settledStatus: runStore.settledStatus,
      phase: runStore.phase,
      transport: runStore.transport,
      lastSeq: runStore.lastSeq,
      events: runStore.events.length,
      ackedThrough: runStore.ackedThrough,
      hostAcked: runStore.hostAcked,
    }),
    startFixture: (fixture: string) => runStore.startFixture(fixture, true),
    persistenceState: () => ({
      hydrated: getHydrated(),
      runs: Object.values(runStore.summaries).reduce((sum, list) => sum + list.length, 0),
    }),
    startLive: (graph: unknown) => runStore.startLive(graph, undefined, true),
    setProjectPath: (dir: string) => projectStore.setPath(dir),
    seedPrompt: (text: string) => {
      const id = graphStore.order[0];
      if (!id) return 0;
      const pin = studioStore.seedFrozen(id, text);
      graphStore.setNodePromptRef(id, pin);
      return pin.version;
    },
    seedAgent: (id: string, text: string) => {
      const pin = studioStore.seedFrozen(id, text);
      graphStore.setNodePromptRef(id, pin);
      return pin.version;
    },
    loadCanvasGraph: (graph: { nodes: Array<Record<string, unknown>>; edges: unknown[]; order?: string[] }) => {
      const nodes = graph.nodes.map((node) => ({
        ...node,
        md: typeof node.md === "string" && node.md !== "" ? node.md : `${String(node.id)}.md`,
      }));
      graphStore.loadGraph({ ...graph, nodes } as Parameters<typeof graphStore.loadGraph>[0]);
      if (!projectStore.graphFile) projectStore.setGraphFile("run.graph");
    },
    canvasNodeCount: () => graphStore.nodes.size,
    bumpGraphVersion: () => graphStore.bumpVersion(),
    graphVersion: () => graphStore.version,
    loadGateGraph: () => {
      graphStore.loadGraph({
        nodes: [
          {
            id: "node-source",
            kind: "agent",
            agent: "zcode",
            label: "Source",
            md: "source.md",
            purpose: "Read the brief.",
            position: { x: 80, y: 220 },
          },
          {
            id: "node-checker",
            kind: "agent",
            agent: "claude",
            label: "Checker",
            md: "checker.md",
            purpose: "Check the draft.",
            position: { x: 400, y: 220 },
          },
          {
            id: "node-publish",
            kind: "agent",
            agent: "claude",
            label: "Publish",
            md: "publish.md",
            purpose: "Write the summary.",
            position: { x: 720, y: 220 },
          },
        ],
        edges: [
          {
            id: "edge-src-check",
            source: "node-source",
            target: "node-checker",
          },
          {
            id: "edge-check-publish",
            source: "node-checker",
            target: "node-publish",
          },
        ],
      });
      if (!projectStore.graphFile) projectStore.setGraphFile("run.graph");
    },
  };
}
