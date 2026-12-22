import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import path from "node:path";
import { expect, test } from "@playwright/test";

interface RpcReply {
  id?: number;
  result?: unknown;
  error?: { message?: string };
}

function startBridge(): ChildProcessWithoutNullStreams {
  return spawn("bun", ["run", path.resolve("engine/src/main.ts"), "--ui-bridge"], {
    env: { ...process.env, ULTRA_UI_FAKE: "1" },
    stdio: ["pipe", "pipe", "pipe"],
  });
}

function connect(child: ChildProcessWithoutNullStreams): {
  call(id: number, method: string, params?: unknown): Promise<RpcReply>;
  close(): void;
} {
  let buf = "";
  const pending = new Map<number, (reply: RpcReply) => void>();
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    buf += chunk;
    let nl = buf.indexOf("\n");
    while (nl >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      nl = buf.indexOf("\n");
      if (line === "") continue;
      const reply = JSON.parse(line) as RpcReply;
      if (typeof reply.id === "number") {
        const resolve = pending.get(reply.id);
        if (resolve) {
          pending.delete(reply.id);
          resolve(reply);
        }
      }
    }
  });
  return {
    call(id, method, params) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`${method} timed out`));
        }, 10_000);
        pending.set(id, (reply) => {
          clearTimeout(timer);
          resolve(reply);
        });
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      });
    },
    close() {
      child.kill("SIGTERM");
    },
  };
}

function textOf(reply: RpcReply): string {
  const result = reply.result as { content?: Array<{ text?: string }> } | undefined;
  const text = result?.content?.[0]?.text;
  if (typeof text !== "string") throw new Error("missing tool text");
  return text;
}

test("the bundled ui bridge speaks MCP and drives the fake host", async () => {
  const child = startBridge();
  const rpc = connect(child);
  try {
    const init = await rpc.call(1, "initialize");
    expect(init.result).toMatchObject({ serverInfo: { name: "ultra-ui" } });

    const listed = await rpc.call(2, "tools/list");
    const tools = (listed.result as { tools: Array<{ name: string }> }).tools.map((tool) => tool.name);
    expect(tools).toContain("ui_open");
    expect(tools).toContain("ui_wait");
    expect(tools).toContain("ui_screenshot");

    const opened = await rpc.call(3, "tools/call", {
      name: "ui_open",
      arguments: {
        html: '<button id="approve">Approve</button>',
        title: "Review",
      },
    });
    const window = JSON.parse(textOf(opened)) as { id: string };
    expect(window.id).toMatch(/^ui-/);

    const waited = await rpc.call(4, "tools/call", {
      name: "ui_wait",
      arguments: { id: window.id, timeoutMs: 5000 },
    });
    expect(JSON.parse(textOf(waited))).toMatchObject({
      type: "click",
      windowId: window.id,
    });

    const shot = await rpc.call(5, "tools/call", {
      name: "ui_screenshot",
      arguments: { id: window.id },
    });
    const artifact = JSON.parse(textOf(shot)) as {
      artifact: { sha256: string };
    };
    expect(artifact.artifact.sha256).toMatch(/^[a-f0-9]{64}$/);

    const closed = await rpc.call(6, "tools/call", {
      name: "ui_close",
      arguments: { id: window.id },
    });
    expect(JSON.parse(textOf(closed))).toEqual({ ok: true });
  } finally {
    rpc.close();
  }
});
