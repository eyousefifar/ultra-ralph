import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "bun:test";
import { WorkflowJournal } from "./journal";
import { createCheckRunner } from "./checks";
import { FakeStepExecutor } from "./executor";
import { WorkflowRuntime } from "./runtime";
import { compileOrThrow, goodFixtures, readEvents, runtimePackage, tempDir } from "./test-package";

describe("workflow SQLite journal", () => {
  it("records run events and manifests in WAL mode and reads them back", async () => {
    const files = runtimePackage();
    const runDir = tempDir("ultra-journal-run-");
    const result = await new WorkflowRuntime({
      lock: compileOrThrow(files),
      runDir,
      runId: "run-journal",
      executor: new FakeStepExecutor({ fixtures: goodFixtures() }),
      checks: createCheckRunner({ files }),
      readFile: (rel) => {
        const value = files[rel];
        return typeof value === "string" ? value : null;
      },
    }).run();
    expect(result.status).toBe("done");
    const events = readEvents(runDir);
    expect(events.length).toBeGreaterThan(0);

    const dir = tempDir("ultra-journal-db-");
    const file = path.join(dir, "runs.sqlite");
    const journal = new WorkflowJournal(file);
    expect(journal.journalMode().toLowerCase()).toBe("wal");
    for (const event of events) journal.recordEvent(event);
    journal.recordManifest(result.manifest);

    const stored = journal.getRun("run-journal");
    expect(stored.manifest).toEqual(result.manifest);
    expect(stored.events.map((event) => event.seq)).toEqual(events.map((event) => event.seq));
    expect(stored.events.at(-1)?.type).toBe("run.done");
    expect(journal.listRuns()).toHaveLength(1);
    const artifacts = journal.artifactsFor("run-journal");
    expect(artifacts.map((artifact) => artifact.name)).toEqual(["a", "b", "c"]);
    expect(artifacts.find((artifact) => artifact.name === "a")).toMatchObject({
      mediaType: "application/json",
      stepId: "a",
      attempt: 1,
    });
    journal.close();
    expect(fs.existsSync(file)).toBe(true);

    const reopened = new WorkflowJournal(file);
    expect(reopened.getRun("run-journal").events).toHaveLength(events.length);
    reopened.close();
  });

  it("is idempotent for repeated event and manifest writes", async () => {
    const files = runtimePackage();
    const runDir = tempDir("ultra-journal-idem-");
    const result = await new WorkflowRuntime({
      lock: compileOrThrow(files),
      runDir,
      runId: "run-journal-idem",
      executor: new FakeStepExecutor({ fixtures: goodFixtures() }),
      checks: createCheckRunner({ files }),
    }).run();
    const journal = new WorkflowJournal(path.join(tempDir("ultra-journal-idem-db-"), "runs.sqlite"));
    journal.recordManifest(result.manifest);
    journal.recordManifest(result.manifest);
    expect(journal.listRuns()).toHaveLength(1);
    expect(journal.artifactsFor("run-journal-idem")).toHaveLength(3);
    journal.close();
  });
});
