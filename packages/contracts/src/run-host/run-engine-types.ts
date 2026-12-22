import type { RunEventT, DriverEventT } from "../contracts/run";

export type DriverEvent = DriverEventT;

/** What the engine's emit admits: any contract event minus identity/sequence. */
export type EmitInput = DistributiveOmit<RunEventT, "seq" | "at" | "runId">;

/** One mock frame. `settle` on the last frame ends the run. */
export interface HandoffFrame {
  nodes: Array<{
    id: string;
    status: "queued" | "running" | "ok" | "failed" | "skipped" | "killed";
    sentence?: string;
    body?: string;
  }>;
  settle?: {
    status: "ok" | "failed" | "cancelled";
    phase: "finished" | "checker-failed" | "cancelled";
  };
}

/**
 * Executes one agent. The engine owns order and retries. The driver does not
 * receive the previous agent's transcript.
 */
export interface RunDriver {
  runNode(emit: (event: DriverEventT) => void, signal: AbortSignal, nodeId: string, attempt: number): Promise<void>;
}

export type RunEngineState = "idle" | "running" | "settled";

export interface RunEngineStats {
  lastSeq: number;
  ackedThrough: number;
  pending: number;
  delivered: number;
  status: "idle" | "running" | "ok" | "failed" | "cancelled";
}

export interface RunEngine {
  onEvent(handler: (event: RunEventT) => void): void;
  /** Live schedule: one agent at a time, in `order`. */
  start(): Promise<void>;
  /** Mock schedule: handoff frames on a timer. Does not call the driver. */
  play(frames: readonly HandoffFrame[], intervalMs: number): Promise<void>;
  ack(runId: string, seq: number): void;
  cancel(): void;
  stats(): RunEngineStats;
}

export interface RunEngineOptions {
  runId?: string;
  now?: () => number;
  /** Starts per agent, including the first. Default MAX_ATTEMPTS (3). */
  maxStarts?: number;
  transport?: "mock" | "live";
  /** After cancel(), how long a driver may hold the run open (ms). */
  cancelGraceMs?: number;
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
