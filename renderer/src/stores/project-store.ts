import { flushGraphNow } from "./persistence";
import { makeAutoObservable, runInAction } from "mobx";

export function projectBasename(p: string): string {
  const normalized = p.replace(/[/\\]+$/, "");
  const slash = Math.max(normalized.lastIndexOf("/"), normalized.lastIndexOf("\\"));
  const name = slash === -1 ? normalized : normalized.slice(slash + 1);
  return name || p;
}

class ProjectStore {
  /** Absolute directory chosen via the native picker; null until selected. */
  path: string | null = null;
  /** Prefs recent directories, most recent first, at most 8. */
  recent: string[] = [];
  /** Top-level `*.graph` names in the open project. */
  graphs: string[] = [];
  /** `prefs.open.graphFile` as main wrote it, or null when no graph is open. */
  graphFile: string | null = null;

  constructor() {
    makeAutoObservable(this);
  }

  get label(): string {
    return this.path ? projectBasename(this.path) : "Select project";
  }

  /** Basename of the open graph, or "No graph" when prefs has none. */
  get graphLabel(): string {
    return this.graphFile ? projectBasename(this.graphFile) : "No graph";
  }

  setPath(next: string | null): void {
    const trimmed = next?.trim() ?? "";
    const path = trimmed === "" ? null : trimmed;
    if (path !== this.path) {
      this.graphFile = null;
      this.graphs = [];
    }
    this.path = path;
  }

  setRecent(next: string[]): void {
    this.recent = next.slice(0, 8);
  }

  setGraphFile(next: string | null): void {
    const trimmed = next?.trim() ?? "";
    const value = trimmed === "" ? null : trimmed;
    if (value !== this.graphFile) this.graphGeneration += 1;
    this.graphFile = value;
  }

  resetCatalog(): void {
    this.recent = [];
    this.graphs = [];
    this.graphFile = null;
  }

  private flushPendingGraph(): void {
    flushGraphNow();
  }

  private async clearStudioForSwitch(reload: boolean): Promise<void> {
    const { chatStore } = await import("./chat-store");
    chatStore.resetForProject();
    const { studioStore } = await import("./studio-store");
    studioStore.resetForProject();
    if (reload) await studioStore.loadFromDisk();
  }

  private graphGeneration = 0;

  async refreshLists(): Promise<void> {
    const graphApi = window.ultra?.graph;
    const projectApi = window.ultra?.project;
    const rootAtRequest = this.path;
    try {
      const graphs = graphApi?.list ? await graphApi.list() : null;
      const recents = projectApi?.recent ? await projectApi.recent() : null;
      if (this.path !== rootAtRequest) return;
      runInAction(() => {
        if (Array.isArray(graphs)) this.graphs = graphs.filter((name) => typeof name === "string");
        if (Array.isArray(recents)) {
          this.recent = recents.filter((dir) => typeof dir === "string" && dir.trim() !== "").slice(0, 8);
        }
      });
    } catch (err) {
      console.error("[project] list refresh failed:", err);
    }
  }

  async select(): Promise<void> {
    this.flushPendingGraph();
    const picked: unknown = await window.ultra?.project?.select();
    if (typeof picked !== "string" || picked.trim() === "") return;
    const changed = picked !== this.path;
    this.setPath(picked);
    if (changed) await this.clearStudioForSwitch(false);
    await this.refreshLists();
    await this.ensureGraph();
    if (changed) await this.clearStudioForSwitch(true);
  }

  /** Open a directory already stored in prefs. Not a second picker. */
  async openRecent(dir: string): Promise<void> {
    this.flushPendingGraph();
    const picked: unknown = await window.ultra?.project?.openRecent?.(dir);
    if (typeof picked !== "string" || picked.trim() === "") return;
    const changed = picked !== this.path;
    this.setPath(picked);
    if (changed) await this.clearStudioForSwitch(false);
    await this.refreshLists();
    await this.ensureGraph();
    if (changed) await this.clearStudioForSwitch(true);
  }

  /**
   * Choose a top-level graph. The filename shown is the name main wrote into
   * prefs, not a local guess. The body is loaded when graph.read exists.
   */
  async openGraph(name: string): Promise<void> {
    this.flushPendingGraph();
    const written: unknown = await window.ultra?.graph?.open?.(name);
    if (typeof written !== "string" || written.trim() === "") return;
    const { graphStore } = await import("./graph-store");
    graphStore.holdFile();
    this.setGraphFile(projectBasename(written));
    await this.clearStudioForSwitch(false);
    const { readOpenGraph } = await import("./graph-io");
    await readOpenGraph();
    await this.clearStudioForSwitch(true);
  }

  private async ensureGraph(): Promise<void> {
    const { ensureOpenGraph } = await import("./graph-io");
    await ensureOpenGraph();
  }
}

export const projectStore = new ProjectStore();
