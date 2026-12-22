import { beforeEach, describe, expect, it } from "vitest";
import {
  APP_MODE_STORAGE_KEY,
  AppModeStore,
  appModeStore,
  isTabAllowed,
  labelForTab,
  tabsForMode,
} from "./app-mode-store";

describe("AppModeStore", () => {
  beforeEach(() => {
    window.localStorage.clear();
    appModeStore.resetForTest();
  });

  it("defaults to developer mode when nothing is stored", () => {
    const store = new AppModeStore();
    expect(store.mode).toBe("developer");
    expect(store.isDeveloper).toBe(true);
    expect(store.isClient).toBe(false);
  });

  it("ignores invalid stored values", () => {
    window.localStorage.setItem(APP_MODE_STORAGE_KEY, "admin");
    expect(new AppModeStore().mode).toBe("developer");
  });

  it("persists the selected mode and restores it on the next store", () => {
    const store = new AppModeStore();
    store.setMode("client");
    expect(store.mode).toBe("client");
    expect(window.localStorage.getItem(APP_MODE_STORAGE_KEY)).toBe("client");

    const reloaded = new AppModeStore();
    expect(reloaded.mode).toBe("client");
    expect(reloaded.isClient).toBe(true);
    expect(reloaded.fallbackTab).toBe("runner");
  });

  it("toggles between client and developer", () => {
    const store = new AppModeStore();
    expect(store.mode).toBe("developer");
    store.toggle();
    expect(store.mode).toBe("client");
    expect(window.localStorage.getItem(APP_MODE_STORAGE_KEY)).toBe("client");
    store.toggle();
    expect(store.mode).toBe("developer");
    expect(window.localStorage.getItem(APP_MODE_STORAGE_KEY)).toBe("developer");
  });

  it("limits client mode to run-focused surfaces and labels the runner Workflows", () => {
    expect(tabsForMode("developer").map((tab) => tab.id)).toEqual([
      "chat",
      "graph",
      "timeline",
      "execution",
      "studio",
      "memory",
      "runner",
    ]);
    const client = tabsForMode("client");
    expect(client.map((tab) => tab.id)).toEqual(["runner", "timeline", "chat"]);
    expect(client[0]?.label).toBe("Workflows");

    expect(isTabAllowed("runner", "client")).toBe(true);
    expect(isTabAllowed("chat", "client")).toBe(true);
    expect(isTabAllowed("timeline", "client")).toBe(true);
    expect(isTabAllowed("graph", "client")).toBe(false);
    expect(isTabAllowed("studio", "client")).toBe(false);
    expect(isTabAllowed("execution", "client")).toBe(false);
    expect(isTabAllowed("memory", "client")).toBe(false);
    expect(isTabAllowed("graph", "developer")).toBe(true);

    expect(labelForTab("runner", "client")).toBe("Workflows");
    expect(labelForTab("runner", "developer")).toBe("Runner");
  });

  it("resetForTest restores developer and clears storage", () => {
    appModeStore.setMode("client");
    appModeStore.resetForTest();
    expect(appModeStore.mode).toBe("developer");
    expect(window.localStorage.getItem(APP_MODE_STORAGE_KEY)).toBeNull();
  });
});
