import { useEffect } from 'react'
import { observer } from 'mobx-react-lite'
import { graphStore } from '@/stores/graph-store'
import { GraphCanvas } from '../../components/canvas/graph-canvas'
import { InspectorPanel } from '../../components/canvas/inspector-panel'
import { bindGraphKeys } from '../../components/canvas/graph-keys'
import { Button } from '@/components/ui/button'

export const GraphView = observer(function GraphView() {
  useEffect(() => bindGraphKeys(), [])
  return (
    <div className="flex h-full">
      <div className="relative flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-2 border-b px-3 py-2">
          <Button size="sm" data-testid="add-agent" onClick={() => graphStore.addNode()}>
            + Agent
          </Button>
          <span data-testid="graph-count" className="font-mono text-[11px] text-muted-foreground">
            {graphStore.nodes.size}
          </span>
          {graphStore.lastError !== '' && (
            <span
              data-testid="graph-error"
              title={graphStore.lastError}
              aria-live="polite"
              className="min-w-0 flex-1 truncate text-[12px] text-destructive"
            >
              {graphStore.lastError}
            </span>
          )}
          <span data-testid="graph-version" className="ml-auto font-mono text-[11px] text-muted-foreground">
            v{graphStore.version}
          </span>
        </div>
        <div className="min-h-0 flex-1">
          <GraphCanvas />
        </div>
      </div>
      <InspectorPanel />
    </div>
  )
})
