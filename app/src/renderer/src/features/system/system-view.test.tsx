import { render, screen } from '@testing-library/react'
import { SystemView } from './system-view'

// Frame 8 — System Shape (inv.outcome1.frames): the docs screen describing the
// system's architecture — five component cards, the execution rail, and the
// closing principle.

test('the five numbered component cards are present', () => {
  render(<SystemView />)
  for (const heading of ['Graph Runner', 'Forge', 'Registry', 'Timeline UI', 'Memory Service']) {
    expect(screen.getByText(heading)).toBeInTheDocument()
  }
  for (const n of ['01', '02', '03', '04']) {
    expect(screen.getByText(n)).toBeInTheDocument()
  }
  // the Memory Service is EXTERNAL — it is not numbered with the cockpit cards
  expect(screen.queryByText('05')).not.toBeInTheDocument()
})

test('each card states what the component actually does', () => {
  render(<SystemView />)
  expect(screen.getByTestId('card-graph-runner')).toHaveTextContent('refine loops · retry ≤ 2')
  expect(screen.getByTestId('card-forge')).toHaveTextContent('skill library: create · import · validate')
  expect(screen.getByTestId('card-registry')).toHaveTextContent('typed contracts in / out')
  expect(screen.getByTestId('card-timeline')).toHaveTextContent('attempt comparison · replay')
  expect(screen.getByTestId('card-memory')).toHaveTextContent('recall: standard / deep')
})

test('the execution rail names the headless agent CLIs truthfully', () => {
  render(<SystemView />)
  expect(screen.getByTestId('system-execution')).toHaveTextContent('execution — headless CLI')
  expect(screen.getByTestId('system-execution')).toHaveTextContent(
    'isolated copy of the selected project',
  )
  expect(screen.getByTestId('system-execution')).toHaveTextContent('uncommitted included')
  expect(screen.getByTestId('system-execution')).toHaveTextContent('original not mutated')
  expect(screen.getByTestId('system-execution')).not.toHaveTextContent('Seatbelt')
  for (const cli of ['zcode', 'codex', 'grok', 'claude', 'gemini']) {
    expect(screen.getByTestId(`cli-${cli}`)).toHaveTextContent(cli)
  }
})

test('the hierarchy matches the system: cockpit boundary, external memory, adjacent Orca', () => {
  render(<SystemView />)
  expect(screen.getByText('Ultra Ralph — cockpit')).toBeInTheDocument()
  // memory is an external system: the recall/obs exchange crosses the boundary
  expect(screen.getByTestId('memory-exchange')).toHaveTextContent('recall →')
  expect(screen.getByTestId('memory-exchange')).toHaveTextContent('← obs')
  expect(screen.getByTestId('card-memory')).toHaveTextContent('external')
  expect(screen.getByTestId('card-memory')).toHaveTextContent('V1 today: in-app mock service')
  // Orca is an adjacent tool, not claimed as built
  expect(screen.getByTestId('orca-panel')).toHaveTextContent('adjacent tool — open run here (P9)')
})

test('the closing principle is stated', () => {
  render(<SystemView />)
  expect(
    screen.getByText(/nodes = optimized agents: frozen prompt · tuned model · typed schema/),
  ).toBeInTheDocument()
  expect(screen.getByText(/efficiency lives in the contracts and in compiled, budgeted context/)).toBeInTheDocument()
})
