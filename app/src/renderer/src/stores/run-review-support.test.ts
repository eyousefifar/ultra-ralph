import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { compiledAuthoredGraph } from './live-graph'
import { graphStore } from './graph-store'
import { forgeStore } from './forge-store'
import { promptStore } from './prompt-store'
import { buildReviewInfo } from './run-review-support'

/** Review info must present the shipped compile artifact (the same prompts
 *  confirmRun caches and starts) — not a parallel reconstruction. */

function loadOneAgent(model = ''): void {
  graphStore.loadGraph({
    nodes: [
      {
        id: 'node-a',
        kind: 'agent',
        agent: 'zcode',
        label: 'Summarize',
        model,
        position: { x: 0, y: 0 },
        inputs: [],
        output: { id: 'aout', kind: 'json' },
      },
    ],
    edges: [],
  })
}

function loadCycle(): void {
  graphStore.loadGraph({
    nodes: [
      {
        id: 'node-a',
        kind: 'agent',
        agent: 'zcode',
        label: 'Summarize',
        position: { x: 0, y: 0 },
        inputs: [{ id: 'ain', kind: 'json' }],
        output: { id: 'aout', kind: 'json' },
      },
      {
        id: 'node-b',
        kind: 'agent',
        agent: 'codex',
        label: 'Checker',
        position: { x: 1, y: 0 },
        inputs: [{ id: 'bin', kind: 'json' }],
        output: { id: 'bout', kind: 'json' },
      },
    ],
    edges: [
      {
        id: 'e1',
        source: 'node-a',
        sourcePort: 'aout',
        target: 'node-b',
        targetPort: 'bin',
        kind: 'data',
        onTheWire: 'json',
        runStatus: 'idle',
      },
      {
        id: 'e2',
        source: 'node-b',
        sourcePort: 'bout',
        target: 'node-a',
        targetPort: 'ain',
        kind: 'data',
        onTheWire: 'json',
        runStatus: 'idle',
      },
    ],
  })
}

function promptsOf(compiled: NonNullable<ReturnType<typeof compiledAuthoredGraph>>): string[] {
  const nodes = (compiled.graph as { nodes: Array<{ prompt: string }> }).nodes
  return nodes.map((n) => n.prompt)
}

beforeEach(() => {
  forgeStore.resetForTest()
  promptStore.resetForTest()
  graphStore.loadGraph({ nodes: [], edges: [] })
})

afterEach(() => {
  forgeStore.resetForTest()
  promptStore.resetForTest()
  graphStore.loadGraph({ nodes: [], edges: [] })
})

describe('buildReviewInfo live compiled input', () => {
  it('presents UNIQUE_SKILL_GAMMA from shipped compiledAuthoredGraph, then DELTA not GAMMA after swap', () => {
    loadOneAgent()
    const gammaId = forgeStore.addSkill({
      name: 'gamma skill',
      content: 'UNIQUE_SKILL_GAMMA — pinned body the review must show.',
    })
    expect(gammaId).toBeTruthy()
    forgeStore.attach('node-a', gammaId!, 'pinned')

    const compiledGamma = compiledAuthoredGraph(() => {})
    expect(compiledGamma).not.toBeNull()
    expect(promptsOf(compiledGamma!).join('\n')).toContain('UNIQUE_SKILL_GAMMA')

    const infoGamma = buildReviewInfo(true, compiledGamma)
    expect(infoGamma.compiled.join('\n')).toContain('UNIQUE_SKILL_GAMMA')
    expect(infoGamma.compiled).toEqual(promptsOf(compiledGamma!))

    // production path (no explicit artifact): still the shipped compile
    expect(buildReviewInfo(true).compiled.join('\n')).toContain('UNIQUE_SKILL_GAMMA')

    forgeStore.detach('node-a', gammaId!)
    const deltaId = forgeStore.addSkill({
      name: 'delta skill',
      content: 'UNIQUE_SKILL_DELTA — replacement pinned body.',
    })
    expect(deltaId).toBeTruthy()
    forgeStore.attach('node-a', deltaId!, 'pinned')

    const compiledDelta = compiledAuthoredGraph(() => {})
    expect(compiledDelta).not.toBeNull()
    const infoDelta = buildReviewInfo(true, compiledDelta)
    const deltaText = infoDelta.compiled.join('\n')
    expect(deltaText).toContain('UNIQUE_SKILL_DELTA')
    expect(deltaText).not.toContain('UNIQUE_SKILL_GAMMA')
    expect(infoDelta.compiled).toEqual(promptsOf(compiledDelta!))
    expect(buildReviewInfo(true).compiled.join('\n')).not.toContain('UNIQUE_SKILL_GAMMA')
    expect(buildReviewInfo(true).compiled.join('\n')).toContain('UNIQUE_SKILL_DELTA')
  })

  it('names agent and model on cards when the node model is set', () => {
    loadOneAgent('UNIQUE_MODEL_OMEGA')
    const info = buildReviewInfo(true)
    expect(info.cards).toContain('Summarize · zcode · UNIQUE_MODEL_OMEGA')
  })

  it('omits the model segment when the node model is empty', () => {
    loadOneAgent('')
    const info = buildReviewInfo(true)
    expect(info.cards).toEqual(['Summarize · zcode'])
  })

  it('does not invent compiled text when compile refuses', () => {
    loadCycle()
    const gammaId = forgeStore.addSkill({
      name: 'gamma skill',
      content: 'UNIQUE_SKILL_GAMMA — must not appear on a refused compile.',
    })
    forgeStore.attach('node-a', gammaId!, 'pinned')

    expect(compiledAuthoredGraph(() => {})).toBeNull()
    const info = buildReviewInfo(true, null)
    expect(info.compiled).toEqual([])
    expect(info.compiled.join('\n')).not.toContain('UNIQUE_SKILL_GAMMA')
    expect(buildReviewInfo(true).compiled).toEqual([])
    expect(buildReviewInfo(true).compiled.join('\n')).not.toContain('UNIQUE_SKILL_GAMMA')
  })
})

describe('buildReviewInfo mock fixture reviews', () => {
  it('stays scripted playback and does not fake compiled skill bodies', () => {
    loadOneAgent()
    const gammaId = forgeStore.addSkill({
      name: 'gamma skill',
      content: 'UNIQUE_SKILL_GAMMA — mock review must not invent this.',
    })
    forgeStore.attach('node-a', gammaId!, 'pinned')
    const compiled = compiledAuthoredGraph(() => {})
    expect(compiled).not.toBeNull()

    const info = buildReviewInfo(false, compiled)
    expect(info.live).toBe(false)
    expect(info.cards).toEqual(['scripted fixture playback'])
    expect(info.compiled.join('\n')).not.toContain('UNIQUE_SKILL_GAMMA')
    expect(info.compiled.join('\n')).not.toContain('UNIQUE_SKILL_DELTA')
    expect(info.packs.join('\n')).toMatch(/scripted playback/)
  })
})
