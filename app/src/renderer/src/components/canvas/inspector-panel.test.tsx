import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { InspectorPanel, EDGE_SENTENCE } from './inspector-panel'
import { graphStore } from '../../stores/graph-store'

beforeEach(() => {
  graphStore.loadGraph({ nodes: [], edges: [] })
})

describe('InspectorPanel', () => {
  it('lists every other agent under Registered with, not only neighbors', () => {
    const a = graphStore.addNode({ label: 'Alpha' })!
    const b = graphStore.addNode({ label: 'Beta' })!
    const c = graphStore.addNode({ label: 'Gamma' })!
    graphStore.connect(a, b)
    graphStore.select([c], [])
    render(<InspectorPanel />)
    const registered = screen.getByTestId('inspector-registered')
    expect(registered).toHaveTextContent('Alpha')
    expect(registered).toHaveTextContent('Beta')
    expect(registered).not.toHaveTextContent('Gamma')
    expect(screen.getByTestId('inspector-agent')).toBeInTheDocument()
    expect(screen.queryByTestId('inspector-multi')).not.toBeInTheDocument()
  })

  it('shows the fixed sentence for one edge', () => {
    const a = graphStore.addNode({ label: 'Alpha' })!
    const b = graphStore.addNode({ label: 'Beta' })!
    const edge = graphStore.connect(a, b)!
    graphStore.select([], [edge])
    render(<InspectorPanel />)
    expect(screen.getByTestId('inspector-edge-copy')).toHaveTextContent(EDGE_SENTENCE)
    expect(screen.getByText('Alpha → Beta')).toBeInTheDocument()
    expect(screen.queryByTestId('inspector-agent')).not.toBeInTheDocument()
  })

  it('uses the multi inspector when two agents are selected', () => {
    const a = graphStore.addNode({ label: 'Alpha' })!
    const b = graphStore.addNode({ label: 'Beta' })!
    graphStore.select([a, b], [])
    render(<InspectorPanel />)
    expect(screen.getByTestId('inspector-multi')).toHaveTextContent('2 agents · 0 connections')
    expect(screen.queryByTestId('inspector-agent')).not.toBeInTheDocument()
  })

  it('commits a purpose edit on blur as one history entry', () => {
    const id = graphStore.addNode({ label: 'Alpha', purpose: 'Old.' })!
    graphStore.select([id], [])
    render(<InspectorPanel />)
    const input = screen.getByTestId('inspector-purpose')
    fireEvent.change(input, { target: { value: 'New purpose.' } })
    expect(graphStore.node(id)?.purpose).toBe('Old.')
    fireEvent.blur(input)
    expect(graphStore.node(id)?.purpose).toBe('New purpose.')
    graphStore.undo()
    expect(graphStore.node(id)?.purpose).toBe('Old.')
  })

  it('says no other agents when the canvas has one card', () => {
    const id = graphStore.addNode({ label: 'Only' })!
    graphStore.select([id], [])
    render(<InspectorPanel />)
    expect(screen.getByTestId('inspector-registered')).toHaveTextContent('No other agents.')
  })
})
