import { render, screen } from '@testing-library/react'
import { GraphCanvas } from './graph-canvas'
import { graphStore } from '@/stores/graph-store'

describe('GraphCanvas', () => {
  it('renders node cards for store nodes and a minimap', () => {
    graphStore.loadGraph({
      nodes: [
        {
          id: 'node-spec',
          kind: 'agent',
          agent: 'zcode',
          label: 'Spec',
          position: { x: 40, y: 40 },
          inputs: [],
          output: { id: 'out', kind: 'json' },
        },
      ],
      edges: [],
    })
    render(
      <div style={{ width: 800, height: 600 }}>
        <GraphCanvas onNodesChange={() => {}} onEdgesChange={() => {}} />
      </div>,
    )
    expect(screen.getByTestId('graph-canvas')).toBeInTheDocument()
    expect(screen.getByTestId('node-card-node-spec')).toHaveTextContent('Spec')
    expect(document.querySelector('.react-flow__minimap')).not.toBeNull()
  })
})
