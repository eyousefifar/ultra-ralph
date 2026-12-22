import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { ClientConnection, EngineContext } from "../protocol/types";
import { ProtocolError } from "../protocol/types";
import { createHarnessModule } from "./index";

const conn = {
  id: 1,
  kind: "events",
  sendText() {},
  sendBinary() {},
  close() {},
} satisfies ClientConnection;

function ctx(env: Record<string, string | undefined>): EngineContext {
  return {
    role: "run",
    dataDir: "/tmp",
    env,
    version: "0.2.0",
    notify() {},
    notifyPty() {},
  };
}

describe("harness module", () => {
  let scratch: string;

  beforeEach(() => {
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), "harness-module-"));
  });

  afterEach(() => {
    fs.rmSync(scratch, { recursive: true, force: true });
  });

  it("config.liveConfig reports env overrides and PATH binaries", () => {
    const droid = path.join(scratch, "droid");
    const grok = path.join(scratch, "grok");
    fs.writeFileSync(droid, "#!/bin/sh\n", { mode: 0o755 });
    fs.writeFileSync(grok, "#!/bin/sh\n", { mode: 0o755 });
    const mod = createHarnessModule();
    const env = { PATH: scratch, ULTRA_LIVE_CLI_ZCODE: droid };
    const result = mod.methods!["config.liveConfig"]!({}, ctx(env), conn) as {
      available: boolean;
      harnesses: Array<{
        agent: string;
        found: boolean;
        source: string;
        path: string | null;
      }>;
    };
    expect(result.available).toBe(true);
    expect(result.harnesses.find((h) => h.agent === "zcode")).toMatchObject({
      found: true,
      source: "env",
      path: droid,
    });
    expect(result.harnesses.find((h) => h.agent === "grok")).toMatchObject({
      found: true,
      source: "path",
      path: grok,
    });
    expect(result.harnesses.find((h) => h.agent === "claude")).toMatchObject({
      found: false,
    });

    const emptyDir = path.join(scratch, "empty");
    fs.mkdirSync(emptyDir);
    const empty = mod.methods!["config.liveConfig"]!({}, ctx({ PATH: emptyDir }), conn) as { available: boolean };
    expect(empty.available).toBe(false);
  });

  it("config.models validates the agent and maps fetch failures to unavailable", async () => {
    const mod = createHarnessModule();
    const c = ctx({ PATH: scratch });
    await expect(mod.methods!["config.models"]!({ agent: "nope" }, c, conn)).rejects.toBeInstanceOf(ProtocolError);
    await expect(mod.methods!["config.models"]!({ agent: "grok" }, c, conn)).resolves.toEqual({
      models: [],
      unavailable: 'no CLI configured for agent "grok"',
    });
  });

  it("config.models returns the parsed catalog and maps timeouts to unavailable", async () => {
    const fake = path.join(scratch, "fake-grok.sh");
    fs.writeFileSync(
      fake,
      '#!/bin/bash\necho "Available models:"\necho "  * grok-4.7 (default)"\necho "  * grok-4.6"\n',
      { mode: 0o755 },
    );
    const mod = createHarnessModule();
    const c = ctx({ PATH: scratch, ULTRA_LIVE_CLI_GROK: fake });
    await expect(mod.methods!["config.models"]!({ agent: "grok" }, c, conn)).resolves.toEqual({
      models: [{ id: "grok-4.7", isDefault: true }, { id: "grok-4.6" }],
    });

    const slow = path.join(scratch, "slow-grok.sh");
    fs.writeFileSync(slow, '#!/bin/bash\nsleep 0.4\necho "  * grok-4.7"\n', {
      mode: 0o755,
    });
    const timed = createHarnessModule({ modelTimeoutMs: 50 });
    const timedCtx = ctx({ PATH: scratch, ULTRA_LIVE_CLI_GROK: slow });
    const result = (await timed.methods!["config.models"]!({ agent: "grok" }, timedCtx, conn)) as {
      models: unknown[];
      unavailable?: string;
    };
    expect(result.models).toEqual([]);
    expect(result.unavailable).toContain("timed out");
  });
});
