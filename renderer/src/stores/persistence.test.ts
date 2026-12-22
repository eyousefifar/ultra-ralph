import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

// P8 review r14: renderer persistence must stay OFF the interaction hot path —
// a burst of mutations (e.g. a graph drag) produces exactly ONE debounced
// serialize+IPC after quiescence, and a pending snapshot flushes synchronously
// at beforeunload so the quit path cannot lose the debounce window's edits.
// (The global setup deletes window.ultra after each test, so the bridge is
// (re-)installed in beforeEach.)

const stateSave = vi.fn((_snapshot?: unknown) => {});
const stateFlushSync = vi.fn((_snapshot?: unknown) => true);

function installUltra(): void {
  (window as unknown as Record<string, unknown>).ultra = {
    flags: { test: true, mock: false, live: false, mockScript: null },
    config: { liveConfig: async () => ({ available: false }) },
    appearance: { sync: () => false, subscribe: () => () => {} },
    state: {
      load: vi.fn(async () => null),
      save: stateSave,
      flushSync: stateFlushSync,
    },
    setWindowBackground: () => {},
    library: { importFromDir: async () => ({ files: [], rejected: [] }) },
    run: {
      start: () => {},
      ack: () => {},
      cancel: () => {},
      onEvent: () => () => {},
    },
    project: { select: async () => null },
  };
}

const { hydratePersistedState, watchPersistedState, snapshotPersistedState } = await import("./persistence");
const { graphStore } = await import("./graph-store");
const { projectStore } = await import("./project-store");
const { runStore } = await import("./run-store");

function burstRun(i: number) {
  return {
    id: `run-b${i}`,
    graphPath: "graph",
    transport: "mock" as const,
    phase: "finished" as const,
    startedAt: i,
    finishedAt: i,
    agents: [] as Array<{ id: string; status: "ok"; sentence: string }>,
  };
}

function flatRuns(snapshot: { runs?: Record<string, Array<{ id: string }>> }): Array<{ id: string }> {
  return Object.values(snapshot.runs ?? {}).flat();
}

describe("watchPersistedState — burst coalescing (P8 review r14)", () => {
  beforeEach(() => {
    installUltra();
    projectStore.setPath(null);
    vi.useFakeTimers();
    stateSave.mockClear();
    stateFlushSync.mockClear();
  });

  it("a burst of mutations produces exactly ONE debounced save with the latest state", async () => {
    await hydratePersistedState();
    const dispose = watchPersistedState();

    const runs = [];
    for (let i = 0; i < 20; i++) {
      runs.push(burstRun(i));
      runStore.restoreHistory([...runs]);
    }
    // nothing written before quiescence
    await vi.advanceTimersByTimeAsync(199);
    expect(stateSave).not.toHaveBeenCalled();
    // one write 200ms after the last mutation, carrying ALL 20 runs
    await vi.advanceTimersByTimeAsync(1);
    expect(stateSave).toHaveBeenCalledTimes(1);
    const snapshot = stateSave.mock.calls[0][0] as {
      runs: Record<string, Array<{ id: string }>>;
    };
    expect(flatRuns(snapshot)).toHaveLength(20);

    dispose();
  });

  it("persisted slice changes each trigger a save; a graph version bump does not", async () => {
    await hydratePersistedState();
    const dispose = watchPersistedState();

    runStore.restoreHistory([burstRun(1)]);
    await vi.advanceTimersByTimeAsync(250);
    const baselineSaves = stateSave.mock.calls.length;
    expect(baselineSaves).toBeGreaterThan(0);

    runStore.restoreHistory([burstRun(1), burstRun(2)]);
    await vi.advanceTimersByTimeAsync(250);
    expect(stateSave.mock.calls.length).toBe(baselineSaves + 1);

    runStore.restoreHistory([burstRun(1), burstRun(2), burstRun(3)]);
    await vi.advanceTimersByTimeAsync(250);
    expect(stateSave.mock.calls.length).toBe(baselineSaves + 2);

    const savesBeforeVersion = stateSave.mock.calls.length;
    graphStore.bumpVersion();
    await vi.advanceTimersByTimeAsync(250);
    expect(stateSave.mock.calls.length).toBe(savesBeforeVersion);

    dispose();
  });

  it("keeps the graph out of ultra-state and writes UNIQUE_MODEL_OMEGA to the graph file", async () => {
    const graphWrite = vi.fn();
    (
      window.ultra as {
        graph?: {
          list: () => Promise<string[]>;
          open: () => Promise<null>;
          write: (payload: unknown) => void;
        };
      }
    ).graph = {
      list: async () => [],
      open: async () => null,
      write: graphWrite,
    };
    await hydratePersistedState();
    const dispose = watchPersistedState();
    try {
      projectStore.setGraphFile("notes.graph");
      graphStore.loadGraph({
        nodes: [
          {
            id: "node-a",
            kind: "agent",
            agent: "zcode",
            label: "A",
            md: "a.md",
            purpose: "One.",
            position: { x: 0, y: 0 },
          },
        ],
        edges: [],
      });
      await vi.advanceTimersByTimeAsync(250);
      graphWrite.mockClear();
      const baselineSaves = stateSave.mock.calls.length;
      graphStore.setModel("node-a", "UNIQUE_MODEL_OMEGA");
      await vi.advanceTimersByTimeAsync(250);
      expect(stateSave.mock.calls.length).toBe(baselineSaves);
      expect(graphWrite).toHaveBeenCalledTimes(1);
      const written = graphWrite.mock.calls[0]?.[0] as {
        nodes: Array<{ id: string; model?: string }>;
        version: number;
      };
      expect(written.version).toBe(2);
      expect(written.nodes.find((node) => node.id === "node-a")?.model).toBe("UNIQUE_MODEL_OMEGA");
      const snapshot = snapshotPersistedState() as { graph?: unknown };
      expect(snapshot.graph).toBeUndefined();
    } finally {
      dispose();
    }
  });

  it("does not hydrate a version-1 canvas into the graph store", async () => {
    graphStore.loadGraph({ nodes: [], edges: [] });
    window.ultra!.state.load = vi.fn(async () => ({
      version: 1,
      graph: {
        version: 1,
        nodes: [
          {
            id: "node-old",
            kind: "agent",
            agent: "zcode",
            label: "Old",
            position: { x: 0, y: 0 },
          },
        ],
        edges: [],
      },
    }));
    await hydratePersistedState();
    expect(graphStore.nodes.size).toBe(0);
    expect((snapshotPersistedState() as { graph?: unknown }).graph).toBeUndefined();
  });

  it("a pending snapshot flushes synchronously at beforeunload", async () => {
    await hydratePersistedState();
    const dispose = watchPersistedState();

    runStore.restoreHistory([burstRun(9)]);
    // quit path: beforeunload fires while the debounce timer is pending
    window.dispatchEvent(new Event("beforeunload"));
    expect(stateFlushSync).toHaveBeenCalledTimes(1);
    const snapshot = stateFlushSync.mock.calls[0][0] as {
      runs: Record<string, Array<{ id: string }>>;
    };
    expect(flatRuns(snapshot).some((run) => run.id === "run-b9")).toBe(true);
    // the async save never fires for the flushed window
    await vi.advanceTimersByTimeAsync(1_000);
    expect(stateSave).not.toHaveBeenCalled();

    dispose();
  });
});

describe("persistence — project path", () => {
  beforeEach(() => {
    vi.useRealTimers();
    installUltra();
    projectStore.setPath(null);
  });

  afterEach(() => {
    projectStore.setPath(null);
    vi.useRealTimers();
  });

  it("hydrates the recent project and snapshots a version-2 envelope", async () => {
    window.ultra!.state.load = vi.fn(async () => ({
      version: 2,
      recentProjects: ["/tmp/content-pipeline"],
    }));
    await hydratePersistedState();
    expect(projectStore.path).toBe("/tmp/content-pipeline");
    const snapshot = snapshotPersistedState() as {
      version?: number;
      projectPath?: string;
      recentProjects?: string[];
    };
    expect(snapshot.version).toBe(2);
    expect(snapshot.projectPath).toBeUndefined();
    expect(snapshot.recentProjects?.[0]).toBe("/tmp/content-pipeline");
  });

  it("fingerprint includes project path so a selection is saved", async () => {
    vi.useFakeTimers();
    await hydratePersistedState();
    const dispose = watchPersistedState();
    await vi.advanceTimersByTimeAsync(250);
    const baseline = stateSave.mock.calls.length;
    projectStore.setPath("/tmp/fingerprint-project");
    await vi.advanceTimersByTimeAsync(250);
    expect(stateSave.mock.calls.length).toBe(baseline + 1);
    const snapshot = stateSave.mock.calls.at(-1)?.[0] as {
      version?: number;
      projectPath?: string;
      recentProjects?: string[];
    };
    expect(snapshot.version).toBe(2);
    expect(snapshot.projectPath).toBeUndefined();
    expect(snapshot.recentProjects?.[0]).toBe("/tmp/fingerprint-project");
    dispose();
    vi.useRealTimers();
  });
});

describe("persistence — retained workspace is not written", () => {
  beforeEach(() => {
    vi.useRealTimers();
    installUltra();
    projectStore.setPath(null);
    runStore.handleEvent({
      runId: "run-retainreset",
      seq: 1,
      at: 0,
      type: "run-started",
    });
    runStore.handleEvent({ kind: "error", message: "rearm" });
  });

  afterEach(() => {
    projectStore.setPath(null);
    vi.useRealTimers();
  });

  it("snapshot omits retained and hydrate ignores a legacy retained slice", async () => {
    runStore.restoreHistory([burstRun(4)]);
    const snapshot = snapshotPersistedState() as {
      retained?: { summary: string };
      runs: Record<string, unknown[]>;
    };
    expect(snapshot.retained).toBeUndefined();
    expect(
      flatRuns(snapshot as { runs: Record<string, Array<{ id: string }>> }).some((run) => run.id === "run-b4"),
    ).toBe(true);

    window.ultra!.state.load = vi.fn(async () => ({
      ...snapshot,
      retained: { runId: "run-relaunch", summary: "MUTATED_BETA\nADDED_FILE" },
    }));
    await hydratePersistedState();
    const again = snapshotPersistedState() as { retained?: unknown };
    expect(again.retained).toBeUndefined();
  });

  it("a second history replace is saved and a graph version bump is not", async () => {
    vi.useFakeTimers();
    await hydratePersistedState();
    const dispose = watchPersistedState();
    await vi.advanceTimersByTimeAsync(250);
    const baseline = stateSave.mock.calls.length;
    runStore.restoreHistory([burstRun(7)]);
    await vi.advanceTimersByTimeAsync(250);
    expect(stateSave.mock.calls.length).toBe(baseline + 1);
    const snapshot = stateSave.mock.calls.at(-1)?.[0] as {
      retained?: unknown;
      runs: Record<string, Array<{ id: string }>>;
    };
    expect(snapshot.retained).toBeUndefined();
    expect(flatRuns(snapshot).some((run) => run.id === "run-b7")).toBe(true);
    dispose();
    vi.useRealTimers();
  });
});
