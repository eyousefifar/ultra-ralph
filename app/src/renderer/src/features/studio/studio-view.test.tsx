import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { graphStore } from '@/stores/graph-store'
import { StudioView } from './studio-view'

describe('StudioView package mode', () => {
  beforeEach(() => {
    graphStore.nodes.clear()
    graphStore.edges.clear()
    graphStore.order = []
    graphStore.selectedNodeIds = []
    graphStore.selectedEdgeIds = []
  })

  it('switches to the workflow package view and back', () => {
    render(<StudioView />)
    expect(screen.getByText('Add an agent on the graph to edit it here.')).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('studio-mode-workflows'))
    expect(screen.getByTestId('package-view')).toBeInTheDocument()
    expect(screen.getByText(/No package open/)).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('studio-mode-agent'))
    expect(screen.getByText('Add an agent on the graph to edit it here.')).toBeInTheDocument()
  })
})
