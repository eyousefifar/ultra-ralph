import { describe, expect, it } from "vitest";
import {
  REGISTRY_SCHEMA,
  buildRegistry,
  mergeRelease,
  parseRegistryIndex,
  searchRegistry,
  serializeRegistryIndex,
  yankRelease,
  type RegistryIndex,
  type RegistryReleaseInput,
} from "./registry";

const HASH = `sha256:${"a".repeat(64)}`;
const ARCHIVE_HASH = `sha256:${"b".repeat(64)}`;

function release(overrides: Partial<RegistryReleaseInput> = {}): RegistryReleaseInput {
  return {
    id: "acme/hello",
    version: "1.0.0",
    name: "Hello",
    description: "Greets people with a template.",
    publisher: "acme",
    domain: "writing",
    license: "free",
    verified: true,
    irHash: HASH,
    archiveUrl: "https://example.test/acme-hello-1.0.0.ultra",
    archiveSha256: ARCHIVE_HASH,
    releaseUrl: "https://example.test/acme-hello-1.0.0.release.json",
    publishedAt: 100,
    capabilities: { fs: { write: ["greeting.json"] }, net: [] },
    permissions: ["fs:write:greeting.json"],
    tags: ["greeting", "starter"],
    ...overrides,
  };
}

describe("registry index building", () => {
  it("builds a sorted deterministic index from release records", () => {
    const releases = [
      release({
        id: "beta/tool",
        version: "2.0.0",
        name: "Tool Beta",
        domain: "code",
        publishedAt: 300,
      }),
      release({ version: "1.2.0", name: "Hello 1.2", publishedAt: 200 }),
      release({ version: "1.0.0", name: "Hello 1.0", publishedAt: 100 }),
      release({
        id: "alpha/pkg",
        version: "0.9.0",
        name: "Alpha",
        domain: "web",
        publishedAt: 50,
      }),
      release({ version: "2.0.0", name: "Hello 2.0", publishedAt: 400 }),
    ];
    const index = buildRegistry(releases);
    expect(index.schema).toBe(REGISTRY_SCHEMA);
    expect(index.generatedAt).toBe(400);
    expect(index.packages.map((pkg) => `${pkg.id}@${pkg.version}`)).toEqual([
      "acme/hello@2.0.0",
      "acme/hello@1.2.0",
      "acme/hello@1.0.0",
      "alpha/pkg@0.9.0",
      "beta/tool@2.0.0",
    ]);

    const reversed = buildRegistry([...releases].reverse());
    expect(reversed).toEqual(index);
    expect(serializeRegistryIndex(reversed)).toBe(serializeRegistryIndex(index));
    expect(serializeRegistryIndex(buildRegistry(releases, { generatedAt: 1234 }))).toContain('"generatedAt": 1234');
  });

  it("normalizes optional release fields and defaults verified to false", () => {
    const minimal: RegistryReleaseInput = {
      id: "acme/minimal",
      version: "0.1.0",
      name: "Minimal",
      description: "Minimal package.",
      publisher: "acme",
      domain: "custom",
      license: "MIT",
      irHash: HASH,
      publishedAt: 7,
    };
    const index = buildRegistry([minimal]);
    const pkg = index.packages[0];
    expect(pkg).toBeDefined();
    expect(pkg?.verified).toBe(false);
    expect(pkg?.archiveUrl).toBeUndefined();
    expect(pkg?.revoked).toBeUndefined();
  });

  it("refuses duplicate package versions", () => {
    expect(() => buildRegistry([release(), release()])).toThrow(/duplicate/i);
    expect(() => buildRegistry([release(), release({ name: "Other name" })])).toThrow(/duplicate/i);
  });

  it("refuses invalid release records", () => {
    expect(() => buildRegistry([release({ irHash: "sha256:short" })])).toThrow(/invalid release/);
    expect(() => buildRegistry([release({ domain: "unknown" as RegistryReleaseInput["domain"] })])).toThrow(
      /invalid release/,
    );
    expect(() => buildRegistry([release({ id: "Not A Valid Id" })])).toThrow(/invalid release/);
    expect(() => buildRegistry([release({ publishedAt: -1 })])).toThrow(/invalid release/);
  });
});

describe("incremental registry mutations", () => {
  it("merges releases without mutating the input index", () => {
    const first = mergeRelease(null, release());
    expect(first.generatedAt).toBe(100);
    expect(first.packages).toHaveLength(1);

    const second = mergeRelease(
      first,
      release({
        id: "acme/other",
        version: "0.2.0",
        name: "Other",
        publishedAt: 250,
      }),
    );
    expect(second.generatedAt).toBe(250);
    expect(second.packages.map((pkg) => pkg.id)).toEqual(["acme/hello", "acme/other"]);
    expect(first.packages.map((pkg) => pkg.id)).toEqual(["acme/hello"]);

    const older = mergeRelease(second, release({ version: "1.1.0", publishedAt: 150 }));
    expect(older.generatedAt).toBe(250);
    expect(older.packages.map((pkg) => `${pkg.id}@${pkg.version}`)).toEqual([
      "acme/hello@1.1.0",
      "acme/hello@1.0.0",
      "acme/other@0.2.0",
    ]);
    expect(() => mergeRelease(first, release())).toThrow(/duplicate/i);
  });

  it("yanks a release by marking it revoked and preserving history", () => {
    const index = buildRegistry([
      release(),
      release({
        id: "acme/other",
        version: "0.2.0",
        name: "Other",
        publishedAt: 200,
      }),
    ]);
    const yanked = yankRelease(index, "acme/hello", "1.0.0", "security issue");
    expect(yanked.packages.find((pkg) => pkg.id === "acme/hello")?.revoked).toBe(true);
    expect(yanked.packages.find((pkg) => pkg.id === "acme/hello")?.revokedReason).toBe("security issue");
    expect(yanked.packages.find((pkg) => pkg.id === "acme/other")?.revoked).toBeUndefined();
    expect(yanked.generatedAt).toBe(index.generatedAt);
    // Input index is untouched.
    expect(index.packages.find((pkg) => pkg.id === "acme/hello")?.revoked).toBeUndefined();

    const again = yankRelease(yanked, "acme/hello", "1.0.0");
    expect(again.packages.find((pkg) => pkg.id === "acme/hello")?.revokedReason).toBe("security issue");
    expect(() => yankRelease(index, "acme/hello", "9.9.9")).toThrow(/not found/);
    expect(() => yankRelease(index, "acme/hello", "1.0.0", "")).toThrow(/reason/);
  });

  it("handles semver prerelease ordering deterministically", () => {
    const index = buildRegistry([
      release({ version: "1.0.0-alpha.1" }),
      release({ version: "1.0.0" }),
      release({ version: "1.0.0-beta.2" }),
      release({ version: "1.0.0-beta.10" }),
      release({ version: "1.0.0-alpha.beta" }),
    ]);
    expect(index.packages.map((pkg) => pkg.version)).toEqual([
      "1.0.0",
      "1.0.0-beta.10",
      "1.0.0-beta.2",
      "1.0.0-alpha.beta",
      "1.0.0-alpha.1",
    ]);
  });
});

describe("registry parsing and search", () => {
  it("round-trips a valid index through parseRegistryIndex", () => {
    const index = buildRegistry([
      release(),
      release({
        id: "acme/other",
        version: "0.2.0",
        name: "Other",
        domain: "code",
        publishedAt: 200,
      }),
    ]);
    const parsed = parseRegistryIndex(serializeRegistryIndex(index));
    if (!parsed.ok) throw new Error(parsed.issues.join("; "));
    expect(parsed.index).toEqual(index);
  });

  it("rejects malformed registry indexes", () => {
    const valid = buildRegistry([release()]);
    const badSchema = parseRegistryIndex(JSON.stringify({ ...valid, schema: "ultra.registry/2" }));
    expect(badSchema.ok).toBe(false);
    if (!badSchema.ok) expect(badSchema.reason).toContain("schema");

    const badJson = parseRegistryIndex("{not json");
    expect(badJson.ok).toBe(false);

    const extraRoot = parseRegistryIndex(JSON.stringify({ ...valid, extra: true }));
    expect(extraRoot.ok).toBe(false);

    const badPackage = parseRegistryIndex(
      JSON.stringify({
        ...valid,
        packages: [{ ...valid.packages[0], irHash: "not-a-hash" }],
      }),
    );
    expect(badPackage.ok).toBe(false);
    if (!badPackage.ok) expect(badPackage.issues.join(" ")).toContain("irHash");

    const missingField = parseRegistryIndex(
      JSON.stringify({
        ...valid,
        packages: [{ ...valid.packages[0], publisher: undefined }],
      }),
    );
    expect(missingField.ok).toBe(false);

    const duplicate = parseRegistryIndex(
      JSON.stringify({
        ...valid,
        packages: [valid.packages[0], valid.packages[0]],
      }),
    );
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) expect(duplicate.reason).toContain("duplicate");
  });

  it("searches by text, domain, tag and publisher while hiding revoked releases", () => {
    const index = buildRegistry([
      release(),
      release({
        id: "acme/hello",
        version: "1.1.0",
        name: "Hello Pro",
        description: "Advanced greeting workflow.",
        publishedAt: 150,
        tags: ["greeting", "pro"],
      }),
      release({
        id: "beta/codegen",
        version: "1.0.0",
        name: "Codegen",
        description: "Generates typed code.",
        publisher: "beta",
        domain: "code",
        publishedAt: 200,
        tags: ["code"],
      }),
    ]);
    const yanked = yankRelease(index, "acme/hello", "1.0.0", "broken");

    const all = searchRegistry(yanked);
    expect(all.map((pkg) => `${pkg.id}@${pkg.version}`)).toEqual(["acme/hello@1.1.0", "beta/codegen@1.0.0"]);
    expect(searchRegistry(yanked, { includeRevoked: true })).toHaveLength(3);

    const byText = searchRegistry(yanked, "HELLO pro");
    expect(byText.map((pkg) => pkg.version)).toEqual(["1.1.0"]);
    expect(searchRegistry(yanked, { text: "typed code" }).map((pkg) => pkg.id)).toEqual(["beta/codegen"]);
    expect(searchRegistry(yanked, { domain: "writing", includeRevoked: true })).toHaveLength(2);
    expect(searchRegistry(yanked, { domain: "code" }).map((pkg) => pkg.id)).toEqual(["beta/codegen"]);
    expect(searchRegistry(yanked, { publisher: "beta" }).map((pkg) => pkg.id)).toEqual(["beta/codegen"]);
    expect(searchRegistry(yanked, { tag: "pro" }).map((pkg) => pkg.version)).toEqual(["1.1.0"]);
  });

  it("mergeRelease validates an existing index", () => {
    const bad = {
      schema: REGISTRY_SCHEMA,
      generatedAt: 0,
      packages: [{ id: "x" }],
    } as unknown as RegistryIndex;
    expect(() => mergeRelease(bad, release())).toThrow(/invalid registry index/);
  });
});
