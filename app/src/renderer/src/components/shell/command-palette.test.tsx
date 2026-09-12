import { fireEvent, render, screen } from '@testing-library/react'
import { CommandPalette } from './command-palette'

describe('CommandPalette', () => {
  it('opens on Meta+K and navigates when a surface is chosen', () => {
    const onNavigate = vi.fn()
    render(<CommandPalette onNavigate={onNavigate} />)
    expect(screen.queryByTestId('command-palette-input')).not.toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'k', metaKey: true })
    expect(screen.getByTestId('command-palette-input')).toBeVisible()
    fireEvent.click(screen.getByTestId('palette-studio'))
    expect(onNavigate).toHaveBeenCalledWith('studio')
  })
})
