import { observer } from 'mobx-react-lite'
import { memoryStore } from '@/stores/memory-store'

const Section = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <div className="rounded-xl border bg-panel p-3">
    <div className="mb-2 text-[11px] uppercase tracking-[0.06em] text-muted-foreground">{title}</div>
    {children}
  </div>
)

/** Memory & Context screen (memory-context frame, P8): browse the memory
 *  service (spaces, recall, write path, dreaming) and the per-node context
 *  compiler preview with its budget breakdown. */
export const MemoryView = observer(function MemoryView() {
  const m = memoryStore

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="border-b px-3 py-2 text-[12px] font-semibold">
        MEMORY SERVICE — <span className="font-mono text-[11px] text-muted-foreground">{m.serviceUrl} (V1)</span>
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-2 gap-3 overflow-auto p-3">
        {/* Left half — memory service */}
        <div className="flex flex-col gap-3">
          <Section title="Spaces">
            <div className="flex flex-col gap-1 text-[12px]">
              {m.spaces.map((s) => (
                <div key={s.name} data-testid={`memory-space-${s.name.slice(1)}`} className="flex justify-between">
                  <span className="font-mono">{s.name}</span>
                  <span className="text-muted-foreground">{s.units.toLocaleString('en-US')} units</span>
                </div>
              ))}
            </div>
          </Section>
          <Section title="Recall">
            <div className="mb-2 flex gap-2">
              {m.recallModes.map((mode) => (
                <button
                  key={mode}
                  data-testid={`recall-mode-${mode}`}
                  onClick={() => m.setRecallMode(mode)}
                  className={`rounded-full border px-2 py-0.5 text-[10px] uppercase tracking-wide ${
                    m.recallMode === mode ? 'border-accent-ink text-accent-ink' : 'text-muted-foreground'
                  }`}
                >
                  {mode}
                </button>
              ))}
            </div>
            <p className="text-[11px] text-muted-foreground">ranking: blocks → units → conflicts marked.</p>
            <p className="text-[11px] text-muted-foreground">projections: SQL truth · qdrant mirror · BM25 + dense.</p>
          </Section>
          <Section title="Write path">
            <div className="flex items-center gap-1 text-[12px]">
              {m.writePath.map((step, i) => (
                <span key={step} className="flex items-center gap-1">
                  {i > 0 && <span className="text-muted-foreground">→</span>}
                  <span className="rounded border px-1.5 py-0.5">{step}</span>
                </span>
              ))}
            </div>
            <p className="mt-2 text-[11px] text-muted-foreground">1,204 runs captured · encrypted · redacted search</p>
          </Section>
          <Section title="Dreaming">
            <p className="text-[12px]">{m.dreamProposals.length} proposals queued</p>
            {m.dreamSummary.map((d) => (
              <p key={d.kind} className="text-[11px] text-muted-foreground">
                · {d.count} {d.kind}{d.count > 1 ? 's' : ''} — {d.detail}
              </p>
            ))}
            <p className="text-[11px] text-muted-foreground">human review before promote</p>
          </Section>
          <div className="rounded-xl border border-status-green/40 bg-status-green/5 p-3 text-[12px]">
            blocks — trusted caller context · applied before any recalled memory
          </div>
        </div>

        {/* Right half — context compiler */}
        <div className="flex min-h-0 flex-col gap-3">
          <div className="rounded-xl border bg-panel p-3">
            <div className="text-[13px] font-semibold">Context compiler — node: {m.compiledNode}</div>
            <div className="mt-1 inline-flex rounded-full border border-accent-ink px-2 py-0.5 text-[10px] uppercase tracking-wide text-accent-ink">
              {m.compiledAgent}
            </div>
          </div>
          <Section title="Spaces">
            <div className="flex flex-wrap gap-1">
              {m.spaces.map((s) => (
                <span key={s.name} className="rounded-full border px-2 py-0.5 text-[10px]">
                  {s.name}
                </span>
              ))}
            </div>
          </Section>
          <Section title="Mode">
            <div data-testid="memory-mode" className="flex gap-2">
              {m.recallModes.map((mode) => (
                <button
                  key={mode}
                  data-testid={`memory-mode-${mode}`}
                  onClick={() => m.setRecallMode(mode)}
                  className={`rounded-full border px-2 py-0.5 text-[10px] uppercase tracking-wide ${
                    m.recallMode === mode ? 'border-accent-ink text-accent-ink' : 'text-muted-foreground'
                  }`}
                >
                  {mode}
                </button>
              ))}
            </div>
          </Section>
          <Section title={`Budget — total ${m.budget.toLocaleString('en-US')} tok`}>
            <span data-testid="memory-budget-total">{m.budget.toLocaleString('en-US')} tok</span>
            <div className="mb-2 mt-1 flex h-3 w-full overflow-hidden rounded-full">
              {m.budgetBreakdown.map((b) => (
                <div
                  key={b.name}
                  data-testid={`memory-budget-${b.name}`}
                  style={{
                    width: `${(b.tokens / m.budget) * 100}%`,
                    background:
                      b.name === 'blocks' ? 'var(--status-green)' : b.name === 'recall' ? 'var(--primary)' : b.name === 'upstream' ? 'var(--status-orange)' : 'var(--muted)',
                  }}
                />
              ))}
            </div>
            <div className="flex flex-col gap-0.5 text-[11px] text-muted-foreground">
              {m.budgetBreakdown.map((b) => (
                <span key={b.name}>
                  {b.name} {b.tokens.toLocaleString('en-US')} — {b.note}
                </span>
              ))}
            </div>
          </Section>
          <Section title="Rules">
            <div data-testid="memory-rules" className="font-mono text-[11px]">
              {m.rules.map((r) => (
                <div key={r}>· {r}</div>
              ))}
            </div>
          </Section>
          <Section title="Preview">
            <div data-testid="memory-preview" className="font-mono text-[11px]">
              {m.preview.map((u) => (
                <div key={u.id}>
                  [{u.id}] {u.text} {u.score !== 1 && u.score.toFixed ? u.score.toFixed(2) : ''}
                </div>
              ))}
              <div className="mt-1 text-muted-foreground">
                — {m.usedTokens.toLocaleString('en-US')} / {m.budget.toLocaleString('en-US')} tok · 0 conflicts
              </div>
            </div>
          </Section>
        </div>
      </div>
    </div>
  )
})
