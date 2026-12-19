import { TABS, type TabId } from './tab-ids'

const COPY: Record<TabId, { title: string; body: string }> = {
  chat: { title: 'No chat yet', body: 'Describe a flow and Chat lays the agents on this graph.' },
  graph: {
    title: 'Empty canvas',
    body: 'Add an agent. Each one is a markdown file. Drag from one agent to another and they are registered in the flow.',
  },
  timeline: { title: 'No run yet', body: 'Run the graph to see live events here.' },
  execution: { title: 'No harness running', body: 'Start a live run to watch each agent node work in its own terminal.' },
  studio: { title: 'No prompts yet', body: 'Open a node to version and patch its prompt.' },
  memory: { title: 'No context yet', body: 'Add memory sources to compile node context.' },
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
      <p className="max-w-[360px] text-[13px] text-muted-foreground">{copy.body}</p>
    </div>
  )
}
