import type { Readable, Writable } from "node:stream";
import { Value } from "@sinclair/typebox/value";
import {
  UiCloseInput,
  OpenExternalInput,
  UiOpenInput,
  UiScreenshotInput,
  UiUpdateInput,
  UiWaitInput,
  type UiCloseInputT,
  type OpenExternalInputT,
  type UiErrorCodeT,
  type UiOpenInputT,
  type UiOpenResultT,
  type UiScreenshotInputT,
  type UiScreenshotResultT,
  type UiUpdateInputT,
  type UiWaitInputT,
  type UiWaitResultT,
} from "@shared/contracts/ui";
import {
  AskUserInput,
  UiCloseSurfaceInput,
  UiRenderInput,
  UiWaitInput as UiSurfaceWaitInput,
  surfaceIssues,
  type AskUserInputT,
  type AskUserResultT,
  type UiRenderInputT,
  type UiRenderResultT,
  type UiWaitEventT,
  type UiWaitInputT as UiSurfaceWaitInputT,
} from "@shared/contracts/generative-ui";

export class UiToolFailure extends Error {
  constructor(
    readonly code: UiErrorCodeT,
    message: string,
  ) {
    super(message);
    this.name = "UiToolFailure";
  }
}

/** The host side of the `ui` tool. Run-host owns the tool server; main owns
 *  the actual windows. A fake host is used for deterministic tests. */
export interface UiHost {
  open(input: UiOpenInputT): Promise<UiOpenResultT>;
  update(input: UiUpdateInputT): Promise<{ ok: true }>;
  wait(input: UiWaitInputT): Promise<UiWaitResultT>;
  screenshot(input: UiScreenshotInputT): Promise<UiScreenshotResultT>;
  close(input: UiCloseInputT): Promise<{ ok: true }>;
  /** Host-rendered question/UI tools. Optional for window-only test hosts. */
  askUser?(input: AskUserInputT): Promise<AskUserResultT>;
  renderUi?(input: UiRenderInputT): Promise<UiRenderResultT>;
  waitUi?(input: UiSurfaceWaitInputT): Promise<UiWaitEventT>;
  closeUi?(input: { surfaceId: string }): Promise<{ ok: true }>;
  openExternal?(input: OpenExternalInputT): Promise<{ ok: true } | { denied: true }>;
}

type ToolName =
  | "ui_open"
  | "ui_update"
  | "ui_wait"
  | "ui_screenshot"
  | "ui_close"
  | "ask_user"
  | "ui_render"
  | "ui_wait_surface"
  | "ui_close_surface"
  | "open_external";

interface ToolDefinition {
  name: ToolName;
  description: string;
  inputSchema: unknown;
}

interface RpcRequest {
  jsonrpc?: string;
  id?: string | number;
  method?: string;
  params?: unknown;
}

interface RpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string };
}

const TOOLS: ToolDefinition[] = [
  {
    name: "ui_open",
    description:
      "Open a sandboxed HTML window for the person. Use it when a visual interaction is clearer than text. Returns a window id.",
    inputSchema: UiOpenInput,
  },
  {
    name: "ui_update",
    description: "Replace or resize an open UI window. Only acts on a window id returned by ui_open.",
    inputSchema: UiUpdateInput,
  },
  {
    name: "ui_wait",
    description:
      "Wait for the next user event in a UI window: click, input, submit, file, close, or timeout. Returns the event.",
    inputSchema: UiWaitInput,
  },
  {
    name: "ui_screenshot",
    description: "Capture the current window as a PNG artifact and return its handle and hash.",
    inputSchema: UiScreenshotInput,
  },
  {
    name: "ui_close",
    description: "Close a UI window. The host also closes every window when the turn ends.",
    inputSchema: UiCloseInput,
  },
  {
    name: "ask_user",
    description:
      "Ask the person structured questions using the host form renderer. Returns their validated answers. Prefer this over custom HTML for ordinary input.",
    inputSchema: AskUserInput,
  },
  {
    name: "ui_render",
    description:
      "Render a host-rendered declarative UI surface from the curated catalog (cards, tables, images, forms, charts, buttons). Safe, accessible and theme-matched. Returns a surface id.",
    inputSchema: UiRenderInput,
  },
  {
    name: "ui_wait_surface",
    description:
      "Wait for the next action or close event on a declarative UI surface. Use after ui_render to receive the person’s choice.",
    inputSchema: UiSurfaceWaitInput,
  },
  {
    name: "ui_close_surface",
    description: "Close a declarative UI surface created by ui_render.",
    inputSchema: UiCloseSurfaceInput,
  },
  {
    name: "open_external",
    description:
      "Ask the host to open an http(s) URL in the person’s system browser. The person confirms first; this never runs silently.",
    inputSchema: OpenExternalInput,
  },
];

function toolError(message: string, code: UiErrorCodeT = "bad_request"): UiToolFailure {
  return new UiToolFailure(code, message);
}

function check<T>(schema: Parameters<typeof Value.Check>[0], value: unknown): T {
  if (!Value.Check(schema, value)) {
    const first = [...Value.Errors(schema, value)][0];
    throw toolError(first ? `${first.path || "(root)"}: ${first.message}` : "invalid arguments");
  }
  return value as T;
}

export class UiToolServer {
  constructor(private readonly host: UiHost) {}

  listTools(): ToolDefinition[] {
    return TOOLS.map((tool) => ({ ...tool }));
  }

  async call(name: string, args: unknown): Promise<unknown> {
    if (name === "ui_open") return this.host.open(check<UiOpenInputT>(UiOpenInput, args));
    if (name === "ui_update") return this.host.update(check<UiUpdateInputT>(UiUpdateInput, args));
    if (name === "ui_wait") return this.host.wait(check<UiWaitInputT>(UiWaitInput, args));
    if (name === "ui_screenshot") {
      return this.host.screenshot(check<UiScreenshotInputT>(UiScreenshotInput, args));
    }
    if (name === "ui_close") return this.host.close(check<UiCloseInputT>(UiCloseInput, args));
    if (name === "ask_user") {
      const input = check<AskUserInputT>(AskUserInput, args);
      if (!this.host.askUser) throw toolError("this host cannot ask questions", "host_error");
      return this.host.askUser(input);
    }
    if (name === "ui_render") {
      const input = check<UiRenderInputT>(UiRenderInput, args);
      if (JSON.stringify(input.spec).length > 300_000) throw toolError("UI surface spec is too large", "bad_request");
      const issues = surfaceIssues(input.spec);
      if (issues.length > 0) throw toolError(issues[0] as string, "bad_request");
      if (!this.host.renderUi) throw toolError("this host cannot render surfaces", "host_error");
      return this.host.renderUi(input);
    }
    if (name === "ui_wait_surface") {
      const input = check<UiSurfaceWaitInputT>(UiSurfaceWaitInput, args);
      if (!this.host.waitUi) throw toolError("this host cannot wait on surfaces", "host_error");
      return this.host.waitUi(input);
    }
    if (name === "ui_close_surface") {
      const input = check<{ surfaceId: string }>(UiCloseSurfaceInput, args);
      if (!this.host.closeUi) throw toolError("this host cannot close surfaces", "host_error");
      return this.host.closeUi(input);
    }
    if (name === "open_external") {
      const input = check<OpenExternalInputT>(OpenExternalInput, args);
      let parsed: URL;
      try {
        parsed = new URL(input.url);
      } catch {
        throw toolError("invalid URL", "bad_request");
      }
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        throw toolError("only http(s) URLs may be opened", "bad_request");
      }
      if (!this.host.openExternal) throw toolError("this host cannot open external URLs", "host_error");
      return this.host.openExternal(input);
    }
    throw toolError(`unknown tool ${name}`, "not_found");
  }

  async handle(request: RpcRequest): Promise<RpcResponse | null> {
    const id = request.id ?? null;
    if (typeof request.method !== "string") {
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32600, message: "missing method" },
      };
    }
    try {
      if (request.method === "initialize") {
        return { jsonrpc: "2.0", id, result: this.initializeResult() };
      }
      if (request.method === "notifications/initialized") return null;
      if (request.method === "tools/list") {
        return { jsonrpc: "2.0", id, result: { tools: this.listTools() } };
      }
      if (request.method === "tools/call") {
        const params = request.params as { name?: unknown; arguments?: unknown } | undefined;
        if (!params || typeof params.name !== "string") {
          return {
            jsonrpc: "2.0",
            id,
            error: { code: -32602, message: "tools/call needs name" },
          };
        }
        try {
          const value = await this.call(params.name, params.arguments ?? {});
          return {
            jsonrpc: "2.0",
            id,
            result: {
              content: [{ type: "text", text: JSON.stringify(value) }],
              isError: false,
            },
          };
        } catch (err) {
          const failure = err instanceof UiToolFailure ? err : toolError(String(err), "host_error");
          return {
            jsonrpc: "2.0",
            id,
            result: {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    code: failure.code,
                    message: failure.message,
                  }),
                },
              ],
              isError: true,
            },
          };
        }
      }
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `unknown method ${request.method}` },
      };
    } catch (err) {
      return {
        jsonrpc: "2.0",
        id,
        error: {
          code: -32603,
          message: err instanceof Error ? err.message : "internal error",
        },
      };
    }
  }

  private initializeResult(): unknown {
    return {
      protocolVersion: "2024-11-05",
      capabilities: { tools: {} },
      serverInfo: { name: "ultra-ui", version: "0.1.0" },
    };
  }
}

/** Newline-delimited JSON-RPC over a stdio pair. MCP uses this framing.
 *  The bridge script calls this with the real host; tests call it with a fake. */
export function serveStdio(host: UiHost, input: Readable, output: Writable): Promise<void> {
  const server = new UiToolServer(host);
  input.setEncoding("utf8");
  let buf = "";
  const inflight = new Set<Promise<void>>();
  let closed = false;

  const write = (response: RpcResponse | null): void => {
    if (response) output.write(`${JSON.stringify(response)}\n`);
  };

  const processLine = (line: string): void => {
    // Tool calls run concurrently: a long ask_user/ui_wait must not block
    // later JSON-RPC lines (including cancellation or other tools).
    const task = (async () => {
      let request: RpcRequest;
      try {
        request = JSON.parse(line) as RpcRequest;
      } catch {
        write({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "parse error" },
        });
        return;
      }
      write(await server.handle(request));
    })().catch((err: unknown) => {
      write({
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32603,
          message: err instanceof Error ? err.message : "internal error",
        },
      });
    });
    inflight.add(task);
    void task.finally(() => inflight.delete(task));
  };

  return new Promise((resolve, reject) => {
    input.on("data", (chunk: string) => {
      buf += chunk;
      if (buf.length > 1_000_000) {
        buf = "";
        write({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "request line is too large" },
        });
        return;
      }
      let nl = buf.indexOf("\n");
      while (nl >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        nl = buf.indexOf("\n");
        if (line !== "") processLine(line);
      }
    });
    input.on("end", () => {
      closed = true;
      void Promise.allSettled([...inflight]).then(
        () => resolve(),
        (err) => reject(err),
      );
    });
    input.on("error", (err) => {
      if (!closed) reject(err);
    });
  });
}
