import { Glyph } from './rail-glyph'
import { GraphFileName } from './graph-file-name'
import { ProjectMenu } from './project-menu'
import { StatusChips } from './status-chips'
import { ThemeControl } from './theme-control'
import { RunControl } from './run-control'
import type { TabId } from './tab-ids'

function Brand() {
  return (
    <>
      <span data-testid="titlebar-logo" className="text-accent-ink">
        <Glyph id="graph" />
      </span>
      <span data-testid="titlebar-name" className="text-[13px] font-semibold tracking-tight">
        Ultra Ralph
      </span>
    </>
  )
}

function SearchButton() {
  return (
    <button
      type="button"
      data-testid="search-button"
      title="Jump to a surface"
      className="rounded-md px-1.5 py-1 text-[12px] text-muted-foreground hover:bg-secondary hover:text-foreground"
      onClick={() => window.dispatchEvent(new CustomEvent('ultra-open-palette'))}
    >
      Search
      <kbd className="ml-1 rounded border px-1 font-mono text-[10px]">⌘K</kbd>
    </button>
  )
}

// 52px drag region. Traffic lights overlay the left inset. Controls are no-drag.
// This component does not call useTheme and does not read token or cost getters.
export function TitleBar({ onNavigate }: { onNavigate: (tab: TabId) => void }) {
  return (
    <header
      data-testid="titlebar"
      aria-label="Ultra Ralph"
      className="drag-region relative flex h-[52px] shrink-0 items-center gap-3 border-b bg-background pr-4 pl-[76px]"
    >
      <div className="flex min-w-0 items-center gap-3">
        <Brand />
        <GraphFileName />
        <ProjectMenu />
      </div>
      <div className="no-drag ml-auto flex items-center gap-2.5">
        <SearchButton />
        <ThemeControl />
        <StatusChips />
        <RunControl onNavigate={onNavigate} />
      </div>
    </header>
  )
}
