import { afterEach, describe, expect, it, vi } from "vitest";
import { projectStore } from "./project-store";
import { graphStore } from "./graph-store";
import { runStore } from "./run-store";

function installUltra(select: () => Promise<string | null> = async () => null) {
  const start = vi.fn();
  window.ultra = {
    flags: { mock: false, test: true, mockScript: null, live: true },
    appearance: { sync: () => false, subscribe: () => () => {} },
    setWindowBackground: () => {},
    run: { start, ack: () => {}, cancel: () => {}, onEvent: () => () => {} },
    library: { importFromDir: async () => ({ files: [], rejected: [] }) },
    state: { load: async () => null, save: () => {} },
    config: { liveConfig: async () => ({ available: true }) },
    project: { select },
  };
  runStore.setLiveAvailability(true);
  return start;
}

afterEach(() => {
  graphStore.loadGraph({ nodes: [], edges: [] });
  projectStore.setPath(null);
  runStore.setLiveAvailability(false);
  runStore.handleEvent({ kind: "error", message: "rearm" });
});

describe("project store", () => {
  it("shows Select project until a directory is chosen, then the basename", () => {
    expect(projectStore.path).toBeNull();
    expect(projectStore.label).toBe("Select project");
    projectStore.setPath("/tmp/content-pipeline");
    expect(projectStore.path).toBe("/tmp/content-pipeline");
    expect(projectStore.label).toBe("content-pipeline");
  });

  it("select() uses the preload picker and stores the returned directory", async () => {
    const select = vi.fn(async () => "/tmp/my-app");
    installUltra(select);
    await projectStore.select();
    expect(select).toHaveBeenCalledTimes(1);
    expect(projectStore.path).toBe("/tmp/my-app");
    expect(projectStore.label).toBe("my-app");
  });

  it("a cancelled picker leaves the path unset", async () => {
    installUltra(async () => null);
    await projectStore.select();
    expect(projectStore.path).toBeNull();
    expect(projectStore.label).toBe("Select project");
  });
});

describe("live start without a project", () => {
  it("does not call run.start and sets an operator-visible errorMessage", () => {
    const start = installUltra();
    graphStore.loadGraph({
      nodes: [
        {
          id: "node-test",
          agent: "zcode",
          label: "Test",
          md: "test.md",
          purpose: "Test agent.",
          position: { x: 0, y: 0 },
        },
      ],
      edges: [],
    });
    runStore.handleEvent({ kind: "error", message: "rearm" });
    projectStore.setPath(null);
    runStore.startLive({ nodes: [], edges: [] }, undefined, true);
    expect(start).not.toHaveBeenCalled();
    expect(runStore.errorMessage).toMatch(/select a project/i);
    expect(runStore.running).toBe(false);
  });
});
