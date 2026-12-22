import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { createPtyRegistry, type PtySessionInfo } from "./registry";
import type { PtyDriver, PtyHandle, PtySpawnOptions } from "./terminal-adapter";

/** Real PTYs against real processes — the registry's laws are transport laws.
 *  Chunks only flow to an ATTACHED sink; the raw stream is observable for the
 *  driver without any sink. */
describe("pty-registry", () => {
  let cwd: string;

  beforeEach(() => {
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), "pty-registry-test-"));
  });

  afterEach(() => {
    try {
      fs.rmSync(cwd, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  });

  function make() {
    const states: Array<{ info: PtySessionInfo; detail?: string }> = [];
    const chunks: Array<{ sessionId: string; seq: number; text: string }> = [];
    const attached: string[] = [];
    const decoder = new TextDecoder();
    const registry = createPtyRegistry({
      onState: (info, detail) => states.push({ info, detail }),
      onAttached: (sessionId, token) => {
        attached.push(token);
        void sessionId;
      },
      onDataChunk: (sessionId, seq, bytes) => chunks.push({ sessionId, seq, text: decoder.decode(bytes) }),
    });
    return { registry, states, chunks, attached };
  }

  const until = async (predicate: () => boolean, ms = 5_000): Promise<void> => {
    const deadline = Date.now() + ms;
    while (!predicate()) {
      if (Date.now() > deadline) throw new Error("condition not met in time");
      await new Promise((r) => setTimeout(r, 25));
    }
  };

  it("streams child output to the attached sink as dense seq-numbered chunks", async () => {
    const { registry, states, chunks } = make();
    const handle = registry.spawn({
      runId: "run-abc",
      nodeId: "node-a",
      agent: "zcode",
      command: "/bin/sh",
      args: ["-c", 'printf "hello pty\\n"'],
      cwd,
      env: { PATH: process.env.PATH ?? "" },
    });
    expect(handle.id).toMatch(/^pty-/);
    expect(states.map((s) => s.info.state)).toEqual(["starting"]);
    const token = registry.attach(handle.id);
    expect(token).not.toBeNull();
    await until(() => chunks.some((c) => c.text.includes("hello pty")));
    // dense per-session seq starting at 1, no gaps, no duplicates
    expect(chunks.map((c) => c.seq)).toEqual([...new Set(chunks.map((c) => c.seq))].sort((a, b) => a - b));
    expect(Math.min(...chunks.map((c) => c.seq))).toBe(1);
    // the run settle path kills everything and reports it; records stay
    // replayable until the next run resets them
    await registry.killAll();
    expect(states.some((s) => s.info.state === "killed")).toBe(true);
    expect(registry.sessions().length).toBe(1);
    registry.reset();
    expect(registry.sessions().length).toBe(0);
  });

  it("replays the ring on attach, then delivers live chunks continuing the seq", async () => {
    const { registry, chunks } = make();
    const handle = registry.spawn({
      runId: "run-abc",
      nodeId: "node-a",
      agent: "zcode",
      command: "/bin/sh",
      args: ["-c", 'printf "first\\n"; sleep 0.5; printf "second\\n"; sleep 0.5'],
      cwd,
      env: { PATH: process.env.PATH ?? "" },
    });
    // attach AFTER the first write: nothing was delivered live (no sink yet),
    // so the attach replay is the only way the window learns of 'first'
    await new Promise((r) => setTimeout(r, 150));
    const token = registry.attach(handle.id);
    expect(token).not.toBeNull();
    await until(() => chunks.some((c) => c.text.includes("first")));
    await until(() => chunks.some((c) => c.text.includes("second")));
    const seqs = chunks.map((c) => c.seq);
    expect(Math.min(...seqs)).toBe(1);
    expect(seqs).toEqual([...new Set(seqs)].sort((a, b) => a - b));
    await registry.killAll();
  });

  it("refuses a stale detach and keeps the live sink", async () => {
    const { registry, chunks } = make();
    const handle = registry.spawn({
      runId: "run-abc",
      nodeId: "node-a",
      agent: "zcode",
      command: "/bin/sh",
      args: ["-c", 'sleep 0.2; printf "still here\\n"; sleep 0.5'],
      cwd,
      env: { PATH: process.env.PATH ?? "" },
    });
    const token = registry.attach(handle.id);
    expect(token).not.toBeNull();
    registry.detach(handle.id, "tok-stale-stale"); // wrong generation: must be ignored
    await until(() => chunks.some((c) => c.text.includes("still here")));
    await registry.killAll();
  });

  it("delivers nothing before attach, everything the ring holds after", async () => {
    const { registry, chunks } = make();
    const handle = registry.spawn({
      runId: "run-abc",
      nodeId: "node-a",
      agent: "zcode",
      command: "/bin/sh",
      args: ["-c", 'printf "early\\n"; sleep 0.6'],
      cwd,
      env: { PATH: process.env.PATH ?? "" },
    });
    await new Promise((r) => setTimeout(r, 250));
    expect(chunks.length).toBe(0); // no sink, no delivery — bytes sit in the ring
    registry.attach(handle.id);
    await until(() => chunks.some((c) => c.text.includes("early")));
    await registry.killAll();
  });

  it("kill() takes the whole group down gracefully and resolves", async () => {
    const { registry, states } = make();
    const handle = registry.spawn({
      runId: "run-abc",
      nodeId: "node-a",
      agent: "zcode",
      command: "/bin/sh",
      args: ["-c", "sleep 30 & sleep 30"],
      cwd,
      env: { PATH: process.env.PATH ?? "" },
    });
    const started = Date.now();
    await registry.kill(handle.id);
    expect(Date.now() - started).toBeLessThan(3_000);
    await until(() => states.some((s) => s.info.state === "killed"));
  });

  it("killAll() settles every session; reset() releases the records", async () => {
    const { registry, states } = make();
    for (let i = 0; i < 3; i++) {
      registry.spawn({
        runId: "run-abc",
        nodeId: `node-${i}`,
        agent: "zcode",
        command: "/bin/sh",
        args: ["-c", "sleep 30"],
        cwd,
        env: { PATH: process.env.PATH ?? "" },
      });
    }
    await registry.killAll();
    // records stay replayable after the kill — only reset() drops them
    expect(states.filter((s) => s.info.state === "killed").length).toBe(3);
    registry.reset();
    expect(registry.sessions().length).toBe(0);
  });
});

function fakeDriver() {
  const writes: Array<string | Uint8Array> = [];
  const kills: Array<string | undefined> = [];
  let data: ((bytes: Uint8Array) => void) | null = null;
  let exit: ((code: number) => void) | null = null;
  const spawn = (_options: PtySpawnOptions): PtyHandle => ({
    pid: 4242,
    write(chunk) {
      writes.push(chunk);
    },
    resize() {},
    kill(signal) {
      kills.push(signal);
    },
    onData(cb) {
      data = cb;
      return () => {
        if (data === cb) data = null;
      };
    },
    onExit(cb) {
      exit = cb;
      return () => {
        if (exit === cb) exit = null;
      };
    },
  });
  const driver: PtyDriver = { spawn };
  return {
    driver,
    writes,
    kills,
    emitData(bytes: Uint8Array) {
      data?.(bytes);
    },
    emitExit(code: number) {
      exit?.(code);
    },
  };
}

describe("pty-registry transport laws (fake driver)", () => {
  it("flushes an isolated small burst on the 16 ms timer without further reads", async () => {
    const fake = fakeDriver();
    const chunks: Array<{ seq: number; text: string }> = [];
    const registry = createPtyRegistry(
      {
        onState: () => {},
        onAttached: () => {},
        onDataChunk: (_sessionId, seq, bytes) => chunks.push({ seq, text: new TextDecoder().decode(bytes) }),
      },
      { driver: fake.driver },
    );
    const handle = registry.spawn({
      runId: "run-coalesce",
      nodeId: "node-a",
      agent: "zcode",
      command: "fake",
      args: [],
      cwd: "/tmp",
      env: {},
    });
    registry.attach(handle.id);
    fake.emitData(new TextEncoder().encode("burst"));
    expect(chunks.length).toBe(0);
    const deadline = Date.now() + 500;
    while (chunks.length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 5));
    expect(chunks).toEqual([{ seq: 1, text: "burst" }]);
  });

  it("caps the ring at 4 MB and drives XOFF/XON under a 5 MB burst", () => {
    const fake = fakeDriver();
    const chunks: Array<{ seq: number; length: number }> = [];
    const registry = createPtyRegistry(
      {
        onState: () => {},
        onAttached: () => {},
        onDataChunk: (_sessionId, seq, bytes) => chunks.push({ seq, length: bytes.byteLength }),
      },
      { driver: fake.driver },
    );
    const handle = registry.spawn({
      runId: "run-burst",
      nodeId: "node-a",
      agent: "zcode",
      command: "fake",
      args: [],
      cwd: "/tmp",
      env: {},
    });
    registry.attach(handle.id);
    const chunk = new Uint8Array(64 * 1024).fill(65);
    for (let i = 0; i < 80; i += 1) fake.emitData(chunk); // 5 MB
    expect(chunks.length).toBe(80);
    expect(registry.ringBytes(handle.id)).toBeLessThanOrEqual(4 * 1024 * 1024);
    expect(registry.ringBytes(handle.id)).toBeGreaterThan(3 * 1024 * 1024);
    expect(fake.writes).toContain("\x13"); // XOFF above 100 KB unacked
    // ack drains the unacked window: XON below 10 KB
    registry.ack(handle.id, 5 * 1024 * 1024);
    expect(fake.writes).toContain("\x11");
    const live = chunks.slice(0, 80);
    expect(live.map((c) => c.seq)).toEqual(Array.from({ length: 80 }, (_, i) => i + 1));
    // a fresh attach replays only the capped ring, never all 5 MB
    const before = chunks.length;
    registry.attach(handle.id);
    const replayed = chunks.slice(before);
    expect(replayed.length).toBeLessThanOrEqual(64);
    expect(replayed.length).toBeGreaterThan(0);
    // replay continues the dense sequence and never contains the dropped head
    expect(replayed.map((c) => c.seq)).toEqual(
      Array.from({ length: replayed.length }, (_, i) => 81 - replayed.length + i),
    );
  });

  it("splits a single oversized burst into contract-sized chunks and still caps the ring", () => {
    const fake = fakeDriver();
    const chunks: Array<{ seq: number; length: number }> = [];
    const registry = createPtyRegistry(
      {
        onState: () => {},
        onAttached: () => {},
        onDataChunk: (_sessionId, seq, bytes) => chunks.push({ seq, length: bytes.byteLength }),
      },
      { driver: fake.driver },
    );
    const handle = registry.spawn({
      runId: "run-burst2",
      nodeId: "node-a",
      agent: "zcode",
      command: "fake",
      args: [],
      cwd: "/tmp",
      env: {},
    });
    registry.attach(handle.id);
    fake.emitData(new Uint8Array(5 * 1024 * 1024).fill(66));
    expect(chunks.length).toBeGreaterThanOrEqual(20);
    expect(Math.max(...chunks.map((c) => c.length))).toBeLessThanOrEqual(262_144);
    expect(registry.ringBytes(handle.id)).toBeLessThanOrEqual(4 * 1024 * 1024);
    expect(registry.ringBytes(handle.id)).toBeGreaterThan(3 * 1024 * 1024);
    expect(fake.writes).toContain("\x13");
  });
});
