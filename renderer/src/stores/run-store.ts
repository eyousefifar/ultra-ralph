import { configure, makeObservable, observable, computed, action } from "mobx";
import type { RunEventT, RunSummaryT } from "@shared/contracts/run";
import { graphStore } from "./graph-store";
import { projectStore } from "./project-store";
import { installTestBridge } from "./run-store.bridge";
import {
  openReview,
  confirmRun as confirmReviewedRun,
  cancelReview as closeReview,
  startFixture as startNamedFixture,
  startLive as startLiveRun,
  type ReviewNav,
} from "./run-review-flow";
import { ingest } from "./run-ingest";
import { withReplay, type Phase, type RunRow } from "./run-rows";
import { hostStatus } from "./host-status";

// Engine truth arrives over the run channel. One agent at a time. MobX starts here.
configure({ enforceActions: "always" });

const ACK_WINDOW = 16;
const MAX_SUMMARIES = 20;

export type RunEventPayload = RunEventT;

export class RunStore {
  events: RunEventT[] = [];
  nodeStatus: Record<string, string> = {};
  rows: RunRow[] = [];
  baseRows: RunRow[] = [];
  focusId: string | null = null;
  /** Index of the waiting agent. Null means nobody is waiting. */
  liveAt: number | null = null;
  liveOrder: string[] = [];
  liveDone: Record<string, true> = {};
  liveKilled: string | null = null;
  echoes: Record<string, string> = {};
  replayFrom: string | null = null;
  finished = false;
  running = false;
  lastSeq = 0;
  ackedThrough = 0;
  hostAcked = 0;
  currentRunId: string | null = null;
  errorMessage = "";
  settledStatus: "ok" | "failed" | "cancelled" | null = null;
  liveAvailable = false;
  persistenceError = "";
  summaries: Record<string, RunSummaryT[]> = {};
  reviewOpen = false;
  phase: Phase = "idle";
  phaseBeforeReview: Phase = "idle";
  transport: "mock" | "live" = "mock";
  reviewTransport: "mock" | "live" = "mock";
  approved = false;

  constructor() {
    makeObservable(this, {
      events: observable,
      nodeStatus: observable,
      rows: observable,
      baseRows: observable,
      focusId: observable,
      liveAt: observable,
      liveOrder: observable,
      liveDone: observable,
      liveKilled: observable,
      echoes: observable,
      replayFrom: observable,
      finished: observable,
      running: observable,
      lastSeq: observable,
      ackedThrough: observable,
      hostAcked: observable,
      currentRunId: observable,
      errorMessage: observable,
      settledStatus: observable,
      liveAvailable: observable,
      persistenceError: observable,
      summaries: observable,
      reviewOpen: observable,
      phase: observable,
      phaseBeforeReview: observable,
      transport: observable,
      reviewTransport: observable,
      approved: observable,
      canRun: computed,
      handleEvent: action,
      start: action,
      cancel: action,
      replay: action,
      setLiveAvailability: action,
      setApproved: action,
      setReviewTransport: action,
      setFocus: action,
      appendEcho: action,
      setPhase: action,
      restoreHistory: action,
      clearPersistenceError: action,
    });
    if (typeof window !== "undefined") {
      if (window.ultra?.flags.live) this.liveAvailable = true;
      else
        void window.ultra?.config
          ?.liveConfig()
          .then((c) => {
            this.setLiveAvailability(c.available);
            hostStatus.setLiveConfig(c);
          })
          .catch(() => {});
    }
  }

  setLiveAvailability(available: boolean): void {
    this.liveAvailable = available;
  }

  clearPersistenceError(): void {
    this.persistenceError = "";
  }

  /** Hydration. A record of summaries, or a flat list stored under the open graph. */
  restoreHistory(runs: Record<string, RunSummaryT[]> | RunSummaryT[]): void {
    if (Array.isArray(runs)) {
      const valid = runs.slice(-MAX_SUMMARIES);
      this.summaries = valid.length > 0 ? { [this.graphKey()]: valid } : {};
      return;
    }
    const next: Record<string, RunSummaryT[]> = {};
    for (const [key, list] of Object.entries(runs)) {
      if (!Array.isArray(list) || list.length === 0) continue;
      next[key] = list.slice(-MAX_SUMMARIES);
    }
    this.summaries = next;
  }

  remember(entry: RunSummaryT): void {
    const key = entry.graphPath || this.graphKey();
    const prev = this.summaries[key] ?? [];
    this.summaries = {
      ...this.summaries,
      [key]: [...prev, entry].slice(-MAX_SUMMARIES),
    };
  }

  graphKey(): string {
    if (projectStore.path && projectStore.graphFile) return `${projectStore.path}/${projectStore.graphFile}`;
    return projectStore.graphFile ?? "graph";
  }

  get canRun(): boolean {
    if (typeof window === "undefined" || this.running) return false;
    return graphStore.order.length > 0;
  }

  /** Clears replay. Without keepTransport, transport returns to mock. */
  setPhase(phase: Phase, options?: { keepTransport?: boolean }): void {
    this.phase = phase;
    this.replayFrom = null;
    this.rows = this.baseRows.map((row) => ({ ...row }));
    if (!options?.keepTransport) {
      this.transport = "mock";
      this.reviewTransport = "mock";
      this.liveAt = null;
      this.liveOrder = [];
      this.liveDone = {};
      this.liveKilled = null;
      this.echoes = {};
      this.focusId = null;
    }
  }

  setApproved(value: boolean): void {
    this.approved = value;
  }

  setReviewTransport(value: "mock" | "live"): void {
    this.reviewTransport = value;
  }

  setFocus(id: string): void {
    this.focusId = id;
  }

  /** Typing while a mock agent is waiting. Does not advance the run. */
  appendEcho(id: string, line: string): void {
    const row = this.rows.find((item) => item.id === id);
    if (!row || row.status !== "running" || this.transport !== "mock") return;
    const next = `› ${line}`;
    this.echoes = {
      ...this.echoes,
      [id]: this.echoes[id] ? `${this.echoes[id]}\n${next}` : next,
    };
  }

  start(): void {
    openReview(this);
  }

  cancel(): void {
    if (!this.running || !this.currentRunId) return;
    window.ultra?.run.cancel(this.currentRunId);
  }

  confirmRun(onNavigate?: ReviewNav): void {
    confirmReviewedRun(this, onNavigate);
  }

  cancelReview(): void {
    closeReview(this);
  }

  startFixture(fixture: string, approved?: boolean): void {
    startNamedFixture(this, fixture, approved);
  }

  startLive(graph?: unknown, skills?: unknown, approved?: boolean): void {
    startLiveRun(this, graph, skills, approved);
  }

  /** Mock only. Earlier rows keep their fixture handoff. */
  replay(nodeId: string): void {
    if (this.transport !== "mock") return;
    if (this.phase === "idle" || this.phase === "review") return;
    if (!this.baseRows.some((row) => row.id === nodeId)) return;
    this.replayFrom = nodeId;
    this.rows = withReplay(this.baseRows, nodeId);
    this.focusId = nodeId;
    this.liveAt = this.rows.findIndex((row) => row.id === nodeId);
    this.nodeStatus = {};
    for (const row of this.rows) this.nodeStatus[row.id] = row.status;
  }

  handleEvent(raw: unknown): void {
    const ack = ingest(this, raw);
    if (!ack || !window.ultra) return;
    if (this.events.at(-1)?.type === "run-finished" || ack.seq - this.ackedThrough >= ACK_WINDOW) {
      this.ackedThrough = ack.seq;
      window.ultra.run.ack(ack.runId, ack.seq);
    }
  }
}

export const runStore = new RunStore();

let channelBound = false;
export function initRunChannel(): void {
  if (channelBound) return;
  channelBound = true;
  window.ultra?.run.onEvent((event) => runStore.handleEvent(event));
}

if (typeof window !== "undefined" && window.ultra?.flags.test) installTestBridge();
