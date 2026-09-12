import { render, screen } from '@testing-library/react'
import { TokenMeter } from './token-meter'

describe('TokenMeter', () => {
  it('shows used over budget tokens while the compile is within cap', () => {
    render(<TokenMeter used={400} budget={2000} />)
    expect(screen.getByTestId('budget-meter')).toHaveTextContent('400 / 2000 tok')
    expect(screen.getByTestId('budget-meter')).not.toHaveTextContent('OVER')
    expect(screen.getByTestId('budget-meter-bar')).toHaveStyle({ width: '20%' })
  })

  it('marks OVER and fills the bar when the compile exceeds the cap', () => {
    render(<TokenMeter used={2500} budget={2000} />)
    expect(screen.getByTestId('budget-meter')).toHaveTextContent('2500 / 2000 tok · OVER')
    expect(screen.getByTestId('budget-meter-bar')).toHaveStyle({ width: '100%' })
    expect(screen.getByTestId('budget-meter-bar')).toHaveClass('bg-status-red')
  })
})
