import { observer } from 'mobx-react-lite'
import { projectStore } from '@/stores/project-store'

/** Basename of prefs.open.graphFile, or "No graph". Not local React state. */
export const GraphFileName = observer(function GraphFileName() {
  return (
    <span data-testid="titlebar-filename" className="truncate text-[12px] text-muted-foreground">
      {projectStore.graphLabel}
    </span>
  )
})
