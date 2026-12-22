import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "bun:test";
import { Value } from "@sinclair/typebox/value";
import { compilePackage } from "@shared/workflow/compiler";
import type { WorkflowLockT } from "@shared/workflow/lockfile";
import { sha256File } from "@shared/workflow/hash";
import { WorkflowRunEvent, WorkflowRunManifest } from "@shared/contracts/workflow-run";
import { createCheckRunner } from "./checks";
import { FakeStepExecutor, type StepExecutor } from "./executor";
import { WorkflowRuntime } from "./runtime";
import {
  compileOrThrow,
  goodFixtures,
  readEvents,
  retryFixtures,
  runtimePackage,
  snapshot,
  tempDir,
  writePackage,
} from "./test-package";

function runtimeFor(
  files: Record<string, string>,
  runDir: string,
  options: {
    fixtures?: ReturnType<typeof goodFixtures>;
    interruptSteps?: string[];
    resume?: boolean;
    runId?: string;
    executor?: StepExecutor;
    lock?: WorkflowLockT;
  } = {},
): WorkflowRuntime {
  const lock = options.lock ?? compileOrThrow(files);
  const executor =
    options.executor ??
    new FakeStepExecutor({
      fixtures: options.fixtures,
      interruptSteps: options.interruptSteps,
    });
  return new WorkflowRuntime({
    lock,
    runDir,
    runId: options.runId,
    resume: options.resume,
    executor,
    checks: createCheckRunner({ files }),
    readFile: (rel) => {
      const value = files[rel];
      return typeof value === "string" ? value : null;
    },
  });
}

describe("workflow runtime", () => {
  it("runs three steps, promotes artifacts, and emits run.done", async () => {
    const files = runtimePackage();
    const runDir = tempDir("ultra-run-happy-");
    const result = await runtimeFor(files, runDir, {
      fixtures: goodFixtures(),
      runId: "run-happy",
    }).run();

    expect(result.status).toBe("done");
    expect(result.manifest.status).toBe("done");
    for (const id of ["a", "b", "c"]) expect(result.manifest.steps[id]?.status).toBe("done");
    expect(result.manifest.outputs.map((record) => record.name)).toEqual(["c"]);

    const artifact = path.join(runDir, "artifacts", "a", "a");
    expect(fs.existsSync(artifact)).toBe(true);
    expect(result.manifest.steps.a?.artifacts[0]?.sha256).toBe(sha256File(artifact));
    expect(fs.existsSync(path.join(runDir, "work", "a", "attempt-1", "a.json"))).toBe(true);
    expect(fs.existsSync(path.join(runDir, "logs"))).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(runDir, "run.json"), "utf8")).status).toBe("done");
    expect(JSON.parse(fs.readFileSync(path.join(runDir, "state.json"), "utf8")).status).toBe("done");

    const events = readEvents(runDir);
    expect(events[0]?.type).toBe("run.started");
    expect(events.at(-1)?.type).toBe("run.done");
    expect(events.filter((event) => event.type === "step.output")).toHaveLength(3);
    expect(events.map((event) => event.seq)).toEqual(events.map((_, index) => index + 1));
    expect(Value.Check(WorkflowRunManifest, result.manifest)).toBe(true);
    for (const event of events) expect(Value.Check(WorkflowRunEvent, event)).toBe(true);
  });

  it("retries once when a blocking check fails, then succeeds", async () => {
    const files = runtimePackage();
    const runDir = tempDir("ultra-run-retry-");
    const result = await runtimeFor(files, runDir, {
      fixtures: retryFixtures(),
      runId: "run-retry",
    }).run();

    expect(result.status).toBe("done");
    const b = result.manifest.steps.b;
    expect(b?.status).toBe("done");
    expect(b?.attempts).toBe(2);
    const events = readEvents(runDir);
    expect(events.filter((event) => event.type === "step.retry")).toHaveLength(1);
    const checks = events
      .flatMap((event) => (event.type === "step.check" ? [event.check] : []))
      .filter((check) => check.artifact === "b");
    expect(checks.map((check) => check.status)).toEqual(["fail", "pass"]);
    expect(fs.existsSync(path.join(runDir, "work", "b", "attempt-1", "b.md"))).toBe(true);
    expect(fs.existsSync(path.join(runDir, "work", "b", "attempt-2", "b.md"))).toBe(true);
  });

  it("resumes from state.json after a simulated interruption", async () => {
    const files = runtimePackage();
    const runDir = tempDir("ultra-run-resume-");
    const first = await runtimeFor(files, runDir, {
      fixtures: goodFixtures(),
      interruptSteps: ["b"],
      runId: "run-resume",
    }).run();
    expect(first.status).toBe("interrupted");
    expect(first.manifest.steps.a?.status).toBe("done");
    const checkpoint = JSON.parse(fs.readFileSync(path.join(runDir, "state.json"), "utf8")) as {
      steps: Record<string, { status: string }>;
    };
    expect(checkpoint.steps.a?.status).toBe("done");
    expect(checkpoint.steps.b?.status).toBe("ready");

    const second = await runtimeFor(files, runDir, {
      fixtures: goodFixtures(),
      resume: true,
      runId: "run-resume",
    }).run();
    expect(second.status).toBe("done");
    expect(second.manifest.steps.b?.status).toBe("done");
    expect(second.manifest.steps.c?.status).toBe("done");
    const events = readEvents(runDir);
    const starts = events.filter((event) => event.type === "run.started");
    expect(starts).toHaveLength(2);
    expect(starts[1]?.resumed).toBe(true);
    expect(new Set(events.map((event) => event.seq)).size).toBe(events.length);
  });

  it("fails invalid_output when a declared output is missing", async () => {
    const files = runtimePackage();
    const fixtures = goodFixtures();
    fixtures.a = { 1: { a: { missing: true } } };
    const runDir = tempDir("ultra-run-missing-");
    const result = await runtimeFor(files, runDir, {
      fixtures,
      runId: "run-missing",
    }).run();

    expect(result.status).toBe("failed");
    expect(result.error?.code).toBe("invalid_output");
    expect(result.manifest.steps.a?.error?.code).toBe("invalid_output");
    expect(result.manifest.steps.b?.status).toBe("skipped");
    expect(result.manifest.steps.c?.status).toBe("skipped");
    const failed = readEvents(runDir).find((event) => event.type === "run.failed");
    expect(failed?.type === "run.failed" ? failed.error.code : null).toBe("invalid_output");
  });

  it("refuses an output path that escapes the attempt workspace", async () => {
    const files = runtimePackage();
    const escaped = structuredClone(compileOrThrow(files));
    const entry = escaped.ir.steps.find((candidate) => candidate.step.id === "a");
    if (entry === undefined || entry.step.type !== "agent") throw new Error("fixture is missing step a");
    const output = entry.step.outputs?.[0];
    if (output === undefined) throw new Error("fixture is missing the a output");
    output.path = "../escape.json";
    const runDir = tempDir("ultra-run-escape-");
    const executor: StepExecutor = {
      async execute(request) {
        fs.writeFileSync(path.join(request.workDir, "a.json"), '{"value":1}\n');
        return {};
      },
    };
    const result = await runtimeFor(files, runDir, {
      executor,
      lock: escaped,
      runId: "run-escape",
    }).run();

    expect(result.status).toBe("failed");
    expect(result.error?.code).toBe("permission_denied");
    expect(fs.existsSync(path.join(runDir, "work", "a", "escape.json"))).toBe(false);
    expect(fs.existsSync(path.join(runDir, "artifacts", "a", "a"))).toBe(false);
  });

  it("does not mutate the package directory", async () => {
    const base = tempDir("ultra-run-project-");
    const packageDir = path.join(base, "package");
    fs.mkdirSync(packageDir);
    const files = runtimePackage();
    writePackage(packageDir, files);
    const before = snapshot(packageDir);
    const compiled = compilePackage(packageDir);
    if (!compiled.ok) throw new Error(compiled.issues.map((issue) => issue.message).join("\n"));

    const result = await new WorkflowRuntime({
      lock: compiled.lock,
      runDir: path.join(base, "run"),
      executor: new FakeStepExecutor({ fixtures: goodFixtures() }),
      checks: createCheckRunner({ files }),
    }).run();
    expect(result.status).toBe("done");
    expect(snapshot(packageDir)).toEqual(before);
    expect(fs.existsSync(path.join(packageDir, ".ultra"))).toBe(false);
  });
});
