import { makeAutoObservable, runInAction } from "mobx";
import { Value } from "@sinclair/typebox/value";
import {
  FactWindow,
  MemoryAskResult,
  MemoryConnectResult,
  MemoryPrefs,
  Neighborhood,
  UnitWindow,
  type FactRowT,
  type MemoryPrefsT,
  type NeighborhoodT,
  type UnitRowT,
} from "@shared/contracts/memory";
import {
  EMPTY_PROVIDER_ERROR,
  connectedStatus,
  defaultEmbed,
  defaultLlm,
  editProvider,
  providerReady,
  switchProvider,
  visibleProvider,
  type ProviderKind,
} from "@shared/memory/providers";
import { DEFAULT_FOCUS_ID } from "@shared/memory/seed";

const factFlights = new Set<string>();
const memoryFlights = new Set<string>();
const NEIGHBORHOOD_FLIGHTS = new Set<string>();

class MemorySession {
  embed = defaultEmbed();
  llm = defaultLlm();
  connected = false;
  probing = false;
  error = "";
  focusId: string | null = null;
  factQ = "";
  memoryQ = "";
  factTotal = 0;
  factMatched = 0;
  factsReady = false;
  factRows = new Map<number, FactRowT>();
  memoryTotal = 0;
  memoryMatched = 0;
  memoriesReady = false;
  memoryRows = new Map<number, UnitRowT>();
  graph: NeighborhoodT | null = null;
  answer = "";
  asking = false;

  constructor() {
    makeAutoObservable(this);
  }

  prefs(): MemoryPrefsT {
    return { embed: { ...this.embed }, llm: { ...this.llm } };
  }

  hydrate(prefs: MemoryPrefsT): void {
    if (!Value.Check(MemoryPrefs, prefs)) return;
    this.embed = { ...prefs.embed };
    this.llm = { ...prefs.llm };
  }

  statusLine(): string {
    if (!this.connected) return "Not connected";
    return connectedStatus(this.embed, this.llm);
  }

  setWhere(kind: ProviderKind, where: "local" | "remote" | "cli"): void {
    if (kind === "embed" && where === "cli") return;
    this.error = "";
    if (kind === "embed") this.embed = switchProvider(this.embed, where);
    else this.llm = switchProvider(this.llm, where);
  }

  setField(kind: ProviderKind, field: "endpoint" | "model", value: string): void {
    this.error = "";
    if (kind === "embed") this.embed = editProvider(this.embed, field, value);
    else this.llm = editProvider(this.llm, field, value);
  }

  setFactQuery(q: string): void {
    if (q === this.factQ) return;
    this.factQ = q;
    this.factRows.clear();
    this.factsReady = false;
  }

  setMemoryQuery(q: string): void {
    if (q === this.memoryQ) return;
    this.memoryQ = q;
    this.memoryRows.clear();
    this.memoriesReady = false;
  }

  focus(id: string): void {
    if (!id || this.focusId === id) return;
    this.focusId = id;
  }

  factIndex(unitId: string): number {
    let found = -1;
    this.factRows.forEach((row, index) => {
      if (row.unitId === unitId) found = index;
    });
    return found;
  }

  memoryIndex(id: string): number {
    let found = -1;
    this.memoryRows.forEach((row, index) => {
      if (row.id === id) found = index;
    });
    return found;
  }

  async connect(): Promise<void> {
    if (this.probing) return;
    if (!providerReady(this.embed) || !providerReady(this.llm)) {
      this.error = EMPTY_PROVIDER_ERROR;
      return;
    }
    this.probing = true;
    this.error = "";
    const embedVisible = visibleProvider(this.embed);
    const llmVisible = visibleProvider(this.llm);
    let failed = "memory host is not running";
    let ok = false;
    try {
      const result = await window.ultra?.memory?.connect({
        embed: {
          where: this.embed.where,
          endpoint: embedVisible.endpoint.trim(),
          model: embedVisible.model.trim(),
        },
        llm: {
          where: this.llm.where,
          endpoint: llmVisible.endpoint.trim(),
          model: llmVisible.model.trim(),
        },
      });
      if (result && Value.Check(MemoryConnectResult, result) && "ok" in result) ok = true;
      else if (result && Value.Check(MemoryConnectResult, result) && "reason" in result) failed = result.reason;
    } catch {
      failed = "memory host is not running";
    }
    runInAction(() => {
      this.probing = false;
      if (!ok) {
        this.error = failed;
        this.connected = false;
        return;
      }
      this.connected = true;
      this.error = "";
      if (!this.focusId) this.focusId = DEFAULT_FOCUS_ID;
    });
  }

  async ask(text: string): Promise<void> {
    const question = text.trim().slice(0, 4_000);
    if (!question || this.asking) return;
    if (this.llm.where !== "cli") {
      this.answer = "Ask needs a connected CLI language model";
      return;
    }
    this.asking = true;
    this.answer = "";
    let next = "memory host is not running";
    try {
      const result = await window.ultra?.memory?.ask({ text: question });
      if (result && Value.Check(MemoryAskResult, result) && "text" in result) next = result.text;
      else if (result && Value.Check(MemoryAskResult, result) && "reason" in result) next = result.reason;
    } catch {
      next = "memory host is not running";
    }
    runInAction(() => {
      this.asking = false;
      this.answer = next;
    });
  }

  async disconnect(): Promise<void> {
    try {
      await window.ultra?.memory?.disconnect();
    } catch {
      /* leaving the screen does not need the host */
    }
    runInAction(() => {
      this.connected = false;
      this.factsReady = false;
      this.memoriesReady = false;
      this.factRows.clear();
      this.memoryRows.clear();
      this.graph = null;
      this.answer = "";
      this.asking = false;
    });
  }

  async loadFacts(offset: number, limit: number): Promise<void> {
    if (this.rangeCached(this.factsReady, this.factMatched, this.factRows, offset, limit)) return;
    const q = this.factQ;
    const key = `${q}\u0000${offset}\u0000${limit}`;
    if (factFlights.has(key)) return;
    factFlights.add(key);
    try {
      const page = await window.ultra?.memory?.facts({ offset, limit, q });
      if (q !== this.factQ) return;
      runInAction(() => {
        if (!page || !Value.Check(FactWindow, page)) {
          this.factsReady = true;
          this.factTotal = 0;
          this.factMatched = 0;
          return;
        }
        this.factsReady = true;
        this.factTotal = page.total;
        this.factMatched = page.matched;
        page.rows.forEach((row, index) => this.factRows.set(offset + index, row));
      });
    } finally {
      factFlights.delete(key);
    }
  }

  async loadMemories(offset: number, limit: number): Promise<void> {
    if (this.rangeCached(this.memoriesReady, this.memoryMatched, this.memoryRows, offset, limit)) return;
    const q = this.memoryQ;
    const key = `${q}\u0000${offset}\u0000${limit}`;
    if (memoryFlights.has(key)) return;
    memoryFlights.add(key);
    try {
      const page = await window.ultra?.memory?.memories({ offset, limit, q });
      if (q !== this.memoryQ) return;
      runInAction(() => {
        if (!page || !Value.Check(UnitWindow, page)) {
          this.memoriesReady = true;
          this.memoryTotal = 0;
          this.memoryMatched = 0;
          return;
        }
        this.memoriesReady = true;
        this.memoryTotal = page.total;
        this.memoryMatched = page.matched;
        page.rows.forEach((row, index) => this.memoryRows.set(offset + index, row));
      });
    } finally {
      memoryFlights.delete(key);
    }
  }

  async loadNeighborhood(): Promise<void> {
    const focusId = this.focusId ?? DEFAULT_FOCUS_ID;
    if (NEIGHBORHOOD_FLIGHTS.has(focusId)) return;
    NEIGHBORHOOD_FLIGHTS.add(focusId);
    try {
      const graph = await window.ultra?.memory?.neighborhood({ focusId });
      if (focusId !== (this.focusId ?? DEFAULT_FOCUS_ID)) return;
      runInAction(() => {
        this.graph = graph && Value.Check(Neighborhood, graph) ? graph : { nodes: [], edges: [], clipped: false };
      });
    } finally {
      NEIGHBORHOOD_FLIGHTS.delete(focusId);
    }
  }

  private rangeCached(
    ready: boolean,
    matched: number,
    rows: Map<number, unknown>,
    offset: number,
    limit: number,
  ): boolean {
    if (!ready) return false;
    const last = Math.min(offset + limit, matched);
    for (let index = offset; index < last; index += 1) {
      if (!rows.has(index)) return false;
    }
    return true;
  }
}

export const memorySession = new MemorySession();

export function resetMemorySession(): void {
  runInAction(() => {
    memorySession.hydrate({ embed: defaultEmbed(), llm: defaultLlm() });
    memorySession.connected = false;
    memorySession.probing = false;
    memorySession.error = "";
    memorySession.focusId = null;
    memorySession.factQ = "";
    memorySession.memoryQ = "";
    memorySession.factRows.clear();
    memorySession.memoryRows.clear();
    memorySession.factsReady = false;
    memorySession.memoriesReady = false;
    memorySession.factTotal = 0;
    memorySession.factMatched = 0;
    memorySession.memoryTotal = 0;
    memorySession.memoryMatched = 0;
    memorySession.graph = null;
    memorySession.answer = "";
    memorySession.asking = false;
  });
}
