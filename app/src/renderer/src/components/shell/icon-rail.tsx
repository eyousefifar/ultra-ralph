import { TABS, type TabId } from './tab-ids'
import { cn } from '@/lib/utils'
import { Glyph } from './rail-glyph'
import { ExecutionLiveDot } from './execution-live-dot'

interface IconRailProps {
  active: TabId
  onNavigate: (tab: TabId) => void
}

// 64px rail (design/ui `.rail`). Labels sit under the prototype glyphs.
// This component does not read the run store; the live dot is its own observer.
export function IconRail({ active, onNavigate }: IconRailProps) {
  return (
    <nav
      data-testid="icon-rail"
      aria-label="Surfaces"
      className="flex w-16 shrink-0 flex-col items-center gap-1 border-r bg-secondary py-2.5"
    >
      {TABS.map((tab) => (
        <button
          key={tab.id}
          type="button"
          aria-label={tab.label}
          aria-current={active === tab.id ? 'true' : undefined}
          data-testid={`rail-${tab.id}`}
          onClick={() => onNavigate(tab.id)}
          className={cn(
            'relative flex w-[52px] flex-col items-center gap-[3px] rounded-[10px] border px-0 pt-[7px] pb-[5px] text-[9px] transition-colors',
            active === tab.id
              ? 'border-border bg-accent-soft text-accent-ink'
              : 'border-transparent text-muted-foreground hover:text-foreground',
          )}
        >
          {active === tab.id && (
            <span
              aria-hidden
              className="absolute top-3 -left-1.5 h-4 w-[3px] rounded-r-full bg-accent-ink"
            />
          )}
          <Glyph id={tab.id} />
          <span aria-hidden>{tab.label}</span>
          {tab.id === 'execution' && <ExecutionLiveDot />}
        </button>
      ))}
    </nav>
  )
}
