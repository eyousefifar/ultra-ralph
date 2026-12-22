import { Search } from "lucide-react";
import { GraphFileName } from "./graph-file-name";
import { ProjectMenu } from "./project-menu";
import { StatusChips } from "./status-chips";
import { ThemeControl } from "./theme-control";
import { RunControl } from "./run-control";
import type { TabId } from "./tab-ids";

function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  const uaData = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData;
  const hint = uaData?.platform || navigator.platform || navigator.userAgent || "";
  return /mac/i.test(hint);
}

/** Product mark: a rounded badge with a looped "U" and a spark. */
function BrandMark() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden className="overflow-visible">
      <rect x="2" y="2" width="20" height="20" rx="6.5" stroke="currentColor" strokeWidth="1.4" opacity="0.28" />
      <path d="M7.4 7.4v5.1a4.6 4.6 0 0 0 9.2 0V7.4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      <path d="M16.9 16.3c1.1-.2 1.9-1 2.1-2.1" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      <circle cx="17.9" cy="6.2" r="1.3" fill="currentColor" />
    </svg>
  );
}

function Brand() {
  return (
    <>
      <span data-testid="titlebar-logo" className="flex shrink-0 items-center text-accent-ink">
        <BrandMark />
      </span>
      <span
        data-testid="titlebar-name"
        className="text-[13px] font-semibold tracking-[-0.01em] whitespace-nowrap text-foreground"
      >
        Ultra Ralph
      </span>
    </>
  );
}

function SearchButton() {
  return (
    <button
      type="button"
      data-testid="search-button"
      title="Jump to a surface"
      className="flex h-8 items-center gap-1.5 rounded-[8px] border border-transparent px-2 text-[12px] font-medium text-muted-foreground transition-colors hover:border-border hover:bg-surface-hover hover:text-foreground"
      onClick={() => window.dispatchEvent(new CustomEvent("ultra-open-palette"))}
    >
      <Search aria-hidden className="size-3.5" />
      <span>Search</span>
      <kbd className="ml-0.5 rounded-[5px] border border-border bg-secondary px-1.5 py-0.5 font-sans text-[10px] font-medium text-muted-foreground">
        ⌘K
      </kbd>
    </button>
  );
}

// 52px drag region. On macOS the traffic lights overlay a 76px left inset;
// Linux and Windows have no inset so the brand hugs the left edge. Controls
// are no-drag. This component does not call useTheme or read token/cost getters.
export function TitleBar({ onNavigate }: { onNavigate: (tab: TabId) => void }) {
  const mac = isMacPlatform();
  return (
    <header
      data-testid="titlebar"
      aria-label="Ultra Ralph"
      className={`drag-region relative flex h-[52px] shrink-0 items-center gap-3 border-b border-border bg-card pr-3 ${
        mac ? "pl-[76px]" : "pl-3.5"
      }`}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <Brand />
        <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-border" />
        <ProjectMenu />
        <GraphFileName />
      </div>
      <div className="no-drag ml-auto flex items-center gap-2">
        <SearchButton />
        <ThemeControl />
        <StatusChips />
        <RunControl onNavigate={onNavigate} />
      </div>
    </header>
  );
}
