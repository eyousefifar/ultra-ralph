import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect, _electron, electronExecutable, MAIN_ENTRY, launchEnv } from './fixtures'

// P8 persistence (inv.row18): skills, graphs and budgets survive relaunch — and
// the quit flush can never corrupt good state with a stale temp file (P8
// review r2).

function launchWith(userData: string) {
  return _electron.launch({
    args: [MAIN_ENTRY],
    executablePath: electronExecutable,
    env: launchEnv({ ULTRA_TEST: '1', ULTRA_MOCK: '1', ULTRA_USER_DATA: userData }),
  })
}

test('skills, graph and budgets survive an immediate relaunch with the same userData', async () => {
  test.setTimeout(60_000)
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-relaunch-'))

  // ─── first launch: create a skill, author a graph, set a budget ───
  const app1 = await launchWith(userData)
  const win1 = await app1.firstWindow()
  await win1.waitForLoadState('domcontentloaded')
  await win1.getByTestId('tab-forge').click()
  await win1.getByTestId('library-skill-name').fill('persisted skill')
  await win1.getByTestId('library-skill-content').fill('persisted body content')
  await win1.getByTestId('library-add').click()
  await expect(win1.getByTestId('library-skill-skill-persisted-skill')).toBeVisible()
  await win1.evaluate((g) => {
    ;(window as unknown as { __ultraTest?: { loadCanvasGraph(graph: unknown): void } }).__ultraTest?.loadCanvasGraph(g)
  }, {
    nodes: [
      { id: 'node-persist-a', kind: 'agent', agent: 'zcode', label: 'Persist A', position: { x: 80, y: 220 }, inputs: [], output: { id: 'pa-out', kind: 'json' } },
      { id: 'node-persist-b', kind: 'agent', agent: 'codex', label: 'Persist B', position: { x: 400, y: 220 }, inputs: [], output: { id: 'pb-out', kind: 'json' } },
    ],
    edges: [],
  })
  await win1.evaluate(() => {
    ;(
      window as unknown as { __ultraTest?: { setBudget(nodeId: string, tokens: number): void } }
    ).__ultraTest?.setBudget('node-persist-a', 4321)
  })

  // NO settle wait: the watcher saves on change and the quit flush must hold —
  // the state file carries the budget edit as soon as it exists at all.
  const stateFile = path.join(userData, 'ultra-state.json')
  await expect.poll(() => fs.existsSync(stateFile), { timeout: 10_000 }).toBe(true)
  await expect
    .poll(() => {
      try {
        return (JSON.parse(fs.readFileSync(stateFile, 'utf8')) as { budgets?: Record<string, number> }).budgets?.['node-persist-a']
      } catch {
        return undefined
      }
    })
    .toBe(4321)

  // settle a mock run so the persisted history carries a completed run
  await win1.getByTestId('tab-timeline').click()
  await win1.getByTestId('run-button').click()
  await win1.getByTestId('run-review-confirm').click()
  const runId1 = await win1.evaluate(
    () =>
      new Promise<string | null>((resolve) => {
        const deadline = Date.now() + 15_000
        const poll = (): void => {
          const st = (
            window as unknown as { __ultraTest?: { stats(): { finished?: boolean; currentRunId?: string | null } } }
          ).__ultraTest?.stats()
          if (st?.finished && st.currentRunId) return resolve(st.currentRunId)
          if (Date.now() > deadline) return resolve(null)
          setTimeout(poll, 200)
        }
        poll()
      }),
  )
  expect(runId1).toMatch(/^run-/)

  // bump the authored graph version so the relaunch must carry it forward
  await win1.getByTestId('tab-graph').click()
  await win1.evaluate(() => {
    ;(
      window as unknown as { __ultraTest?: { bumpGraphVersion(): number } }
    ).__ultraTest?.bumpGraphVersion()
  })
  await app1.close()

  // ─── second launch: same userData, everything must come back ───
  const app2 = await launchWith(userData)
  const win2 = await app2.firstWindow()
  await win2.waitForLoadState('domcontentloaded')
  await win2.getByTestId('tab-forge').click()
  await expect(win2.getByTestId('library-skill-skill-persisted-skill')).toBeVisible()
  const budgetOf = (): Promise<number | undefined> =>
    win2.evaluate(
      () =>
        (
          window as unknown as { __ultraTest?: { budgetFor(nodeId: string): number } }
        ).__ultraTest?.budgetFor('node-persist-a'),
    )
  await expect.poll(budgetOf, { timeout: 10_000 }).toBe(4321)
  expect(
    await win2.evaluate(
      () => (window as unknown as { __ultraTest?: { canvasNodeCount(): number } }).__ultraTest?.canvasNodeCount(),
    ),
  ).toBe(2)

  // the settled run history came back with everything else (inv.row18)
  await win2.getByTestId('tab-timeline').click()
  await expect(win2.getByTestId(`run-history-${runId1}`)).toContainText('ok')

  // the authored version did NOT regress across the relaunch (P8 review r4)
  expect(
    await win2.evaluate(
      () => (window as unknown as { __ultraTest?: { graphVersion(): number } }).__ultraTest?.graphVersion(),
    ),
  ).toBeGreaterThan(7)

  await app2.close()
  fs.rmSync(userData, { recursive: true, force: true })
})

test('a field-map edge mapping survives an immediate relaunch with the same userData', async () => {
  test.setTimeout(60_000)
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-fieldmap-relaunch-'))
  const stateFile = path.join(userData, 'ultra-state.json')

  const fieldMapGraph = {
    nodes: [
      { id: 'node-map-a', kind: 'agent', agent: 'zcode', label: 'Map A', position: { x: 80, y: 220 }, inputs: [], output: { id: 'ma-out', kind: 'json' } },
      { id: 'node-map-b', kind: 'agent', agent: 'codex', label: 'Map B', position: { x: 400, y: 220 }, inputs: [{ id: 'mb-in', kind: 'json' }], output: { id: 'mb-out', kind: 'json' } },
    ],
    edges: [
      {
        id: 'edge-field-map',
        source: 'node-map-a',
        sourcePort: 'ma-out',
        target: 'node-map-b',
        targetPort: 'mb-in',
        kind: 'field-map',
        onTheWire: 'json → json',
        runStatus: 'idle',
        fieldMap: { summary: 'body' },
      },
    ],
  }

  const fieldMapSummaryOnDisk = (): string | undefined => {
    try {
      const state = JSON.parse(fs.readFileSync(stateFile, 'utf8')) as {
        graph?: { edges?: Array<{ kind?: string; fieldMap?: { summary?: string } }> }
      }
      return state.graph?.edges?.find((e) => e.kind === 'field-map')?.fieldMap?.summary
    } catch {
      return undefined
    }
  }

  // ─── first launch: author a two-node graph with a field-map edge ───
  const app1 = await launchWith(userData)
  const win1 = await app1.firstWindow()
  await win1.waitForLoadState('domcontentloaded')
  await win1.getByTestId('tab-graph').click()
  await win1.evaluate((g) => {
    ;(window as unknown as { __ultraTest?: { loadCanvasGraph(graph: unknown): void } }).__ultraTest?.loadCanvasGraph(g)
  }, fieldMapGraph)

  // poll the file — in-memory load is not enough; the mapping must hit disk
  await expect.poll(fieldMapSummaryOnDisk, { timeout: 10_000 }).toBe('body')
  await app1.close()

  // ─── second launch: same userData, the mapping must come back ───
  const app2 = await launchWith(userData)
  const win2 = await app2.firstWindow()
  await win2.waitForLoadState('domcontentloaded')
  await win2.getByTestId('tab-graph').click()
  await expect.poll(
    () =>
      win2.evaluate(
        () =>
          (
            window as unknown as {
              __ultraTest?: { persistenceState(): { hydrated?: boolean } }
            }
          ).__ultraTest?.persistenceState()?.hydrated,
      ),
    { timeout: 10_000 },
  ).toBe(true)
  expect(
    await win2.evaluate(
      () => (window as unknown as { __ultraTest?: { canvasNodeCount(): number } }).__ultraTest?.canvasNodeCount(),
    ),
  ).toBe(2)

  // Force a post-restore serialize (exportGraph + live fieldMap overlay) so
  // the next disk snapshot is the live store, not the pre-relaunch file.
  const expectedVersion = await win2.evaluate(() => {
    const api = (
      window as unknown as { __ultraTest?: { bumpGraphVersion(): void; graphVersion(): number } }
    ).__ultraTest
    api?.bumpGraphVersion()
    return api?.graphVersion() ?? 0
  })
  await expect
    .poll(() => {
      try {
        const state = JSON.parse(fs.readFileSync(stateFile, 'utf8')) as {
          graph?: { authoredVersion?: number; edges?: Array<{ kind?: string; fieldMap?: { summary?: string } }> }
        }
        if (state.graph?.authoredVersion !== expectedVersion) return undefined
        return state.graph.edges?.find((e) => e.kind === 'field-map')?.fieldMap?.summary
      } catch {
        return undefined
      }
    }, { timeout: 10_000 })
    .toBe('body')

  const restoredSummary = await win2.evaluate(async () => {
    type EdgeSnap = { kind?: string; fieldMap?: { summary?: string } }
    const api = (
      window as unknown as { __ultraTest?: { exportGraph?: () => { edges?: EdgeSnap[] } } }
    ).__ultraTest
    const fromExport = api?.exportGraph?.()?.edges?.find((e) => e.kind === 'field-map')?.fieldMap?.summary
    if (fromExport) return fromExport
    const loaded = (await (
      window as unknown as {
        ultra: { state: { load(): Promise<{ graph?: { edges?: EdgeSnap[] } }> } }
      }
    ).ultra.state.load())
    return loaded?.graph?.edges?.find((e) => e.kind === 'field-map')?.fieldMap?.summary
  })
  expect(restoredSummary).toBe('body')

  await expect(win2.getByTestId('edge-label')).toHaveText('field-map')
  await win2.locator('.react-flow__edge').click()
  await expect(win2.getByTestId('inspector-type')).toHaveText('field-map')

  await app2.close()
  fs.rmSync(userData, { recursive: true, force: true })
})

test('a stale temp file can never end up as the persisted state', async () => {
  test.setTimeout(60_000)
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-staletmp-'))
  // a good state file plus a truncated leftover from a killed save
  fs.writeFileSync(path.join(userData, 'ultra-state.json'), JSON.stringify({ version: 1, skills: [] }))
  fs.writeFileSync(path.join(userData, 'ultra-state.json.tmp'), '{TRUNCATED GAR')

  const app = await launchWith(userData)
  const win = await app.firstWindow()
  await win.waitForLoadState('domcontentloaded')
  await win.waitForTimeout(500)
  await app.close()

  // whatever the quit sequence wrote, the primary state file is valid JSON —
  // the truncated temp never became the state of record
  const after = fs.readFileSync(path.join(userData, 'ultra-state.json'), 'utf8')
  expect(() => JSON.parse(after)).not.toThrow()
  fs.rmSync(userData, { recursive: true, force: true })
})
