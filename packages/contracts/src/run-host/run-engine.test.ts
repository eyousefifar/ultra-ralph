import { createRunEngine, type RunDriver } from "./run-engine";
import type { RunEventT } from "../contracts/run";
import { framesFor, loadMockScript } from "./mock-script";

function collect(order: string[], driver: RunDriver) {
  const delivered: RunEventT[] = [];
  const engine = createRunEngine(order, driver, {
    runId: "run-test1",
    now: () => 1_725_300_000_000,
  });
  engine.onEvent((event) => delivered.push(event));
  return { engine, delivered };
}

const okDriver: RunDriver = {
  async runNode(emit, signal, nodeId) {
    void signal;
    emit({
      type: "node-status",
      nodeId,
      status: "ok",
      sentence: "done",
      body: "done",
    });
  },
};

describe("run engine — one agent at a time", () => {
  it("runs canvas order and finishes without token totals", async () => {
    const { engine, delivered } = collect(["node-a", "node-b"], okDriver);
    await engine.start();
    expect(delivered[0]).toMatchObject({
      type: "run-started",
      transport: "live",
    });
    const running = delivered.flatMap((event) =>
      event.type === "node-status" && event.status === "running" ? [event.nodeId] : [],
    );
    expect(running).toEqual(["node-a", "node-b"]);
    const bRunning = delivered.findIndex(
      (event) => event.type === "node-status" && event.nodeId === "node-b" && event.status === "running",
    );
    const aOk = delivered.findIndex(
      (event) => event.type === "node-status" && event.nodeId === "node-a" && event.status === "ok",
    );
    expect(aOk).toBeLessThan(bRunning);
    expect(delivered.at(-1)).toMatchObject({
      type: "run-finished",
      status: "ok",
      phase: "finished",
    });
    expect(delivered.at(-1)).not.toHaveProperty("totalTokens");
  });

  it("retries the same agent and does not start the next one after exhaustion", async () => {
    const driver: RunDriver = {
      async runNode(emit, signal, nodeId) {
        void signal;
        emit({
          type: "node-status",
          nodeId,
          status: "failed",
          sentence: "nope",
          body: "nope",
        });
      },
    };
    const { delivered, engine } = collect(["node-a", "node-b"], driver);
    await engine.start();
    const starts = delivered.flatMap((event) =>
      event.type === "node-status" && event.status === "running" ? [event.nodeId] : [],
    );
    expect(starts).toEqual(["node-a", "node-a", "node-a"]);
    expect(
      delivered.some(
        (event) => event.type === "node-status" && event.nodeId === "node-b" && event.status === "running",
      ),
    ).toBe(false);
    expect(delivered.at(-1)).toMatchObject({
      type: "run-finished",
      status: "failed",
      phase: "finished",
    });
  });

  it("stops at the waiting agent and does not start the rest", async () => {
    const driver: RunDriver = {
      async runNode(_emit, signal) {
        await new Promise<void>((resolve) => {
          if (signal.aborted) resolve();
          else signal.addEventListener("abort", () => resolve(), { once: true });
        });
      },
    };
    const { engine, delivered } = collect(["node-a", "node-b"], driver);
    const pending = engine.start();
    await new Promise((resolve) => setTimeout(resolve, 20));
    engine.cancel();
    await pending;
    expect(
      delivered.some((event) => event.type === "node-status" && event.nodeId === "node-a" && event.status === "killed"),
    ).toBe(true);
    expect(
      delivered.some(
        (event) => event.type === "node-status" && event.nodeId === "node-b" && event.status === "running",
      ),
    ).toBe(false);
    expect(delivered.at(-1)).toMatchObject({
      type: "run-finished",
      status: "cancelled",
      phase: "cancelled",
    });
  });

  it("plays a checker-failed fixture without calling the driver", async () => {
    let called = false;
    const driver: RunDriver = {
      async runNode() {
        called = true;
      },
    };
    const script = loadMockScript({ version: 1, mode: "checker-failed" });
    const frames = framesFor(script, [
      { id: "node-source", label: "Source" },
      { id: "node-checker", label: "Checker" },
      { id: "node-publish", label: "Publish" },
    ]);
    const { engine, delivered } = collect(["node-source", "node-checker", "node-publish"], driver);
    await engine.play(frames, 0);
    expect(called).toBe(false);
    expect(delivered).toContainEqual(
      expect.objectContaining({
        type: "node-status",
        nodeId: "node-checker",
        status: "failed",
      }),
    );
    expect(delivered).toContainEqual(
      expect.objectContaining({
        type: "node-status",
        nodeId: "node-publish",
        status: "skipped",
      }),
    );
    expect(delivered.at(-1)).toMatchObject({
      type: "run-finished",
      status: "failed",
      phase: "checker-failed",
    });
  });

  it("refuses a second start and a bad id", async () => {
    const { engine } = collect(["node-a"], okDriver);
    await engine.start();
    await expect(engine.start()).rejects.toThrow(/twice/);
    expect(() => createRunEngine(["nope"], okDriver)).toThrow(/bad node id/);
  });
});
