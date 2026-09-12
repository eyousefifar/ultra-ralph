import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { runInAction } from 'mobx'
import { ThemeProvider } from '@/components/theme-provider'
import { TitleBar } from './title-bar'
import { runStore } from '@/stores/run-store'
import { projectStore } from '@/stores/project-store'

function renderBar() {
  const onNavigate = vi.fn()
  render(
    <ThemeProvider>
      <TitleBar active="graph" onNavigate={onNavigate} />
    </ThemeProvider>,
  )
  return { onNavigate }
}

afterEach(() => {
  runStore.clearPersistenceError()
  projectStore.setPath(null)
  runStore.setLiveAvailability(false)
  runInAction(() => {
    runStore.errorMessage = ''
    runStore.running = false
    runStore.finished = false
    runStore.settledStatus = null
    runStore.updateNotice = false
  })
})

test('shows the five surfaces as tabs with the active one selected', () => {
  renderBar()
  for (const id of ['graph', 'timeline', 'forge', 'studio', 'memory']) {
    expect(screen.getByTestId(`tab-${id}`)).toHaveTextContent(
      id.charAt(0).toUpperCase() + id.slice(1),
    )
  }
  expect(screen.getByTestId('tab-graph')).toHaveAttribute('aria-selected', 'true')
  expect(screen.getByTestId('tab-timeline')).toHaveAttribute('aria-selected', 'false')
})

test('shows the placeholder token readout and a disabled Run button', () => {
  renderBar()
  expect(screen.getByTestId('readout')).toHaveTextContent('0 tok · $0.00')
  expect(screen.getByTestId('run-button')).toBeDisabled()
})

test('navigates when a tab is clicked', () => {
  const { onNavigate } = renderBar()
  fireEvent.click(screen.getByTestId('tab-memory'))
  expect(onNavigate).toHaveBeenCalledWith('memory')
})

test('the window title is announced for assistive tech', () => {
  renderBar()
  expect(screen.getByTestId('titlebar')).toHaveAccessibleName('Ultra Ralph')
})

test('the Run control becomes Cancel while a run is in flight', () => {
  window.ultra = {
    flags: { mock: true, test: true, mockScript: null, live: false },
    appearance: { sync: () => false, subscribe: () => () => {} },
    setWindowBackground: () => {},
    run: { start: () => {}, ack: () => {}, cancel: () => {}, onEvent: () => () => {} },
    library: { importFromDir: async () => ({ files: [], rejected: [] }) },
    state: { load: async () => null, save: () => {} },
    config: { liveConfig: async () => ({ available: false }) },
  }
  runStore.handleEvent({ runId: 'run-bar', seq: 1, at: 1725300000000, type: 'run-started' })
  renderBar()
  expect(screen.getByTestId('cancel-run')).toHaveTextContent('Cancel')
  expect(screen.queryByTestId('run-button')).not.toBeInTheDocument()
})

test('a recorded persistence-error is visible in the title bar and is not a run-error', () => {
  runStore.handleEvent({ kind: 'persistence-error', message: 'state save failed: ENOSPC' })
  renderBar()
  expect(screen.getByTestId('persistence-error')).toHaveTextContent('state save failed: ENOSPC')
  expect(screen.queryByTestId('run-error')).not.toBeInTheDocument()
})

test('a start-failure host error is visible next to the Run control', () => {
  runStore.handleEvent({ kind: 'error', message: 'run refused: operator review approval missing' })
  renderBar()
  expect(screen.getByTestId('start-error')).toHaveTextContent(
    'run refused: operator review approval missing',
  )
})

test('a missing-executable host error is visible as start-error', () => {
  runStore.handleEvent({
    kind: 'error',
    message: 'cli-driver: executable not found: /no/such/ultra-cli',
  })
  renderBar()
  expect(screen.getByTestId('start-error')).toHaveTextContent(/executable not found/i)
  expect(screen.getByTestId('start-error')).toHaveTextContent('/no/such/ultra-cli')
})

test('a timed-out host error is visible as start-error', () => {
  runStore.handleEvent({ kind: 'error', message: 'cli-driver: node timed out after 150ms' })
  renderBar()
  expect(screen.getByTestId('start-error')).toHaveTextContent(/timed out/i)
})

test('a provider-failed host error is visible as start-error', () => {
  runStore.handleEvent({ kind: 'error', message: 'cli-driver: provider failed (exit code 3)' })
  renderBar()
  expect(screen.getByTestId('start-error')).toHaveTextContent(/provider failed/i)
  expect(screen.getByTestId('start-error')).toHaveTextContent('3')
})

test('a cancelled run shows cancelled chrome and is not painted as start-error', () => {
  runStore.handleEvent({ runId: 'run-cxbar', seq: 1, at: 1725300000000, type: 'run-started' })
  runStore.handleEvent({
    runId: 'run-cxbar',
    seq: 2,
    at: 1725300000001,
    type: 'run-finished',
    status: 'cancelled',
    totalTokens: 0,
    totalCostUsd: 0,
    dropped: 0,
    ackedThrough: 2,
  })
  renderBar()
  expect(screen.getByTestId('run-cancelled')).toBeInTheDocument()
  expect(screen.queryByTestId('start-error')).not.toBeInTheDocument()
  expect(runStore.errorMessage).toBe('')
})

test('with no project, the production project control reads Select project', () => {
  renderBar()
  expect(screen.getByTestId('project-select')).toBeVisible()
  expect(screen.getByTestId('project-select')).toHaveTextContent('Select project')
})

test('after the native picker returns a directory, the control shows that directory basename', async () => {
  const select = vi.fn(async () => '/tmp/content-pipeline')
  window.ultra = {
    flags: { mock: true, test: true, mockScript: null, live: false },
    appearance: { sync: () => false, subscribe: () => () => {} },
    setWindowBackground: () => {},
    run: { start: () => {}, ack: () => {}, cancel: () => {}, onEvent: () => () => {} },
    library: { importFromDir: async () => ({ files: [], rejected: [] }) },
    state: { load: async () => null, save: () => {} },
    config: { liveConfig: async () => ({ available: false }) },
    project: { select },
  }
  renderBar()
  fireEvent.click(screen.getByTestId('project-select'))
  await waitFor(() => expect(screen.getByTestId('project-select')).toHaveTextContent('content-pipeline'))
  expect(select).toHaveBeenCalledTimes(1)
  expect(screen.queryByTestId('__ultraTest')).not.toBeInTheDocument()
})

test('live start without a project is refused with a visible start-error and does not call run.start', () => {
  const start = vi.fn()
  window.ultra = {
    flags: { mock: false, test: true, mockScript: null, live: true },
    appearance: { sync: () => false, subscribe: () => () => {} },
    setWindowBackground: () => {},
    run: { start, ack: () => {}, cancel: () => {}, onEvent: () => () => {} },
    library: { importFromDir: async () => ({ files: [], rejected: [] }) },
    state: { load: async () => null, save: () => {} },
    config: { liveConfig: async () => ({ available: true }) },
    project: { select: async () => null },
  }
  runStore.setLiveAvailability(true)
  runStore.handleEvent({ kind: 'error', message: 'rearm' })
  projectStore.setPath(null)
  runStore.startLive({ nodes: [], edges: [] }, undefined, true)
  expect(start).not.toHaveBeenCalled()
  renderBar()
  expect(screen.getByTestId('start-error')).toHaveTextContent(/select a project/i)
})
