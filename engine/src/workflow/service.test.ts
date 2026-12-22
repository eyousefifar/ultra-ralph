import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "bun:test";
import type { EngineContext } from "../protocol/types";
import { createWorkflowModule, resolveWorkflowTransport } from "./index";

const FIXTURES = path.resolve(import.meta.dir, "../../../fixtures/workflows");

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function context(
  dataDir: string,
  env: Record<string, string | undefined>,
): {
  ctx: EngineContext;
  events: Array<{ method: string; params: unknown }>;
} {
  const events: Array<{ method: string; params: unknown }> = [];
  const ctx: EngineContext = {
    role: "run",
    dataDir,
    env,
    version: "test",
    notify(method, params) {
      events.push({ method, params });
    },
    notifyPty() {},
  };
  return { ctx, events };
}

async function waitForEvent(
  events: Array<{ method: string; params: unknown }>,
  runId: string,
  kind: "workflow-settled" | "workflow-error",
  fromIndex = 0,
  timeoutMs = 10_000,
): Promise<{
  kind: string;
  runId: string;
  manifest?: unknown;
  message?: string;
}> {
  const started = Date.now();
  for (;;) {
    for (const event of events.slice(fromIndex)) {
      const params = event.params as { kind?: string; runId?: string };
      if (event.method === "workflow.event" && params.kind === kind && params.runId === runId) {
        return params as never;
      }
    }
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${kind} ${runId}`);
    await Bun.sleep(10);
  }
}

function workflowPackage(files: Record<string, string>): string {
  const root = tempDir("ultra-workflow-pkg-");
  for (const [rel, text] of Object.entries(files)) {
    const full = path.join(root, ...rel.split("/"));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text, "utf8");
  }
  return root;
}

describe("workflow engine module", () => {
  it("resolves the default transport from env", () => {
    expect(resolveWorkflowTransport({ ULTRA_WORKFLOW_FAKE: "1" })).toBe("fake");
    expect(resolveWorkflowTransport({ ULTRA_WORKFLOW_FAKE: "0", ULTRA_TEST: "1" })).toBe("live");
    expect(resolveWorkflowTransport({ ULTRA_TEST: "1" })).toBe("fake");
    expect(resolveWorkflowTransport({})).toBe("live");
  });

  it("installs, runs, gates, cancels, reads, and exports workflow artifacts", async () => {
    const dataDir = tempDir("ultra-workflow-data-");
    const env = { ULTRA_TEST: "1" };
    const mod = createWorkflowModule({ dataDir, workflowsRoot: FIXTURES, env });
    const { ctx, events } = context(dataDir, env);
    await mod.start?.(ctx);
    const methods = mod.methods ?? {};
    const call = (method: string, params?: unknown) =>
      methods[method]!(params, ctx, {
        id: 0,
        kind: "http",
        sendText() {},
        sendBinary() {},
        close() {},
      });

    const catalog = call("workflow.catalog", {}) as {
      entries: Array<{ id: string; installed: boolean }>;
      installed: unknown[];
      runs: unknown[];
    };
    expect(catalog.entries.find((entry) => entry.id === "ultra/word-count")).toMatchObject({ installed: false });

    const installed = await call("workflow.install", {
      id: "ultra/word-count",
      version: "1.0.0",
    });
    expect(installed).toMatchObject({
      ok: true,
      item: { id: "ultra/word-count", source: "catalog" },
    });

    const started = call("workflow.start", {
      workflowId: "ultra/word-count",
      version: "1.0.0",
      inputs: { text: "one two three four" },
      transport: "fake",
    }) as { ok: boolean; runId?: string };
    expect(started.ok).toBe(true);
    if (!started.ok || started.runId === undefined) return;
    const settled = await waitForEvent(events, started.runId, "workflow-settled");
    expect((settled.manifest as { status: string }).status).toBe("done");
    expect(
      events.some(
        (event) => event.method === "workflow.event" && (event.params as { kind?: string }).kind === "workflow-event",
      ),
    ).toBe(true);

    const view = call("workflow.get", { runId: started.runId }) as {
      ok: boolean;
      view?: { manifest: { status: string; outputs: Array<{ name: string }> } };
    };
    expect(view.ok).toBe(true);
    expect(view.view?.manifest.status).toBe("done");
    expect(view.view?.manifest.outputs[0]?.name).toBe("stats");

    const artifact = call("workflow.readArtifact", {
      runId: started.runId,
      name: "stats",
    }) as {
      ok: boolean;
      artifact?: { text?: string };
    };
    expect(artifact.ok).toBe(true);
    expect(artifact.artifact?.text).toContain('"words": 4');

    const destination = path.join(tempDir("ultra-workflow-export-"), "stats.json");
    const exported = call("workflow.exportArtifact", {
      runId: started.runId,
      name: "stats",
      destination,
    });
    expect(exported).toEqual({ ok: true });
    expect(JSON.parse(fs.readFileSync(destination, "utf8"))).toMatchObject({
      words: 4,
    });
    expect(
      call("workflow.exportArtifact", {
        runId: started.runId,
        name: "stats",
        destination: "bad\0path",
      }),
    ).toMatchObject({ ok: false });

    // Gate/resume flow with the bundled welcome workflow.
    const welcome = await call("workflow.install", {
      id: "ultra/welcome",
      version: "1.0.0",
    });
    expect(welcome).toMatchObject({ ok: true });
    const gated = call("workflow.start", {
      workflowId: "ultra/welcome",
      version: "1.0.0",
      inputs: { audience: "design team" },
      transport: "fake",
    }) as { ok: boolean; runId?: string };
    expect(gated.ok).toBe(true);
    if (!gated.ok || gated.runId === undefined) return;
    const waiting = await waitForEvent(events, gated.runId, "workflow-settled");
    expect((waiting.manifest as { status: string }).status).toBe("waiting");
    const busy = call("workflow.start", {
      workflowId: "ultra/word-count",
      version: "1.0.0",
      inputs: { text: "one" },
      transport: "fake",
    });
    expect(busy).toMatchObject({ ok: false });

    const wrong = call("workflow.gate", {
      runId: gated.runId,
      stepId: "draft",
      action: "approve",
      values: {},
    });
    expect(wrong).toMatchObject({ ok: false });

    const beforeGate = events.length;
    const submitted = call("workflow.gate", {
      runId: gated.runId,
      stepId: "brief",
      action: "approve",
      values: { audience: "design team", tone: "friendly" },
    });
    expect(submitted).toEqual({ ok: true });
    const review = await waitForEvent(events, gated.runId, "workflow-settled", beforeGate);
    expect((review.manifest as { status: string }).status).toBe("waiting");

    const beforeCancel = events.length;
    expect(call("workflow.cancel", { runId: gated.runId })).toEqual({
      ok: true,
    });
    const cancelled = await waitForEvent(events, gated.runId, "workflow-settled", beforeCancel);
    expect((cancelled.manifest as { status: string }).status).toBe("cancelled");

    expect(call("workflow.uninstall", { id: "ultra/word-count", version: "1.0.0" })).toEqual({ ok: true });
    await mod.stop?.(ctx);
  });

  it("refuses setup without explicit consent and validates local/archive paths", async () => {
    const dataDir = tempDir("ultra-workflow-consent-");
    const env = { ULTRA_TEST: "1" };
    const mod = createWorkflowModule({ dataDir, workflowsRoot: FIXTURES, env });
    const { ctx } = context(dataDir, env);
    await mod.start?.(ctx);
    const methods = mod.methods ?? {};
    const call = (method: string, params?: unknown) =>
      methods[method]!(params, ctx, {
        id: 0,
        kind: "http",
        sendText() {},
        sendBinary() {},
        close() {},
      });

    const pkg = workflowPackage({
      "workflow.json": JSON.stringify({
        schema: "ultra.workflow/1",
        id: "test/setup",
        version: "1.0.0",
        name: "Setup test",
        description: "setup test",
        domain: "code",
        entry: "echo",
        inputs: [],
        outputs: [],
        steps: [
          {
            id: "echo",
            type: "tool",
            title: "Echo",
            run: "sh",
            args: ["-c", "exit 0"],
          },
        ],
        capabilities: { exec: ["sh"] },
        setup: {
          steps: [{ id: "prep", title: "Prep", run: "sh", args: ["-c", "exit 0"] }],
        },
        license: "free",
      }),
    });
    const local = await call("workflow.installLocal", { dir: pkg });
    expect(local).toMatchObject({
      ok: true,
      item: { id: "test/setup", source: "local" },
    });
    const refused = call("workflow.start", {
      workflowId: "test/setup",
      version: "1.0.0",
      inputs: {},
      transport: "fake",
    });
    expect(refused).toEqual({
      ok: false,
      reason: "setup commands require explicit approval before the run",
    });

    const link = path.join(tempDir("ultra-workflow-link-"), "pkg-link");
    fs.symlinkSync(pkg, link);
    expect(await call("workflow.installLocal", { dir: link })).toMatchObject({
      ok: false,
    });
    expect(await call("workflow.installLocal", { dir: path.join(pkg, "missing") })).toMatchObject({ ok: false });

    const empty = path.join(tempDir("ultra-workflow-archive-"), "empty.ultra");
    fs.writeFileSync(empty, "");
    expect(await call("workflow.installArchive", { path: empty })).toMatchObject({ ok: false });
    expect(
      await call("workflow.installArchive", {
        path: path.join(dataDir, "missing.ultra"),
      }),
    ).toMatchObject({ ok: false });
    await mod.stop?.(ctx);
  });
});
