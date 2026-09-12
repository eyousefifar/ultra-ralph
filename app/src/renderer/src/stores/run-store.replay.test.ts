import { runStore } from './run-store'
import { projectStore } from './project-store'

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
  // Host error notices release `running` so a later start is not locked out by
  // a leftover in-flight run from another test on this singleton.
  runStore.handleEvent({ kind: 'error', message: 'rearm' })
}

describe('run store — replay availability (M0 honesty)', () => {
  afterEach(() => {
    runStore.setLiveAvailability(false)
    projectStore.setPath(null)
  })

  it('does not call run.start after a live settled run with no certified checkpoints', () => {
    const start = installRunStart({ mock: false, live: true })
    rearm()
    projectStore.setPath('/tmp/ultra-test-project')
    runStore.startLive({ nodes: [], edges: [] }, undefined, true)
    expect(start).toHaveBeenCalled()
    settle('run-live1')
    start.mockClear()
    runStore.replay('node-a')
    expect(start).not.toHaveBeenCalled()
  })

  it('still starts mock replay when lastFixture is set', () => {
    const start = installRunStart({ mock: true, live: false })
    rearm()
    runStore.startFixture('graph-run.json', true)
    settle('run-mock1')
    start.mockClear()
    runStore.replay('node-a')
    expect(start).toHaveBeenCalledWith({
      mode: 'mock',
      fixture: 'graph-run.json',
      fromNode: 'node-a',
      approved: true,
    })
  })
})
