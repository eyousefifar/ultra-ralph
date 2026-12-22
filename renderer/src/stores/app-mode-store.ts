import { makeAutoObservable } from "mobx";
import { TABS, type TabId } from "@/components/shell/tab-ids";

export type AppMode = "client" | "developer";

export const APP_MODE_STORAGE_KEY = "ultra.mode";
export const DEFAULT_APP_MODE: AppMode = "developer";

/** Client mode is consumer-focused: run installed workflows, follow runs, chat. */
export const CLIENT_TAB_IDS: readonly TabId[] = ["runner", "timeline", "chat"];

export interface ModeTab {
  id: TabId;
  label: string;
}

function isAppMode(value: unknown): value is AppMode {
  return value === "client" || value === "developer";
}

/** Read the persisted mode. Missing, invalid, or inaccessible storage falls back to developer. */
export function readStoredAppMode(): AppMode {
  if (typeof window === "undefined") return DEFAULT_APP_MODE;
  try {
    const stored = window.localStorage.getItem(APP_MODE_STORAGE_KEY);
    return isAppMode(stored) ? stored : DEFAULT_APP_MODE;
  } catch {
    return DEFAULT_APP_MODE;
  }
}

function writeStoredAppMode(mode: AppMode): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(APP_MODE_STORAGE_KEY, mode);
  } catch {
    /* storage unavailable (private mode / tests): the in-memory choice still holds */
  }
}

function labelFor(id: TabId, mode: AppMode): string {
  if (mode === "client" && id === "runner") return "Workflows";
  return TABS.find((tab) => tab.id === id)?.label ?? id;
}

/** Rail / palette tabs for a mode, in the order they should appear. */
export function tabsForMode(mode: AppMode): ModeTab[] {
  if (mode === "developer") return TABS.map((tab) => ({ id: tab.id, label: tab.label }));
  return CLIENT_TAB_IDS.map((id) => ({ id, label: labelFor(id, mode) }));
}

export function isTabAllowed(tab: TabId, mode: AppMode): boolean {
  if (mode === "developer") return true;
  return CLIENT_TAB_IDS.includes(tab);
}

export function labelForTab(tab: TabId, mode: AppMode): string {
  return labelFor(tab, mode);
}

/** Persisted shell mode (client vs developer). Defaults to developer so every
 *  authoring surface stays visible until the operator opts into client mode. */
export class AppModeStore {
  mode: AppMode = readStoredAppMode();

  constructor() {
    makeAutoObservable(this);
  }

  get isClient(): boolean {
    return this.mode === "client";
  }

  get isDeveloper(): boolean {
    return this.mode === "developer";
  }

  /** Tabs available in the current mode. */
  get tabs(): ModeTab[] {
    return tabsForMode(this.mode);
  }

  setMode(mode: AppMode): void {
    if (mode === this.mode) {
      writeStoredAppMode(mode);
      return;
    }
    this.mode = mode;
    writeStoredAppMode(mode);
  }

  toggle(): void {
    this.setMode(this.mode === "client" ? "developer" : "client");
  }

  allows(tab: TabId): boolean {
    return isTabAllowed(tab, this.mode);
  }

  label(tab: TabId): string {
    return labelFor(tab, this.mode);
  }

  /** First surface for the mode when the current one is hidden. */
  get fallbackTab(): TabId {
    return this.mode === "client" ? "runner" : "graph";
  }

  resetForTest(): void {
    this.mode = DEFAULT_APP_MODE;
    if (typeof window === "undefined") return;
    try {
      window.localStorage.removeItem(APP_MODE_STORAGE_KEY);
    } catch {
      /* storage unavailable */
    }
  }
}

export const appModeStore = new AppModeStore();
