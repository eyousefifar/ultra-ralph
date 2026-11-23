import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect, _electron, electronExecutable, MAIN_ENTRY, launchEnv } from './fixtures'

// Product workflow. No paste shim and no ULTRA_LIVE_CLI override.
// Studio and the first canvas agent use droid. The second agent uses grok.
// Embeddings are the local MiniLM server. Source verify ignores this file.

const MODEL = 'Xenova/all-MiniLM-L6-v2'

test.describe.configure({ mode: 'serial' })

function livePath(): string {
  const home = process.env.HOME ?? ''
  const prefix = home ? `${home}/.local/bin` : ''
  return prefix ? `${prefix}:${process.env.PATH ?? ''}` : (process.env.PATH ?? '')
}

function liveEnv(extra: Record<string, string>): Record<string, string> {
  const env = launchEnv({ ...extra, PATH: livePath() })
  delete env.ULTRA_MOCK
  delete env.ULTRA_MOCK_SCRIPT
  for (const key of Object.keys(env)) {
    if (key.startsWith('ULTRA_LIVE_CLI')) delete env[key]
  }
  return env
}

function graphFile(name: string, nodes: unknown[], order: string[]): string {
  return JSON.stringify({ version: 2, name, authoredVersion: 0, order, nodes, edges: [] })
}

function node(id: string, agent: string, label: string, md: string, x: number) {
  return { id, label, agent, model: '', md, purpose: 'One.', position: { x, y: 220 } }
}

function projectFiles(root: string): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const name of fs.readdirSync(dir)) {
      if (name.startsWith('.')) continue
      const full = path.join(dir, name)
      if (fs.statSync(full).isDirectory()) walk(full)
      else out.push(path.relative(root, full))
    }
  }
  walk(root)
  return out.sort()
}

function startEmbed(): Promise<{ origin: string; stop: () => Promise<void> }> {
  const child = spawn(process.execPath, [path.resolve('scripts/local-embed.mjs'), '--port', '0'], {
    cwd: path.resolve('.'),
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  return new Promise((resolve, reject) => {
    let buf = ''
    child.stderr?.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8')
    })
    child.stdout?.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8')
      const match = buf.match(/embed ready 127\.0\.0\.1:(\d+)/)
      if (!match) return
      resolve({
        origin: `http://127.0.0.1:${match[1]}/v1`,
        stop: () =>
          new Promise((done) => {
            child.once('exit', () => done())
            child.kill('SIGTERM')
          }),
      })
    })
    child.on('exit', (code) => {
      if (code !== null && code !== 0 && !buf.includes('embed ready')) reject(new Error(buf.slice(-500)))
    })
  })
}

test('studio asks droid to rewrite only the open agent file', async () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-glm-studio-ud-'))
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-glm-studio-'))
  fs.writeFileSync(path.join(project, 'a.md'), 'before\n')
  fs.writeFileSync(path.join(project, 'notes.graph'), graphFile('notes', [node('node-a', 'zcode', 'A', 'a.md', 80)], ['node-a']))
  fs.writeFileSync(
    path.join(userData, 'ultra-state.json'),
    JSON.stringify({ version: 2, recentProjects: [project], open: { projectPath: project, graphFile: 'notes.graph' } }),
  )
  const app = await _electron.launch({
    args: [MAIN_ENTRY],
    executablePath: electronExecutable,
    env: liveEnv({ ULTRA_TEST: '1', ULTRA_LIVE: '1', ULTRA_USER_DATA: userData }),
  })
  try {
    const win = await app.firstWindow()
    await win.waitForLoadState('domcontentloaded')
    await win.setViewportSize({ width: 1680, height: 1050 })
    await expect(win.getByTestId('node-card-node-a')).toBeVisible()
    await win.getByTestId('rail-studio').click()
    await win.getByTestId('harness-line').fill('Replace the entire contents of the target file with exactly GLM_OK and do not create any other file.')
    await win.getByTestId('harness-line').press('Enter')
    await expect
      .poll(() => fs.existsSync(path.join(project, 'a.md')) && fs.readFileSync(path.join(project, 'a.md'), 'utf8'), { timeout: 300_000 })
      .toContain('GLM_OK')
    await expect(win.getByTestId('prompt-editor')).toContainText('GLM_OK', { timeout: 20_000 })
    // The studio file is saved through a short debounce and an atomic .tmp rename.
    await expect.poll(() => projectFiles(project), { timeout: 5_000 }).toEqual(['a.md', 'notes.graph', 'notes.studio.json'])
  } finally {
    await app.close()
  }
})

test('a live confirm runs droid, then grok, one agent at a time', async () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-glm-run-ud-'))
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-glm-run-'))
  fs.writeFileSync(
    path.join(project, 'live.graph'),
    graphFile(
      'live',
      [node('node-glm', 'zcode', 'GLM', 'glm.md', 80), node('node-next', 'grok', 'Next', 'next.md', 400)],
      ['node-glm', 'node-next'],
    ),
  )
  fs.writeFileSync(
    path.join(userData, 'ultra-state.json'),
    JSON.stringify({ version: 2, recentProjects: [project], open: { projectPath: project, graphFile: 'live.graph' } }),
  )
  const app = await _electron.launch({
    args: [MAIN_ENTRY],
    executablePath: electronExecutable,
    env: liveEnv({ ULTRA_TEST: '1', ULTRA_LIVE: '1', ULTRA_USER_DATA: userData }),
  })
  try {
    const win = await app.firstWindow()
    await win.waitForLoadState('domcontentloaded')
    await win.setViewportSize({ width: 1680, height: 1050 })
    await expect(win.getByTestId('node-card-node-glm')).toBeVisible()
    const pins = await win.evaluate(() => {
      const bridge = (window as unknown as { __ultraTest?: { seedAgent(id: string, text: string): number } }).__ultraTest
      return [
        bridge?.seedAgent('node-glm', 'Reply with the single word pong. Do not create or edit any file.'),
        bridge?.seedAgent('node-next', 'Reply with the single word grok-ok. Do not create or edit any file.'),
      ]
    })
    expect(pins).toEqual([1, 1])
    await win.getByTestId('run-button').click()
    await expect(win.getByTestId('run-review-confirm')).toBeDisabled()
    await win.getByTestId('transport-live').click()
    await expect(win.getByTestId('run-review')).toContainText('This opens the harness terminals. The run does not finish on its own.')
    await win.getByTestId('run-review-approve').check()
    await expect(win.getByTestId('run-review-confirm')).toBeEnabled()
    await win.getByTestId('run-review-confirm').click()
    await expect(win.getByTestId('rail-execution')).toHaveAttribute('aria-current', 'true')
    await win.getByTestId('rail-timeline').click()

    let overlapped = false
    await expect
      .poll(
        async () => {
          const first = await win.getByTestId('chip-node-glm').getAttribute('data-status')
          const second = await win.getByTestId('chip-node-next').getAttribute('data-status')
          if ((second === 'running' || second === 'ok') && first !== 'ok') overlapped = true
          return `${first ?? ''}:${second ?? ''}`
        },
        { timeout: 500_000 },
      )
      .toBe('ok:ok')
    expect(overlapped).toBe(false)
    await win.getByTestId('handoff-row-node-glm').click()
    await expect(win.getByTestId('tl-detail-body')).toContainText('pong')
    await win.getByTestId('handoff-row-node-next').click()
    await expect(win.getByTestId('tl-detail-body')).toContainText('grok-ok')
    await expect(win.getByTestId('start-error')).toHaveCount(0)
  } finally {
    await app.close()
  }
})

test('memory connects MiniLM embeddings and asks droid', async () => {
  const embed = await startEmbed()
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-glm-mem-ud-'))
  const app = await _electron.launch({
    args: [MAIN_ENTRY],
    executablePath: electronExecutable,
    env: liveEnv({ ULTRA_TEST: '1', ULTRA_LIVE: '1', ULTRA_USER_DATA: userData }),
  })
  try {
    const win = await app.firstWindow()
    await win.waitForLoadState('domcontentloaded')
    await win.setViewportSize({ width: 1680, height: 1050 })
    await win.getByTestId('rail-memory').click()
    await win.getByTestId('embed-endpoint').fill(embed.origin)
    await win.getByTestId('embed-model').fill(MODEL)
    await win.getByTestId('llm-cli-mode').click()
    await expect(win.getByTestId('llm-cli')).toHaveValue('droid')
    await expect(win.getByTestId('llm-model')).toHaveValue('glm-5.3-flash')
    await win.getByTestId('memory-connect').click()
    await expect(win.getByTestId('memory-status')).toHaveText(
      `Connected · embeddings local · ${MODEL} · language model cli · glm-5.3-flash`,
      { timeout: 180_000 },
    )
    await expect(win.getByTestId('fact-count')).toHaveText('4')
    await expect(win.locator('.m-node')).toHaveCount(3)
    await expect(win.getByTestId('mem-node-u-4877')).toBeVisible()
    await expect(win.getByTestId('memory-ask')).toBeVisible()
    await win.getByTestId('memory-ask').fill('Reply with the single word pong')
    await win.getByTestId('memory-ask-send').click()
    await expect(win.getByTestId('memory-answer')).toContainText(/pong/i, { timeout: 180_000 })
  } finally {
    await app.close()
    await embed.stop()
  }
})
