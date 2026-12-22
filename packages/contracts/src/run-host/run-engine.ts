import { Value } from "@sinclair/typebox/value";
import { RunEvent, MAX_ATTEMPTS, type RunEventT } from "../contracts/run";
import type { EmitInput, RunDriver, RunEngine, RunEngineOptions, RunEngineStats } from "./run-engine-types";

export type {
  DriverEvent,
  EmitInput,
  HandoffFrame,
  RunDriver,
  RunEngine,
  RunEngineOptions,
  RunEngineState,
  RunEngineStats,
} from "./run-engine-types";

const NODE_ID = /^node-[a-z0-9-]+$/;

function newRunId(): string {
  const tail = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`.replace(/[^a-z0-9]/g, "");
  return `run-${tail}`;
}

/**
 * One agent at a time, in canvas order. Completion is whatever the driver
 * reports after the process exits. No gates, no fan-out, no payload pipe.
 */
export function createRunEngine(
  order: readonly string[],
  driver: RunDriver,
  options: RunEngineOptions = {},
): RunEngine {
  if (order.length > 40) throw new Error("run-engine: order exceeds 40 agents");
  for (const id of order) {
    if (!NODE_ID.test(id)) throw new Error(`run-engine: bad node id ${id}`);
  }
  if (new Set(order).size !== order.length) throw new Error("run-engine: duplicate id in order");

  const runId = options.runId ?? newRunId();
  const now = options.now ?? Date.now;
  const maxStarts = options.maxStarts ?? MAX_ATTEMPTS;
  const transport = options.transport ?? "live";
  const cancelGraceMs = options.cancelGraceMs ?? 2_000;
  let seq = 0;
  let ackedThrough = 0;
  let delivered = 0;
  let state: RunEngineStats["status"] = "idle";
  let handler: ((event: RunEventT) => void) | null = null;
  const abort = new AbortController();
  let grace: ReturnType<typeof setTimeout> | null = null;

  function admit(partial: EmitInput): RunEventT {
    const event = { ...partial, runId, seq: seq + 1, at: now() };
    if (!Value.Check(RunEvent, event)) {
      throw new Error(`run-engine: refused ${partial.type}`);
    }
    seq += 1;
    delivered += 1;
    handler?.(event);
    return event;
  }

  function finish(status: "ok" | "failed" | "cancelled", phase: "finished" | "checker-failed" | "cancelled"): void {
    if (state !== "running") return;
    state = status;
    if (grace) clearTimeout(grace);
    admit({ type: "run-finished", status, phase, ackedThrough });
  }

  function begin(): void {
    if (state !== "idle") throw new Error("run-engine: start called twice");
    state = "running";
    admit({
      type: "run-started",
      transport,
      ...(order.length > 0 ? { order: [...order] } : {}),
    });
  }

  async function cancelledAt(nodeId: string | null): Promise<void> {
    if (state !== "running") return;
    if (nodeId) {
      admit({
        type: "node-status",
        nodeId,
        status: "killed",
        sentence: "operator stopped the run",
        body: "The operator stopped the run.",
      });
    }
    finish("cancelled", "cancelled");
  }

  return {
    onEvent(next) {
      handler = next;
    },
    ack(id, upTo) {
      if (id !== runId) return;
      if (upTo > ackedThrough && upTo <= seq) ackedThrough = upTo;
    },
    cancel() {
      if (state !== "running") return;
      abort.abort();
      if (grace) return;
      grace = setTimeout(() => finish("cancelled", "cancelled"), cancelGraceMs);
    },
    stats() {
      return {
        lastSeq: seq,
        ackedThrough,
        pending: seq - ackedThrough,
        delivered,
        status: state,
      };
    },
    async play(frames, intervalMs) {
      begin();
      let waiting: string | null = null;
      for (const frame of frames) {
        if (abort.signal.aborted) {
          await cancelledAt(waiting);
          return;
        }
        if (intervalMs > 0) {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, intervalMs);
            abort.signal.addEventListener(
              "abort",
              () => {
                clearTimeout(timer);
                resolve();
              },
              { once: true },
            );
          });
        }
        if (abort.signal.aborted) {
          await cancelledAt(waiting);
          return;
        }
        for (const node of frame.nodes) {
          admit({
            type: "node-status",
            nodeId: node.id,
            status: node.status,
            ...(node.sentence ? { sentence: node.sentence } : {}),
            ...(node.body !== undefined ? { body: node.body } : {}),
          });
          if (node.status === "running") waiting = node.id;
          if (
            node.status === "ok" ||
            node.status === "failed" ||
            node.status === "killed" ||
            node.status === "skipped"
          ) {
            if (waiting === node.id) waiting = null;
          }
        }
        if (frame.settle) {
          finish(frame.settle.status, frame.settle.phase);
          return;
        }
      }
      if (abort.signal.aborted) {
        await cancelledAt(waiting);
        return;
      }
      finish("ok", "finished");
    },
    async start() {
      begin();
      for (const id of order) {
        admit({
          type: "node-status",
          nodeId: id,
          status: "queued",
          sentence: "has not started",
          body: "Has not started.",
        });
      }
      for (const id of order) {
        let passed = false;
        for (let attempt = 1; attempt <= maxStarts; attempt += 1) {
          if (abort.signal.aborted) {
            await cancelledAt(id);
            return;
          }
          admit({
            type: "node-status",
            nodeId: id,
            status: "running",
            sentence: "waiting",
            body: "This harness is waiting.",
          });
          const seen = { status: null as "ok" | "failed" | null };
          try {
            await driver.runNode(
              (event) => {
                if (abort.signal.aborted || state !== "running") return;
                if (event.nodeId !== id) return;
                seen.status = event.status;
                admit({
                  type: "node-status",
                  nodeId: id,
                  status: event.status,
                  ...(event.sentence ? { sentence: event.sentence } : {}),
                  ...(event.body !== undefined ? { body: event.body } : {}),
                });
              },
              abort.signal,
              id,
              attempt,
            );
          } catch (err) {
            if (abort.signal.aborted) {
              await cancelledAt(id);
              return;
            }
            const detail = String(err instanceof Error ? err.message : err).slice(0, 300);
            seen.status = "failed";
            admit({
              type: "node-status",
              nodeId: id,
              status: "failed",
              sentence: detail.slice(0, 120),
              body: detail,
            });
          }
          if (abort.signal.aborted) {
            await cancelledAt(id);
            return;
          }
          if (seen.status === "ok") {
            passed = true;
            break;
          }
          if (seen.status !== "failed") {
            admit({
              type: "node-status",
              nodeId: id,
              status: "failed",
              sentence: "harness ended without a status",
              body: "harness ended without a status",
            });
          }
        }
        if (!passed) {
          finish("failed", "finished");
          return;
        }
      }
      if (abort.signal.aborted) {
        finish("cancelled", "cancelled");
        return;
      }
      finish("ok", "finished");
    },
  };
}
