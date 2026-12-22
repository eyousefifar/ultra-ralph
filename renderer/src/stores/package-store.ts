import { makeAutoObservable, runInAction } from "mobx";
import type { PackageApi, PackageCompileIssue } from "@shared/preload-api";

export type { PackageCompileIssue };

export interface PackageLockSummary {
  id: string;
  version: string;
  irHash: string;
}

export const NO_PACKAGE_BRIDGE = "Package authoring is unavailable in this build.";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Pull the fields Studio shows out of the compiler's lockfile. */
export function summarizeLock(value: unknown): PackageLockSummary | null {
  if (!isRecord(value) || !isRecord(value.workflow)) return null;
  const { id, version } = value.workflow;
  const { irHash } = value;
  if (typeof id !== "string" || id === "") return null;
  if (typeof version !== "string" || version === "") return null;
  if (typeof irHash !== "string" || irHash === "") return null;
  return { id, version, irHash };
}

/** Keep only readable issues; a malformed payload must not break the panel. */
export function readIssues(value: unknown): PackageCompileIssue[] {
  if (!Array.isArray(value)) return [];
  const out: PackageCompileIssue[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    const { file, field, message } = entry;
    if (typeof file !== "string" || typeof field !== "string" || typeof message !== "string") continue;
    out.push({ file, field, message });
  }
  return out;
}

export function rootName(root: string): string {
  const trimmed = root.replace(/[\\/]+$/, "");
  const slash = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return slash === -1 ? trimmed : trimmed.slice(slash + 1);
}

function failure(error: unknown): string {
  const message = error instanceof Error ? error.message.trim() : "";
  return message || "The package request failed.";
}

/** Package-mode authoring state. Main owns the root and every path check;
 *  this store only holds what the view renders and sends relative paths. */
export class PackageStore {
  root: string | null = null;
  paths: string[] = [];
  selectedPath = "";
  text = "";
  dirty = false;
  loading = false;
  lastError = "";
  issues: PackageCompileIssue[] = [];
  lock: PackageLockSummary | null = null;
  compiling = false;

  constructor() {
    makeAutoObservable(this);
  }

  get isOpen(): boolean {
    return this.root !== null;
  }

  get name(): string {
    return this.root ? rootName(this.root) : "";
  }

  get canSave(): boolean {
    return this.selectedPath !== "" && this.dirty && !this.loading;
  }

  async open(): Promise<void> {
    const api = window.ultra?.package;
    if (!api) return this.fail(NO_PACKAGE_BRIDGE);
    runInAction(() => {
      this.loading = true;
      this.lastError = "";
    });
    try {
      const picked = await api.open();
      if ("cancelled" in picked) return;
      if ("refused" in picked) return this.fail(picked.refused);
      runInAction(() => {
        this.root = picked.root;
      });
      await this.loadList(api);
    } catch (error) {
      this.fail(failure(error));
    } finally {
      runInAction(() => {
        this.loading = false;
      });
    }
  }

  async close(): Promise<void> {
    const api = window.ultra?.package;
    runInAction(() => this.reset());
    if (!api) return;
    try {
      await api.close();
    } catch (error) {
      this.fail(failure(error));
    }
  }

  async refresh(): Promise<void> {
    const api = window.ultra?.package;
    if (!api) return this.fail(NO_PACKAGE_BRIDGE);
    if (!this.root) return;
    runInAction(() => {
      this.loading = true;
      this.lastError = "";
    });
    try {
      await this.loadList(api);
    } catch (error) {
      this.fail(failure(error));
    } finally {
      runInAction(() => {
        this.loading = false;
      });
    }
  }

  async select(path: string): Promise<void> {
    if (path === "" || path === this.selectedPath) return;
    const api = window.ultra?.package;
    if (!api) return this.fail(NO_PACKAGE_BRIDGE);
    if (this.dirty && !(await this.save())) return;
    runInAction(() => {
      this.loading = true;
    });
    try {
      await this.readPath(api, path);
    } catch (error) {
      this.fail(failure(error));
    } finally {
      runInAction(() => {
        this.loading = false;
      });
    }
  }

  edit(text: string): void {
    if (text === this.text) return;
    this.text = text;
    this.dirty = true;
  }

  async save(): Promise<boolean> {
    const api = window.ultra?.package;
    if (!api) {
      this.fail(NO_PACKAGE_BRIDGE);
      return false;
    }
    const path = this.selectedPath;
    if (path === "") {
      this.fail("Select a package file before saving.");
      return false;
    }
    const text = this.text;
    try {
      const result = await api.write({ path, text });
      if ("reason" in result) {
        this.fail(`${path}: ${result.reason}`);
        return false;
      }
      runInAction(() => {
        if (this.selectedPath === path && this.text === text) this.dirty = false;
        this.lastError = "";
      });
      return true;
    } catch (error) {
      this.fail(failure(error));
      return false;
    }
  }

  async compile(): Promise<void> {
    const api = window.ultra?.package;
    if (!api) return this.fail(NO_PACKAGE_BRIDGE);
    runInAction(() => {
      this.compiling = true;
      this.lastError = "";
    });
    try {
      const result = await api.compile();
      if (!result || typeof result !== "object") {
        this.fail("The compiler returned an unreadable result.");
        return;
      }
      if (result.ok) {
        const lock = summarizeLock(result.lock);
        runInAction(() => {
          this.issues = [];
          this.lock = lock;
        });
        if (!lock) this.fail("The compiler returned a lock Studio could not read.");
        return;
      }
      const issues = readIssues(result.issues);
      runInAction(() => {
        this.issues = issues;
        this.lock = null;
      });
      if (issues.length === 0) this.fail("The compiler reported failure without details.");
    } catch (error) {
      this.fail(failure(error));
    } finally {
      runInAction(() => {
        this.compiling = false;
      });
    }
  }

  private async loadList(api: PackageApi): Promise<void> {
    const listed = await api.list();
    if (!("paths" in listed)) {
      this.fail(listed.refused);
      return;
    }
    const paths = listed.paths
      .filter((path) => typeof path === "string" && path !== "")
      .slice()
      .sort((left, right) => left.localeCompare(right));
    runInAction(() => {
      this.root = listed.root;
      this.paths = paths;
    });
    const keep = this.selectedPath !== "" && paths.includes(this.selectedPath) ? this.selectedPath : "";
    const next = keep || (paths.includes("workflow.json") ? "workflow.json" : (paths[0] ?? ""));
    if (next !== "") await this.readPath(api, next);
  }

  private async readPath(api: PackageApi, path: string): Promise<void> {
    const result = await api.read({ path });
    if ("reason" in result) {
      this.fail(`${path}: ${result.reason}`);
      return;
    }
    runInAction(() => {
      this.selectedPath = path;
      this.text = result.text;
      this.dirty = false;
      this.lastError = "";
    });
  }

  private fail(message: string): void {
    runInAction(() => {
      this.lastError = message;
    });
  }

  private reset(): void {
    this.root = null;
    this.paths = [];
    this.selectedPath = "";
    this.text = "";
    this.dirty = false;
    this.loading = false;
    this.lastError = "";
    this.issues = [];
    this.lock = null;
    this.compiling = false;
  }
}

export const packageStore = new PackageStore();
