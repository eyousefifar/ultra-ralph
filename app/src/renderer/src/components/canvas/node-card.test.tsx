import { render, screen } from '@testing-library/react'
import { NodeCard } from './node-card'

describe('NodeCard', () => {
  it('shows the node label and harness chip for an agent node', () => {
    render(<NodeCard nodeId="node-spec" label="Spec" agent="zcode" reduce={false} />)
    expect(screen.getByTestId('node-card-node-spec')).toHaveTextContent('Spec')
    expect(screen.getByTestId('node-harness-node-spec')).toHaveTextContent('zcode')
  })

  it('marks a reduce node instead of a harness chip', () => {
    render(<NodeCard nodeId="node-merge" label="Merge" agent={null} reduce />)
    expect(screen.getByTestId('node-card-node-merge')).toHaveAttribute('data-reduce', 'true')
    expect(screen.getByTestId('node-harness-node-merge')).toHaveTextContent('reduce')
  })
})
