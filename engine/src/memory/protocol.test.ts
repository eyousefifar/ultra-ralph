import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "bun:test";
import { Value } from "@sinclair/typebox/value";
import { FactWindow } from "@shared/contracts/engine";
import { startProtocolServer } from "../protocol/server";
import { createMemoryModule } from "./index";

async function rpc(
  url: string,
  token: string,
  method: string,
  params: unknown,
  id = 1,
): Promise<{
  status: number;
  body: {
    id: number;
    result?: unknown;
    error?: { code: string; message: string };
  };
}> {
  const res = await fetch(`${url}/v1/rpc`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ id, method, params }),
  });
  return { status: res.status, body: (await res.json()) as never };
}

describe("memory protocol integration", () => {
  it("serves memory methods over HTTP RPC with health and shutdown", async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ultra-memory-protocol-"));
    const srv = await startProtocolServer({
      role: "memory",
      dataDir,
      env: {},
      token: "a".repeat(64),
      modules: [createMemoryModule({ dataDir, env: {} })],
    });
    try {
      const facts = await rpc(srv.url, srv.token, "memory.facts", {
        offset: 0,
        limit: 20,
        q: "",
      });
      expect(facts.status).toBe(200);
      expect(Value.Check(FactWindow, facts.body.result)).toBe(true);
      expect((facts.body.result as { total: number }).total).toBe(4);

      const neighborhood = await rpc(srv.url, srv.token, "memory.neighborhood", { focusId: "u-4877" });
      expect(neighborhood.body.result).toMatchObject({ clipped: false });

      const bad = await rpc(srv.url, srv.token, "memory.facts", {
        offset: -1,
        limit: 20,
        q: "",
      });
      expect(bad.body.error?.code).toBe("invalid_params");

      const health = await fetch(`${srv.url}/v1/health`, {
        headers: { authorization: `Bearer ${srv.token}` },
      });
      expect(await health.json()).toMatchObject({
        ok: true,
        role: "memory",
        active: true,
      });

      const disconnected = await rpc(srv.url, srv.token, "memory.disconnect", {});
      expect(disconnected.body.result).toEqual({ ok: true });
    } finally {
      await srv.shutdown();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
