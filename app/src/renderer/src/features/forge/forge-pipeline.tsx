const SOURCES = [
  { name: 'skills.sh', detail: '1,204 remote skills · read-only', count: '1204' },
  { name: 'app docs', detail: 'memory vault · 86 files', count: '86' },
  { name: 'memory blocks', detail: '312 units · recall ranked', count: '312' },
]

const REGISTRY = [
  { name: 'Changelog Writer', version: 'v3', state: 'frozen' as const },
  { name: 'Release Notes', version: 'v5', state: 'frozen' as const },
  { name: 'API Diff Summarizer', version: 'v2', state: 'frozen' as const },
]

/** Forge pipeline (forge frame): five stations from skill sources to the
 *  registry, with the eval gate as the hero that blocks a failing card. */
export function ForgePipeline() {
  return (
    <div data-testid="forge-pipeline-canvas" className="flex min-h-0 flex-1 flex-col overflow-auto p-4">
      <div className="mb-3 flex items-center justify-between">
        <div>
          <h1 className="text-[20px] font-semibold tracking-tight">Forge pipeline</h1>
          <p className="text-[12px] text-muted-foreground">skills + docs → draft card → eval gate → registry</p>
        </div>
        <span className="rounded-full border bg-secondary px-2 py-0.5 text-[10px] text-status-red">blocked · 18/20</span>
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-5 gap-3">
        <section data-testid="pipeline-station-sources" className="flex flex-col rounded-xl border bg-secondary p-3">
          <header className="mb-3 flex items-center justify-between text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            <span>Skill Sources</span>
            <span className="font-mono text-[10px] text-[color:var(--text-3)]">01</span>
          </header>
          <div className="flex flex-col gap-2">
            {SOURCES.map((s) => (
              <div key={s.name} className="rounded-lg border bg-card p-2">
                <div className="flex items-center justify-between text-[12px] font-medium">
                  <span>{s.name}</span>
                  <span className="rounded-full border bg-secondary px-1.5 font-mono text-[9px] text-muted-foreground">{s.count}</span>
                </div>
                <p className="mt-1 text-[10px] text-muted-foreground">{s.detail}</p>
              </div>
            ))}
          </div>
          <p className="mt-auto pt-2 font-mono text-[9px] text-[color:var(--text-3)]">① sources are read-only</p>
        </section>

        <section data-testid="pipeline-station-distiller" className="flex flex-col rounded-xl border border-accent-ink/40 bg-card p-3">
          <header className="mb-3 flex items-center justify-between text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            <span>Distiller</span>
            <span className="font-mono text-[10px] text-[color:var(--text-3)]">02</span>
          </header>
          <span className="mb-2 w-fit rounded-full border bg-muted px-2 py-0.5 text-[9px] uppercase tracking-wide text-muted-foreground">
            premade
          </span>
          <h2 className="text-[15px] font-semibold">Distiller</h2>
          <p className="mt-2 text-[11px] font-medium">skills + docs → draft card</p>
          <p className="mt-auto pt-2 font-mono text-[9px] text-[color:var(--text-3)]">② distiller is the only premade node</p>
        </section>

        <section data-testid="pipeline-station-draft" className="flex flex-col rounded-xl border bg-secondary p-3">
          <header className="mb-3 flex items-center justify-between text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            <span>Card Draft</span>
            <span className="font-mono text-[10px] text-[color:var(--text-3)]">03</span>
          </header>
          <h2 className="text-[15px] font-semibold">PDF Report Builder</h2>
          <span className="mt-2 w-fit rounded-full border bg-card px-2 py-0.5 text-[9px] text-accent-ink">opens in Studio →</span>
        </section>

        <section data-testid="pipeline-station-eval" className="flex flex-col rounded-xl border border-status-red/50 bg-card p-3">
          <header className="mb-3 flex items-center justify-between text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            <span>Eval Gate</span>
            <span className="font-mono text-[10px] text-[color:var(--text-3)]">04</span>
          </header>
          <div className="flex items-baseline gap-2">
            <span className="text-[11px] text-muted-foreground">pass bar</span>
            <span className="font-mono text-[13px]">20 / 20</span>
          </div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-[11px] text-muted-foreground">got</span>
            <span className="font-mono text-[15px] font-semibold text-status-red">18 / 20</span>
          </div>
          <div className="mt-2 flex gap-1">
            <span className="rounded-full border border-status-red px-2 py-0.5 text-[9px] text-status-red">18/20 — blocked</span>
            <span className="rounded-full border px-2 py-0.5 text-[9px] text-muted-foreground">2 fails</span>
          </div>
          <div className="mt-3 flex flex-col gap-1 text-[11px]">
            <div className="flex items-center justify-between rounded-md border px-2 py-1">
              <span>#7 · tables &gt; 10 pages</span>
              <span className="text-[9px] text-accent-ink">→ golden</span>
            </div>
            <div className="flex items-center justify-between rounded-md border px-2 py-1">
              <span>#14 · scanned pdf</span>
              <span className="text-[9px] text-accent-ink">→ golden</span>
            </div>
          </div>
          <p className="mt-2 text-[10px] text-status-red">blocked · fix prompt · retry evals</p>
        </section>

        <section data-testid="pipeline-station-registry" className="flex flex-col rounded-xl border bg-secondary p-3">
          <header className="mb-3 flex items-center justify-between text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            <span>Registry</span>
            <span className="font-mono text-[10px] text-[color:var(--text-3)]">05</span>
          </header>
          <div className="flex flex-col gap-1">
            {REGISTRY.map((r) => (
              <div key={r.name} className="flex items-center justify-between rounded-md border bg-card px-2 py-1 text-[11px]">
                <span>{r.name}</span>
                <span className="font-mono text-[10px] text-muted-foreground">{r.version} · {r.state}</span>
              </div>
            ))}
            <div
              data-testid="pipeline-blocked-card"
              className="mt-1 rounded-md border border-dashed border-status-red/60 px-2 py-1 text-[11px] text-muted-foreground"
            >
              <div className="flex items-center justify-between">
                <span>PDF Report Builder</span>
                <span className="rounded-full border border-status-red px-1.5 text-[9px] text-status-red">blocked</span>
              </div>
              <p className="mt-1 text-[10px]">not released — pass bar 20/20</p>
            </div>
          </div>
          <p className="mt-auto pt-2 font-mono text-[9px] text-[color:var(--text-3)]">③ nothing enters the registry below the pass bar</p>
        </section>
      </div>
    </div>
  )
}
