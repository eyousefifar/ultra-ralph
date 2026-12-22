import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FakeUiHost } from "./fake-host";
import { RemoteUiHost } from "./remote-host";
import { startUiSession } from "./session";

describe("ui session", () => {
  const cleanup: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) await fn();
  });

  function tempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ultra-ui-session-"));
    cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
  }

  it("starts a private broker and returns a usable MCP descriptor", async () => {
    const dir = tempDir();
    const session = await startUiSession({
      host: new FakeUiHost(),
      dir,
    });
    cleanup.push(() => session.close());

    expect(session.server).toMatchObject({
      name: "ultra-ui",
      command: process.execPath,
    });
    expect(session.server.args?.at(-1)).toBe("--ui-bridge");
    const socketPath = session.server.env?.ULTRA_UI_SOCKET;
    const token = session.server.env?.ULTRA_UI_TOKEN;
    expect(socketPath).toBeTruthy();
    expect(token).toMatch(/^[a-f0-9]{48}$/);
    expect(Object.keys(session.server.env ?? {}).sort()).toEqual(["ULTRA_UI_SOCKET", "ULTRA_UI_TOKEN"]);

    const host = new RemoteUiHost(socketPath!, token!);
    try {
      const opened = await host.open({ html: "<p>hi</p>", title: "Hi" });
      const waited = await host.wait({ id: opened.id, timeoutMs: 1000 });
      expect(waited.type).toBe("click");
      await host.close({ id: opened.id });
    } finally {
      host.dispose();
    }
  });

  it("runs the spawned MCP bridge against the per-run socket", async () => {
    const dir = tempDir();
    const bridgeEntry = path.resolve(import.meta.dir, "bridge-main.ts");
    const session = await startUiSession({
      host: new FakeUiHost(),
      dir,
      command: process.execPath,
      args: [bridgeEntry, "--ui-bridge"],
    });
    cleanup.push(() => session.close());
    expect(session.server.command).toBe(process.execPath);
    expect(session.server.args).toEqual([bridgeEntry, "--ui-bridge"]);

    const proc = Bun.spawn([session.server.command, ...(session.server.args ?? [])], {
      env: { ...process.env, ...session.server.env },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    cleanup.push(async () => {
      try {
        proc.kill();
      } catch {
        /* already exited */
      }
      await proc.exited;
    });

    const requests = [
      { jsonrpc: "2.0", id: 1, method: "initialize" },
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "ui_open",
          arguments: { html: "<p>hi</p>", title: "Hi" },
        },
      },
    ];
    await proc.stdin.write(`${requests.map((line) => JSON.stringify(line)).join("\n")}\n`);
    await proc.stdin.end();

    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    expect(code, stderr).toBe(0);
    const replies = stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { id: number; result?: unknown });
    expect(replies.map((reply) => reply.id)).toEqual([1, 2]);
    expect(replies[0]?.result).toMatchObject({
      serverInfo: { name: "ultra-ui" },
    });
    const callResult = replies[1]?.result as {
      content?: Array<{ text?: string }>;
      isError?: boolean;
    };
    expect(callResult.isError).toBe(false);
    expect(JSON.parse(callResult.content?.[0]?.text ?? "")).toEqual({
      id: "ui-1",
    });
  });
});

describe("ui bridge fake mode", () => {
  it("serves the deterministic fake host with ULTRA_UI_FAKE=1", async () => {
    const bridgeEntry = path.resolve(import.meta.dir, "bridge-main.ts");
    const env: Record<string, string | undefined> = {
      ...process.env,
      ULTRA_UI_FAKE: "1",
    };
    delete env.ULTRA_UI_SOCKET;
    delete env.ULTRA_UI_TOKEN;
    const proc = Bun.spawn([process.execPath, bridgeEntry], {
      env,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    try {
      const requests = [
        { jsonrpc: "2.0", id: 1, method: "initialize" },
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: {
            name: "ask_user",
            arguments: {
              title: "Who?",
              fields: [{ id: "name", label: "Name", kind: "text" }],
            },
          },
        },
      ];
      await proc.stdin.write(`${requests.map((line) => JSON.stringify(line)).join("\n")}\n`);
      await proc.stdin.end();
      const [stdout, stderr, code] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);
      expect(code, stderr).toBe(0);
      const replies = stdout
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { id: number; result?: unknown });
      expect(replies.map((reply) => reply.id)).toEqual([1, 2]);
      const callResult = replies[1]?.result as {
        content?: Array<{ text?: string }>;
        isError?: boolean;
      };
      expect(callResult.isError).toBe(false);
      expect(JSON.parse(callResult.content?.[0]?.text ?? "")).toEqual({
        values: { name: "name-value" },
      });
    } finally {
      if (proc.exitCode === null) proc.kill();
      await proc.exited;
    }
  });
});
