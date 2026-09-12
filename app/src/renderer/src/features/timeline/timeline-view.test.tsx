import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { TimelineView } from '@/features/timeline/timeline-view'
import { StatusChips } from './status-chips'
import { runStore } from '@/stores/run-store'
import { projectStore } from '@/stores/project-store'
import { hydratePersistedState } from '@/stores/persistence'
import type { RunEventT } from '@shared/contracts/run'

function runStarted(seq: number, runId: string): RunEventT {
  return { runId, seq, at: 1725300000000 + seq, type: 'run-started' }
}

function logEvent(seq: number, line: string): RunEventT {
  return { runId: 'run-t', seq, at: 1725300000000 + seq, type: 'node-log', nodeId: 'node-a', level: 'info', line }
}

describe('TimelineView (P4 virtualized rows)', () => {
  it('renders log lines into a virtualized window, never the full stream', async () => {
    // jsdom reports zero-size elements; virtual-core measures the scroll
    // element through offsetWidth/offsetHeight, so pin those for determinism.
    const realWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')
    const realHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get: () => 800 })
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => 500 })
    runStore.handleEvent(runStarted(1, 'run-t'))
    for (let i = 1; i <= 200; i++) runStore.handleEvent(logEvent(i + 1, `line-${i}`))
    render(<TimelineView />)
    const rows = () => Array.from(document.querySelectorAll('[data-testid="timeline-row"]'))
    const firstSeq = () => Number(rows()[0]?.getAttribute('data-seq') ?? 0)
    // virtualized: visible window + overscan, far fewer than the full stream
    expect(rows().length).toBeGreaterThan(0)
    expect(rows().length).toBeLessThan(60)
    const seqBefore = firstSeq()
    // streaming while mounted: another 300 lines push the ring past its 400 cap,
    // the head is trimmed, and the window slides without growing unbounded
    for (let i = 201; i <= 500; i++) runStore.handleEvent(logEvent(i + 1, `line-${i}`))
    expect(runStore.logLines).toHaveLength(400)
    await waitFor(() => expect(firstSeq()).toBeGreaterThan(seqBefore))
    expect(rows().length).toBeGreaterThan(0)
    expect(rows().length).toBeLessThan(60)
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', realWidth!)
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', realHeight!)
  })

  it('shows the empty state when a fresh run clears the previous log', () => {
    runStore.handleEvent(runStarted(1, 'run-fresh'))
    render(<TimelineView />)
    expect(screen.getByText(/No log lines yet/)).toBeInTheDocument()
  })

  it('status chips appear and update while the timeline is mounted (live run)', async () => {
    runStore.handleEvent(runStarted(1, 'run-chips'))
    render(<TimelineView />)
    expect(screen.queryByTestId('chip-node-a')).not.toBeInTheDocument()
    runStore.handleEvent({ runId: 'run-chips', seq: 2, at: 0, type: 'node-status', nodeId: 'node-a', status: 'running' })
    await waitFor(() => expect(screen.getByTestId('chip-node-a')).toHaveTextContent('running'))
    runStore.handleEvent({ runId: 'run-chips', seq: 3, at: 0, type: 'node-status', nodeId: 'node-a', status: 'ok' })
    await waitFor(() => expect(screen.getByTestId('chip-node-a')).toHaveTextContent('ok'))
  })
})

describe('StatusChips', () => {
  it('renders one chip per node with its status', () => {
    const statuses = [
      { nodeId: 'node-a', status: 'running' },
      { nodeId: 'node-b', status: 'ok' },
    ]
    const { getAllByTestId } = render(<StatusChips statuses={statuses} />)
    const chips = getAllByTestId(/^chip-/)
    expect(chips).toHaveLength(2)
    expect(chips[0]).toHaveTextContent('running')
    expect(chips[1]).toHaveTextContent('ok')
  })

  it('a failed refine-loop retry stamps the chip with the attempt number', () => {
    render(<StatusChips statuses={[{ nodeId: 'node-check', status: 'failed', attempt: 2 }]} />)
    const chip = screen.getByTestId('chip-node-check')
    expect(chip).toHaveAttribute('data-status', 'failed')
    expect(chip).toHaveTextContent('failed · a2')
  })
})

function installRunStart(flags: { mock: boolean; live: boolean }) {
  const start = vi.fn()
  window.ultra = {
    flags: { mock: flags.mock, test: true, mockScript: null, live: flags.live },
    appearance: { sync: () => false, subscribe: () => () => {} },
    setWindowBackground: () => {},
    run: { start, ack: () => {}, cancel: () => {}, onEvent: () => () => {} },
    library: { importFromDir: async () => ({ files: [], rejected: [] }) },
    state: { load: async () => null, save: () => {} },
    config: { liveConfig: async () => ({ available: flags.live }) },
  }
  runStore.setLiveAvailability(flags.live)
  return start
}

function settle(runId: string): void {
  runStore.handleEvent({ runId, seq: 1, at: 0, type: 'run-started' })
  runStore.handleEvent({ runId, seq: 2, at: 0, type: 'node-status', nodeId: 'node-a', status: 'ok' })
  runStore.handleEvent({
    runId,
    seq: 3,
    at: 0,
    type: 'run-finished',
    status: 'ok',
    totalTokens: 1,
    totalCostUsd: 0,
    dropped: 0,
    ackedThrough: 3,
  })
}

function rearm(): void {
  runStore.handleEvent({ kind: 'error', message: 'rearm' })
}

describe('TimelineView replay footer (M0 honesty)', () => {
  afterEach(() => {
    runStore.setLiveAvailability(false)
    projectStore.setPath(null)
  })

  it('hides the replay control after a live settled run with no certified checkpoints', () => {
    installRunStart({ mock: false, live: true })
    rearm()
    projectStore.setPath('/tmp/ultra-test-project')
    runStore.startLive({ nodes: [], edges: [] }, undefined, true)
    settle('run-live2')
    render(<TimelineView />)
    expect(screen.queryByTestId('replay-button')).not.toBeInTheDocument()
    expect(screen.queryByTestId('replay-select')).not.toBeInTheDocument()
  })

  it('still offers mock replay when lastFixture is set', () => {
    const start = installRunStart({ mock: true, live: false })
    rearm()
    runStore.startFixture('graph-run.json', true)
    settle('run-mock2')
    start.mockClear()
    render(<TimelineView />)
    const button = screen.getByTestId('replay-button')
    expect(button).toBeDisabled()
    fireEvent.change(screen.getByTestId('replay-select'), { target: { value: 'node-a' } })
    expect(button).toBeEnabled()
    fireEvent.click(button)
    expect(start).toHaveBeenCalledWith({
      mode: 'mock',
      fixture: 'graph-run.json',
      fromNode: 'node-a',
      approved: true,
    })
  })
})

describe('TimelineView actionable failures (M1)', () => {
  it('a missing-executable host error is visible as run-error', () => {
    runStore.handleEvent({
      kind: 'error',
      message: 'cli-driver: executable not found: /no/such/ultra-cli',
    })
    render(<TimelineView />)
    expect(screen.getByTestId('run-error')).toHaveTextContent(/executable not found/i)
    expect(screen.queryByTestId('run-cancelled')).not.toBeInTheDocument()
  })

  it('a timed-out host error is visible as run-error', () => {
    runStore.handleEvent({ kind: 'error', message: 'cli-driver: node timed out after 150ms' })
    render(<TimelineView />)
    expect(screen.getByTestId('run-error')).toHaveTextContent(/timed out/i)
    expect(screen.queryByTestId('run-cancelled')).not.toBeInTheDocument()
  })

  it('a provider-failed host error is visible as run-error', () => {
    runStore.handleEvent({ kind: 'error', message: 'cli-driver: provider failed (exit code 3)' })
    render(<TimelineView />)
    expect(screen.getByTestId('run-error')).toHaveTextContent(/provider failed/i)
    expect(screen.queryByTestId('run-cancelled')).not.toBeInTheDocument()
  })

  it('a cancelled run shows cancelled chrome and is not painted as an error', () => {
    runStore.handleEvent({ runId: 'run-cxtl', seq: 1, at: 1725300000000, type: 'run-started' })
    runStore.handleEvent({
      runId: 'run-cxtl',
      seq: 2,
      at: 1725300000001,
      type: 'run-finished',
      status: 'cancelled',
      totalTokens: 0,
      totalCostUsd: 0,
      dropped: 0,
      ackedThrough: 2,
    })
    render(<TimelineView />)
    expect(screen.getByTestId('run-cancelled')).toBeInTheDocument()
    expect(screen.queryByTestId('start-error')).not.toBeInTheDocument()
    expect(screen.queryByTestId('run-error')).not.toBeInTheDocument()
    expect(runStore.errorMessage).toBe('')
  })
})

describe('TimelineView publish-blocked (M2)', () => {
  it('shows publish-blocked after a failed gate skips publish', () => {
    runStore.handleEvent({ runId: 'run-pubblock', seq: 1, at: 0, type: 'run-started' })
    runStore.handleEvent({
      runId: 'run-pubblock', seq: 2, at: 0, type: 'gate-eval',
      nodeId: 'node-check', blocks: 'node-publish', score: 7, threshold: 8, passed: false, attempt: 3,
    })
    runStore.handleEvent({
      runId: 'run-pubblock', seq: 3, at: 0, type: 'node-status', nodeId: 'node-publish', status: 'skipped',
    })
    runStore.handleEvent({
      runId: 'run-pubblock', seq: 4, at: 0, type: 'run-finished',
      status: 'failed', totalTokens: 10, totalCostUsd: 0.01, dropped: 0, ackedThrough: 4,
    })
    expect(runStore.canPublish).toBe(false)
    render(<TimelineView />)
    expect(screen.getByTestId('publish-blocked')).toBeInTheDocument()
    expect(screen.getByTestId('publish-blocked')).toHaveTextContent(/publish/i)
  })

  it('does not show publish-blocked after a passing publish completes', () => {
    runStore.handleEvent({ runId: 'run-pubok', seq: 1, at: 0, type: 'run-started' })
    runStore.handleEvent({
      runId: 'run-pubok', seq: 2, at: 0, type: 'gate-eval',
      nodeId: 'node-check', blocks: 'node-publish', score: 9, threshold: 8, passed: true, attempt: 1,
    })
    runStore.handleEvent({ runId: 'run-pubok', seq: 3, at: 0, type: 'node-status', nodeId: 'node-publish', status: 'ok' })
    runStore.handleEvent({ runId: 'run-pubok', seq: 4, at: 0, type: 'node-complete', nodeId: 'node-publish' })
    runStore.handleEvent({
      runId: 'run-pubok', seq: 5, at: 0, type: 'run-finished',
      status: 'ok', totalTokens: 10, totalCostUsd: 0.01, dropped: 0, ackedThrough: 5,
    })
    expect(runStore.canPublish).toBe(true)
    render(<TimelineView />)
    expect(screen.queryByTestId('publish-blocked')).not.toBeInTheDocument()
  })
})

describe('TimelineView apply-workspace (M1 retain)', () => {
  afterEach(() => {
    runStore.setLiveAvailability(false)
    projectStore.setPath(null)
  })

  it('is disabled after settle when nothing is retained', () => {
    installRunStart({ mock: true, live: false })
    rearm()
    runStore.startFixture('graph-run.json', true)
    settle('run-applyoff')
    render(<TimelineView />)
    expect(screen.getByTestId('apply-workspace')).toBeDisabled()
  })

  it('is enabled after a retained artifact and click invokes apply via the run channel', () => {
    const applyWorkspace = vi.fn().mockResolvedValue({ ok: true })
    window.ultra = {
      flags: { mock: true, test: true, mockScript: null, live: false },
      appearance: { sync: () => false, subscribe: () => () => {} },
      setWindowBackground: () => {},
      run: { start: vi.fn(), ack: () => {}, cancel: () => {}, onEvent: () => () => {}, applyWorkspace },
      library: { importFromDir: async () => ({ files: [], rejected: [] }) },
      state: { load: async () => null, save: () => {} },
      config: { liveConfig: async () => ({ available: false }) },
    }
    runStore.setLiveAvailability(false)
    rearm()
    runStore.startFixture('graph-run.json', true)
    settle('run-applyon')
    runStore.handleEvent({
      kind: 'workspace-retained',
      runId: 'run-applyon',
      summary: 'MUTATED_BETA\nADDED_FILE',
      dest: '/tmp/ultra-retain-z',
      projectRoot: '/tmp/ultra-proj-z',
    })
    render(<TimelineView />)
    const button = screen.getByTestId('apply-workspace')
    expect(button).toBeEnabled()
    fireEvent.click(button)
    expect(applyWorkspace).toHaveBeenCalled()
  })

  it('is enabled after hydrating a persisted retained summary, before a live notice', async () => {
    window.ultra = {
      flags: { mock: true, test: true, mockScript: null, live: false },
      appearance: { sync: () => false, subscribe: () => () => {} },
      setWindowBackground: () => {},
      run: { start: vi.fn(), ack: () => {}, cancel: () => {}, onEvent: () => () => {} },
      library: { importFromDir: async () => ({ files: [], rejected: [] }) },
      state: {
        load: async () => ({
          version: 1,
          retained: { runId: 'run-relaunch', summary: 'MUTATED_BETA\nADDED_FILE' },
        }),
        save: () => {},
      },
      config: { liveConfig: async () => ({ available: false }) },
    }
    runStore.setLiveAvailability(false)
    runStore.handleEvent({ runId: 'run-prehydrate', seq: 1, at: 0, type: 'run-started' })
    expect(runStore.retainedWorkspace).toBeNull()

    await hydratePersistedState()
    expect(runStore.retainedWorkspace?.summary).toContain('MUTATED_BETA')

    render(<TimelineView />)
    expect(screen.getByTestId('apply-workspace')).toBeEnabled()
  })
})


