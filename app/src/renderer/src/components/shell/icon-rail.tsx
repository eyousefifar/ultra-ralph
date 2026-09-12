import { TABS, type TabId } from './tab-ids'
import { cn } from '@/lib/utils'
import { Glyph } from './rail-glyph'

interface IconRailProps {
  active: TabId
  onNavigate: (tab: TabId) => void
}

// 56px rail under the titlebar's left edge (design/themes.md + reference shots):
// open vertical cadence (~64px pitch) starting near the top, active glyph on an
// accent-soft tile, inactive muted.
export function IconRail({ active, onNavigate }: IconRailProps) {
  return (
    <nav
      data-testid="icon-rail"
      aria-label="Surfaces"
      className="flex w-14 shrink-0 flex-col items-center gap-2 border-r bg-secondary pb-4 pt-[15px]"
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
            'relative rounded-lg p-[11px] transition-colors',
            active === tab.id
              ? 'border border-border bg-accent-soft text-accent-ink'
              : 'border border-transparent text-muted-foreground hover:text-foreground',
          )}
        >
          {active === tab.id && (
            // Active item carries a flush-left accent bar (per the reference shots).
            <span
              aria-hidden
              className="absolute -left-2 top-1/2 h-5 w-1 -translate-y-1/2 rounded-r-full bg-accent-ink"
            />
          )}
          <Glyph id={tab.id} />
        </button>
      ))}
    </nav>
  )
}
