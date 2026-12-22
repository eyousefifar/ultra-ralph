import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Value } from "@sinclair/typebox/value";
import { CanvasGraph, emptyCanvasGraph, type CanvasGraphT } from "@shared/contracts/graph";
import { createFsModule } from "./index";
import { call, rejectsWithCode } from "./test-utils";

const roots: string[] = [];

function tmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

function agentGraph(name: string): CanvasGraphT {
  return {
    version: 2,
    name,
    authoredVersion: 0,
    order: ["node-a"],
    nodes: [
      {
        id: "node-a",
        label: "A",
        agent: "zcode",
        model: "",
        md: "a.md",
        purpose: "One.",
        position: { x: 1, y: 2 },
      },
    ],
    edges: [],
  };
}

function studioFile() {
  return {
    version: 1 as const,
    agents: {
      "node-a": {
        versions: [
          {
            version: 1,
            label: "draft" as const,
            hash: "abcdef0",
            text: "# A",
            createdAt: 1,
          },
        ],
        selected: 1,
      },
    },
  };
}

function chatFile() {
  return {
    version: 1 as const,
    active: "c-new",
    threads: [{ id: "c-new", messages: [{ role: "user" as const, text: "hi" }] }],
  };
}

afterEach(() => {
  for (const dir of roots) fs.rmSync(dir, { recursive: true, force: true });
  roots.length = 0;
});

describe("graph and document files", () => {
  it("lists only top-level regular *.graph files", async () => {
    const mod = createFsModule();
    const root = tmp("ultra-graphs-");
    fs.writeFileSync(path.join(root, "b.graph"), "{}");
    fs.writeFileSync(path.join(root, "a.graph"), "{}");
    fs.writeFileSync(path.join(root, "notes.md"), "#");
    fs.mkdirSync(path.join(root, "nested"));
    fs.writeFileSync(path.join(root, "nested", "hidden.graph"), "{}");
    fs.mkdirSync(path.join(root, "node_modules"));
    fs.writeFileSync(path.join(root, "node_modules", "skip.graph"), "{}");
    fs.symlinkSync(path.join(root, "a.graph"), path.join(root, "link.graph"));
    expect(await call(mod, "graph.list", { projectRoot: root })).toEqual(["a.graph", "b.graph"]);
  });

  it("validates graph names through the RPC contract", async () => {
    const mod = createFsModule();
    const project = tmp("ultra-graph-read-");
    await rejectsWithCode(
      call(mod, "graph.read", {
        projectRoot: project,
        name: "../secret.graph",
      }),
      "invalid_params",
    );
    await rejectsWithCode(call(mod, "graph.read", { projectRoot: project, name: "notes.md" }), "invalid_params");
    await rejectsWithCode(call(mod, "graph.read", { name: "notes.graph" }), "invalid_params");
  });

  it("refuses a version-1 graph file and does not rewrite it", async () => {
    const mod = createFsModule();
    const project = tmp("ultra-graph-v1-");
    const file = path.join(project, "old.graph");
    fs.writeFileSync(file, JSON.stringify({ version: 1, nodes: [{ id: "node-a" }], edges: [] }));
    const before = fs.readFileSync(file);
    const read = await call(mod, "graph.read", {
      projectRoot: project,
      name: "old.graph",
    });
    expect(read).toMatchObject({
      refused: expect.stringContaining("CanvasGraph"),
    });
    expect(fs.readFileSync(file)).toEqual(before);
  });

  it("refuses an invalid write or self-loop and leaves the file, then writes atomically", async () => {
    const mod = createFsModule();
    const project = tmp("ultra-graph-write-");
    const file = path.join(project, "notes.graph");
    const original = emptyCanvasGraph("notes");
    fs.writeFileSync(file, JSON.stringify(original));
    const extra = { ...agentGraph("notes"), path: project };
    expect(
      await call(mod, "graph.write", {
        projectRoot: project,
        graphFile: "notes.graph",
        graph: extra,
      }),
    ).toMatchObject({ refused: expect.stringContaining("CanvasGraph") });
    const loop = agentGraph("notes");
    loop.edges = [{ id: "edge-loop", source: "node-a", target: "node-a" }];
    expect(
      await call(mod, "graph.write", {
        projectRoot: project,
        graphFile: "notes.graph",
        graph: loop,
      }),
    ).toMatchObject({ refused: expect.stringContaining("feed itself") });
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual(original);
    expect(
      await call(mod, "graph.write", {
        projectRoot: project,
        graphFile: "notes.graph",
        graph: agentGraph("notes"),
      }),
    ).toEqual({ ok: true });
    const saved = JSON.parse(fs.readFileSync(file, "utf8")) as CanvasGraphT;
    expect(Value.Check(CanvasGraph, saved)).toBe(true);
    expect(saved.nodes[0]?.label).toBe("A");
    expect(fs.readdirSync(project).some((name) => name.includes(".tmp"))).toBe(false);
  });

  it("creates a folder graph when empty and prefers openGraph or the first sorted name", async () => {
    const mod = createFsModule();
    const project = tmp("ultra-graph-ensure-");
    await rejectsWithCode(call(mod, "graph.ensure", { extra: true }), "invalid_params");
    expect(fs.readdirSync(project)).toEqual([]);
    const created = (await call(mod, "graph.ensure", {
      projectRoot: project,
    })) as {
      name: string;
      graph: CanvasGraphT;
    };
    expect(created).toMatchObject({
      graph: {
        version: 2,
        authoredVersion: 0,
        nodes: [],
        edges: [],
        order: [],
      },
    });
    expect(fs.existsSync(path.join(project, created.name))).toBe(true);

    const many = tmp("ultra-graph-many-");
    fs.writeFileSync(path.join(many, "b.graph"), JSON.stringify(agentGraph("B")));
    fs.writeFileSync(path.join(many, "a.graph"), JSON.stringify(agentGraph("A")));
    expect(await call(mod, "graph.ensure", { projectRoot: many })).toMatchObject({ name: "a.graph" });
    expect(
      await call(mod, "graph.ensure", {
        projectRoot: many,
        openGraph: "b.graph",
      }),
    ).toMatchObject({
      name: "b.graph",
    });
    expect(
      await call(mod, "graph.ensure", {
        projectRoot: many,
        openGraph: "missing.graph",
      }),
    ).toMatchObject({
      name: "a.graph",
    });
  });

  it("opens only existing safe top-level graphs and refuses symlinks", async () => {
    const mod = createFsModule();
    const project = tmp("ultra-graph-open-");
    const real = path.join(project, "real.graph");
    fs.writeFileSync(real, JSON.stringify(agentGraph("Real")));
    fs.symlinkSync(real, path.join(project, "link.graph"));
    const before = fs.readdirSync(project).sort();
    expect(
      await call(mod, "graph.open", {
        projectRoot: project,
        name: "real.graph",
      }),
    ).toBe("real.graph");
    expect(
      await call(mod, "graph.open", {
        projectRoot: project,
        name: "link.graph",
      }),
    ).toBeNull();
    expect(
      await call(mod, "graph.open", {
        projectRoot: project,
        name: "missing.graph",
      }),
    ).toBeNull();
    expect(fs.readdirSync(project).sort()).toEqual(before);
    const read = await call(mod, "graph.read", {
      projectRoot: project,
      name: "link.graph",
    });
    expect(read).toMatchObject({
      refused: expect.stringContaining("not in the project"),
    });
  });

  it("reads and writes studio files beside the open graph", async () => {
    const mod = createFsModule();
    const project = tmp("ultra-studio-file-");
    fs.writeFileSync(path.join(project, "notes.graph"), JSON.stringify(agentGraph("notes")));
    expect(
      await call(mod, "graph.open", {
        projectRoot: project,
        name: "notes.graph",
      }),
    ).toBe("notes.graph");
    expect(await call(mod, "studio.read", { projectRoot: project })).toEqual({
      file: { version: 1, agents: {} },
    });
    const valid = studioFile();
    expect(await call(mod, "studio.write", { projectRoot: project, file: valid })).toEqual({ ok: true });
    expect(fs.existsSync(path.join(project, "notes.studio.json"))).toBe(true);
    expect(await call(mod, "studio.read", { projectRoot: project })).toEqual({
      file: valid,
    });
    const invalid = {
      version: 1,
      agents: { "node-a": { versions: [], selected: 0 } },
    };
    expect(await call(mod, "studio.write", { projectRoot: project, file: invalid })).toMatchObject({
      refused: expect.any(String),
    });
    expect(await call(mod, "studio.read", { projectRoot: project })).toEqual({
      file: valid,
    });
  });

  it("refuses studio and chat files for projects with multiple graphs and no open graph", async () => {
    const mod = createFsModule();
    const project = tmp("ultra-doc-multi-");
    fs.writeFileSync(path.join(project, "a.graph"), JSON.stringify(agentGraph("A")));
    fs.writeFileSync(path.join(project, "b.graph"), JSON.stringify(agentGraph("B")));
    expect(await call(mod, "studio.read", { projectRoot: project })).toMatchObject({
      refused: "no graph file is open",
    });
    expect(
      await call(mod, "studio.write", {
        projectRoot: project,
        file: studioFile(),
      }),
    ).toMatchObject({
      refused: "no graph file is open",
    });
    expect(await call(mod, "chat.write", { projectRoot: project, file: chatFile() })).toMatchObject({
      refused: "no graph file is open",
    });
    expect(await call(mod, "graph.open", { projectRoot: project, name: "b.graph" })).toBe("b.graph");
    expect(await call(mod, "studio.read", { projectRoot: project })).toEqual({
      file: { version: 1, agents: {} },
    });
  });

  it("defaults chat to an empty file and validates chat writes", async () => {
    const mod = createFsModule();
    const project = tmp("ultra-chat-file-");
    fs.writeFileSync(path.join(project, "notes.graph"), JSON.stringify(agentGraph("notes")));
    expect(await call(mod, "chat.read", { projectRoot: project })).toEqual({
      version: 1,
      active: "c-new",
      threads: [{ id: "c-new", messages: [] }],
    });
    const valid = chatFile();
    expect(await call(mod, "chat.write", { projectRoot: project, file: valid })).toEqual({ ok: true });
    expect(await call(mod, "chat.read", { projectRoot: project })).toEqual(valid);
    const invalid = {
      version: 1,
      active: "c-new",
      threads: [{ id: "c-new", messages: [{ role: "system", text: "x" }] }],
    };
    expect(await call(mod, "chat.write", { projectRoot: project, file: invalid })).toMatchObject({
      refused: expect.any(String),
    });
    expect(await call(mod, "chat.read", { projectRoot: project })).toEqual(valid);
    const big = {
      version: 1 as const,
      active: "c-new",
      threads: [
        {
          id: "c-new",
          messages: Array.from({ length: 80 }, () => ({
            role: "user" as const,
            text: "x".repeat(3_000),
          })),
        },
      ],
    };
    expect(await call(mod, "chat.write", { projectRoot: project, file: big })).toEqual({
      refused: "chat file is too large",
    });
    expect(fs.readFileSync(path.join(project, "notes.chat.json"), "utf8")).toBe(JSON.stringify(valid));
  });
});
