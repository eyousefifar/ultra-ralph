import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "bun:test";
import { compilePackage } from "@shared/workflow/compiler";
import { createCheckRunner } from "./checks";
import { FakeStepExecutor } from "./executor";
import { WorkflowRuntime } from "./runtime";
import { goodFixtures, runtimePackage, tempDir } from "./test-package";

describe("declared output schema validation", () => {
  it("rejects an agent artifact that does not match its declared JSON schema", async () => {
    const files = runtimePackage();
    const compiled = compilePackage(files);
    if (!compiled.ok) throw new Error("fixture failed to compile");
    const fixtures = goodFixtures();
    fixtures.a = { 1: { a: '{"value":"not-a-number"}\n' } };
    const runDir = tempDir("ultra-schema-run-");
    const runtime = new WorkflowRuntime({
      lock: compiled.lock,
      runDir,
      executor: new FakeStepExecutor({ fixtures }),
      checks: createCheckRunner({ files }),
      readFile: (rel) => {
        const value = files[rel];
        return typeof value === "string" ? value : null;
      },
    });
    const result = await runtime.run();
    expect(result.status).toBe("failed");
    expect(result.error?.code).toBe("invalid_output");
    expect(result.manifest.steps.a?.status).toBe("failed");
    expect(fs.existsSync(path.join(runDir, "run.json"))).toBe(true);
  });
});
