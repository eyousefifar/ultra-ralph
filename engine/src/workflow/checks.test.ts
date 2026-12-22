import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "bun:test";
import type { ArtifactRecordT } from "@shared/contracts/workflow-run";
import { sha256Bytes } from "@shared/workflow/hash";
import { checkPasses, createCheckRunner, type CheckArtifact } from "./checks";
import { tempDir } from "./test-package";

function artifact(name: string, mediaType: string, text: string): CheckArtifact {
  const bytes = Buffer.from(text, "utf8");
  const record: ArtifactRecordT = {
    name,
    mediaType,
    path: `artifacts/s/${name}`,
    sha256: sha256Bytes(bytes),
    stepId: "s",
    attempt: 1,
    bytes: bytes.byteLength,
  };
  return { record, bytes };
}

describe("workflow checks", () => {
  it("runs command, json-schema, file-exists, and regex checks", async () => {
    const workDir = tempDir("ultra-checks-");
    fs.writeFileSync(path.join(workDir, "ok.txt"), "present\n", "utf8");
    const json = artifact("j", "application/json", '{"value":1}\n');
    const text = artifact("t", "text/plain", "READY\n");
    const files: Record<string, string> = {
      "checks/command.json": JSON.stringify({
        id: "cmd",
        type: "command",
        run: process.execPath,
        args: ["-e", "process.exit(0)"],
        blocking: true,
      }),
      "checks/schema.json": JSON.stringify({
        id: "schema",
        type: "json-schema",
        artifact: "j",
        schema: "schemas/j.json",
        blocking: true,
      }),
      "checks/exists.json": JSON.stringify({
        id: "exists",
        type: "file-exists",
        path: "ok.txt",
        blocking: true,
      }),
      "checks/regex.json": JSON.stringify({
        id: "regex",
        type: "regex",
        artifact: "t",
        pattern: "READY",
        blocking: true,
      }),
      "schemas/j.json": JSON.stringify({
        type: "object",
        required: ["value"],
        properties: { value: { type: "number" } },
      }),
    };
    const runner = createCheckRunner({ files });
    const results = await runner.run(
      ["checks/command.json", "checks/schema.json", "checks/exists.json", "checks/regex.json"],
      { stepId: "s", attempt: 1, workDir, artifacts: [json, text] },
    );
    expect(results.map((result) => [result.id, result.status])).toEqual([
      ["cmd", "pass"],
      ["schema", "pass"],
      ["exists", "pass"],
      ["regex", "pass"],
    ]);
    expect(results.every(checkPasses)).toBe(true);
  });

  it("reports visual-diff and llm-judge as explicitly unsupported", async () => {
    const workDir = tempDir("ultra-checks-unsupported-");
    const runner = createCheckRunner({
      files: {
        "checks/visual.json": JSON.stringify({
          id: "visual",
          type: "visual-diff",
          artifact: "j",
          baseline: "baselines/home.png",
          blocking: true,
        }),
      },
    });
    const results = await runner.run(["checks/visual.json"], {
      stepId: "s",
      attempt: 1,
      workDir,
      artifacts: [artifact("j", "application/json", "{}")],
    });
    expect(results[0]?.status).toBe("unsupported");
    expect(results[0] === undefined ? true : checkPasses(results[0])).toBe(false);
  });
});
