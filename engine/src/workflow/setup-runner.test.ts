import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "bun:test";
import type { WorkflowManifestT } from "@shared/contracts/workflow";
import { tempDir } from "./test-package";
import { runSetup } from "./setup-runner";

function manifest(setup: WorkflowManifestT["setup"]): WorkflowManifestT {
  return {
    schema: "ultra.workflow/1",
    id: "test/setup",
    version: "1.0.0",
    name: "Setup test",
    description: "test",
    domain: "code",
    entry: "one",
    inputs: [],
    outputs: [],
    steps: [],
    capabilities: { exec: ["node", "sh", "false"] },
    setup,
    license: "free",
  } as unknown as WorkflowManifestT;
}

describe("setup runner", () => {
  it("refuses setup without explicit consent", async () => {
    const root = tempDir("ultra-setup-pkg-");
    const runDir = tempDir("ultra-setup-run-");
    const result = await runSetup(
      manifest({
        steps: [
          {
            id: "hello",
            title: "Hello",
            run: process.execPath,
            args: ["-e", "require('node:fs').writeFileSync('setup-ran', '1')"],
          },
        ],
      }),
      { packageRoot: root, runDir, consent: false },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("permission_denied");
    expect(fs.existsSync(path.join(root, "setup-ran"))).toBe(false);
  });

  it("runs a setup step once and skips it when its check passes", async () => {
    const root = tempDir("ultra-setup-pkg-");
    const runDir = tempDir("ultra-setup-run-");
    const script = "require('node:fs').appendFileSync('ran.log', 'once\\n')";
    const setupManifest = manifest({
      steps: [
        {
          id: "prepare",
          title: "Prepare",
          run: process.execPath,
          args: ["-e", script],
          check: `${process.execPath} -e "require('node:fs').accessSync('ran.log')"`,
        },
      ],
    });
    const first = await runSetup(setupManifest, {
      packageRoot: root,
      runDir,
      consent: true,
    });
    expect(first.ok).toBe(true);
    expect(fs.readFileSync(path.join(root, "ran.log"), "utf8")).toBe("once\n");
    const second = await runSetup(setupManifest, {
      packageRoot: root,
      runDir,
      consent: true,
    });
    expect(second.ok).toBe(true);
    if (second.ok) expect(second.ran).toEqual([]);
    expect(fs.readFileSync(path.join(root, "ran.log"), "utf8")).toBe("once\n");
  });

  it("fails a required setup command and tolerates an optional one", async () => {
    const root = tempDir("ultra-setup-pkg-");
    const runDir = tempDir("ultra-setup-run-");
    const optional = await runSetup(
      manifest({
        steps: [
          {
            id: "opt",
            title: "Optional",
            run: process.execPath,
            args: ["-e", "process.exit(2)"],
            optional: true,
          },
        ],
      }),
      { packageRoot: root, runDir, consent: true },
    );
    expect(optional.ok).toBe(true);
    const required = await runSetup(
      manifest({
        steps: [
          {
            id: "req",
            title: "Required",
            run: process.execPath,
            args: ["-e", "process.exit(2)"],
          },
        ],
      }),
      { packageRoot: root, runDir, consent: true },
    );
    expect(required.ok).toBe(false);
    if (!required.ok) expect(required.code).toBe("setup_failed");
  });

  it("filters platform-specific setup steps", async () => {
    const root = tempDir("ultra-setup-pkg-");
    const runDir = tempDir("ultra-setup-run-");
    const result = await runSetup(
      manifest({
        steps: [
          {
            id: "mac-only",
            title: "Mac",
            run: process.execPath,
            args: ["-e", "require('node:fs').writeFileSync('should-not-run', '1')"],
            platforms: ["darwin"],
          },
        ],
      }),
      { packageRoot: root, runDir, consent: true, platform: "linux" },
    );
    expect(result.ok).toBe(true);
    expect(fs.existsSync(path.join(root, "should-not-run"))).toBe(false);
  });
});
