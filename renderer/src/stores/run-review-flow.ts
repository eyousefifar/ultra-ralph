import { runInAction } from "mobx";
import { graphStore } from "./graph-store";
import { projectStore } from "./project-store";
import { snapshotPersistedState } from "./persistence";
import { flushStudioFile } from "./studio-store";
import { blankRow } from "./run-rows";
import type { RunStore } from "./run-store";

export type ReviewNav = (tab: "timeline" | "execution") => void;

/** The Run control opens review. The checkbox starts cleared. Rows already on screen stay. */
export function openReview(store: RunStore): void {
  // The palette can open the sheet on an empty canvas; its confirm stays
  // disabled. The title-bar Run control is the path that requires canRun.
  runInAction(() => {
    if (!store.reviewOpen) {
      store.phaseBeforeReview = store.phase;
      store.approved = false;
      store.reviewTransport = "mock";
    }
    store.reviewOpen = true;
    store.phase = "review";
  });
}

function scriptBasename(): string | undefined {
  const script = typeof window === "undefined" ? null : window.ultra?.flags.mockScript;
  if (!script) return undefined;
  const base = script.split(/[/\\]/).pop() ?? "";
  return /^[a-z0-9-]+\.json$/.test(base) ? base : undefined;
}

function refuse(store: RunStore, message: string): void {
  runInAction(() => {
    store.errorMessage = message;
    store.running = false;
  });
}

/** Flush the open project, write the canvas, then start. One message. */
function sendStart(store: RunStore, transport: "mock" | "live", fixture?: string): boolean {
  if (!projectStore.path) {
    refuse(store, "Select a project before starting a live run");
    return false;
  }
  const graphPath = projectStore.graphFile;
  if (!graphPath) {
    refuse(store, "graph file is not in the project");
    return false;
  }
  if (store.approved !== true) return false;
  const order = graphStore.order.filter((id) => graphStore.nodes.has(id));
  if (order.length === 0) {
    refuse(store, "the canvas has no agents");
    return false;
  }
  runInAction(() => {
    store.reviewOpen = false;
    store.transport = transport;
    store.running = true;
    store.finished = false;
    store.errorMessage = "";
    store.settledStatus = null;
    store.setPhase("running", { keepTransport: true });
    store.baseRows = order.map((id) => blankRow(id, "queued"));
    store.rows = store.baseRows.map((row) => ({ ...row }));
    store.nodeStatus = Object.fromEntries(order.map((id) => [id, "queued"]));
    store.focusId = order[0] ?? null;
  });
  window.ultra?.state.flushSync?.(snapshotPersistedState());
  window.ultra?.graph?.write?.(graphStore.toCanvas());
  flushStudioFile();
  window.ultra?.run.start({
    graphPath,
    approved: true,
    transport,
    ...(fixture ? { fixture } : {}),
  });
  return true;
}

/** Confirm sends the reviewed transport. The product path omits a fixture name. */
export function confirmRun(store: RunStore, onNavigate: ReviewNav = () => {}): void {
  if (!store.canRun) {
    cancelReview(store);
    return;
  }
  if (store.approved !== true) return;
  const transport = store.reviewTransport;
  if (transport === "live" && !store.liveAvailable) return;
  const fixture = transport === "mock" ? scriptBasename() : undefined;
  if (!sendStart(store, transport, fixture)) return;
  onNavigate(transport === "mock" ? "timeline" : "execution");
}

export function cancelReview(store: RunStore): void {
  runInAction(() => {
    store.reviewOpen = false;
    store.phase = store.phaseBeforeReview;
  });
}

/** Named fixture for the harness. Does not navigate. */
export function startFixture(store: RunStore, fixture: string, approved?: boolean): void {
  if (!store.canRun) return;
  runInAction(() => {
    store.reviewTransport = "mock";
    if (approved === true) store.approved = true;
  });
  if (approved !== true) return;
  sendStart(store, "mock", fixture);
}

/** Live start. Graph and skill arguments are ignored — the host reads the canvas file. */
export function startLive(store: RunStore, _graph?: unknown, _skills?: unknown, approved?: boolean): void {
  if (!store.canRun || !store.liveAvailable) return;
  runInAction(() => {
    store.reviewTransport = "live";
    if (approved === true) store.approved = true;
  });
  if (!projectStore.path) {
    refuse(store, "Select a project before starting a live run");
    return;
  }
  if (approved !== true) return;
  sendStart(store, "live");
}
