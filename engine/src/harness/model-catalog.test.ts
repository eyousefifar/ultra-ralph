import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { fetchModelCatalog, ModelCatalogError } from "./model-catalog";

// Real processes and real files — the catalogs come from harness CLIs and
// provider descriptors, so the adapters are tested against their true shapes
// (recorded outputs; CI never talks to a real backend).

describe("model-catalog", () => {
  let scratch: string;
  beforeEach(() => {
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), "model-catalog-"));
  });
  afterEach(() => {
    try {
      fs.rmSync(scratch, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  });

  it("grok: parses `grok models` bullet output, marking the default", async () => {
    const fake = path.join(scratch, "fake-grok.sh");
    fs.writeFileSync(
      fake,
      `#!/bin/bash
if [ "$1" != "models" ]; then echo "usage" >&2; exit 2; fi
echo "You are not authenticated."
echo ""
echo "Default model: grok-4.7"
echo ""
echo "Available models:"
echo "  * grok-4.7 (default)"
echo "  - grok-4.6"
echo "  • grok-4.5"
echo "  * grok-4.7 (default)"
`,
      { mode: 0o755 },
    );
    const models = await fetchModelCatalog("grok", {
      ULTRA_LIVE_CLI_GROK: fake,
      HOME: scratch,
    });
    expect(models).toEqual([{ id: "grok-4.7", isDefault: true }, { id: "grok-4.6" }, { id: "grok-4.5" }]);
  });

  it("codex: initialize + model/list over the app-server line protocol", async () => {
    const fake = path.join(scratch, "fake-codex-as.sh");
    fs.writeFileSync(
      fake,
      `#!/bin/bash
# echoes request ids back in the protocol's envelope shapes
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*) printf '%s\\n' '{"id":0,"result":{"userAgent":"fake"}}' ;;
    *'"method":"model/list"'*)
      printf '%s\\n' '{"method":"some/notification","params":{}}'
      printf '%s\\n' '{"id":1,"result":{"data":[{"id":"gpt-x","displayName":"GPT-X","hidden":false},{"id":"hidden-one","hidden":true},{"id":"gpt-y"}]}}'
      ;;
  esac
done
`,
      { mode: 0o755 },
    );
    const models = await fetchModelCatalog("codex", {
      ULTRA_LIVE_CLI_CODEX: fake,
      HOME: scratch,
    });
    expect(models).toEqual([{ id: "gpt-x", displayName: "GPT-X", isDefault: true }, { id: "gpt-y" }]);
  });

  it("zcode: reads the provider descriptors on disk and marks the configured default", async () => {
    const runtime = path.join(
      scratch,
      ".zcode",
      "v2",
      "runtime",
      "provider",
      "darwin-aarch64",
      "0.0.0-dev",
      "endpoint-x",
    );
    fs.mkdirSync(runtime, { recursive: true });
    fs.writeFileSync(
      path.join(runtime, "zcode-builtin.json"),
      JSON.stringify({
        config: {
          providerConfigRules: {
            templateRules: [
              { config: { builtinModelIds: ["GLM-5.3", "GLM-5.3-Flash"] } },
              { config: { builtinModelIds: ["GLM-5.3-Flash", "GLM-4.9"] } },
            ],
          },
        },
      }),
    );
    fs.writeFileSync(
      path.join(scratch, ".zcode", "v2", "provider_config.json"),
      JSON.stringify({
        config: {
          defaultModelSelection: {
            providerId: "zai-api-key",
            modelId: "GLM-5.3-Flash",
          },
        },
      }),
    );
    const models = await fetchModelCatalog("zcode", {
      ZCODE_DATA_BASE_DIR: scratch,
      HOME: scratch,
    });
    expect(models).toEqual([{ id: "GLM-5.3" }, { id: "GLM-5.3-Flash", isDefault: true }, { id: "GLM-4.9" }]);
  });

  it("zcode: default ~/.zcode layout reads provider rules, disabled entries, custom models, and default", async () => {
    const runtime = path.join(scratch, ".zcode", "v2", "runtime", "provider", "linux-x86_64", "4.1.2", "endpoint-x");
    fs.mkdirSync(runtime, { recursive: true });
    fs.writeFileSync(
      path.join(runtime, "zcode-builtin.json"),
      JSON.stringify({
        config: {
          providerConfigRules: {
            templateRules: [{ config: { builtinModelIds: ["GLM-5.4", "GLM-5.3", "GLM-4.9"] } }],
          },
        },
      }),
    );
    fs.writeFileSync(
      path.join(scratch, ".zcode", "v2", "provider_config.json"),
      JSON.stringify({
        config: {
          providerConfigRules: {
            providerRules: [
              {
                providerId: "account:zai",
                config: {
                  personalModelIds: ["GLM-Custom"],
                  modelOrder: ["GLM-5.4", "GLM-5.3"],
                },
              },
            ],
          },
          modelConfigRules: {
            providerModelRules: [{ providerId: "account:zai", modelId: "GLM-5.3", config: { enabled: false } }],
          },
          defaultModelSelection: { modelId: "GLM-4.9" },
        },
      }),
    );
    fs.mkdirSync(path.join(scratch, ".factory"), { recursive: true });
    fs.writeFileSync(
      path.join(scratch, ".factory", "settings.json"),
      JSON.stringify({
        customModels: [
          { model: "glm-5.4", displayName: "GLM 5.4 [Z.AI Coding Plan]" },
          { model: "custom-x", displayName: "Custom X" },
        ],
      }),
    );
    const models = await fetchModelCatalog("zcode", { HOME: scratch });
    expect(models).toEqual([
      { id: "GLM-Custom" },
      { id: "GLM-5.4" },
      { id: "glm-5.4", displayName: "GLM 5.4 [Z.AI Coding Plan]" },
      { id: "custom-x", displayName: "Custom X" },
      { id: "GLM-5.3" },
      { id: "GLM-4.9", isDefault: true },
    ]);
  });

  it("zcode: accepts a direct .zcode dir and reads config.json current model", async () => {
    const root = path.join(scratch, ".zcode");
    const runtime = path.join(root, "v2", "runtime", "provider", "linux-x86_64", "1.0.0", "endpoint-x");
    fs.mkdirSync(runtime, { recursive: true });
    fs.writeFileSync(
      path.join(runtime, "zcode-builtin.json"),
      JSON.stringify({
        config: { providerConfigRules: { templateRules: [{ config: { builtinModelIds: ["GLM-A", "GLM-B"] } }] } },
      }),
    );
    fs.writeFileSync(path.join(root, "v2", "config.json"), JSON.stringify({ currentModel: "GLM-B" }));
    const models = await fetchModelCatalog("zcode", { ZCODE_DATA_BASE_DIR: root, HOME: scratch });
    expect(models).toEqual([{ id: "GLM-A" }, { id: "GLM-B", isDefault: true }]);
  });

  it("zcode without a descriptor is a readable failure, not an empty list", async () => {
    await expect(fetchModelCatalog("zcode", { ZCODE_DATA_BASE_DIR: scratch, HOME: scratch })).rejects.toThrow(
      /no zcode provider descriptor/,
    );
  });

  it("claude: returns the curated fallback catalog once the CLI resolves", async () => {
    const models = await fetchModelCatalog("claude", {
      ULTRA_LIVE_CLI_CLAUDE: "/bin/true",
      HOME: scratch,
    });
    expect(models.find((model) => model.id === "sonnet")).toEqual({
      id: "sonnet",
      displayName: "Sonnet",
      isDefault: true,
    });
    expect(models.map((model) => model.id)).toContain("opus");
    expect(models.map((model) => model.id)).toContain("haiku");
  });

  it("gemini: returns fallback models and honors ~/.gemini/settings.json", async () => {
    const base = await fetchModelCatalog("gemini", {
      ULTRA_LIVE_CLI_GEMINI: "/bin/true",
      HOME: scratch,
    });
    expect(base.find((model) => model.isDefault)?.id).toBe("gemini-2.5-pro");
    expect(base.map((model) => model.id)).toContain("gemini-2.5-flash");

    fs.mkdirSync(path.join(scratch, ".gemini"), { recursive: true });
    fs.writeFileSync(path.join(scratch, ".gemini", "settings.json"), JSON.stringify({ model: "gemini-3-custom" }));
    const configured = await fetchModelCatalog("gemini", {
      ULTRA_LIVE_CLI_GEMINI: "/bin/true",
      HOME: scratch,
    });
    expect(configured[0]).toEqual({ id: "gemini-3-custom", isDefault: true });
    expect(configured.filter((model) => model.isDefault)).toHaveLength(1);
  });

  it("omp: parses `omp models --json`, keeps chat selectors, and marks the config default", async () => {
    const fake = path.join(scratch, "fake-omp.sh");
    fs.writeFileSync(
      fake,
      `#!/bin/bash
if [ "$1" != "models" ] || [ "$2" != "--json" ]; then echo "usage" >&2; exit 2; fi
printf '%s\\n' '{"models":[{"provider":"x","kind":"chat","id":"a","selector":"x/a","name":"Model A"},{"provider":"x","kind":"embedding","id":"e","selector":"x/e","name":"Embed"},{"provider":"x","kind":"chat","id":"b","selector":"x/b","name":"Model B"},{"provider":"x","kind":"chat","id":"a","selector":"x/a","name":"Duplicate A"},{"provider":"y","kind":"chat","id":"c","selector":"y/c"}]}'
`,
      { mode: 0o755 },
    );
    fs.mkdirSync(path.join(scratch, ".omp", "agent"), { recursive: true });
    fs.writeFileSync(
      path.join(scratch, ".omp", "agent", "config.yml"),
      "modelRoles:\n  default: x/b:high\nupdate:\n  auto: true\n",
    );
    const models = await fetchModelCatalog("omp", {
      ULTRA_LIVE_CLI_OMP: fake,
      HOME: scratch,
    });
    expect(models).toEqual([
      { id: "x/a", displayName: "Model A" },
      { id: "x/b", displayName: "Model B", isDefault: true },
      { id: "y/c" },
    ]);
  });

  it("omp: falls back to the first chat model as default", async () => {
    const fake = path.join(scratch, "fake-omp-default.sh");
    fs.writeFileSync(
      fake,
      `#!/bin/bash
printf '%s\\n' '{"models":[{"provider":"x","kind":"chat","id":"a","selector":"x/a","name":"A"},{"provider":"x","kind":"chat","id":"b","selector":"x/b","name":"B"}]}'
`,
      { mode: 0o755 },
    );
    const models = await fetchModelCatalog("omp", {
      ULTRA_LIVE_CLI_OMP: fake,
      HOME: scratch,
    });
    expect(models).toEqual([
      { id: "x/a", displayName: "A", isDefault: true },
      { id: "x/b", displayName: "B" },
    ]);
  });

  it("omp: reports readable failures for invalid JSON and nonzero exits", async () => {
    const invalid = path.join(scratch, "fake-omp-invalid.sh");
    fs.writeFileSync(invalid, "#!/bin/bash\necho not-json\n", { mode: 0o755 });
    await expect(fetchModelCatalog("omp", { ULTRA_LIVE_CLI_OMP: invalid, HOME: scratch })).rejects.toThrow(
      /omp models did not return JSON/,
    );

    const failing = path.join(scratch, "fake-omp-fail.sh");
    fs.writeFileSync(failing, "#!/bin/bash\necho 'catalog offline' >&2\nexit 3\n", { mode: 0o755 });
    await expect(fetchModelCatalog("omp", { ULTRA_LIVE_CLI_OMP: failing, HOME: scratch })).rejects.toThrow(
      /fake-omp-fail\.sh exited 3: catalog offline/,
    );
  });

  it("agents with no route or no channel report unavailability", async () => {
    await expect(fetchModelCatalog("grok", {})).rejects.toThrow(/no CLI configured for agent "grok"/);
    await expect(fetchModelCatalog("claude", {})).rejects.toThrow(/no CLI configured for agent "claude"/);
    await expect(fetchModelCatalog("nope", { ULTRA_LIVE_CLI_NOPE: "/bin/true", HOME: scratch })).rejects.toThrow(
      /no model catalog channel for "nope"/,
    );
  });

  it("a harness that never answers times out with a readable error", async () => {
    const fake = path.join(scratch, "silent.sh");
    fs.writeFileSync(fake, "#!/bin/bash\nsleep 30\n", { mode: 0o755 });
    await expect(
      fetchModelCatalog("grok", { ULTRA_LIVE_CLI_GROK: fake, HOME: scratch }, { timeoutMs: 150 }),
    ).rejects.toThrow(ModelCatalogError);
  });
});
