import { afterEach, describe, expect, it } from "vitest";
import type { WorkflowApi } from "@shared/preload-api";
import type {
  WorkflowCatalogEntryT,
  WorkflowLibraryItemT,
  WorkflowNoticeT,
  WorkflowRunViewT,
} from "@shared/contracts/workflow-ipc";
import { WorkflowStore } from "./workflow-store";

const entry = {
  id: "ultra/demo",
  version: "1.0.0",
  name: "Demo",
  description: "Demo workflow",
  domain: "writing",
  publisher: "ultra",
  license: "free",
  verified: true,
  bundled: true,
  installed: false,
  inputs: [],
  outputs: [],
  steps: [{ id: "one", type: "tool", title: "One" }],
  capabilities: {},
  requiresTools: [],
  setup: [],
  packageTools: [],
  requiresHarnesses: [],
} as unknown as WorkflowCatalogEntryT;

const item = {
  id: "ultra/demo",
  version: "1.0.0",
  name: "Demo",
  description: "Demo workflow",
  domain: "writing",
  publisher: "ultra",
  irHash: `sha256:${"a".repeat(64)}`,
  installedAt: 1,
  source: "catalog",
  verified: true,
} as unknown as WorkflowLibraryItemT;

function manifest(status: WorkflowRunViewT["manifest"]["status"] = "done"): WorkflowRunViewT["manifest"] {
  const now = 100;
  return {
    runId: "run-1",
    workflow: {
      id: "ultra/demo",
      version: "1.0.0",
      irHash: `sha256:${"a".repeat(64)}`,
    },
    status,
    inputs: {},
    resolved: { harnesses: {}, models: {}, tools: {}, runtime: "test" },
    steps: {
      one: {
        id: "one",
        status: status === "done" ? "done" : "pending",
        attempts: 1,
        visits: 1,
        artifacts: [],
        checks: [],
      },
    },
    outputs: [],
    budgets: { startedAt: now },
    cost: { usd: 0, tokens: 0, calls: 0 },
    createdAt: now,
    finishedAt: now,
  } as unknown as WorkflowRunViewT["manifest"];
}

function installApi(
  handlers: {
    startNoticeFirst?: boolean;
    api?: Partial<WorkflowApi>;
  } = {},
): { api: WorkflowApi; emit: (notice: WorkflowNoticeT) => void } {
  let listener: ((notice: unknown) => void) | null = null;
  let installed = false;
  const savedView: WorkflowRunViewT = {
    manifest: manifest("done"),
    events: [],
  };
  const api = {
    catalog: async () => ({
      entries: [{ ...entry, installed }],
      installed: installed ? [item] : [],
      runs: installed
        ? [
            {
              runId: "run-1",
              workflow: saveWorkflow(),
              status: "done" as const,
              createdAt: 100,
              updatedAt: 100,
              finishedAt: 100,
            },
          ]
        : [],
    }),
    install: async () => {
      installed = true;
      return { ok: true as const, item };
    },
    installLocal: async () => ({ cancelled: true as const }),
    installLocalAt: async () => ({ cancelled: true as const }),
    installArchive: async () => ({ ok: false as const, reason: "no file" }),
    uninstall: async () => {
      installed = false;
      return { ok: true as const };
    },
    start: async () => {
      if (handlers.startNoticeFirst === true) {
        listener?.({
          kind: "workflow-settled",
          runId: "run-1",
          manifest: savedView.manifest,
        });
      }
      return { ok: true as const, runId: "run-1" };
    },
    gate: async () => ({ ok: true as const }),
    cancel: async () => ({ ok: true as const }),
    get: async () => ({ ok: true as const, view: savedView }),
    readArtifact: async () => ({ ok: false as const, reason: "none" }),
    onEvent: (cb: (notice: unknown) => void) => {
      listener = cb;
      return () => {
        listener = null;
      };
    },
    ...handlers.api,
  } as unknown as WorkflowApi;
  window.ultra = { workflow: api } as unknown as typeof window.ultra;
  return { api, emit: (notice) => listener?.(notice) };
}

function saveWorkflow() {
  return {
    id: "ultra/demo",
    version: "1.0.0",
    irHash: `sha256:${"a".repeat(64)}`,
  };
}

afterEach(() => {
  window.ultra = undefined;
});

describe("WorkflowStore", () => {
  it("loads catalog, installs, and uninstalls", async () => {
    installApi();
    const store = new WorkflowStore();
    await store.load();
    expect(store.catalog).toHaveLength(1);
    expect(store.installed).toHaveLength(0);
    const installed = await store.installCatalog("ultra/demo", "1.0.0");
    expect("ok" in installed && installed.ok).toBe(true);
    expect(store.installed).toHaveLength(1);
    expect(await store.uninstall("ultra/demo", "1.0.0")).toBe(true);
    expect(store.installed).toHaveLength(0);
  });

  it("keeps notices that arrive before the start invoke resolves", async () => {
    installApi({ startNoticeFirst: true });
    const store = new WorkflowStore();
    await store.load();
    const result = await store.start("ultra/demo", "1.0.0", {});
    expect(result.ok).toBe(true);
    expect(store.activeRunId).toBe("run-1");
    await store.refreshActive();
    expect(store.activeManifest?.status).toBe("done");
    expect(store.runs).toHaveLength(1);
  });

  it("applies live events to the active view and refreshes after settle", async () => {
    installApi();
    const store = new WorkflowStore();
    await store.load();
    await store.start("ultra/demo", "1.0.0", {});
    store.attach();
    await store.refreshActive();
    expect(store.activeManifest?.status).toBe("done");
  });

  it("installs a local package directory directly and refreshes the library", async () => {
    const installLocalAt = vi.fn(async () => ({ ok: true as const, item }));
    installApi({
      api: {
        catalog: async () => ({
          entries: [{ ...entry, installed: true }],
          installed: [item],
          runs: [],
        }),
        installLocalAt,
      },
    });
    const store = new WorkflowStore();
    await store.load();
    const result = await store.installLocalAt("/tmp/my-package");
    expect("ok" in result && result.ok).toBe(true);
    expect(installLocalAt).toHaveBeenCalledWith("/tmp/my-package");
    expect(store.installed).toHaveLength(1);
    expect(store.lastError).toBe("");
  });

  it("surfaces local install refusals without throwing", async () => {
    installApi({
      api: {
        installLocalAt: async () => ({
          ok: false as const,
          reason: "ultra/demo@1.0.0 is already installed",
        }),
      },
    });
    const store = new WorkflowStore();
    await store.load();
    const result = await store.installLocalAt("/tmp/my-package");
    expect("ok" in result && result.ok).toBe(false);
    expect(store.lastError).toContain("already installed");
  });

  it("surfaces install refusals", async () => {
    installApi({
      api: {
        install: async () => ({
          ok: false as const,
          reason: "already installed",
        }),
      },
    });
    const store = new WorkflowStore();
    await store.load();
    const result = await store.installCatalog("ultra/demo", "1.0.0");
    expect("ok" in result && result.ok).toBe(false);
    expect(store.lastError).toBe("already installed");
  });
});
