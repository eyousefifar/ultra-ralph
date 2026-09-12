import { render, screen } from '@testing-library/react'
import { EdgeLabel } from './edge-label'

describe('EdgeLabel', () => {
  it('renders the edge kind as the visible label', () => {
    render(<EdgeLabel kind="field-map" />)
    expect(screen.getByTestId('edge-label')).toHaveTextContent('field-map')
  })

  it('appends gate copy when the check edge carries a verdict', () => {
    render(<EdgeLabel kind="check" extra="6/8 ✗" />)
    expect(screen.getByTestId('edge-label')).toHaveTextContent('check · 6/8 ✗')
  })
})
