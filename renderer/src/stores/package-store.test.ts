import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PackageApi } from "@shared/preload-api";
import { NO_PACKAGE_BRIDGE, PackageStore, readIssues, rootName, summarizeLock } from "./package-store";

const LOCK = {
  workflow: { id: "acme/report", version: "1.2.0" },
  irHash: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
};

function install(files: Record<string, string> = {}): PackageApi {
  const disk = new Map<string, string>(
    Object.entries({
      "workflow.json": '{"id":"acme/report"}',
      "steps/a.md": "# Step A",
      "steps/b.md": "# Step B",
      ...files,
    }),
  );
  const paths = [...disk.keys()];
  const api: PackageApi = {
    open: vi.fn(async () => ({ root: "/tmp/pkg" })),
    root: vi.fn(async () => ({ root: "/tmp/pkg" })),
    close: vi.fn(async () => ({ ok: true as const })),
    list: vi.fn(async () => ({ root: "/tmp/pkg", paths })),
    read: vi.fn(async ({ path }) => {
      const text = disk.get(path);
      return text === undefined ? { path, reason: "not found" } : { path, text };
    }),
    write: vi.fn(async ({ path, text }) => {
      disk.set(path, text);
      return { ok: true as const, path };
    }),
    compile: vi.fn(async () => ({ ok: true as const, lock: LOCK })),
  };
  window.ultra = { package: api } as unknown as typeof window.ultra;
  return api;
}

beforeEach(() => {
  delete window.ultra;
});

describe("PackageStore", () => {
  it("reports a readable error when the package bridge is missing", async () => {
    const store = new PackageStore();
    await expect(store.open()).resolves.toBeUndefined();
    expect(store.root).toBeNull();
    expect(store.lastError).toBe(NO_PACKAGE_BRIDGE);
  });

  it("opens a package, lists sorted paths, and selects workflow.json", async () => {
    install();
    const store = new PackageStore();
    await store.open();
    expect(store.root).toBe("/tmp/pkg");
    expect(store.paths).toEqual(["steps/a.md", "steps/b.md", "workflow.json"]);
    expect(store.selectedPath).toBe("workflow.json");
    expect(store.text).toBe('{"id":"acme/report"}');
    expect(store.dirty).toBe(false);
  });

  it("keeps the root when the picker is cancelled", async () => {
    const api = install();
    api.open = vi.fn(async () => ({ cancelled: true as const }));
    const store = new PackageStore();
    await store.open();
    expect(store.root).toBeNull();
    expect(store.lastError).toBe("");
  });

  it("shows the picker refusal instead of throwing", async () => {
    const api = install();
    api.open = vi.fn(async () => ({
      refused: "that directory does not contain workflow.json",
    }));
    const store = new PackageStore();
    await store.open();
    expect(store.root).toBeNull();
    expect(store.lastError).toContain("workflow.json");
  });

  it("selects a file and loads its text", async () => {
    install();
    const store = new PackageStore();
    await store.open();
    await store.select("steps/a.md");
    expect(store.selectedPath).toBe("steps/a.md");
    expect(store.text).toBe("# Step A");
  });

  it("edits, writes, and clears dirty", async () => {
    const api = install();
    const store = new PackageStore();
    await store.open();
    store.edit("# Updated");
    expect(store.dirty).toBe(true);
    await expect(store.save()).resolves.toBe(true);
    expect(api.write).toHaveBeenCalledWith({
      path: "workflow.json",
      text: "# Updated",
    });
    expect(store.dirty).toBe(false);
    expect(store.lastError).toBe("");
  });

  it("keeps the edit dirty and shows the reason when a write is refused", async () => {
    const api = install();
    api.write = vi.fn(async ({ path }) => ({
      path,
      reason: "file could not be written",
    }));
    const store = new PackageStore();
    await store.open();
    store.edit("changed");
    await expect(store.save()).resolves.toBe(false);
    expect(store.dirty).toBe(true);
    expect(store.lastError).toContain("could not be written");
  });

  it("saves pending edits before switching files", async () => {
    const api = install();
    const store = new PackageStore();
    await store.open();
    store.edit("# Pending");
    await store.select("steps/b.md");
    expect(api.write).toHaveBeenCalledWith({
      path: "workflow.json",
      text: "# Pending",
    });
    expect(store.selectedPath).toBe("steps/b.md");
    expect(store.text).toBe("# Step B");
  });

  it("surfaces compiler issues and clears the lock on failure", async () => {
    const api = install();
    api.compile = vi.fn(async () => ({
      ok: false as const,
      issues: [{ file: "steps/a.md", field: "prompt", message: "prompt is required" }],
    }));
    const store = new PackageStore();
    await store.open();
    await store.compile();
    expect(store.issues).toEqual([{ file: "steps/a.md", field: "prompt", message: "prompt is required" }]);
    expect(store.lock).toBeNull();
    expect(store.compiling).toBe(false);
  });

  it("summarizes a successful lock", async () => {
    install();
    const store = new PackageStore();
    await store.open();
    await store.compile();
    expect(store.issues).toEqual([]);
    expect(store.lock).toEqual({
      id: "acme/report",
      version: "1.2.0",
      irHash: LOCK.irHash,
    });
  });

  it("closes locally and tells main", async () => {
    const api = install();
    const store = new PackageStore();
    await store.open();
    await store.close();
    expect(api.close).toHaveBeenCalledTimes(1);
    expect(store.root).toBeNull();
    expect(store.paths).toEqual([]);
    expect(store.selectedPath).toBe("");
    expect(store.lock).toBeNull();
  });
});

describe("package pure helpers", () => {
  it("tolerates malformed locks and issues", () => {
    expect(summarizeLock(null)).toBeNull();
    expect(summarizeLock({ workflow: { id: "acme/report" } })).toBeNull();
    expect(
      summarizeLock({
        workflow: { id: "acme/report", version: "1.0.0" },
        irHash: 4,
      }),
    ).toBeNull();
    expect(readIssues([{ file: "a.md", field: "x", message: "bad" }, null, { file: 1 }])).toEqual([
      { file: "a.md", field: "x", message: "bad" },
    ]);
  });

  it("takes the basename of a package root", () => {
    expect(rootName("/tmp/my-package")).toBe("my-package");
    expect(rootName("/tmp/my-package/")).toBe("my-package");
    expect(rootName("plain")).toBe("plain");
  });
});
