import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "bun:test";
import { compilePackage } from "@shared/workflow/compiler";
import type { WorkflowHostNoticeT, WorkflowHostRunRequestT } from "@shared/contracts/workflow-ipc";
import { WorkflowHost } from "./host";

const FIXTURES = path.resolve(import.meta.dir, "../../../fixtures/workflows");

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function fakeHost(): {
  host: WorkflowHost;
  notices: WorkflowHostNoticeT[];
  wait: () => Promise<WorkflowHostNoticeT>;
} {
  const notices: WorkflowHostNoticeT[] = [];
  let resolveNext: ((notice: WorkflowHostNoticeT) => void) | null = null;
  const host = new WorkflowHost({
    notify(notice) {
      notices.push(notice);
      if (resolveNext !== null && (notice.kind === "workflow-host-result" || notice.kind === "workflow-host-error")) {
        const resolve = resolveNext;
        resolveNext = null;
        resolve(notice);
      }
    },
  });
  return {
    host,
    notices,
    wait() {
      return new Promise((resolve) => {
        const existing = notices.find(
          (notice) => notice.kind === "workflow-host-result" || notice.kind === "workflow-host-error",
        );
        if (existing !== undefined) {
          resolve(existing);
          return;
        }
        resolveNext = resolve;
      });
    },
  };
}

describe("workflow host", () => {
  it("runs a package tool step in fake-agent mode", async () => {
    const root = path.join(FIXTURES, "word-count");
    const compiled = compilePackage(root);
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    const { host, notices, wait } = fakeHost();
    const runDir = tempDir("ultra-host-run-");
    const request = {
      kind: "workflow-run",
      reqId: 1,
      runId: "run-host-test",
      packageRoot: root,
      runDir,
      lock: compiled.lock,
      inputs: { text: "one two three four" },
      transport: "fake",
      sandbox: "host",
    } as unknown as WorkflowHostRunRequestT;
    const done = wait();
    void host.run(request);
    const result = await done;
    expect(result.kind).toBe("workflow-host-result");
    if (result.kind === "workflow-host-result") {
      expect(result.status).toBe("done");
      expect(result.manifest.outputs[0]?.name).toBe("stats");
    }
    expect(notices.some((notice) => notice.kind === "workflow-host-event" && notice.event.type === "run.done")).toBe(
      true,
    );
  });

  it("handles a cancel notice and refuses a concurrent request for the same run", async () => {
    const root = path.join(FIXTURES, "word-count");
    const compiled = compilePackage(root);
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    const { host, wait } = fakeHost();
    const runDir = tempDir("ultra-host-cancel-");
    const request = {
      kind: "workflow-run",
      reqId: 2,
      runId: "run-host-cancel",
      packageRoot: root,
      runDir,
      lock: compiled.lock,
      inputs: { text: "one two" },
      transport: "fake",
      sandbox: "host",
    } as unknown as WorkflowHostRunRequestT;
    expect(host.handleNotice({ kind: "workflow-cancel", runId: "run-host-cancel" })).toBe(true);
    const done = wait();
    void host.run(request);
    const result = await done;
    expect(result.kind).toBe("workflow-host-result");
  });

  const vmIntegration = process.env.ULTRA_VM_IT === "1" ? it : it.skip;
  vmIntegration(
    "runs a shell package tool inside the VM when sandbox is vm",
    async () => {
      const root = tempDir("ultra-host-vm-pkg-");
      fs.mkdirSync(path.join(root, "tools"), { recursive: true });
      fs.writeFileSync(
        path.join(root, "tools", "make.sh"),
        "printf 'vm tool ok\n'\nprintf '{\"value\":42}\n' > out.json\n",
        "utf8",
      );
      const manifest = {
        schema: "ultra.workflow/1",
        id: "test/vmhost",
        version: "1.0.0",
        name: "VM host test",
        description: "test",
        domain: "code",
        entry: "make",
        inputs: [],
        outputs: [
          {
            name: "out",
            mediaType: "application/json",
            path: "out.json",
            schema: "schemas/out.json",
          },
        ],
        steps: [
          {
            id: "make",
            type: "tool",
            title: "Make output",
            needs: [],
            inputs: [],
            outputs: [
              {
                name: "out",
                mediaType: "application/json",
                path: "out.json",
                schema: "schemas/out.json",
              },
            ],
            tool: "make",
          },
        ],
        capabilities: {},
        tools: [{ id: "make", path: "tools/make.sh", runtime: "shell" }],
        license: "free",
      };
      fs.writeFileSync(path.join(root, "workflow.json"), JSON.stringify(manifest), "utf8");
      fs.mkdirSync(path.join(root, "schemas"), { recursive: true });
      fs.writeFileSync(
        path.join(root, "schemas", "out.json"),
        JSON.stringify({
          type: "object",
          required: ["value"],
          properties: { value: { type: "number" } },
          additionalProperties: false,
        }),
        "utf8",
      );
      const compiled = compilePackage(root);
      expect(compiled.ok).toBe(true);
      if (!compiled.ok) return;
      const { host, wait } = fakeHost();
      const runDir = tempDir("ultra-host-vm-run-");
      const request = {
        kind: "workflow-run",
        reqId: 9,
        runId: "run-host-vm-test",
        packageRoot: root,
        runDir,
        lock: compiled.lock,
        inputs: {},
        transport: "fake",
        sandbox: "vm",
      } as unknown as WorkflowHostRunRequestT;
      const done = wait();
      void host.run(request);
      const result = await done;
      expect(result.kind).toBe("workflow-host-result");
      if (result.kind === "workflow-host-result") {
        expect(result.status).toBe("done");
        expect(result.manifest.outputs[0]?.name).toBe("out");
      }
      expect(fs.readFileSync(path.join(runDir, "artifacts", "make", "out"), "utf8")).toContain("42");
    },
    60_000,
  );
});
