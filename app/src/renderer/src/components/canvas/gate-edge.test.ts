import { gateEdgePresentation } from './gate-edge'
import type { GateEvalEventT } from '@shared/contracts/run'

const base = { runId: 'run-abc123', at: 0, seq: 1 }

function gateEval(overrides: Partial<GateEvalEventT> = {}): GateEvalEventT {
  return {
    type: 'gate-eval',
    nodeId: 'node-check',
    blocks: 'node-publish',
    score: 6,
    threshold: 8,
    passed: false,
    attempt: 1,
    ...base,
    ...overrides,
  } as GateEvalEventT
}

describe('gate edge presentation (inv.rows 5-6)', () => {
  it('renders nothing special without a gate', () => {
    expect(gateEdgePresentation(null, null)).toEqual({ className: '', dashed: false, stroke: 'var(--primary)' })
  })

  it('a passed gate is solid accent with its score', () => {
    const p = gateEdgePresentation(gateEval({ passed: true, score: 9 }), null)
    expect(p.className).toBe('gate-passed')
    expect(p.dashed).toBe(false)
    expect(p.stroke).toContain('--primary')
    expect(p.label).toBe('gate 9/8 ✓')
  })

  it('a failed gate mid-run is dashed orange with the retry counter', () => {
    const p = gateEdgePresentation(gateEval({ passed: false, score: 6, attempt: 2 }), null)
    expect(p.className).toBe('gate-retrying')
    expect(p.dashed).toBe(true)
    expect(p.stroke).toContain('--status-orange')
    expect(p.label).toContain('retry 2/3')
  })

  it('a cancelled run does not paint the gate terminal red', () => {
    const p = gateEdgePresentation(gateEval({ passed: false, score: 6, attempt: 2 }), 'cancelled')
    expect(p.className).toBe('gate-retrying')
    expect(p.stroke).toContain('--status-orange')
  })

  it('a failed gate at settlement is dashed red and terminal', () => {
    const p = gateEdgePresentation(gateEval({ passed: false, score: 7, attempt: 3 }), 'failed')
    expect(p.className).toBe('gate-failed')
    expect(p.dashed).toBe(true)
    expect(p.stroke).toContain('--status-red')
    expect(p.label).toContain('✗')
  })
})
