import { afterEach, beforeEach } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { RunReviewSheet } from './run-review-sheet'
import { compiledAuthoredGraph } from '../../stores/live-graph'
import { graphStore } from '../../stores/graph-store'
import { forgeStore } from '../../stores/forge-store'
import { promptStore } from '../../stores/prompt-store'
import { buildReviewInfo } from '../../stores/run-review-support'

// Frame 3 — Run Review (inv.outcome1.frames): the blocking pre-run sheet.
// The run starts only after this review; Cancel returns without running.

const CARDS = ['summarize · codex', 'checker · claude']

function renderSheet(overrides: Partial<Parameters<typeof RunReviewSheet>[0]> = {}) {
  const onConfirm = vi.fn()
  const onCancel = vi.fn()
  render(
    <RunReviewSheet
      graphLabel="content-pipeline"
      graphVersion={12}
      cards={CARDS}
      nodeBudgets={{ summarize: 2000, checker: 1500 }}
      gates={1}
      live
      packs={['summarize — 2.0k tok · compiled at review', 'checker — 1.5k tok · compiled at review']}
      checkpointNote="replay-certified checkpoints: mock fixtures today"
      onConfirm={onConfirm}
      onCancel={onCancel}
      {...overrides}
    />,
  )
  return { onConfirm, onCancel }
}

function loadOneAgent(): void {
  graphStore.loadGraph({
    nodes: [
      {
        id: 'node-a',
        kind: 'agent',
        agent: 'zcode',
        label: 'Summarize',
        position: { x: 0, y: 0 },
        inputs: [],
        output: { id: 'aout', kind: 'json' },
      },
    ],
    edges: [],
  })
}

test('the sheet is blocking: it names the graph version and states the gate', () => {
  renderSheet()
  expect(screen.getByTestId('run-review')).toBeInTheDocument()
  expect(screen.getByText('Run review — content-pipeline · v12')).toBeInTheDocument()
  expect(screen.getByText('blocking')).toBeInTheDocument()
  expect(screen.getByText('the run starts only after this review')).toBeInTheDocument()
})

test('cards frozen at run list every agent node with its agent', () => {
  renderSheet()
  expect(screen.getByTestId('run-review-cards')).toHaveTextContent('summarize · codex')
  expect(screen.getByTestId('run-review-cards')).toHaveTextContent('checker · claude')
})

test('limits and on-failure state the refine budget the engine enforces', () => {
  renderSheet()
  expect(screen.getByTestId('run-review-limits')).toHaveTextContent('retry ≤ 2')
  expect(screen.getByTestId('run-review-on-failure')).toHaveTextContent('retry ≤ 2 per node')
  expect(screen.getByTestId('run-review-on-failure')).toHaveTextContent('replay-certified checkpoints: mock fixtures today')
})

test('tool rights state the interactive terminal and the output protocol', () => {
  renderSheet()
  expect(screen.getByTestId('run-review-rights')).toHaveTextContent(
    'interactive: each harness runs in a live terminal (Execution tab)',
  )
  expect(screen.getByTestId('run-review-rights')).toHaveTextContent(
    'output protocol: every node writes its final answer to ultra-output.md',
  )
  expect(screen.getByTestId('run-review-rights')).not.toHaveTextContent('Seatbelt')
  expect(screen.getByTestId('run-review-rights')).not.toHaveTextContent('sandbox-exec')
})

test('the write gate is truthful: checker gates authored, sandbox and node-time approval are P9', () => {
  renderSheet({ live: false })
  expect(screen.getByTestId('run-review-write-gate')).toHaveTextContent('1 checker gate authored')
  expect(screen.getByTestId('run-review-write-gate')).toHaveTextContent('fs sandbox: P9 — CLI keeps user authority')
  expect(screen.getByTestId('run-review-write-gate')).toHaveTextContent('node-time publish approval: P9')
})

test('interactive live runs refuse gates at review, before the host does', () => {
  renderSheet() // default: live = true, gates = 1
  expect(screen.getByTestId('run-review-gates-refused')).toHaveTextContent('interactive live runs do not')
  expect(screen.getByTestId('run-review-gates-hint')).toHaveTextContent('interactive runs refuse gates')
  expect(screen.queryByTestId('run-review-approve-writes')).not.toBeInTheDocument()
  expect(screen.getByTestId('run-review-confirm')).toBeDisabled()
})

test('a gateless graph says so instead of implying enforcement', () => {
  renderSheet({ gates: 0 })
  expect(screen.getByTestId('run-review-write-gate')).toHaveTextContent('no gates authored: nodes run unconditionally')
})

test('checks state only what the review proved', () => {
  renderSheet()
  expect(screen.getByTestId('run-review-checks')).toHaveTextContent('graph ok — compiled at review')
  expect(screen.getByTestId('run-review-checks')).toHaveTextContent('cli routes — verified per node at confirm')
})

test('workspaces are described as an isolated copy of the selected project', () => {
  renderSheet()
  expect(screen.getByTestId('run-review-limits')).toHaveTextContent(
    'isolated copy of the selected project',
  )
  expect(screen.getByTestId('run-review-limits')).toHaveTextContent('uncommitted included')
  expect(screen.getByTestId('run-review-limits')).toHaveTextContent('original not mutated')
  expect(screen.getByTestId('run-review-limits')).toHaveTextContent('retained diff')
  expect(screen.getByTestId('run-review-limits')).toHaveTextContent('apply is explicit')
  expect(screen.getByTestId('run-review-limits')).not.toHaveTextContent('Seatbelt')
})

test('escape cancels the blocking review', () => {
  const { onCancel } = renderSheet()
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(onCancel).toHaveBeenCalledTimes(1)
})

test('a gated graph locks Run until this run\'s writes are approved', () => {
  const { onConfirm } = renderSheet({ live: false }) // gates = 1, headless mock
  const confirm = screen.getByTestId('run-review-confirm')
  expect(confirm).toBeDisabled()
  expect(screen.getByTestId('run-review-approval-hint')).toHaveTextContent('approve the reviewed run')
  fireEvent.click(screen.getByTestId('run-review-approve-writes'))
  expect(confirm).toBeEnabled()
  fireEvent.click(confirm)
  expect(onConfirm).toHaveBeenCalledTimes(1)
})

test('context packs list per-node budgets for inspection', () => {
  renderSheet()
  expect(screen.getByTestId('run-review-context-packs')).toHaveTextContent('summarize — 2.0k tok')
  expect(screen.getByTestId('run-review-context-packs')).toHaveTextContent('checker — 1.5k tok')
})

test('on-failure states the truthful checkpoint capability', () => {
  renderSheet()
  expect(screen.getByTestId('run-review-on-failure')).toHaveTextContent('replay-certified checkpoints: mock fixtures today')
})

test('a gateless graph needs no write approval', () => {
  const { onConfirm } = renderSheet({ gates: 0 })
  expect(screen.queryByTestId('run-review-approve-writes')).not.toBeInTheDocument()
  fireEvent.click(screen.getByTestId('run-review-confirm'))
  expect(onConfirm).toHaveBeenCalledTimes(1)
})

test('Cancel closes the sheet without running', () => {
  const { onCancel, onConfirm } = renderSheet()
  fireEvent.click(screen.getByTestId('run-review-cancel'))
  expect(onCancel).toHaveBeenCalledTimes(1)
  expect(onConfirm).not.toHaveBeenCalled()
})

test('Run states the node count and the authored token budget (never a price)', () => {
  renderSheet({ gates: 0 })
  const run = screen.getByTestId('run-review-confirm')
  expect(run).toHaveTextContent('Run 2 nodes')
  expect(run).toHaveTextContent('≤ 3.5k tok budget')
  expect(run).not.toHaveTextContent('$')
})

test('cards name the agent and model when set', () => {
  renderSheet({ cards: ['summarize · codex · gpt-5.2-codex'] })
  expect(screen.getByTestId('run-review-cards')).toHaveTextContent('summarize · codex · gpt-5.2-codex')
})

describe('compiled input on the review sheet', () => {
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

  it('shows UNIQUE_SKILL_GAMMA from shipped compile, then DELTA not GAMMA after swap', () => {
    loadOneAgent()
    const gammaId = forgeStore.addSkill({
      name: 'gamma skill',
      content: 'UNIQUE_SKILL_GAMMA — pinned body the sheet must show.',
    })
    forgeStore.attach('node-a', gammaId!, 'pinned')
    const compiledGamma = compiledAuthoredGraph(() => {})
    expect(compiledGamma).not.toBeNull()
    const infoGamma = buildReviewInfo(true, compiledGamma)

    const { unmount } = render(
      <RunReviewSheet
        graphLabel="authored graph"
        graphVersion={1}
        cards={infoGamma.cards}
        nodeBudgets={infoGamma.budgets}
        gates={0}
        live
        packs={infoGamma.packs}
        compiled={infoGamma.compiled}
        checkpointNote={infoGamma.checkpointNote}
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    )
    expect(screen.getByTestId('run-review-compiled')).toHaveTextContent('UNIQUE_SKILL_GAMMA')
    unmount()

    forgeStore.detach('node-a', gammaId!)
    const deltaId = forgeStore.addSkill({
      name: 'delta skill',
      content: 'UNIQUE_SKILL_DELTA — replacement pinned body.',
    })
    forgeStore.attach('node-a', deltaId!, 'pinned')
    const compiledDelta = compiledAuthoredGraph(() => {})
    expect(compiledDelta).not.toBeNull()
    const infoDelta = buildReviewInfo(true, compiledDelta)

    render(
      <RunReviewSheet
        graphLabel="authored graph"
        graphVersion={1}
        cards={infoDelta.cards}
        nodeBudgets={infoDelta.budgets}
        gates={0}
        live
        packs={infoDelta.packs}
        compiled={infoDelta.compiled}
        checkpointNote={infoDelta.checkpointNote}
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    )
    const compiled = screen.getByTestId('run-review-compiled')
    expect(compiled).toHaveTextContent('UNIQUE_SKILL_DELTA')
    expect(compiled).not.toHaveTextContent('UNIQUE_SKILL_GAMMA')
  })

  it('mock fixture reviews stay scripted playback without fake compiled skills', () => {
    loadOneAgent()
    const gammaId = forgeStore.addSkill({
      name: 'gamma skill',
      content: 'UNIQUE_SKILL_GAMMA — mock sheet must not invent this.',
    })
    forgeStore.attach('node-a', gammaId!, 'pinned')
    const info = buildReviewInfo(false)

    renderSheet({
      live: false,
      cards: info.cards,
      packs: info.packs,
      compiled: info.compiled,
      checkpointNote: info.checkpointNote,
      gates: 0,
    })
    const compiled = screen.getByTestId('run-review-compiled')
    expect(compiled).toHaveTextContent('scripted fixture playback')
    expect(compiled).not.toHaveTextContent('UNIQUE_SKILL_GAMMA')
    expect(compiled).not.toHaveTextContent('UNIQUE_SKILL_DELTA')
  })

  it('does not invent compiled text when compile refuses', () => {
    renderSheet({ live: true, compiled: [], gates: 0 })
    const compiled = screen.getByTestId('run-review-compiled')
    expect(compiled).not.toHaveTextContent('UNIQUE_SKILL_GAMMA')
    expect(compiled).not.toHaveTextContent('UNIQUE_SKILL_DELTA')
  })
})

