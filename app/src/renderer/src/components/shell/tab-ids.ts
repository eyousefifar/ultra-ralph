export const TABS = [
  { id: 'graph', label: 'Graph' },
  { id: 'timeline', label: 'Timeline' },
  { id: 'execution', label: 'Execution' },
  { id: 'forge', label: 'Forge' },
  { id: 'studio', label: 'Studio' },
  { id: 'memory', label: 'Memory' },
  { id: 'system', label: 'System' },
] as const

export type TabId = (typeof TABS)[number]['id']

/** The title bar shows the five RUN surfaces (design chrome shot); the System
 *  Shape docs screen is reached from the icon rail (P8 outcome-1 review). */
export const TITLE_TABS = TABS.filter((tab) => tab.id !== 'system')
