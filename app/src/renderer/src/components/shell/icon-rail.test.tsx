import { fireEvent, render, screen } from '@testing-library/react'
import { IconRail } from './icon-rail'

function renderRail() {
  const onNavigate = vi.fn()
  render(<IconRail active="timeline" onNavigate={onNavigate} />)
  return { onNavigate }
}

test('shows the six surface glyphs', () => {
  renderRail()
  for (const id of ['graph', 'timeline', 'forge', 'studio', 'memory', 'system']) {
    expect(screen.getByTestId(`rail-${id}`)).toHaveAccessibleName(
      id.charAt(0).toUpperCase() + id.slice(1),
    )
  }
})

test('marks the active surface and navigates on click', () => {
  const { onNavigate } = renderRail()
  expect(screen.getByTestId('rail-timeline')).toHaveAttribute('aria-current', 'true')
  expect(screen.getByTestId('rail-graph')).not.toHaveAttribute('aria-current')

  fireEvent.click(screen.getByTestId('rail-studio'))
  expect(onNavigate).toHaveBeenCalledWith('studio')
})
