import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { InspectorPanel } from './inspector-panel'
import { graphStore, type GraphEdgeModel, type GraphNodeModel } from '../../stores/graph-store'
import { modelsStore } from '../../stores/models-store'
import { promptStore } from '../../stores/prompt-store'
import { compiledAuthoredGraph } from '../../stores/live-graph'

const node: GraphNodeModel = {
  id: 'node-spec',
  kind: 'agent',
  agent: 'zcode',
  label: 'Spec',
  model: '',
  position: { x: 0, y: 0 },
  inputs: [{ id: 'in', kind: 'json' }],
  output: { id: 'out', kind: 'json' },
}

const edge: GraphEdgeModel = {
  id: 'edge-1',
  source: 'node-a',
  sourcePort: 'out',
  target: 'node-b',
  targetPort: 'in',
  kind: 'field-map',
  fieldMap: { summary: 'body' },
  onTheWire: 'json → json',
  runStatus: 'ok',
}

describe('InspectorPanel', () => {
  it('is empty when nothing is selected', () => {
    render(<InspectorPanel node={null} edge={null} />)
    expect(screen.getByTestId('inspector-empty')).toBeInTheDocument()
  })

  it('shows the selected node with kind, agent and ports', () => {
    render(<InspectorPanel node={node} edge={null} />)
    expect(screen.getByTestId('inspector-title')).toHaveTextContent('Spec')
    expect(screen.getByTestId('inspector-kind')).toHaveTextContent('agent · zcode')
    expect(screen.getByTestId('inspector-ports')).toHaveTextContent(/json/)
  })

  it('shows the selected edge with TYPE, ON THE WIRE and run history', () => {
    render(<InspectorPanel node={null} edge={edge} />)
    expect(screen.getByTestId('inspector-type')).toHaveTextContent('field-map')
    expect(screen.getByTestId('inspector-wire')).toHaveTextContent('json → json')
    expect(screen.getByTestId('inspector-history')).toHaveTextContent('ok')
  })

  it('model is a fetched choice list; choosing one updates the store and compiled graph', async () => {
    modelsStore.resetForTest()
    // The harness catalog arrives through the config bridge (run-host fetch).
    window.ultra = {
      ...(window.ultra ?? {}),
      config: {
        liveConfig: async () => ({ available: true }),
        models: async () => ({ models: [{ id: 'UNIQUE_MODEL_OMEGA', displayName: 'Omega', isDefault: true }, { id: 'model-two' }] }),
      },
    } as typeof window.ultra
    graphStore.loadGraph({ nodes: [], edges: [] })
    const id = graphStore.addNode({
      kind: 'agent',
      agent: 'zcode',
      label: 'Spec',
      inputs: [{ id: 'in', kind: 'json' }],
      output: { id: 'out', kind: 'json' },
    }) as string
    const storeNode = graphStore.node(id)!
    render(<InspectorPanel node={storeNode} edge={null} />)

    const modelSelect = screen.getByTestId('inspector-model')
    expect(modelSelect.tagName).toBe('SELECT')
    expect(screen.getByTestId('inspector-agent')).toBeInTheDocument()

    // fetched options replace free text; "" = harness default
    await waitFor(() => expect(screen.getByText(/Omega/).closest('option')).toBeTruthy())
    const values = [...(modelSelect as HTMLSelectElement).querySelectorAll('option')].map((o) => o.value)
    expect(values).toContain('')
    expect(values).toContain('UNIQUE_MODEL_OMEGA')

    fireEvent.change(modelSelect, { target: { value: 'UNIQUE_MODEL_OMEGA' } })
    expect(graphStore.node(id)?.model).toBe('UNIQUE_MODEL_OMEGA')

    fireEvent.change(screen.getByTestId('inspector-agent'), { target: { value: 'claude' } })
    expect(graphStore.node(id)?.agent).toBe('claude')

    const compiled = compiledAuthoredGraph(() => {})
    expect(compiled).not.toBeNull()
    const compiledNode = (compiled!.graph as { nodes: Array<{ id: string; model?: string }> }).nodes.find(
      (n) => n.id === id,
    )
    expect(compiledNode?.model).toBe('UNIQUE_MODEL_OMEGA')
  })

  it('shows inspector-prompt-ref as a select of frozen versions; changing it pins the ref', () => {
    promptStore.resetForTest()
    graphStore.loadGraph({ nodes: [], edges: [] })
    const id = graphStore.addNode({
      kind: 'agent',
      agent: 'zcode',
      label: 'Spec',
      inputs: [{ id: 'in', kind: 'json' }],
      output: { id: 'out', kind: 'json' },
    }) as string
    const storeNode = graphStore.node(id)!
    render(<InspectorPanel node={storeNode} edge={null} />)

    const select = screen.getByTestId('inspector-prompt-ref')
    expect(select.tagName).toBe('SELECT')
    const options = [...select.querySelectorAll('option')].map((o) => o.value)
    expect(options).toContain('5')
    expect(options).toContain('6')
    expect(options).not.toContain('7')
    expect(options).not.toContain('4')
    expect(screen.queryByTestId('__ultraTest')).not.toBeInTheDocument()

    fireEvent.change(select, { target: { value: '5' } })
    const frozen = promptStore.versions.find((v) => v.version === 5)
    expect(frozen?.label).toBe('frozen')
    expect(graphStore.node(id)?.promptRef).toEqual({ version: 5, hash: frozen!.hash })
    promptStore.resetForTest()
  })
})
