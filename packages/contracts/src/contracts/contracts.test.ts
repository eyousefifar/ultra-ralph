import { Value } from "@sinclair/typebox/value";
import { AgentKind, CanvasGraph, canvasGraphRefusal } from "./graph";
import { ChatClientStart, ChatHostStart } from "./chat";
import { ConfigModelsRpc } from "./engine";
import { ModelsNotice } from "./models";
import { StudioClientStart, StudioHostStart } from "./studio";
import { RunEvent, RunSummary } from "./run";
import { ControlRequest, HostMessage, RendererStartRequest, StartRunRequest, UpdateDownloadedNotice } from "./protocol";

const node = {
  id: "node-spec",
  label: "Spec",
  agent: "zcode" as const,
  model: "",
  md: "spec.md",
  purpose: "Draft the spec",
  position: { x: 0, y: 0 },
};

const canvas = {
  version: 2 as const,
  name: "graph",
  authoredVersion: 0,
  order: ["node-spec"],
  nodes: [node],
  edges: [],
};

describe("canvas graph contracts", () => {
  it("accepts a canvas and rejects a long label", () => {
    expect(Value.Check(CanvasGraph, canvas)).toBe(true);
    expect(canvasGraphRefusal(canvas)).toBeNull();
    expect(
      canvasGraphRefusal({
        ...canvas,
        nodes: [{ ...node, label: "x".repeat(81) }],
      }),
    ).not.toBeNull();
  });

  it("rejects ports, gates, and edge kinds on the canvas file", () => {
    expect(Value.Check(CanvasGraph, { ...canvas, gates: [] })).toBe(false);
    expect(
      Value.Check(CanvasGraph, {
        ...canvas,
        edges: [
          {
            id: "edge-a",
            source: "node-spec",
            target: "node-spec",
            kind: "data",
          },
        ],
      }),
    ).toBe(false);
  });
});

describe("run events", () => {
  const base = { runId: "run-abc123", at: 1725300000000, seq: 1 };

  it("accepts status and a phased finish", () => {
    expect(
      Value.Check(RunEvent, {
        ...base,
        type: "run-started",
        transport: "mock",
        order: ["node-spec"],
      }),
    ).toBe(true);
    expect(
      Value.Check(RunEvent, {
        ...base,
        type: "node-status",
        nodeId: "node-spec",
        status: "ok",
        sentence: "hello",
      }),
    ).toBe(true);
    expect(
      Value.Check(RunEvent, {
        ...base,
        type: "run-finished",
        status: "ok",
        phase: "finished",
        ackedThrough: 12,
      }),
    ).toBe(true);
    expect(
      Value.Check(RunEvent, {
        ...base,
        type: "run-finished",
        status: "cancelled",
        phase: "cancelled",
        ackedThrough: 2,
      }),
    ).toBe(true);
  });

  it("rejects logs, usage, and token totals", () => {
    expect(
      Value.Check(RunEvent, {
        ...base,
        type: "node-log",
        nodeId: "node-spec",
        level: "info",
        line: "hello",
      }),
    ).toBe(false);
    expect(
      Value.Check(RunEvent, {
        ...base,
        type: "run-finished",
        status: "ok",
        totalTokens: 1,
        phase: "finished",
        ackedThrough: 1,
      }),
    ).toBe(false);
    expect(
      Value.Check(RunEvent, {
        ...base,
        type: "node-status",
        nodeId: "node-spec",
        status: "reused",
      }),
    ).toBe(false);
  });

  it("accepts a run summary and rejects a token history row", () => {
    expect(
      Value.Check(RunSummary, {
        id: "run-abc123",
        graphPath: "/tmp/app/run.graph",
        transport: "mock",
        phase: "finished",
        startedAt: 1,
        finishedAt: 2,
        agents: [{ id: "node-spec", status: "ok", sentence: "hello" }],
      }),
    ).toBe(true);
    expect(
      Value.Check(RunSummary, {
        runId: "run-abc123",
        status: "ok",
        totalTokens: 1,
        totalCostUsd: 0,
        at: 1,
      }),
    ).toBe(false);
  });
});

describe("start requests", () => {
  it("the renderer start has no graph", () => {
    const request = {
      kind: "start-run",
      graphPath: "run.graph",
      approved: true,
      transport: "mock",
    };
    expect(Value.Check(RendererStartRequest, request)).toBe(true);
    expect(Value.Check(RendererStartRequest, { ...request, graph: canvas })).toBe(false);
    expect(
      Value.Check(RendererStartRequest, {
        ...request,
        fixture: "checker-failed.json",
      }),
    ).toBe(true);
  });

  it("main forwards a project, a graph file, and approval", () => {
    const request = {
      kind: "start-run",
      transport: "live",
      approved: true,
      projectRoot: "/tmp/app",
      graphFile: "run.graph",
    };
    expect(Value.Check(StartRunRequest, request)).toBe(true);
    expect(Value.Check(ControlRequest, request)).toBe(true);
    expect(Value.Check(StartRunRequest, { ...request, approved: false })).toBe(false);
    expect(
      Value.Check(ControlRequest, {
        kind: "ack",
        runId: "run-abc123",
        upTo: -1,
      }),
    ).toBe(false);
  });
});

describe("updater notices (dedicated channel, never run-error)", () => {
  it("accepts update-available and a versioned update-downloaded", () => {
    expect(Value.Check(HostMessage, { kind: "update-available" })).toBe(true);
    expect(
      Value.Check(UpdateDownloadedNotice, {
        kind: "update-downloaded",
        version: "0.1.1",
      }),
    ).toBe(true);
    expect(Value.Check(HostMessage, { kind: "update-downloaded", version: "0.1.1" })).toBe(true);
  });

  it("rejects an update-downloaded notice without a version", () => {
    expect(Value.Check(UpdateDownloadedNotice, { kind: "update-downloaded" })).toBe(false);
    expect(Value.Check(HostMessage, { kind: "update-downloaded" })).toBe(false);
  });

  it("accepts a bounded update-error notice", () => {
    expect(
      Value.Check(HostMessage, {
        kind: "update-error",
        message: "download failed",
      }),
    ).toBe(true);
    expect(Value.Check(HostMessage, { kind: "update-error" })).toBe(false);
    expect(
      Value.Check(HostMessage, {
        kind: "update-error",
        message: "x".repeat(301),
      }),
    ).toBe(false);
  });
});

describe("omp and model selection contracts", () => {
  const snapshot = { graph: "g", agents: [], edges: [], order: [], memory: "", run: "" };
  const chatBase = { agent: "omp", text: "hi", snapshot, pins: [] };
  const studioFields = {
    agent: "omp",
    target: "a.md",
    instruction: "edit",
    document: "",
    files: [],
    memory: [],
  };

  it("accepts omp as an agent kind and config models target", () => {
    expect(Value.Check(AgentKind, "omp")).toBe(true);
    expect(Value.Check(ConfigModelsRpc, { agent: "omp" })).toBe(true);
  });

  it("accepts optional model fields on chat and studio starts", () => {
    expect(Value.Check(ChatClientStart, { kind: "start", ...chatBase })).toBe(true);
    expect(Value.Check(ChatClientStart, { kind: "start", ...chatBase, model: "zai/glm-5.4" })).toBe(true);
    expect(Value.Check(ChatClientStart, { kind: "start", ...chatBase, model: "x".repeat(129) })).toBe(false);
    expect(Value.Check(ChatHostStart, { kind: "chat-start", ...chatBase })).toBe(true);
    expect(Value.Check(ChatHostStart, { kind: "chat-start", ...chatBase, model: "gpt-6.1-sol" })).toBe(true);
    expect(Value.Check(ChatHostStart, { kind: "chat-start", ...chatBase, model: "x".repeat(129) })).toBe(false);

    expect(Value.Check(StudioClientStart, { kind: "start", ...studioFields })).toBe(true);
    expect(Value.Check(StudioClientStart, { kind: "start", ...studioFields, model: "sonnet" })).toBe(true);
    expect(Value.Check(StudioClientStart, { kind: "start", ...studioFields, model: "x".repeat(129) })).toBe(false);
    expect(Value.Check(StudioHostStart, { kind: "studio-start", projectRoot: "/tmp", ...studioFields })).toBe(true);
    expect(
      Value.Check(StudioHostStart, { kind: "studio-start", projectRoot: "/tmp", ...studioFields, model: "sonnet" }),
    ).toBe(true);
    expect(
      Value.Check(StudioHostStart, {
        kind: "studio-start",
        projectRoot: "/tmp",
        ...studioFields,
        model: "x".repeat(129),
      }),
    ).toBe(false);
  });

  it("allows a large omp model catalog in the models notice", () => {
    const models = Array.from({ length: 70 }, (_, index) => ({ id: `m${index}` }));
    expect(Value.Check(ModelsNotice, { kind: "models", reqId: 1, agent: "omp", models })).toBe(true);
    expect(
      Value.Check(ModelsNotice, {
        kind: "models",
        reqId: 1,
        agent: "omp",
        models: Array.from({ length: 401 }, (_, index) => ({ id: `m${index}` })),
      }),
    ).toBe(false);
  });
});
