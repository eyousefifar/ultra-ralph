import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "bun:test";
import type { ArtifactRecordT } from "@shared/contracts/workflow-run";
import { sha256Bytes } from "@shared/workflow/hash";
import { checkPasses, createCheckRunner, type CheckArtifact } from "./checks";

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=",
  "base64",
);

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function artifact(name: string, mediaType: string, bytes: Uint8Array): CheckArtifact {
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

describe("workflow checks with Bun built-ins", () => {
  it("diffs command output against an expected value with Bun.diff", async () => {
    const workDir = tempDir("ultra-checks-diff-");
    const files: Record<string, string> = {
      "checks/ok.json": JSON.stringify({
        id: "ok",
        type: "command",
        run: process.execPath,
        args: ["-e", 'process.stdout.write("hello\\n")'],
        expected: "hello",
        blocking: true,
      }),
      "checks/bad.json": JSON.stringify({
        id: "bad",
        type: "command",
        run: process.execPath,
        args: ["-e", 'process.stdout.write("hello\\n")'],
        expected: "good",
        blocking: true,
      }),
    };
    const results = await createCheckRunner({ files }).run(["checks/ok.json", "checks/bad.json"], {
      stepId: "s",
      attempt: 1,
      workDir,
      artifacts: [],
    });
    expect(results.map((result) => [result.id, result.status])).toEqual([
      ["ok", "pass"],
      ["bad", "fail"],
    ]);
    expect(results[1]?.detail).toContain("--- expected");
    expect(results[1]?.detail).toContain("-good");
    expect(results[1]?.detail).toContain("+hello");
    expect(results.every(checkPasses)).toBe(false);
  });

  it("renders markdown before regex matching when requested", async () => {
    const workDir = tempDir("ultra-checks-md-");
    const markdown = artifact("m", "text/markdown", Buffer.from("# Hi\n\nBody\n"));
    const files: Record<string, string> = {
      "checks/md.json": JSON.stringify({
        id: "md",
        type: "regex",
        artifact: "m",
        pattern: "<h1>Hi</h1>",
        render: "markdown",
        blocking: true,
      }),
    };
    const results = await createCheckRunner({ files }).run(["checks/md.json"], {
      stepId: "s",
      attempt: 1,
      workDir,
      artifacts: [markdown],
    });
    expect(results[0]?.status).toBe("pass");
  });

  it("compares visual-diff images with Bun.Image when a baseline is present", async () => {
    const workDir = tempDir("ultra-checks-image-");
    const image = artifact("shot", "image/png", PNG_1X1);
    const wider = await new Bun.Image(PNG_1X1).resize(2, 1).png().bytes();
    const files: Record<string, string | Uint8Array> = {
      "baselines/home.png": PNG_1X1,
      "checks/same.json": JSON.stringify({
        id: "same",
        type: "visual-diff",
        artifact: "shot",
        baseline: "baselines/home.png",
        blocking: true,
      }),
      "checks/different.json": JSON.stringify({
        id: "different",
        type: "visual-diff",
        artifact: "shot",
        baseline: "baselines/home.png",
        blocking: true,
      }),
    };
    const same = await createCheckRunner({ files }).run(["checks/same.json"], {
      stepId: "s",
      attempt: 1,
      workDir,
      artifacts: [image],
    });
    expect(same[0]?.status).toBe("pass");

    const changed = artifact("shot", "image/png", wider);
    const different = await createCheckRunner({ files }).run(["checks/different.json"], {
      stepId: "s",
      attempt: 1,
      workDir,
      artifacts: [changed],
    });
    expect(different[0]?.status).toBe("fail");
    expect(different[0]?.detail).toContain("dimensions differ");
  });
});
