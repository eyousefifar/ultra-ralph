import { TABS, type TabId } from './tab-ids'

const COPY: Record<TabId, { title: string; body: string }> = {
  graph: { title: 'No graph yet', body: 'Create a node to start composing the run.' },
  timeline: { title: 'No run yet', body: 'Run the graph to see live events here.' },
  execution: { title: 'No harness running', body: 'Start a live run to watch each agent node work in its own terminal.' },
  forge: { title: 'No skills yet', body: 'Import or create a skill, then attach it to nodes.' },
  studio: { title: 'No prompts yet', body: 'Open a node to version and patch its prompt.' },
  memory: { title: 'No context yet', body: 'Add memory sources to compile node context.' },
  system: { title: 'System shape', body: 'The architecture of the cockpit, compiled from the platform docs.' },
}

export function EmptyState({ surface }: { surface: TabId }) {
  const copy = COPY[surface]
  const label = TABS.find((tab) => tab.id === surface)?.label ?? surface
  return (
    <div
      data-testid="empty-state"
      className="flex h-full flex-col items-center justify-center gap-1.5 px-8 text-center"
    >
      <p className="text-[11px] uppercase tracking-[0.06em] text-muted-foreground">{label}</p>
      <h3 className="text-[15px] font-semibold text-foreground">{copy.title}</h3>
      <p className="max-w-xs text-[13px] text-muted-foreground">{copy.body}</p>
    </div>
  )
}
