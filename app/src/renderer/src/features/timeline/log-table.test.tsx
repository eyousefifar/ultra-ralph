import { createRef } from 'react'
import { render } from '@testing-library/react'
import { LogTable } from './log-table'
import type { LogLineT } from '@/stores/run-store'

function line(seq: number, text: string): LogLineT {
  return { runId: 'run-t', seq, at: 1725300000000 + seq, type: 'node-log', nodeId: 'node-a', level: 'info', line: text }
}

describe('LogTable', () => {
  it('renders a virtualized window of log lines, never the full stream', () => {
    const realWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')
    const realHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get: () => 800 })
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => 500 })
    const follow = createRef<boolean>() as React.MutableRefObject<boolean>
    follow.current = true
    const lines = Array.from({ length: 200 }, (_, i) => line(i + 1, `line-${i + 1}`))
    render(<LogTable lines={lines} followTailRef={follow} />)
    const rows = document.querySelectorAll('[data-testid="timeline-row"]')
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.length).toBeLessThan(60)
    expect(rows[0]).toHaveAttribute('data-seq', '1')
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', realWidth!)
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', realHeight!)
  })
})
