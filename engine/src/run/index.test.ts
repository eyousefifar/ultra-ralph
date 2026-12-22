import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Value } from "@sinclair/typebox/value";
import { RunEvent } from "@shared/contracts/run";
import type { ClientConnection, EngineContext } from "../protocol/types";
import { ProtocolError } from "../protocol/types";
import type { PtyModule } from "../pty";
import type { PtyRegistry } from "../pty/registry";
import { createRunModule } from "./index";

function fakePty() {
  const calls = { killAll: 0, reset: 0 };
  const registry: PtyRegistry = {
    spawn: () => {
      throw new Error("not used by mock runs");
    },
    attach: () => null,
    detach: () => {},
    write: () => {},
    resize: () => {},
    ack: () => {},
    kill: () => {},
    killAll: async () => {
      calls.killAll += 1;
    },
    reset: () => {
      calls.reset += 1;
    },
    sessions: () => [],
    ringBytes: () => 0,
  };
  const mod: PtyModule = {
    registry: () => registry,
  };
  return { mod, calls };
}

function fakeCtx(env: Record<string, string | undefined> = process.env as Record<string, string | undefined>) {
  const events: unknown[] = [];
  const ctx: EngineContext = {
    role: "run",
    dataDir: "/tmp",
    env,
    version: "0.2.0",
    notify(method, params) {
      if (method === "run.event") events.push(params);
    },
    notifyPty() {},
  };
  return { ctx, events };
}

const conn = {
  id: 1,
  kind: "events",
  sendText() {},
  sendBinary() {},
  close() {},
} satisfies ClientConnection;

const GRAPH = {
  version: 2,
  name: "test",
  authoredVersion: 0,
  order: ["node-a"],
  nodes: [
    {
      id: "node-a",
      label: "source",
      agent: "zcode",
      model: "",
      md: "Do the thing.",
      purpose: "",
      position: { x: 0, y: 0 },
    },
  ],
  edges: [],
};

async function until(predicate: () => boolean, ms = 3_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("condition not met in time");
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe("run module", () => {
  let projectRoot: string;

  beforeEach(() => {
    projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ultra-run-test-"));
    fs.writeFileSync(path.join(projectRoot, "test.graph"), JSON.stringify(GRAPH));
  });

  afterEach(() => {
    fs.rmSync(projectRoot, { recursive: true, force: true });
  });

  it("plays a mock run and posts contract-conformant run.event notices", async () => {
    const pty = fakePty();
    const mod = createRunModule({
      pty: pty.mod,
      env: process.env as Record<string, string | undefined>,
    });
    const { ctx, events } = fakeCtx();
    const result = await mod.methods!["run.start"]!(
      {
        projectRoot,
        graphPath: "test.graph",
        approved: true,
        transport: "mock",
      },
      ctx,
      conn,
    );
    expect(result).toEqual({ ok: true });
    await until(() => events.some((event) => (event as { type?: string }).type === "run-finished"));
    for (const event of events) expect(Value.Check(RunEvent, event)).toBe(true);
    const first = events[0] as {
      type: string;
      transport?: string;
      order?: string[];
    };
    expect(first).toMatchObject({
      type: "run-started",
      transport: "mock",
      order: ["node-a"],
    });
    expect(events.some((event) => (event as { type?: string }).type === "run-finished")).toBe(true);
    expect(pty.calls.killAll).toBeGreaterThanOrEqual(1);
    expect(pty.calls.reset).toBeGreaterThanOrEqual(1);
    await mod.stop?.(ctx);
  });

  it("validates params and reports refusals as error notices", async () => {
    const pty = fakePty();
    const mod = createRunModule({
      pty: pty.mod,
      env: process.env as Record<string, string | undefined>,
    });
    const { ctx, events } = fakeCtx();

    await expect(mod.methods!["run.start"]!({}, ctx, conn)).rejects.toBeInstanceOf(ProtocolError);

    expect(
      await mod.methods!["run.start"]!(
        {
          projectRoot,
          graphPath: "test.graph",
          approved: false,
          transport: "mock",
        },
        ctx,
        conn,
      ),
    ).toEqual({ ok: false });
    expect(events.at(-1)).toEqual({
      kind: "error",
      message: "run refused: operator review approval missing",
    });

    await mod.methods!["run.start"]!(
      {
        projectRoot,
        graphPath: "../escape.graph",
        approved: true,
        transport: "mock",
      },
      ctx,
      conn,
    );
    expect(events.at(-1)).toEqual({
      kind: "error",
      message: "graph file is not in the project",
    });

    await mod.methods!["run.start"]!(
      {
        projectRoot: path.join(projectRoot, "missing"),
        graphPath: "test.graph",
        approved: true,
        transport: "mock",
      },
      ctx,
      conn,
    );
    expect(events.at(-1)).toEqual({
      kind: "error",
      message: "Select a project before starting a live run",
    });

    await mod.methods!["run.start"]!(
      {
        projectRoot,
        graphPath: "test.graph",
        approved: true,
        transport: "mock",
        fixture: "missing.json",
      },
      ctx,
      conn,
    );
    expect(events.at(-1)).toEqual({
      kind: "error",
      message: "mock fixture is not available",
    });

    expect(() => mod.methods!["run.ack"]!({ runId: "run-x", upTo: -1 }, ctx, conn)).toThrow(ProtocolError);
    expect(() => mod.methods!["run.cancel"]!({}, ctx, conn)).toThrow(ProtocolError);
    expect(mod.methods!["run.ack"]!({ runId: "run-x", upTo: 0 }, ctx, conn)).toEqual({ ok: true });
    expect(mod.methods!["run.cancel"]!({ runId: "run-x" }, ctx, conn)).toEqual({
      ok: true,
    });
    await mod.stop?.(ctx);
  });

  it("stop cancels an active mock run and settles bounded", async () => {
    const pty = fakePty();
    const mod = createRunModule({
      pty: pty.mod,
      env: process.env as Record<string, string | undefined>,
    });
    const { ctx, events } = fakeCtx();
    await mod.methods!["run.start"]!(
      {
        projectRoot,
        graphPath: "test.graph",
        approved: true,
        transport: "mock",
        fixture: "slow.json",
      },
      ctx,
      conn,
    );
    const started = Date.now();
    await mod.stop?.(ctx);
    expect(Date.now() - started).toBeLessThan(4_000);
    expect(events.length).toBeGreaterThan(0);
  });
});
