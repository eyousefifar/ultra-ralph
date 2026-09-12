import { render, screen } from '@testing-library/react'
import { MergeDiff } from './merge-diff'

describe('MergeDiff', () => {
  it('renders a side-by-side merge of the base prompt and the proposal', () => {
    const { unmount } = render(<MergeDiff baseText="version seven" proposedText="version eight" />)
    expect(screen.getByTestId('merge-diff')).toBeInTheDocument()
    expect(document.querySelector('.cm-mergeView')).not.toBeNull()
    expect(screen.getByTestId('merge-diff').textContent).toContain('version seven')
    expect(screen.getByTestId('merge-diff').textContent).toContain('version eight')
    unmount()
  })
})
