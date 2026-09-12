import fs from 'node:fs'
import path from 'node:path'
import { createMockDriver, loadMockScript } from './mock-player'
import { createRunEngine } from './run-engine'
        import type { RunEventT } from '../contracts/run'

const fixturePath = path.resolve(process.cwd(), 'fixtures/graph-run.json')

describe('mock player', () => {
  it('loads and validates the scripted fixture', () => {
    const script = loadMockScript(fs.readFileSync(fixturePath, 'utf8'))
    expect(script.graph.nodes.length).toBeGreaterThanOrEqual(3)
    expect(script.steps.length).toBeGreaterThanOrEqual(10)
  })

  it('rejects a script with unknown node ids', () => {
    const raw = JSON.stringify({
      graph: { id: 'g', nodes: [{ id: 'node-a', agent: 'zcode', label: 'A', prompt: 'p', inputs: [], output: { id: 'o', kind: 'json' } }] },
      steps: [{ afterMs: 0, type: 'node-status', nodeId: 'node-ghost', status: 'queued' }],
    })
    expect(() => loadMockScript(raw)).toThrow(/node-ghost/)
  })

  it('plays the fixture into an ordered run with usage totals', async () => {
    const script = loadMockScript(fs.readFileSync(fixturePath, 'utf8'))
    const delivered: Array<{ type: string; nodeId?: string; status?: string; tokens?: number; costUsd?: number }> = []
    const engine = createRunEngine(script.graph, createMockDriver(script), {})
    engine.onEvent((e: RunEventT) => delivered.push({ type: e.type, nodeId: 'nodeId' in e ? e.nodeId : undefined, status: 'status' in e ? e.status : undefined, tokens: 'tokens' in e ? e.tokens : undefined, costUsd: 'costUsd' in e ? e.costUsd : undefined }))
    await engine.start()

    const kinds = delivered.map((d) => d.type)
    expect(kinds[0]).toBe('run-started')
    expect(kinds.at(-1)).toBe('run-finished')
    expect(kinds.filter((k) => k === 'node-usage').length).toBeGreaterThanOrEqual(3)
    expect(delivered.some((d) => d.nodeId === 'node-implement' && d.status === 'ok')).toBe(true)
    expect(delivered.some((d) => d.nodeId === 'node-check' && d.status === 'ok')).toBe(true)
    expect(engine.stats().droppedLogs).toBe(0)
  })
})
