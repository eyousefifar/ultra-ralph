import fs from "node:fs";
import net from "node:net";
import { UiToolFailure, UiToolServer, type UiHost } from "./tool-server";

const OPS: Record<string, string> = {
  open: "ui_open",
  update: "ui_update",
  wait: "ui_wait",
  screenshot: "ui_screenshot",
  close: "ui_close",
  ask_user: "ask_user",
  render_ui: "ui_render",
  wait_ui: "ui_wait_surface",
  close_ui: "ui_close_surface",
  open_external: "open_external",
};

export interface UiBrokerOptions {
  socketPath: string;
  token: string;
  host: UiHost;
}

export interface UiBroker {
  readonly socketPath: string;
  close(): Promise<void>;
}

interface BrokerRequest {
  id?: number;
  token?: string;
  op?: string;
  args?: unknown;
}

/**
 * Per-run Unix-socket broker. The harness-spawned stdio bridge connects here;
 * this process owns the tool server and the real window host. It is not a
 * global MCP registration and it does not let agents call each other.
 */
export async function startUiBroker(options: UiBrokerOptions): Promise<UiBroker> {
  const server = new UiToolServer(options.host);
  const sockets = new Set<net.Socket>();
  fs.rmSync(options.socketPath, { force: true });

  const srv = net.createServer((socket) => {
    sockets.add(socket);
    socket.setEncoding("utf8");
    let buf = "";
    socket.on("data", (chunk: string) => {
      buf += chunk;
      if (buf.length > 1_000_000) {
        write(socket, {
          id: null,
          error: { code: "bad_request", message: "request line is too large" },
        });
        socket.destroy();
        return;
      }
      let nl = buf.indexOf("\n");
      while (nl >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        nl = buf.indexOf("\n");
        if (line !== "") void handleLine(socket, server, options.token, line);
      }
    });
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => sockets.delete(socket));
  });

  await new Promise<void>((resolve, reject) => {
    srv.once("error", reject);
    srv.listen(options.socketPath, () => {
      srv.off("error", reject);
      resolve();
    });
  });

  return {
    socketPath: options.socketPath,
    async close() {
      for (const socket of sockets) socket.destroy();
      sockets.clear();
      await new Promise<void>((resolve) => srv.close(() => resolve()));
      fs.rmSync(options.socketPath, { force: true });
    },
  };
}

async function handleLine(socket: net.Socket, server: UiToolServer, token: string, line: string): Promise<void> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    write(socket, {
      id: null,
      error: { code: "bad_request", message: "parse error" },
    });
    return;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    write(socket, {
      id: null,
      error: { code: "bad_request", message: "request must be a JSON object" },
    });
    return;
  }
  const request = parsed as BrokerRequest;
  const id = typeof request.id === "number" ? request.id : null;
  if (request.token !== token) {
    write(socket, {
      id,
      error: { code: "bad_request", message: "unauthorized" },
    });
    socket.destroy();
    return;
  }
  const tool = typeof request.op === "string" ? OPS[request.op] : undefined;
  if (!tool) {
    write(socket, {
      id,
      error: { code: "bad_request", message: "unknown op" },
    });
    return;
  }
  try {
    const result = await server.call(tool, request.args ?? {});
    write(socket, { id, result });
  } catch (err) {
    const failure = err instanceof UiToolFailure ? err : null;
    write(socket, {
      id,
      error: {
        code: failure?.code ?? "host_error",
        message: (failure ?? (err instanceof Error ? err : new Error(String(err)))).message,
      },
    });
  }
}

function write(socket: net.Socket, message: unknown): void {
  if (!socket.destroyed) socket.write(`${JSON.stringify(message)}\n`);
}
