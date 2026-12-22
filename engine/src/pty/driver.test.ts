import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { DriverEventT } from "@shared/contracts/run";
import { createPtyDriver } from "./driver";
import { createPtyRegistry } from "./registry";

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "fixtures");

function makeEnv() {
  const events: DriverEventT[] = [];
  const states: string[] = [];
  const registry = createPtyRegistry({
    onState: (info) => states.push(info.state),
    onAttached: () => {},
    onDataChunk: () => {},
  });
  return {
    registry,
    events,
    states,
    emit: (event: DriverEventT) => events.push(event),
  };
}

describe("pty-driver", () => {
  let cwd: string;
  beforeEach(() => {
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), "pty-driver-test-"));
  });
  afterEach(() => {
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  it("completes when the harness exits 0 after output", async () => {
    const { registry, events, emit } = makeEnv();
    const driver = createPtyDriver({
      registry,
      runId: "run-test",
      agent: "zcode",
      command: "/bin/bash",
      args: [path.join(FIXTURES, "fake-worker.sh")],
      prompts: () => "build the widget",
      workspaces: () => cwd,
    });
    await driver.runNode(emit, new AbortController().signal, "node-a", 1);
    const last = events.filter((event) => event.type === "node-status").at(-1);
    expect(last).toMatchObject({ status: "ok" });
    expect(last && "sentence" in last ? last.sentence : "").toContain("done");
    const received = fs.readFileSync(path.join(cwd, "received-prompt.txt"), "utf8");
    expect(received).toContain("build the widget");
    expect(fs.existsSync(path.join(cwd, "ultra-output.md"))).toBe(false);
    await registry.killAll();
  });

  it("fails when the harness exits before producing output", async () => {
    const { registry, events, emit, states } = makeEnv();
    const script = path.join(cwd, "silent.sh");
    fs.writeFileSync(script, "#!/bin/bash\nexit 0\n", { mode: 0o755 });
    const driver = createPtyDriver({
      registry,
      runId: "run-test",
      agent: "zcode",
      command: "/bin/bash",
      args: [script],
      prompts: () => "x",
      workspaces: () => cwd,
    });
    await driver.runNode(emit, new AbortController().signal, "node-a", 1);
    const last = events.filter((event) => event.type === "node-status").at(-1);
    expect(last).toMatchObject({ status: "failed" });
    expect(states).toContain("failed");
    await registry.killAll();
  });

  it("fails on a non-zero exit after output", async () => {
    const { registry, events, emit } = makeEnv();
    const script = path.join(cwd, "crash.sh");
    fs.writeFileSync(script, '#!/bin/bash\nprintf "\\x1b[?2004hboom\\n"\nexit 3\n', { mode: 0o755 });
    const driver = createPtyDriver({
      registry,
      runId: "run-test",
      agent: "zcode",
      command: "/bin/bash",
      args: [script],
      prompts: () => "x",
      workspaces: () => cwd,
    });
    await driver.runNode(emit, new AbortController().signal, "node-a", 1);
    const last = events.filter((event) => event.type === "node-status").at(-1);
    expect(last).toMatchObject({ status: "failed" });
    await registry.killAll();
  });

  it("times out a hung harness and fails the node", async () => {
    const { registry, events, emit, states } = makeEnv();
    const driver = createPtyDriver({
      registry,
      runId: "run-test",
      agent: "zcode",
      command: "/bin/sh",
      args: ["-c", "sleep 30"],
      prompts: () => "x",
      workspaces: () => cwd,
      timeoutMs: 700,
    });
    await driver.runNode(emit, new AbortController().signal, "node-a", 1);
    const last = events.filter((event) => event.type === "node-status").at(-1);
    expect(last).toMatchObject({ status: "failed" });
    expect(states).toContain("failed");
    await registry.killAll();
  });

  it("resolves quietly on abort", async () => {
    const { registry, events, emit } = makeEnv();
    const driver = createPtyDriver({
      registry,
      runId: "run-test",
      agent: "zcode",
      command: "/bin/sh",
      args: ["-c", "sleep 30"],
      prompts: () => "x",
      workspaces: () => cwd,
    });
    const controller = new AbortController();
    const run = driver.runNode(emit, controller.signal, "node-a", 1);
    setTimeout(() => controller.abort(), 300);
    await expect(run).resolves.toBeUndefined();
    expect(events.filter((event) => event.type === "node-status")).toHaveLength(0);
    await registry.killAll();
  });

  it("resolves quietly when the signal is already aborted", async () => {
    const { registry, events, emit } = makeEnv();
    const driver = createPtyDriver({
      registry,
      runId: "run-test",
      agent: "zcode",
      command: "/bin/sh",
      args: ["-c", "sleep 30"],
      prompts: () => "x",
      workspaces: () => cwd,
    });
    const controller = new AbortController();
    controller.abort();
    await expect(driver.runNode(emit, controller.signal, "node-a", 1)).resolves.toBeUndefined();
    expect(events.filter((event) => event.type === "node-status")).toHaveLength(0);
    await registry.killAll();
  });

  it("rejects when the executable does not exist", async () => {
    const { registry, emit } = makeEnv();
    const driver = createPtyDriver({
      registry,
      runId: "run-test",
      agent: "zcode",
      command: "/nonexistent/pty-harness-binary",
      args: [],
      prompts: () => "x",
      workspaces: () => cwd,
    });
    await expect(driver.runNode(emit, new AbortController().signal, "node-a", 1)).rejects.toThrow(
      /executable not found/,
    );
    await registry.killAll();
  });
});
