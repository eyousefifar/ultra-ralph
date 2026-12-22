import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "bun:test";
import { broadenPath, installHarnessPath, listHarnesses } from "./paths";

const original = { ...process.env };

afterEach(() => {
  process.env = { ...original };
});

describe("harness path discovery", () => {
  it("adds common install dirs and dedupes", () => {
    const broadened = broadenPath({
      PATH: "/usr/bin:/bin:/usr/bin",
      ULTRA_TEST: "1",
    });
    const parts = broadened.split(":");
    expect(parts).toContain("/usr/bin");
    expect(parts).toContain("/opt/homebrew/bin");
    expect(new Set(parts).size).toBe(parts.length);
  });

  it("does not broaden PATH in test mode", () => {
    process.env.ULTRA_TEST = "1";
    process.env.PATH = "/usr/bin:/bin";
    installHarnessPath();
    expect(process.env.PATH).toBe("/usr/bin:/bin");
  });

  it("reports an env override and an installed binary", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ultra-harness-"));
    const droid = path.join(dir, "droid");
    const grok = path.join(dir, "grok");
    fs.writeFileSync(droid, "#!/bin/sh\n", { mode: 0o755 });
    fs.writeFileSync(grok, "#!/bin/sh\n", { mode: 0o755 });
    const statuses = listHarnesses({
      PATH: dir,
      ULTRA_LIVE_CLI_ZCODE: droid,
    } as NodeJS.ProcessEnv);
    expect(statuses.find((s) => s.agent === "zcode")).toMatchObject({
      found: true,
      source: "env",
      path: droid,
    });
    expect(statuses.find((s) => s.agent === "grok")).toMatchObject({
      found: true,
      source: "path",
      path: grok,
    });
    expect(statuses.find((s) => s.agent === "claude")).toMatchObject({
      found: false,
      source: "path",
    });
  });
});
