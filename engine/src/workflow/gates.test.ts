import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "bun:test";
import { Value } from "@sinclair/typebox/value";
import {
  WorkflowRunEvent,
  WorkflowRunManifest,
  type GateSubmissionT,
  type WorkflowRunEventT,
} from "@shared/contracts/workflow-run";
import { stableJson } from "@shared/workflow/hash";
import { createCheckRunner } from "./checks";
import { FakeStepExecutor } from "./executor";
import { WorkflowRuntime } from "./runtime";
import { compileOrThrow, readEvents, tempDir } from "./test-package";

function gatePackage(): Record<string, string> {
  const manifest = {
    schema: "ultra.workflow/1",
    id: "test/gates",
    version: "0.1.0",
    name: "Gate test",
    description: "Draft, review gate with a revision loop, and publish.",
    domain: "code",
    entry: "draft",
    inputs: [],
    outputs: [
      {
        name: "result",
        mediaType: "application/json",
        path: "result.json",
        schema: "schemas/result.json",
      },
    ],
    steps: [
      {
        id: "draft",
        type: "agent",
        title: "Draft",
        needs: [],
        inputs: [],
        outputs: [
          {
            name: "draft",
            mediaType: "application/json",
            path: "draft.json",
            schema: "schemas/draft.json",
          },
        ],
        agent: { role: "writer" },
        prompt: "steps/draft.md",
        access: "write",
        maxVisits: 5,
      },
      {
        id: "review",
        type: "gate",
        title: "Review the draft",
        needs: ["draft"],
        inputs: ["draft"],
        outputs: [
          {
            name: "decision",
            mediaType: "application/json",
            path: "decision.json",
            schema: "schemas/decision.json",
          },
        ],
        form: [{ id: "comment", label: "Comment", kind: "textarea", maxLength: 500 }],
        actions: [
          { id: "approve", label: "Approve", kind: "primary" },
          { id: "revise", label: "Revise", kind: "secondary", route: "draft" },
        ],
        maxVisits: 2,
      },
      {
        id: "publish",
        type: "agent",
        title: "Publish",
        needs: ["review"],
        inputs: ["decision"],
        outputs: [
          {
            name: "result",
            mediaType: "application/json",
            path: "result.json",
            schema: "schemas/result.json",
          },
        ],
        agent: { role: "publisher" },
        prompt: "steps/publish.md",
        access: "write",
      },
    ],
    capabilities: {},
    license: "free",
  };
  const schema = `${JSON.stringify({ type: "object" }, null, 2)}\n`;
  return {
    "workflow.json": `${JSON.stringify(manifest, null, 2)}\n`,
    "steps/draft.md": "# Draft\n\nWrite draft.json.\n",
    "steps/publish.md": "# Publish\n\nWrite result.json.\n",
    "schemas/draft.json": schema,
    "schemas/decision.json": schema,
    "schemas/result.json": schema,
  };
}

function runtimeFor(
  files: Record<string, string>,
  runDir: string,
  options: {
    resume?: boolean;
    gate?: GateSubmissionT;
    onEvent?: (event: WorkflowRunEventT) => void;
    runId?: string;
  } = {},
): WorkflowRuntime {
  return new WorkflowRuntime({
    lock: compileOrThrow(files),
    runDir,
    runId: options.runId,
    resume: options.resume,
    gate: options.gate,
    onEvent: options.onEvent,
    executor: new FakeStepExecutor(),
    checks: createCheckRunner({ files }),
  });
}

describe("workflow gates", () => {
  it("pauses at a ready gate with a durable pendingGate checkpoint", async () => {
    const files = gatePackage();
    const runDir = tempDir("ultra-gate-pause-");
    const result = await runtimeFor(files, runDir, {
      runId: "gate-pause",
    }).run();

    expect(result.status).toBe("waiting");
    expect(result.manifest.status).toBe("waiting");
    expect(result.manifest.steps.draft?.status).toBe("done");
    expect(result.manifest.steps.review?.status).toBe("waiting");
    expect(result.manifest.steps.publish?.status).toBe("pending");
    const pending = result.manifest.pendingGate;
    expect(pending).toBeDefined();
    expect(pending?.stepId).toBe("review");
    expect(pending?.title).toBe("Review the draft");
    expect(pending?.inputs).toEqual(["draft"]);
    expect(pending?.actions.map((action) => action.id)).toEqual(["approve", "revise"]);
    expect(pending?.form?.map((field) => field.id)).toEqual(["comment"]);
    expect(typeof pending?.openedAt).toBe("number");
    expect(Value.Check(WorkflowRunManifest, result.manifest)).toBe(true);

    const runJson = JSON.parse(fs.readFileSync(path.join(runDir, "run.json"), "utf8")) as {
      status: string;
      pendingGate?: { stepId: string };
    };
    const stateJson = JSON.parse(fs.readFileSync(path.join(runDir, "state.json"), "utf8")) as {
      status: string;
      pendingGate?: { stepId: string };
    };
    expect(runJson.status).toBe("waiting");
    expect(runJson.pendingGate?.stepId).toBe("review");
    expect(stateJson.status).toBe("waiting");
    expect(stateJson.pendingGate).toEqual(pending);

    const events = readEvents(runDir);
    expect(events.filter((event) => event.type === "gate.opened")).toHaveLength(1);
    for (const event of events) expect(Value.Check(WorkflowRunEvent, event)).toBe(true);
  });

  it("approves a gate, writes the gate artifact, and continues to the workflow output", async () => {
    const files = gatePackage();
    const runDir = tempDir("ultra-gate-approve-");
    const first = await runtimeFor(files, runDir, {
      runId: "gate-approve",
    }).run();
    expect(first.status).toBe("waiting");

    const observed: WorkflowRunEventT[] = [];
    const second = await runtimeFor(files, runDir, {
      runId: "gate-approve",
      resume: true,
      gate: {
        stepId: "review",
        action: "approve",
        values: { approved: true },
        notes: "looks good",
      },
      onEvent: (event) => observed.push(event),
    }).run();

    expect(second.status).toBe("done");
    expect(second.manifest.status).toBe("done");
    expect(second.manifest.pendingGate).toBeUndefined();
    const review = second.manifest.steps.review;
    expect(review?.status).toBe("done");
    expect(review?.attempts).toBe(1);
    expect(review?.visits).toBe(1);
    expect(review?.finishedAt).toEqual(expect.any(Number));
    expect(review?.artifacts.map((artifact) => artifact.name)).toEqual(["decision"]);
    expect(second.manifest.steps.publish?.status).toBe("done");
    expect(second.manifest.outputs.map((artifact) => artifact.name)).toEqual(["result"]);
    expect(Value.Check(WorkflowRunManifest, second.manifest)).toBe(true);

    const gateFile = path.join(runDir, "work", "review", "attempt-1", "decision.json");
    expect(fs.existsSync(gateFile)).toBe(true);
    const raw = fs.readFileSync(gateFile, "utf8");
    const payload = JSON.parse(raw) as Record<string, unknown>;
    expect(payload).toEqual({
      action: "approve",
      values: { approved: true },
      notes: "looks good",
      submittedAt: expect.any(Number),
      submittedBy: "local",
    });
    expect(raw).toBe(`${stableJson(payload, 2)}\n`);
    expect(fs.existsSync(path.join(runDir, "artifacts", "review", "decision"))).toBe(true);
    expect(second.manifest.steps.review?.artifacts[0]?.sha256).toMatch(/^sha256:[a-f0-9]{64}$/);

    const events = readEvents(runDir);
    const opened = events.filter((event) => event.type === "gate.opened");
    const submitted = events.filter((event) => event.type === "gate.submitted");
    expect(opened).toHaveLength(1);
    expect(submitted).toHaveLength(1);
    expect(submitted[0]).toMatchObject({
      type: "gate.submitted",
      stepId: "review",
      action: "approve",
      artifactName: "decision",
      notes: "looks good",
    });
    expect(observed.length).toBeGreaterThan(0);
    expect(observed.map((event) => event.seq)).toEqual(events.slice(-observed.length).map((event) => event.seq));
    expect(observed.at(-1)?.type).toBe("run.done");
    for (const event of events) expect(Value.Check(WorkflowRunEvent, event)).toBe(true);
    for (const event of observed) expect(Value.Check(WorkflowRunEvent, event)).toBe(true);
  });

  it("returns waiting again when resumed without a gate submission", async () => {
    const files = gatePackage();
    const runDir = tempDir("ultra-gate-idle-");
    const first = await runtimeFor(files, runDir, { runId: "gate-idle" }).run();
    expect(first.status).toBe("waiting");
    expect(first.manifest.pendingGate).toBeDefined();

    const second = await runtimeFor(files, runDir, {
      runId: "gate-idle",
      resume: true,
    }).run();
    expect(second.status).toBe("waiting");
    expect(second.manifest.status).toBe("waiting");
    expect(second.manifest.pendingGate).toEqual(first.manifest.pendingGate);
    expect(Value.Check(WorkflowRunManifest, second.manifest)).toBe(true);
    expect(
      (
        JSON.parse(fs.readFileSync(path.join(runDir, "run.json"), "utf8")) as {
          status: string;
        }
      ).status,
    ).toBe("waiting");
    const events = readEvents(runDir);
    expect(events.filter((event) => event.type === "gate.opened")).toHaveLength(1);
    expect(events.filter((event) => event.type === "run.started")).toHaveLength(2);
    for (const event of events) expect(Value.Check(WorkflowRunEvent, event)).toBe(true);

    const third = await runtimeFor(files, runDir, {
      runId: "gate-idle",
      resume: true,
      gate: { stepId: "review", action: "approve" },
    }).run();
    expect(third.status).toBe("done");
  });

  it("routes a revise decision back to an earlier step and reaches the gate again", async () => {
    const files = gatePackage();
    const runDir = tempDir("ultra-gate-revise-");
    const first = await runtimeFor(files, runDir, {
      runId: "gate-revise",
    }).run();
    expect(first.status).toBe("waiting");
    const openedAt = first.manifest.pendingGate?.openedAt;

    const revised = await runtimeFor(files, runDir, {
      runId: "gate-revise",
      resume: true,
      gate: {
        stepId: "review",
        action: "revise",
        values: { comment: "tighten the intro" },
        notes: "try again",
      },
    }).run();
    expect(revised.status).toBe("waiting");
    expect(revised.manifest.steps.draft?.status).toBe("done");
    expect(revised.manifest.steps.draft?.attempts).toBe(2);
    expect(revised.manifest.steps.draft?.visits).toBe(2);
    expect(revised.manifest.steps.review?.status).toBe("waiting");
    expect(revised.manifest.steps.review?.visits).toBe(2);
    expect(revised.manifest.pendingGate?.stepId).toBe("review");
    expect(revised.manifest.pendingGate?.openedAt).not.toBe(openedAt);
    expect(revised.manifest.steps.publish?.status).toBe("pending");
    expect(Value.Check(WorkflowRunManifest, revised.manifest)).toBe(true);

    const approved = await runtimeFor(files, runDir, {
      runId: "gate-revise",
      resume: true,
      gate: { stepId: "review", action: "approve", notes: "ship it" },
    }).run();
    expect(approved.status).toBe("done");
    expect(approved.manifest.steps.review?.attempts).toBe(2);
    expect(approved.manifest.steps.publish?.status).toBe("done");
    expect(Value.Check(WorkflowRunManifest, approved.manifest)).toBe(true);

    const raw = fs.readFileSync(path.join(runDir, "work", "review", "attempt-2", "decision.json"), "utf8");
    const payload = JSON.parse(raw) as Record<string, unknown>;
    expect(payload).toMatchObject({
      action: "approve",
      notes: "ship it",
      submittedBy: "local",
    });
    const events = readEvents(runDir);
    expect(events.filter((event) => event.type === "gate.opened")).toHaveLength(2);
    expect(events.filter((event) => event.type === "gate.submitted")).toHaveLength(2);
    expect(events.filter((event) => event.type === "step.started" && event.stepId === "draft")).toHaveLength(2);
    for (const event of events) expect(Value.Check(WorkflowRunEvent, event)).toBe(true);
  });

  it("enforces maxVisits on a gate revision loop with cycle_limit", async () => {
    const files = gatePackage();
    const runDir = tempDir("ultra-gate-cycle-");
    expect((await runtimeFor(files, runDir, { runId: "gate-cycle" }).run()).status).toBe("waiting");
    expect(
      (
        await runtimeFor(files, runDir, {
          runId: "gate-cycle",
          resume: true,
          gate: { stepId: "review", action: "revise" },
        }).run()
      ).status,
    ).toBe("waiting");

    const failed = await runtimeFor(files, runDir, {
      runId: "gate-cycle",
      resume: true,
      gate: { stepId: "review", action: "revise" },
    }).run();
    expect(failed.status).toBe("failed");
    expect(failed.error?.code).toBe("cycle_limit");
    expect(failed.manifest.status).toBe("failed");
    expect(failed.manifest.error?.code).toBe("cycle_limit");
    expect(Value.Check(WorkflowRunManifest, failed.manifest)).toBe(true);
    const events = readEvents(runDir);
    const runFailed = events.find((event) => event.type === "run.failed");
    expect(runFailed?.type === "run.failed" ? runFailed.error.code : null).toBe("cycle_limit");
    for (const event of events) expect(Value.Check(WorkflowRunEvent, event)).toBe(true);
  });

  it("refuses wrong, unknown, and missing-pending gate submissions", async () => {
    const files = gatePackage();

    const freshDir = tempDir("ultra-gate-refuse-fresh-");
    const noPending = await runtimeFor(files, freshDir, {
      runId: "gate-refuse-fresh",
      gate: { stepId: "review", action: "approve" },
    }).run();
    expect(noPending.status).toBe("failed");
    expect(noPending.error?.code).toBe("contract_error");
    expect(noPending.error?.message).toContain("no gate is pending");
    expect(Value.Check(WorkflowRunManifest, noPending.manifest)).toBe(true);

    const wrongStepDir = tempDir("ultra-gate-refuse-step-");
    expect(
      (
        await runtimeFor(files, wrongStepDir, {
          runId: "gate-refuse-step",
        }).run()
      ).status,
    ).toBe("waiting");
    const wrongStep = await runtimeFor(files, wrongStepDir, {
      runId: "gate-refuse-step",
      resume: true,
      gate: { stepId: "draft", action: "approve" },
    }).run();
    expect(wrongStep.status).toBe("failed");
    expect(wrongStep.error?.code).toBe("contract_error");
    expect(wrongStep.error?.message).toContain("review");
    expect(Value.Check(WorkflowRunManifest, wrongStep.manifest)).toBe(true);

    const wrongActionDir = tempDir("ultra-gate-refuse-action-");
    expect(
      (
        await runtimeFor(files, wrongActionDir, {
          runId: "gate-refuse-action",
        }).run()
      ).status,
    ).toBe("waiting");
    const wrongAction = await runtimeFor(files, wrongActionDir, {
      runId: "gate-refuse-action",
      resume: true,
      gate: { stepId: "review", action: "bogus" },
    }).run();
    expect(wrongAction.status).toBe("failed");
    expect(wrongAction.error?.code).toBe("contract_error");
    expect(wrongAction.error?.message).toContain("bogus");
    expect(Value.Check(WorkflowRunManifest, wrongAction.manifest)).toBe(true);

    for (const dir of [freshDir, wrongStepDir, wrongActionDir]) {
      const events = readEvents(dir);
      for (const event of events) expect(Value.Check(WorkflowRunEvent, event)).toBe(true);
    }
  });

  it("rejects a checkpoint whose pendingGate is malformed", async () => {
    const files = gatePackage();
    const runDir = tempDir("ultra-gate-corrupt-");
    expect((await runtimeFor(files, runDir, { runId: "gate-corrupt" }).run()).status).toBe("waiting");
    const statePath = path.join(runDir, "state.json");
    const state = JSON.parse(fs.readFileSync(statePath, "utf8")) as {
      pendingGate: { actions: unknown[] };
    };
    state.pendingGate.actions = [];
    fs.writeFileSync(statePath, JSON.stringify(state, null, 2), "utf8");

    const result = await runtimeFor(files, runDir, {
      runId: "gate-corrupt",
      resume: true,
    }).run();
    expect(result.status).toBe("failed");
    expect(result.error?.code).toBe("checkpoint_mismatch");
    expect(Value.Check(WorkflowRunManifest, result.manifest)).toBe(true);
  });

  it("cancels a run waiting at a gate when resumed with an aborted signal", async () => {
    const files = gatePackage();
    const runDir = tempDir("ultra-gate-cancel-");
    expect((await runtimeFor(files, runDir, { runId: "gate-cancel" }).run()).status).toBe("waiting");
    const controller = new AbortController();
    controller.abort();
    const runtime = new WorkflowRuntime({
      lock: compileOrThrow(files),
      runDir,
      runId: "gate-cancel",
      resume: true,
      signal: controller.signal,
      executor: new FakeStepExecutor(),
      checks: createCheckRunner({ files }),
    });
    const result = await runtime.run();
    expect(result.status).toBe("cancelled");
    expect(result.manifest.status).toBe("cancelled");
    expect(result.manifest.pendingGate).toBeUndefined();
    expect(Value.Check(WorkflowRunManifest, result.manifest)).toBe(true);
    expect(readEvents(runDir).some((event) => event.type === "run.cancelled")).toBe(true);
  });
});
