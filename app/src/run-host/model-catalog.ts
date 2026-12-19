import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { resolveLivePtyRoute, type RouteEnv } from './live-routing'
import type { ModelOptionT } from '../shared/contracts/models'

/**
 * Model catalogs per harness (operator request: the inspector's model field
 * is a CHOICE list fetched from the harness, never free text). Fetched by the
 * run-host — the process that already owns harness CLI resolution.
 *
 * Channels, one per agent (researched against the installed CLIs 2026-10-07):
 * - grok:  `grok models` — parse the "Available models" bullet list.
 * - codex: app-server JSON lines — `initialize` handshake, then `model/list`
 *          (paginated Model entries; hidden ones are skipped).
 * - zcode: the provider registry's on-disk descriptor —
 *          `$ZCODE_DATA_BASE_DIR/.zcode/v2/runtime/provider/…/zcode-builtin*.json`
 *          carries `builtinModelIds` per provider template, and
 *          `provider_config.json → defaultModelSelection` names the default.
 *          (The engine's own model picker is fed from this same catalog.)
 * - claude / gemini: no list interface available on this host — the request
 *          reports unavailable rather than inventing ids.
 */

const SPAWN_TIMEOUT_MS = 8_000
const MAX_OUTPUT_BYTES = 256 * 1024

export class ModelCatalogError extends Error {}

function spawnLines(
  command: string,
  args: string[],
  input: string[] | null,
  onLine: (line: string) => void,
  isComplete: () => boolean = () => false,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'] })
    let out = ''
    let settled = false
    const finish = (err?: Error): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        child.kill('SIGKILL')
      } catch {
        /* already gone */
      }
      err ? reject(err) : resolve()
    }
    const timer = setTimeout(() => {
      // A harness that answered but lingers (an app-server waiting for more
      // RPCs) is a SUCCESS — kill it quietly and hand over what arrived.
      finish(isComplete() ? undefined : new ModelCatalogError(`harness did not answer within ${SPAWN_TIMEOUT_MS}ms`))
    }, SPAWN_TIMEOUT_MS)
    // 'close' fires after stdio flushed — 'exit' can beat the final chunk.
    child.on('error', (err) => finish(new ModelCatalogError(`cannot run ${command}: ${String(err).slice(0, 120)}`)))
    child.on('close', () => finish())
    child.stdout?.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8')
      if (out.length > MAX_OUTPUT_BYTES) {
        finish(new ModelCatalogError('model catalog output exceeded 256 kB'))
        return
      }
      let nl = out.indexOf('\n')
      while (nl !== -1) {
        onLine(out.slice(0, nl))
        out = out.slice(nl + 1)
        nl = out.indexOf('\n')
      }
      if (isComplete()) finish()
    })
    child.stderr?.on('data', () => {})
    try {
      child.stdin?.on('error', () => {})
      for (const line of input ?? []) child.stdin?.write(line + '\n')
      if (input !== null) child.stdin?.end()
    } catch {
      /* a harness that closed its stdin early still may have answered */
    }
  })
}

async function grokCatalog(command: string): Promise<ModelOptionT[]> {
  const options: ModelOptionT[] = []
  const push = (id: string, isDefault: boolean): void => {
    const existing = options.find((o) => o.id === id)
    if (existing === undefined) {
      options.push({ id, ...(isDefault ? { isDefault: true } : {}) })
      return
    }
    // grok states the default twice (prologue + bullet) — merge, don't dup
    if (isDefault) existing.isDefault = true
  }
  await spawnLines(command, ['models'], null, (line) => {
    // "  * grok-4.7 (default)" and a possible "Default model: grok-4.7" prologue
    const bullet = /^\s*\*\s+(\S+)\s*(\(default\))?\s*$/.exec(line)
    if (bullet) {
      push(bullet[1]!, bullet[2] !== undefined)
      return
    }
    const declared = /^Default model:\s*(\S+)\s*$/.exec(line)
    if (declared) push(declared[1]!, true)
  })
  if (options.length === 0) throw new ModelCatalogError('grok models produced no entries')
  return options.slice(0, 64)
}

interface CodexModelRow {
  id?: string
  model?: string
  displayName?: string
  hidden?: boolean
}

async function codexCatalog(command: string): Promise<ModelOptionT[]> {
  const options: ModelOptionT[] = []
  let sawResponse = false
  let failure: string | null = null
  await spawnLines(
    command,
    ['app-server'],
    [
      JSON.stringify({ id: 0, method: 'initialize', params: { clientInfo: { name: 'ultra-ralph', title: 'Ultra Ralph', version: '0.1.0' } } }),
      JSON.stringify({ id: 1, method: 'model/list', params: {} }),
    ],
    (line) => {
      if (sawResponse || failure !== null) return
      let msg: unknown
      try {
        msg = JSON.parse(line)
      } catch {
        return
      }
      const row = msg as { id?: number; error?: { message?: string }; result?: { data?: CodexModelRow[] } }
      if (row.id !== 1) return
      if (row.error) {
        failure = `codex model/list failed: ${String(row.error.message).slice(0, 120)}`
        return
      }
      for (const m of row.result?.data ?? []) {
        const id = m.id ?? m.model
        if (!id || m.hidden === true) continue
        options.push({
          id,
          ...(m.displayName !== undefined && m.displayName !== id ? { displayName: m.displayName.slice(0, 128) } : {}),
          ...(options.length === 0 ? { isDefault: true } : {}),
        })
      }
      sawResponse = true
    },
    () => sawResponse || failure !== null,
  )
  if (failure !== null) throw new ModelCatalogError(failure)
  if (!sawResponse) throw new ModelCatalogError('codex did not answer model/list')
  return options.slice(0, 64)
}

/** Union of `builtinModelIds` across the shipped provider templates, with the
 *  operator's `defaultModelSelection` marked. Pure file reads — no login. */
function zcodeCatalog(env: RouteEnv): ModelOptionT[] {
  const base = env.ZCODE_DATA_BASE_DIR ?? path.join(os.homedir(), '.zcode-standalone')
  const ids: string[] = []
  const runtimeDir = path.join(base, '.zcode', 'v2', 'runtime', 'provider')
  const descriptors: string[] = []
  const walk = (dir: string): void => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile() && /^zcode-builtin.*\.json$/.test(entry.name)) descriptors.push(full)
    }
  }
  walk(runtimeDir)
  for (const file of descriptors) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as {
        config?: { providerConfigRules?: { templateRules?: Array<{ config?: { builtinModelIds?: string[] } }> } }
      }
      for (const rule of parsed.config?.providerConfigRules?.templateRules ?? []) {
        for (const id of rule.config?.builtinModelIds ?? []) {
          if (!ids.includes(id)) ids.push(id)
        }
      }
    } catch {
      /* a malformed descriptor is skipped, not fatal */
    }
  }
  if (ids.length === 0) throw new ModelCatalogError('no zcode provider descriptor found (is zcode installed?)')
  let defaultId: string | undefined
  try {
    const providerConfig = JSON.parse(
      fs.readFileSync(path.join(base, '.zcode', 'v2', 'provider_config.json'), 'utf8'),
    ) as { config?: { defaultModelSelection?: { modelId?: string } } }
    defaultId = providerConfig.config?.defaultModelSelection?.modelId
  } catch {
    /* no default recorded — all entries plain */
  }
  return ids.slice(0, 64).map((id) => ({
    id,
    ...(id === defaultId ? { isDefault: true } : {}),
  }))
}

/** Fetch a harness's model catalog. Throws ModelCatalogError with a readable
 *  message; main degrades that into `{models: [], unavailable}` for the UI. */
export async function fetchModelCatalog(agent: string, env: RouteEnv): Promise<ModelOptionT[]> {
  if (agent === 'zcode') return zcodeCatalog(env)
  const route = resolveLivePtyRoute(env, agent)
  if (route.kind !== 'pty') throw new ModelCatalogError(`no CLI configured for agent "${agent}"`)
  if (agent === 'grok') return grokCatalog(route.command)
  if (agent === 'codex') return codexCatalog(route.command)
  throw new ModelCatalogError(`no model catalog channel for "${agent}" on this host`)
}
