import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { fetchModelCatalog, ModelCatalogError } from './model-catalog'

// Real processes and real files — the catalogs come from harness CLIs and
// provider descriptors, so the adapters are tested against their true shapes
// (recorded outputs; CI never talks to a real backend).

describe('model-catalog', () => {
  let scratch: string
  beforeEach(() => {
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'model-catalog-'))
  })
  afterEach(() => {
    try {
      fs.rmSync(scratch, { recursive: true, force: true })
    } catch {
      /* best effort */
    }
  })

  it('grok: parses `grok models` bullet output, marking the default', async () => {
    const fake = path.join(scratch, 'fake-grok.sh')
    fs.writeFileSync(
      fake,
      `#!/bin/bash
if [ "$1" != "models" ]; then echo "usage" >&2; exit 2; fi
echo "You are logged in with grok.com."
echo ""
echo "Default model: grok-4.7"
echo ""
echo "Available models:"
echo "  * grok-4.7 (default)"
echo "  * grok-4.6"
`,
      { mode: 0o755 },
    )
    const models = await fetchModelCatalog('grok', { ULTRA_LIVE_CLI_GROK: fake })
    expect(models).toEqual([
      { id: 'grok-4.7', isDefault: true },
      { id: 'grok-4.6' },
    ])
  })

  it('codex: initialize + model/list over the app-server line protocol', async () => {
    const fake = path.join(scratch, 'fake-codex-as.sh')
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
    )
    const models = await fetchModelCatalog('codex', { ULTRA_LIVE_CLI_CODEX: fake })
    expect(models).toEqual([
      { id: 'gpt-x', displayName: 'GPT-X', isDefault: true },
      { id: 'gpt-y' },
    ])
  })

  it('zcode: reads the provider descriptors on disk and marks the configured default', async () => {
    const runtime = path.join(scratch, '.zcode', 'v2', 'runtime', 'provider', 'darwin-aarch64', '0.0.0-dev', 'endpoint-x')
    fs.mkdirSync(runtime, { recursive: true })
    fs.writeFileSync(
      path.join(runtime, 'zcode-builtin.json'),
      JSON.stringify({
        config: {
          providerConfigRules: {
            templateRules: [
              { config: { builtinModelIds: ['GLM-5.3', 'GLM-5.3-Flash'] } },
              { config: { builtinModelIds: ['GLM-5.3-Flash', 'GLM-4.9'] } },
            ],
          },
        },
      }),
    )
    fs.writeFileSync(
      path.join(scratch, '.zcode', 'v2', 'provider_config.json'),
      JSON.stringify({ config: { defaultModelSelection: { providerId: 'zai-api-key', modelId: 'GLM-5.3-Flash' } } }),
    )
    const models = await fetchModelCatalog('zcode', { ZCODE_DATA_BASE_DIR: scratch })
    expect(models).toEqual([
      { id: 'GLM-5.3' },
      { id: 'GLM-5.3-Flash', isDefault: true },
      { id: 'GLM-4.9' },
    ])
  })

  it('zcode without a descriptor is a readable failure, not an empty list', async () => {
    await expect(fetchModelCatalog('zcode', { ZCODE_DATA_BASE_DIR: scratch })).rejects.toThrow(/no zcode provider descriptor/)
  })

  it('agents with no route or no channel report unavailability', async () => {
    await expect(fetchModelCatalog('grok', {})).rejects.toThrow(/no CLI configured for agent "grok"/)
    await expect(fetchModelCatalog('claude', { ULTRA_LIVE_CLI_CLAUDE: '/bin/true' })).rejects.toThrow(/no model catalog channel for "claude"/)
  })

  it('a harness that never answers times out with a readable error', async () => {
    const fake = path.join(scratch, 'silent.sh')
    fs.writeFileSync(fake, '#!/bin/bash\nsleep 30\n', { mode: 0o755 })
    await expect(fetchModelCatalog('grok', { ULTRA_LIVE_CLI_GROK: fake })).rejects.toThrow(ModelCatalogError)
  }, 15_000)
})
