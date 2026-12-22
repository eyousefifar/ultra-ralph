import type { ClientConnection, EngineContext, EngineModule } from "../protocol/types";

export interface StubContext extends EngineContext {
  notices: Array<{ method: string; params: unknown }>;
}

export function makeContext(overrides: Partial<EngineContext> = {}): StubContext {
  const notices: Array<{ method: string; params: unknown }> = [];
  return {
    role: "run",
    dataDir: "/tmp/ultra-test-data",
    env: {},
    version: "test",
    notices,
    notify(method, params) {
      notices.push({ method, params });
    },
    notifyPty() {},
    ...overrides,
  };
}

const connection: ClientConnection = {
  id: 0,
  kind: "http",
  sendText() {},
  sendBinary() {},
  close() {},
};

export async function call(
  mod: EngineModule,
  method: string,
  params?: unknown,
  ctx: StubContext = makeContext(),
): Promise<unknown> {
  const handler = mod.methods?.[method];
  if (!handler) throw new Error(`missing method ${method}`);
  return await handler(params, ctx, connection);
}

export async function waitFor(predicate: () => boolean, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("timed out waiting for condition");
}

export async function rejectsWithCode(promise: Promise<unknown>, code: string): Promise<void> {
  try {
    await promise;
  } catch (error) {
    if (error !== null && typeof error === "object" && (error as { code?: unknown }).code === code) return;
    throw error;
  }
  throw new Error(`expected rejection with code ${code}`);
}
