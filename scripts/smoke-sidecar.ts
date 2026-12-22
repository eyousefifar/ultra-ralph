#!/usr/bin/env bun
/**
 * Smoke-test the compiled `ultra-engine` sidecar: both roles handshake, health,
 * bundled workflow catalog, an embedded-fixture mock run over WebSocket, and
 * graceful HTTP shutdown. No live harness or model calls.
 *
 * Usage: bun run scripts/smoke-sidecar.ts [path-to-sidecar]
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "..");

interface ReadyInfo {
  role: string;
  port: number;
  token: string;
  protocol: number;
  pid: number;
}

function findSidecar(): string {
  const arg = process.argv[2];
  if (arg !== undefined && arg !== "") return path.resolve(arg);
  const binaries = path.join(ROOT, "src-tauri", "binaries");
  let entries: string[] = [];
  try {
    entries = fs.readdirSync(binaries).filter((name) => name.startsWith("ultra-engine-") && !name.endsWith(".d"));
  } catch {
    throw new Error("sidecar not found: run `bun run build:engine` first");
  }
  const rustc = Bun.spawnSync(["rustc", "-vV"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (rustc.exitCode === 0) {
    const host = rustc.stdout
      .toString()
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line.startsWith("host:"))
      ?.slice("host:".length)
      .trim();
    if (host !== undefined) {
      const exe = host.includes("windows") ? ".exe" : "";
      const candidate = path.join(binaries, `ultra-engine-${host}${exe}`);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  if (entries.length === 0) throw new Error("sidecar not found: run `bun run build:engine` first");
  return path.join(binaries, entries[0]!);
}

interface SpawnedEngine {
  info: ReadyInfo;
  proc: ReturnType<typeof Bun.spawn>;
  stop(): Promise<void>;
}

async function spawnEngine(binary: string, role: "run" | "memory", dataDir: string): Promise<SpawnedEngine> {
  const proc = Bun.spawn([binary, "--role", role, "--protocol", "1", "--data-dir", dataDir], {
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
  });
  let stderr = "";
  const drain = (async () => {
    try {
      for await (const chunk of proc.stderr) {
        stderr += new TextDecoder().decode(chunk);
        if (stderr.length > 20_000) stderr = stderr.slice(-20_000);
      }
    } catch {
      /* stream closed */
    }
  })();
  const reader = proc.stdout.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let info: ReadyInfo | null = null;
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline && info === null) {
    const next = await Promise.race([reader.read(), Bun.sleep(200).then(() => ({ value: undefined, done: false }))]);
    if (next.value !== undefined) buffer += decoder.decode(next.value, { stream: true });
    const line = buffer.split("\n").find((candidate) => candidate.startsWith("ULTRA_ENGINE_READY "));
    if (line !== undefined) {
      info = JSON.parse(line.slice("ULTRA_ENGINE_READY ".length)) as ReadyInfo;
    }
    if (next.done) break;
  }
  if (info === null) {
    proc.kill();
    await drain;
    throw new Error(`${role} engine printed no ready line\n${buffer}\n${stderr}`);
  }
  if (info.role !== role || info.protocol !== 1 || info.port < 1 || info.token.length < 32) {
    proc.kill();
    throw new Error(`${role} engine ready line is invalid: ${JSON.stringify(info)}`);
  }
  // Keep draining stdout after the handshake so the child never blocks.
  void (async () => {
    try {
      for (;;) {
        const { done } = await reader.read();
        if (done) break;
      }
    } catch {
      /* closed */
    }
  })().finally(() => undefined);
  const stop = async (): Promise<void> => {
    await fetch(`http://127.0.0.1:${info!.port}/v1/shutdown`, {
      method: "POST",
      headers: { authorization: `Bearer ${info!.token}` },
    }).catch(() => undefined);
    const exited = await Promise.race([proc.exited, Bun.sleep(5_000).then(() => null)]);
    if (exited === null) {
      proc.kill();
      await proc.exited.catch(() => undefined);
    }
    await Promise.race([drain, Bun.sleep(100)]);
  };
  return { info, proc, stop };
}

async function rpc<T>(info: ReadyInfo, id: number, method: string, params: unknown): Promise<T> {
  const response = await fetch(`http://127.0.0.1:${info.port}/v1/rpc`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${info.token}`,
    },
    body: JSON.stringify({ id, method, params }),
  });
  if (response.status !== 200) throw new Error(`${method}: HTTP ${response.status}`);
  const body = (await response.json()) as {
    result?: T;
    error?: { code: string; message: string };
  };
  if (body.error !== undefined) throw new Error(`${method}: ${body.error.code}: ${body.error.message}`);
  return body.result as T;
}

async function smokeMemory(binary: string, dir: string): Promise<void> {
  const dataDir = fs.mkdtempSync(path.join(dir, "memory-"));
  const engine = await spawnEngine(binary, "memory", dataDir);
  try {
    const health = await fetch(`http://127.0.0.1:${engine.info.port}/v1/health`, {
      headers: { authorization: `Bearer ${engine.info.token}` },
    });
    if (health.status !== 200) throw new Error(`memory health HTTP ${health.status}`);
    const facts = await rpc<{ rows: unknown[] }>(engine.info, 1, "memory.facts", { offset: 0, limit: 10, q: "" });
    if (!Array.isArray(facts.rows)) throw new Error("memory.facts did not return rows");
  } finally {
    await engine.stop();
  }
  if (engine.proc.exitCode !== 0) throw new Error(`memory engine exited ${engine.proc.exitCode}`);
}

async function smokeRun(binary: string, dir: string): Promise<void> {
  const dataDir = fs.mkdtempSync(path.join(dir, "run-data-"));
  const project = fs.mkdtempSync(path.join(dir, "run-project-"));
  const nodes = [
    {
      id: "node-source",
      label: "Source",
      agent: "zcode",
      model: "",
      md: "source.md",
      purpose: "Read.",
      position: { x: 80, y: 180 },
    },
    {
      id: "node-checker",
      label: "Checker",
      agent: "codex",
      model: "",
      md: "checker.md",
      purpose: "Check.",
      position: { x: 380, y: 180 },
    },
  ];
  fs.writeFileSync(
    path.join(project, "run.graph"),
    JSON.stringify({
      version: 2,
      name: "run",
      authoredVersion: 0,
      order: nodes.map((node) => node.id),
      nodes,
      edges: [],
    }),
  );
  const engine = await spawnEngine(binary, "run", dataDir);
  try {
    const catalog = await rpc<{ entries: unknown[] }>(engine.info, 1, "workflow.catalog", {});
    if (!Array.isArray(catalog.entries) || catalog.entries.length === 0) {
      throw new Error("compiled engine found no bundled workflows");
    }
    const ws = new WebSocket(`ws://127.0.0.1:${engine.info.port}/v1/events`);
    const events: Array<Record<string, unknown>> = [];
    let finished = false;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("mock run timed out")), 15_000);
      const finish = (): void => {
        clearTimeout(timer);
        resolve();
      };
      ws.onerror = () => {
        clearTimeout(timer);
        reject(new Error("events WebSocket failed"));
      };
      ws.onopen = () => {
        ws.send(
          JSON.stringify({
            id: 1,
            method: "hello",
            params: { token: engine.info.token, protocol: 1 },
          }),
        );
      };
      ws.onmessage = (event) => {
        const message = JSON.parse(String(event.data)) as {
          id?: number;
          method?: string;
          params?: unknown;
        };
        if (message.id === 1) {
          ws.send(
            JSON.stringify({
              id: 2,
              method: "run.start",
              params: {
                projectRoot: project,
                graphPath: "run.graph",
                approved: true,
                transport: "mock",
              },
            }),
          );
          return;
        }
        if (message.method === "run.event" && message.params !== null && typeof message.params === "object") {
          const params = message.params as Record<string, unknown>;
          events.push(params);
          if (params.type === "run-finished") {
            finished = true;
            finish();
          }
        }
      };
    });
    ws.close();
    if (!finished) throw new Error("mock run did not finish");
    const final = events.at(-1);
    if (final?.status !== "ok") throw new Error(`mock run ended ${JSON.stringify(final)}`);
  } finally {
    await engine.stop();
  }
  if (engine.proc.exitCode !== 0) throw new Error(`run engine exited ${engine.proc.exitCode}`);
}

async function main(): Promise<void> {
  const binary = findSidecar();
  if (!fs.existsSync(binary)) throw new Error(`sidecar missing: ${binary}`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ultra-sidecar-smoke-"));
  try {
    await smokeMemory(binary, dir);
    await smokeRun(binary, dir);
    console.log(`sidecar smoke ok: ${path.relative(ROOT, binary)}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((error: unknown) => {
  console.error(`sidecar smoke failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
