import { observer } from 'mobx-react-lite'
import { useTheme } from '@/components/theme-provider'
import { runStore } from '@/stores/run-store'
import { projectStore } from '@/stores/project-store'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { TITLE_TABS, type TabId } from './tab-ids'
import { ThemeControl } from './theme-control'
import { Glyph } from './rail-glyph'

interface TitleBarProps {
  active: TabId
  onNavigate: (tab: TabId) => void
}

// 52px bar per design/themes.md's shared skeleton. The bar drags the window
// (hiddenInset traffic lights overlay the left padding); every control opts out.
// The readout binds the run store (engine truth lands in P2's mock run).
export const TitleBar = observer(function TitleBar({ active, onNavigate }: TitleBarProps) {
  const { theme, setTheme } = useTheme()
  return (
    <header
      data-testid="titlebar"
      aria-label="Ultra Ralph"
      className="drag-region relative flex h-[52px] shrink-0 items-center border-b bg-background pl-[76px] pr-4"
    >
      <div className="flex items-center">
        <span data-testid="titlebar-logo" className="mr-6 text-accent-ink">
          <Glyph id="graph" />
        </span>
        <span data-testid="titlebar-name" className="text-[13px] font-semibold tracking-tight">Ultra Ralph</span>
        <span data-testid="titlebar-filename" className="ml-4 text-[11px] text-muted-foreground">content-pipeline.graph</span>
        <button
          type="button"
          data-testid="project-select"
          title={projectStore.path ?? 'Select a project directory'}
          className="no-drag ml-4 max-w-[12rem] truncate text-[11px] text-muted-foreground hover:text-foreground"
          onClick={() => void projectStore.select()}
        >
          {projectStore.label}
        </button>
      </div>

      <nav
        role="tablist"
        aria-label="Surfaces"
        className="no-drag absolute left-1/2 top-0 flex h-full -translate-x-1/2 items-stretch gap-9"
      >
        {TITLE_TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={active === tab.id}
            data-testid={`tab-${tab.id}`}
            onClick={() => onNavigate(tab.id)}
            className={cn(
              'relative text-[13px] transition-colors',
              active === tab.id
                ? 'font-medium text-accent-ink'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <span className="flex h-[51px] items-center">{tab.label}</span>
            {active === tab.id && (
              <span aria-hidden className="absolute inset-x-0 bottom-0 h-[2px] rounded-full bg-accent-ink" />
            )}
          </button>
        ))}
      </nav>

      <div className="no-drag ml-auto flex items-center gap-3">
        <ThemeControl choice={theme} onChoose={setTheme} />
        {runStore.updateNotice && (
          <span data-testid="update-notice" className="rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground">
            Update available
          </span>
        )}
        {/* M0: persistence-error is a dedicated channel — never painted as run-error. */}
        {runStore.persistenceError !== '' && (
          <span
            data-testid="persistence-error"
            title={runStore.persistenceError}
            className="max-w-[16rem] truncate rounded-full border border-status-red/50 px-2 py-0.5 text-xs text-status-red"
          >
            {runStore.persistenceError}
          </span>
        )}
        {runStore.settledStatus === 'cancelled' && runStore.errorMessage === '' && (
          <span
            data-testid="run-cancelled"
            className="rounded-full border border-status-orange/50 px-2 py-0.5 text-xs text-status-orange"
          >
            Cancelled
          </span>
        )}
        {runStore.errorMessage !== '' && (
          <span
            data-testid="start-error"
            title={runStore.errorMessage}
            className="max-w-[16rem] truncate rounded-full border border-status-red/50 px-2 py-0.5 text-xs text-status-red"
          >
            {runStore.errorMessage}
          </span>
        )}
        <span data-testid="readout" className="font-mono text-xs tabular-nums">
          <span data-testid="readout-tokens" className="text-muted-foreground">
            {runStore.tokensLabel} tok
          </span>
          <span data-testid="readout-sep" className="text-muted-foreground"> · </span>
          <span data-testid="readout-cost" className="text-foreground">
            ${runStore.costLabel}
          </span>
        </span>
        {runStore.running ? (
          <Button
            data-testid="cancel-run"
            size="sm"
            variant="secondary"
            className="rounded-full px-4"
            onClick={() => runStore.cancel()}
          >
            Cancel
          </Button>
        ) : (
          <Button
            data-testid="run-button"
            size="sm"
            disabled={!runStore.canRun}
            title={runStore.canRun ? 'Review the run, then start it' : 'No run mode available: enable mock harness or configure a live CLI'}
            className="rounded-full bg-status-green px-4 text-primary-foreground hover:bg-status-green/90 disabled:bg-status-green disabled:text-primary-foreground disabled:opacity-100"
            onClick={() => runStore.start()}
          >
            Run ▶
          </Button>
        )}
      </div>
    </header>
  )
})
