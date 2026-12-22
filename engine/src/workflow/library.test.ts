import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "bun:test";
import { WorkflowLibrary } from "./library";
import { packPackage } from "@shared/workflow/archive";
import { generatePublisherKeyPair, signRelease } from "@shared/workflow/signing";

const BUNDLED = path.resolve(import.meta.dir, "../../../fixtures/workflows");

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function library(): WorkflowLibrary {
  return new WorkflowLibrary({
    userDataDir: tempDir("ultra-lib-"),
    bundledRoot: BUNDLED,
  });
}

describe("WorkflowLibrary", () => {
  it("lists bundled first-party packages without installing them", async () => {
    const lib = library();
    const entries = lib.listCatalog();
    const welcome = entries.find((entry) => entry.id === "ultra/welcome");
    const words = entries.find((entry) => entry.id === "ultra/word-count");
    expect(welcome).toMatchObject({
      version: "1.0.0",
      verified: true,
      bundled: true,
      installed: false,
    });
    expect(welcome?.steps.map((step) => step.type)).toEqual(["gate", "agent", "gate"]);
    expect(words).toMatchObject({
      verified: true,
      bundled: true,
      installed: false,
    });
    expect(words?.packageTools).toEqual(["count"]);
    expect(lib.listItems()).toEqual([]);
  });

  it("installs a catalog package, writes a lockfile, and refuses a duplicate", async () => {
    const lib = library();
    const installed = await lib.installBundled("ultra/word-count", "1.0.0");
    expect(installed.ok).toBe(true);
    if (!installed.ok) return;
    expect(installed.item).toMatchObject({
      id: "ultra/word-count",
      source: "catalog",
      verified: true,
    });
    expect(lib.listItems()).toHaveLength(1);
    expect(lib.listCatalog().find((entry) => entry.id === "ultra/word-count")?.installed).toBe(true);

    const resolved = lib.resolveInstalled("ultra/word-count", "1.0.0");
    expect(resolved).not.toBeNull();
    expect(fs.existsSync(path.join(resolved!.packageDir, "workflow.lock.json"))).toBe(true);
    expect(resolved!.packageDir).toContain(path.join("workflows", "packages", "ultra", "word-count", "1.0.0"));

    const duplicate = await lib.installBundled("ultra/word-count", "1.0.0");
    expect(duplicate.ok).toBe(false);

    expect(lib.uninstall("ultra/word-count", "1.0.0").ok).toBe(true);
    expect(lib.listItems()).toHaveLength(0);
  });

  it("drops an installed record when any installed file is tampered with", async () => {
    const lib = library();
    expect((await lib.installBundled("ultra/word-count", "1.0.0")).ok).toBe(true);
    const resolved = lib.resolveInstalled("ultra/word-count", "1.0.0");
    expect(resolved).not.toBeNull();
    fs.appendFileSync(path.join(resolved!.packageDir, "tools", "count.mjs"), "\n// tampered\n", "utf8");
    expect(lib.resolveInstalled("ultra/word-count", "1.0.0")).toBeNull();
    expect(lib.listItems()).toEqual([]);
  });

  it("installs a local folder and marks it unverified", async () => {
    const lib = library();
    const result = await lib.installLocalDirectory(path.join(BUNDLED, "word-count"));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.item.source).toBe("local");
      expect(result.item.verified).toBe(false);
    }
    expect(lib.uninstall("ultra/word-count", "1.0.0").ok).toBe(true);
  });

  it("installs a signed release and refuses tampering", async () => {
    const lib = library();
    const packed = packPackage(path.join(BUNDLED, "word-count"));
    expect(packed.ok).toBe(true);
    if (!packed.ok) return;
    const pair = generatePublisherKeyPair();
    const release = signRelease(packed.archive, pair.privateKeyPem, {
      id: "ultra/word-count",
      version: "1.0.0",
      name: packed.meta.name,
      description: packed.meta.description,
      publisher: "ultra",
      domain: "writing",
      license: "free",
      irHash: packed.lock.irHash,
      publishedAt: 123,
    });
    const tampered = new Uint8Array(release);
    const text = new TextDecoder().decode(tampered);
    const broken = new TextEncoder().encode(text.replace('"publishedAt": 123', '"publishedAt": 124'));
    expect(broken.byteLength).toBe(tampered.byteLength);
    const bad = await lib.installSignedArchive(broken);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.reason).toContain("release refused");

    const good = await lib.installSignedArchive(release);
    expect(good.ok).toBe(true);
    if (good.ok) {
      expect(good.item.source).toBe("archive");
      expect(good.item.verified).toBe(false);
    }
  });

  it("promotes a signed release only when its key is in the trusted publisher ring", async () => {
    const userData = tempDir("ultra-lib-trust-");
    const lib = new WorkflowLibrary({
      userDataDir: userData,
      bundledRoot: BUNDLED,
    });
    const packed = packPackage(path.join(BUNDLED, "word-count"));
    expect(packed.ok).toBe(true);
    if (!packed.ok) return;
    const pair = generatePublisherKeyPair();
    const release = signRelease(packed.archive, pair.privateKeyPem, {
      id: "ultra/word-count",
      version: "1.0.0",
      name: packed.meta.name,
      description: packed.meta.description,
      publisher: "ultra",
      domain: "writing",
      license: "free",
      irHash: packed.lock.irHash,
      publishedAt: 123,
    });
    const ringDir = path.join(userData, "workflows");
    fs.mkdirSync(ringDir, { recursive: true });
    const ringFile = path.join(ringDir, "trusted-publishers.json");
    fs.writeFileSync(ringFile, JSON.stringify({ keys: { [pair.keyId]: pair.publicKeyPem } }), "utf8");
    const good = await lib.installSignedArchive(release);
    expect(good.ok).toBe(true);
    if (good.ok) expect(good.item.verified).toBe(true);

    // A revoked key is refused before extraction.
    const userData2 = tempDir("ultra-lib-revoked-");
    const lib2 = new WorkflowLibrary({
      userDataDir: userData2,
      bundledRoot: BUNDLED,
    });
    fs.mkdirSync(path.join(userData2, "workflows"), { recursive: true });
    fs.writeFileSync(
      path.join(userData2, "workflows", "trusted-publishers.json"),
      JSON.stringify({
        keys: { [pair.keyId]: pair.publicKeyPem },
        revoked: [pair.keyId],
      }),
      "utf8",
    );
    const revoked = await lib2.installSignedArchive(release);
    expect(revoked.ok).toBe(false);
    if (!revoked.ok) expect(revoked.reason).toContain("revoked");
  });

  it("rejects malformed run ids and keeps run reads confined", async () => {
    const lib = library();
    expect(lib.runDir("../escape")).toBeNull();
    expect(lib.readRunView("../escape")).toBeNull();
    expect(lib.readArtifact("run-x", "missing")).toBeNull();
  });
});
