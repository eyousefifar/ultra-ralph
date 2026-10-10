import { graphStore } from './graph-store'
import { forgeStore } from './forge-store'
import { projectStore } from './project-store'
import { promptStore } from './prompt-store'
import { runStore } from './run-store'
import { getHydrated } from './persistence'

/** Test bridge (docs/platform/e2e-testing.md): engine milestones for the
 *  harness. Extracted from run-store to keep both under the file-length
 *  ratchet; installed only when the ULTRA_TEST harness flag is set. */
export function installTestBridge(): void {
  ;(window as unknown as { __ultraTest: object }).__ultraTest = {
    stats: () => ({
      currentRunId: runStore.currentRunId,
      finished: runStore.finished,
      running: runStore.running,
      settledStatus: runStore.settledStatus,
      lastSeq: runStore.lastSeq,
      events: runStore.events.length,
      logLines: runStore.logLines.length,
      ackedThrough: runStore.ackedThrough,
      dropped: runStore.dropped,
      hostAcked: runStore.hostAcked,
      tokens: runStore.totals.tokens,
      costUsd: runStore.totals.costUsd,
    }),
    // harness paths sign off like the sheet flow: the run host refuses
    // unapproved starts (P8 outcome-1 review r7)
    startFixture: (fixture: string) => runStore.startFixture(fixture, true),
    attemptDiff: (nodeId: string) => runStore.attemptDiff(nodeId),
    compileForNode: (nodeId: string, task: string) => forgeStore.compileForNode(nodeId, task),
    lastImport: () => forgeStore.lastImport,
    persistenceState: () => ({ hydrated: getHydrated(), skills: forgeStore.skills.length }),
    importFromDir: (dir: string) => forgeStore.importFromDir(dir),
    startLive: (graph: unknown) => runStore.startLive(graph, undefined, true),
    /** Native picker is a main-process dialog; e2e seeds the selected path. */
    setProjectPath: (dir: string) => projectStore.setPath(dir),
    /** Demo/e2e: a task authored as a frozen prompt version — the text live
     *  compiles dispatch to nodes without their own pinned promptRef. */
    seedPrompt: (text: string) => promptStore.seedFrozen(text),
    attemptSnapshots: (nodeId: string) => runStore.attemptSnapshots(nodeId),
    // e2e scaffolding: load an arbitrary canvas graph so tests can drive the
    // PRODUCTION Run button against authored agents (P8 review r2).
    loadCanvasGraph: (graph: { nodes: unknown[]; edges: unknown[] }) =>
      graphStore.loadGraph(graph as Parameters<typeof graphStore.loadGraph>[0]),
    setBudget: (nodeId: string, tokens: number) => forgeStore.setBudget(nodeId, tokens),
    budgetFor: (nodeId: string) => forgeStore.budgetFor(nodeId),
    canvasNodeCount: () => graphStore.nodes.size,
    bumpGraphVersion: () => graphStore.bumpVersion(),
    graphVersion: () => graphStore.version,
    // e2e scaffolding: hydrate the canvas with the fixture's graph so the check
    // edge under the eval gate can be asserted (the authored-graph compile is P7).
    loadGateGraph: () => {
      graphStore.loadGraph({
        nodes: [
          { id: 'node-source', kind: 'agent', agent: 'zcode', label: 'Source', position: { x: 80, y: 220 }, inputs: [], output: { id: 'src-out', kind: 'json' } },
          { id: 'node-check', kind: 'agent', agent: 'claude', label: 'Checker', position: { x: 400, y: 220 }, inputs: [{ id: 'src-out', kind: 'json' }], output: { id: 'check-out', kind: 'json' } },
          { id: 'node-publish', kind: 'agent', agent: 'claude', label: 'Publish', position: { x: 720, y: 220 }, inputs: [{ id: 'check-out', kind: 'json' }], output: { id: 'pub-out', kind: 'json' } },
        ],
        edges: [
          { id: 'edge-src-check', source: 'node-source', sourcePort: 'src-out', target: 'node-check', targetPort: 'src-out', kind: 'data', onTheWire: 'json → json', runStatus: 'idle' },
          { id: 'edge-check-publish', source: 'node-check', sourcePort: 'check-out', target: 'node-publish', targetPort: 'check-out', kind: 'check', onTheWire: 'json → json', runStatus: 'idle' },
        ],
      })
    },
  }
}
