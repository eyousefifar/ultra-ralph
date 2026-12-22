import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBridge } from "./index";
import { installRpc, installShell, restoreWebSocket, stubWebSocket, tick } from "./test-harness";

const originalFetch = globalThis.fetch;
const originalWebSocket = globalThis.WebSocket;

beforeEach(() => {
  stubWebSocket();
});

afterEach(() => {
  restoreWebSocket(originalWebSocket);
  (globalThis as unknown as { fetch: typeof fetch }).fetch = originalFetch;
  delete window.__ULTRA_TEST_SHELL__;
  delete window.__ULTRA_SHELL_STUB__;
  delete window.__ULTRA_TEST_ENGINE__;
});

describe("bridge prefs context and project/graph RPCs", () => {
  it("tracks prefs context and sends projectRoot/openGraph with RPCs", async () => {
    const shell = installShell({
      prefs: {
        version: 2,
        recentProjects: ["/proj-a", "/proj-b"],
        open: { projectPath: "/proj-a", graphFile: "main.graph" },
      },
    });
    const rpc = installRpc({
      "graph.list": ["main.graph"],
      "graph.ensure": (params: unknown) => ({
        name: "main.graph",
        graph: { version: 2, nodes: [], edges: [] },
        echoed: params,
      }),
      "graph.read": { version: 2, nodes: [], edges: [] },
      "graph.open": "other.graph",
      "graph.write": { ok: true },
      "project.list": { paths: ["a.md"] },
      "project.read": (params: unknown) => ({
        path: (params as { path: string }).path,
        text: "hi",
      }),
      "project.write": (params: unknown) => ({
        ok: true,
        path: (params as { path: string }).path,
      }),
      "project.delete": (params: unknown) => ({
        ok: true,
        path: (params as { path: string }).path,
      }),
      "studio.read": { file: { version: 1, agents: {} } },
      "studio.write": { ok: true },
      "chat.read": {
        version: 1,
        active: "c-new",
        threads: [{ id: "c-new", messages: [] }],
      },
      "chat.write": { ok: true },
      "chat.turn": { ok: true },
      "state.load": null,
    });
    window.__ULTRA_TEST_ENGINE__ = {
      run: { port: 51234, token: "run-token" },
      memory: { port: 51235, token: "memory-token" },
    };
    const bridge = await createBridge();

    expect(await bridge.project!.list!()).toEqual({
      refused: "no project is open",
    });
    expect(await bridge.studio!.read()).toEqual({
      refused: "no graph file is open",
    });
    expect(await bridge.chat!.read()).toEqual({
      version: 1,
      active: "c-new",
      threads: [{ id: "c-new", messages: [] }],
    });
    expect(await bridge.graph!.list!()).toEqual([]);
    expect(rpc.calls).toHaveLength(0);

    const prefs = await bridge.state.load();
    expect(prefs).toMatchObject({ recentProjects: ["/proj-a", "/proj-b"] });

    expect(await bridge.graph!.list!()).toEqual(["main.graph"]);
    const listCall = rpc.calls.at(-1)!;
    expect(listCall.url).toBe("http://127.0.0.1:51234/v1/rpc");
    expect(listCall.url).not.toContain("run-token");
    expect(listCall.authorization).toBe("Bearer run-token");
    expect(listCall.method).toBe("graph.list");
    expect(listCall.params).toEqual({ projectRoot: "/proj-a" });

    const ensured = (await bridge.graph!.ensure!()) as {
      name: string;
      echoed: unknown;
    };
    expect(ensured.name).toBe("main.graph");
    expect(ensured.echoed).toEqual({
      projectRoot: "/proj-a",
      openGraph: "main.graph",
    });

    await bridge.graph!.write!({ version: 2, nodes: [], edges: [] });
    await tick();
    expect(rpc.calls.filter((call) => call.method === "graph.write").at(-1)?.params).toEqual({
      projectRoot: "/proj-a",
      graphFile: "main.graph",
      graph: { version: 2, nodes: [], edges: [] },
    });

    expect(await bridge.project!.list!()).toEqual({ paths: ["a.md"] });
    expect(rpc.calls.at(-1)?.params).toEqual({ projectRoot: "/proj-a" });
    expect(await bridge.project!.read!({ path: "a.md" })).toEqual({
      path: "a.md",
      text: "hi",
    });
    expect(
      await bridge.project!.write!({
        path: "a.md",
        text: "x",
        createOnly: true,
      }),
    ).toEqual({
      ok: true,
      path: "a.md",
    });
    expect(rpc.calls.at(-1)?.params).toEqual({
      projectRoot: "/proj-a",
      path: "a.md",
      text: "x",
      createOnly: true,
    });
    expect(await bridge.project!.delete!({ path: "a.md" })).toEqual({
      ok: true,
      path: "a.md",
    });

    const refused: string[] = [];
    const offRefused = bridge.graph!.onRefused!((message) => refused.push(message));
    rpc.results["graph.write"] = { refused: "graph is too large" };
    bridge.graph!.write!({ version: 2, nodes: [], edges: [] });
    await tick();
    expect(refused).toEqual(["graph is too large"]);
    rpc.results["graph.write"] = { ok: true };
    offRefused();

    expect(await bridge.graph!.open!("other.graph")).toBe("other.graph");
    expect(rpc.calls.at(-1)?.params).toEqual({
      projectRoot: "/proj-a",
      name: "other.graph",
    });
    await bridge.graph!.write!({ version: 2, nodes: [], edges: [] });
    await tick();
    expect(rpc.calls.filter((call) => call.method === "graph.write").at(-1)?.params).toMatchObject({
      graphFile: "other.graph",
    });
    expect(await bridge.graph!.read!("other.graph")).toEqual({
      version: 2,
      nodes: [],
      edges: [],
    });

    shell.options.pickDir = "/proj-c";
    expect(await bridge.project!.select()).toBe("/proj-c");
    expect(shell.calls.some((call) => call.command === "pick_directory")).toBe(true);
    await bridge.graph!.list!();
    expect(rpc.calls.at(-1)?.params).toEqual({ projectRoot: "/proj-c" });

    shell.options.openRecent = "/proj-d";
    expect(await bridge.project!.openRecent!("/proj-d")).toBe("/proj-d");
    await bridge.graph!.list!();
    expect(rpc.calls.at(-1)?.params).toEqual({ projectRoot: "/proj-d" });

    shell.options.prefsLoadError = "prefs unavailable";
    expect((await bridge.project!.recent!())[0]).toBe("/proj-d");

    bridge.state.save({
      version: 2,
      recentProjects: ["/proj-save"],
      open: { projectPath: "/proj-save", graphFile: "s.graph" },
      memory: { hello: "world" },
    });
    await tick();
    expect(shell.calls.filter((call) => call.command === "prefs_save").at(-1)?.args).toMatchObject({
      value: { recentProjects: ["/proj-save"] },
    });
    await bridge.graph!.list!();
    expect(rpc.calls.at(-1)?.params).toEqual({ projectRoot: "/proj-save" });

    await bridge.studio!.read();
    expect(rpc.calls.at(-1)).toMatchObject({
      method: "studio.read",
      params: { projectRoot: "/proj-save" },
    });
    bridge.studio!.write({ version: 1, agents: {} });
    await tick();
    expect(rpc.calls.filter((call) => call.method === "studio.write").at(-1)?.params).toEqual({
      projectRoot: "/proj-save",
      file: { version: 1, agents: {} },
    });
    await bridge.chat!.read();
    expect(rpc.calls.at(-1)).toMatchObject({
      method: "chat.read",
      params: { projectRoot: "/proj-save" },
    });
    bridge.chat!.write({ version: 1, active: "c-new", threads: [] });
    await tick();
    expect(rpc.calls.filter((call) => call.method === "chat.write").at(-1)?.params).toEqual({
      projectRoot: "/proj-save",
      file: { version: 1, active: "c-new", threads: [] },
    });
    bridge.chat!.turn({ kind: "stop" });
    await tick();
    expect(rpc.calls.at(-1)).toMatchObject({
      method: "chat.turn",
      params: { projectRoot: "/proj-save", message: { kind: "stop" } },
    });
  });

  it("does not throw on transport errors for project and graph domain refusals", async () => {
    const shell = installShell({
      prefs: { version: 2, recentProjects: ["/proj-a"] },
    });
    const rpc = installRpc({
      "project.list": { __rpcError: { code: "busy", message: "engine busy" } },
      "project.read": { __rpcError: { code: "busy", message: "engine busy" } },
      "graph.list": { __rpcError: { code: "busy", message: "engine busy" } },
      "graph.read": { __rpcError: { code: "busy", message: "engine busy" } },
    });
    window.__ULTRA_TEST_ENGINE__ = { run: { port: 51234, token: "run-token" } };
    const bridge = await createBridge();
    await bridge.state.load();
    expect(await bridge.project!.list!()).toEqual({ refused: "engine busy" });
    expect(await bridge.project!.read!({ path: "a.md" })).toEqual({
      path: "a.md",
      reason: "engine busy",
    });
    expect(await bridge.graph!.list!()).toEqual([]);
    expect(await bridge.graph!.read!("x.graph")).toEqual({
      refused: "engine busy",
    });
    expect(rpc.calls.length).toBeGreaterThan(0);
    void shell;
  });

  it("select preserves the open graph for the same project and calls project.use", async () => {
    const shell = installShell({
      prefs: {
        version: 2,
        recentProjects: ["/proj-a"],
        open: { projectPath: "/proj-a", graphFile: "main.graph" },
        runs: { "/proj-a/main.graph": [] },
      },
    });
    const rpc = installRpc({
      "project.use": { ok: true },
      "graph.write": { ok: true },
    });
    window.__ULTRA_TEST_ENGINE__ = { run: { port: 51234, token: "run-token" } };
    const bridge = await createBridge();
    await bridge.state.load();
    shell.options.pickDir = "/proj-a";
    expect(await bridge.project!.select()).toBe("/proj-a");
    const useCall = rpc.calls.find((call) => call.method === "project.use");
    expect(useCall?.params).toEqual({ projectRoot: "/proj-a" });
    bridge.graph!.write!({ version: 2, nodes: [], edges: [] });
    await tick();
    expect(rpc.calls.find((call) => call.method === "graph.write")?.params).toMatchObject({
      projectRoot: "/proj-a",
      graphFile: "main.graph",
    });

    shell.options.pickDir = "/proj-b";
    expect(await bridge.project!.select()).toBe("/proj-b");
    const refused: string[] = [];
    const off = bridge.graph!.onRefused!((message) => refused.push(message));
    bridge.graph!.write!({ version: 2, nodes: [], edges: [] });
    expect(refused).toEqual(["no graph file is open"]);
    off();
  });

  it("openRecent preserves open state for the current project and maps missing open graph fallbacks", async () => {
    const shell = installShell({
      prefs: {
        version: 2,
        recentProjects: ["/proj-a", "/proj-b"],
        open: { projectPath: "/proj-a", graphFile: "main.graph" },
      },
    });
    const rpc = installRpc({
      "project.use": { ok: true },
      "studio.session": { ok: true },
    });
    window.__ULTRA_TEST_ENGINE__ = { run: { port: 51234, token: "run-token" } };
    const bridge = await createBridge();
    await bridge.state.load();
    shell.options.openRecent = "/proj-a";
    expect(await bridge.project!.openRecent!("/proj-a")).toBe("/proj-a");
    expect(rpc.calls.find((call) => call.method === "project.use")?.params).toEqual({ projectRoot: "/proj-a" });

    shell.options.prefs = { version: 2, recentProjects: ["/proj-b"] };
    await bridge.state.load();
    const studioEvents: unknown[] = [];
    bridge.studio!.onSession((notice) => studioEvents.push(notice));
    expect(await bridge.studio!.read()).toEqual({
      refused: "no graph file is open",
    });
    bridge.studio!.write({ version: 1, agents: {} });
    expect(await bridge.chat!.read()).toEqual({
      version: 1,
      active: "c-new",
      threads: [{ id: "c-new", messages: [] }],
    });
    bridge.chat!.write({ version: 1, active: "c-new", threads: [] });
    await tick();
    expect(studioEvents).toEqual([{ kind: "text", text: "no graph file is open" }]);
    expect(rpc.calls.some((call) => call.method === "studio.write")).toBe(false);
    expect(rpc.calls.some((call) => call.method === "chat.write")).toBe(false);
    // Studio sessions only need the selected project root.
    bridge.studio!.session({ kind: "end" });
    await tick();
    expect(rpc.calls.at(-1)).toMatchObject({
      method: "studio.session",
      params: { projectRoot: "/proj-b", message: { kind: "end" } },
    });
  });

  it("serializes graph writes and orders them before run.start", async () => {
    installShell({
      prefs: {
        version: 2,
        recentProjects: ["/proj-a"],
        open: { projectPath: "/proj-a", graphFile: "main.graph" },
      },
    });
    let releaseWrite!: () => void;
    const writeGate = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    const rpc = installRpc({
      "graph.write": async () => {
        await writeGate;
        return { ok: true };
      },
      "run.start": { ok: true },
    });
    window.__ULTRA_TEST_ENGINE__ = { run: { port: 51234, token: "run-token" } };
    const bridge = await createBridge();
    await bridge.state.load();
    bridge.graph!.write!({ version: 2, nodes: [], edges: [] });
    bridge.run.start({
      graphPath: "main.graph",
      approved: true,
      transport: "mock",
    });
    await tick(5);
    expect(rpc.calls.some((call) => call.method === "run.start")).toBe(false);
    releaseWrite();
    await tick(20);
    const writeIndex = rpc.calls.findIndex((call) => call.method === "graph.write");
    const startIndex = rpc.calls.findIndex((call) => call.method === "run.start");
    expect(writeIndex).toBeGreaterThanOrEqual(0);
    expect(startIndex).toBeGreaterThan(writeIndex);
    expect(rpc.calls[startIndex]?.params).toEqual({
      projectRoot: "/proj-a",
      graphPath: "main.graph",
      approved: true,
      transport: "mock",
    });
  });
});
