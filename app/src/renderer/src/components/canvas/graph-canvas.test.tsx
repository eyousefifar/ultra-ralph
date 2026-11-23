import { render, screen } from '@testing-library/react'
import { GraphCanvas } from './graph-canvas'
import { graphStore } from '@/stores/graph-store'
import { runStore } from '@/stores/run-store'

describe('GraphCanvas', () => {
  it('renders an agent card, its filename, and a minimap', () => {
    graphStore.loadGraph({
      nodes: [
        {
          id: 'node-spec',
          kind: 'agent',
          agent: 'zcode',
          label: 'Spec',
          md: 'spec.md',
          purpose: 'Write the brief.',
          position: { x: 40, y: 40 },
        },
      ],
      edges: [],
    })
    runStore.nodeStatus['node-spec'] = 'ok'
    render(
      <div style={{ width: 800, height: 600 }}>
        <GraphCanvas />
      </div>,
    )
    expect(screen.getByTestId('graph-canvas')).toBeInTheDocument()
    expect(screen.getByTestId('node-card-node-spec')).toHaveTextContent('Spec')
    expect(screen.getByTestId('node-purpose-node-spec')).toHaveTextContent('Write the brief.')
    expect(screen.getByTestId('node-file-node-spec')).toHaveTextContent('spec.md')
    expect(screen.getByTestId('node-pip-node-spec')).toHaveAttribute('data-status', 'ok')
    expect(screen.getByTestId('handle-src-node-spec')).toBeInTheDocument()
    expect(screen.queryByTestId('add-reduce')).not.toBeInTheDocument()
    expect(document.querySelector('.react-flow__minimap')).not.toBeNull()
    delete runStore.nodeStatus['node-spec']
  })
})
