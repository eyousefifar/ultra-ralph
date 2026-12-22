import os from "node:os";
import path from "node:path";

export interface EngineEnv {
  role: "run" | "memory";
  protocol: 1;
  dataDir: string;
  logDir: string | null;
  workflowsRoot: string | null;
  version: string;
}

export const ENGINE_VERSION = "0.2.0";

/** Parse engine CLI args and env. No `.env` autoloading in compiled builds. */
export function parseEngineEnv(argv: readonly string[], env: Record<string, string | undefined>): EngineEnv {
  let role: string | null = null;
  let dataDir: string | null = null;
  let logDir: string | null = null;
  let workflowsRoot: string | null = null;
  let protocol = "1";
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    const next = (): string => {
      const value = argv[i + 1];
      if (value === undefined) throw new Error(`engine: ${arg} requires a value`);
      i += 1;
      return value;
    };
    if (arg === "--role") role = next();
    else if (arg === "--protocol") protocol = next();
    else if (arg === "--data-dir" || arg === "--state-dir") dataDir = next();
    else if (arg === "--log-dir") logDir = next();
    else if (arg === "--workflows-root") workflowsRoot = next();
    else if (arg.startsWith("--role=")) role = arg.slice("--role=".length);
    else if (arg.startsWith("--protocol=")) protocol = arg.slice("--protocol=".length);
    else if (arg.startsWith("--data-dir=")) dataDir = arg.slice("--data-dir=".length);
    else if (arg.startsWith("--log-dir=")) logDir = arg.slice("--log-dir=".length);
    else if (arg.startsWith("--workflows-root=")) workflowsRoot = arg.slice("--workflows-root=".length);
  }
  if (role !== "run" && role !== "memory") {
    throw new Error(`engine: --role must be "run" or "memory" (got ${JSON.stringify(role)})`);
  }
  if (protocol !== "1") throw new Error(`engine: unsupported protocol ${JSON.stringify(protocol)}`);
  const resolvedData = dataDir ?? env.ULTRA_DATA_DIR ?? path.join(os.homedir(), ".ultra-ralph");
  return {
    role,
    protocol: 1,
    dataDir: path.resolve(resolvedData),
    logDir: logDir === null ? null : path.resolve(logDir),
    workflowsRoot: workflowsRoot ?? env.ULTRA_WORKFLOWS_ROOT ?? null,
    version: env.ULTRA_ENGINE_VERSION ?? ENGINE_VERSION,
  };
}

/** Route all console output to stderr so stdout only carries the handshake. */
export function isolateStdout(): void {
  const toStderr = (...args: unknown[]): void => {
    console.error(...args);
  };
  console.log = toStderr;
  console.info = toStderr;
  console.debug = toStderr;
  console.warn = toStderr;
}
