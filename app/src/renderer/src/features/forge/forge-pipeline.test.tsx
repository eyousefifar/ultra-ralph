import { render, screen } from '@testing-library/react'
import { ForgePipeline } from './forge-pipeline'

describe('ForgePipeline', () => {
  it('renders the five stations from sources through the blocked registry card', () => {
    render(<ForgePipeline />)
    expect(screen.getByTestId('pipeline-station-sources')).toHaveTextContent('skills.sh')
    expect(screen.getByTestId('pipeline-station-distiller')).toHaveTextContent('premade')
    expect(screen.getByTestId('pipeline-station-draft')).toHaveTextContent('PDF Report Builder')
    expect(screen.getByTestId('pipeline-station-eval')).toHaveTextContent('18 / 20')
    expect(screen.getByTestId('pipeline-station-eval')).toHaveTextContent('18/20 — blocked')
    expect(screen.getByTestId('pipeline-station-registry')).toHaveTextContent('Changelog Writer')
    expect(screen.getByTestId('pipeline-blocked-card')).toHaveTextContent('not released — pass bar 20/20')
  })
})
