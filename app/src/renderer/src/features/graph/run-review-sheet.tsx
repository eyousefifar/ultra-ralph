import { observer } from 'mobx-react-lite'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'

// Frame 3 — Run Review: the blocking pre-run sheet. The run starts only after
// this review. Every line is TRUTHFUL to the engine (outcome-1 image review):
// the graph was compiled at review and confirmation runs that artifact; the
// refine budget (retry ≤ 2) is enforced; per-node workspaces are isolated
// copies of the selected project (uncommitted included); the original project
// is not mutated; a retained diff is kept at settle and apply is explicit.
// Temporary-directory isolation is not a Seatbelt sandbox. The fs sandbox and
// node-time publish approval are NOT in this build (P9). What IS implemented:
// review-time write approval — gated graphs start only after the operator
// approves this run's writes — and the host refuses a cwd whose realpath
// is outside the node workspace.

export interface RunReviewSheetProps {
  graphLabel: string
  graphVersion: number
  cards: string[]
  nodeBudgets: Record<string, number>
  /** Check edges authored on the canvas — the eval gates the engine enforces. */
  gates: number
  /** Live CLIs configured (vs scripted mock playback). */
  live: boolean
  /** Context-pack lines: per-node budget inspection. */
  packs: string[]
  /** Truthful checkpoint capability note (mock fixtures today). */
  checkpointNote: string
  /** Live compiled node prompts; mock reviews stay scripted playback. */
  compiled?: string[]
  onConfirm: () => void
  onCancel: () => void
}

/** Harness pricing is not fetchable (no catalog channel exposes it), so the
 *  footer states the AUTHORED token budget — a real, checkable limit — and
 *  never an invented dollar figure. */
function budgetLabel(totalTokens: number): string {
  if (totalTokens >= 1000) {
    const k = totalTokens / 1000
    return `${Number.isInteger(k) ? k : k.toFixed(1)}k`
  }
  return String(totalTokens)
}

const SectionCard = ({ title, testid, children }: { title: string; testid?: string; children: React.ReactNode }) => (
  <div className="rounded-lg border bg-background/60 p-3" data-testid={testid}>
    <div className="mb-1 text-[11px] uppercase tracking-[0.06em] text-muted-foreground">{title}</div>
    {children}
  </div>
)

export const RunReviewSheet = observer(function RunReviewSheet({
  graphLabel,
  graphVersion,
  cards,
  nodeBudgets,
  gates,
  live,
  packs,
  checkpointNote,
  compiled = [],
  onConfirm,
  onCancel,
}: RunReviewSheetProps) {
  const nodeCount = cards.length
  const totalBudget = Object.values(nodeBudgets).reduce((sum, n) => sum + n, 0)
  // Interactive live runs cannot produce checker verdicts yet — the host
  // refuses them, so the review blocks the confirm early (truthful UI).
  const liveGatesUnsupported = live && gates > 0
  // Review-time approval: the operator confirms the REVIEWED run before the
  // control unlocks. Conveyed to the run host with the start request.
  const [approved, setApproved] = useState(false)
  useEffect(() => {
    setApproved(false)
  }, [graphLabel, graphVersion])
  const confirmEnabled = !liveGatesUnsupported && (gates === 0 || approved)

  // esc to cancel — the review is blocking until confirmed or escaped
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onCancel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel])

  return (
    <div data-testid="run-review" className="absolute inset-0 z-40 flex items-center justify-center">
      {/* dimmed canvas behind the modal (true black dim works in BOTH themes) */}
      <div className="absolute inset-0 bg-black/40" aria-hidden />
      <div
        role="dialog"
        aria-label="Run review"
        className="relative flex max-h-[94%] w-[980px] min-h-[78%] max-w-[94%] flex-col overflow-auto rounded-xl border border-border bg-card p-6 shadow-xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <span className="text-[16px] font-semibold">
                Run review — {graphLabel} · v{graphVersion}
              </span>
              <span data-testid="run-review-blocking" className="rounded-full border border-status-orange px-2 py-0.5 text-[10px] uppercase tracking-wide text-status-orange">
                blocking
              </span>
            </div>
            <div className="text-[11px] text-muted-foreground">the run starts only after this review</div>
          </div>
        </div>

        <div className="mt-4 grid flex-1 grid-cols-2 gap-4">
          {/* column A */}
          <div className="flex flex-col gap-3">
            <SectionCard title="cards · frozen at review" testid="run-review-cards">
              <div className="flex flex-col gap-0.5 font-mono text-[12px]">
                {cards.map((card) => (
                  <span key={card}>{card}</span>
                ))}
              </div>
            </SectionCard>

            <SectionCard title="tool rights" testid="run-review-rights">
              <div className="flex flex-col gap-0.5 font-mono text-[12px]">
                {live ? (
                  <>
                    <span>interactive: each harness runs in a live terminal (Execution tab)</span>
                    <span>answer the harness's questions by typing into its terminal</span>
                    <span>output protocol: every node writes its final answer to ultra-output.md</span>
                    <span>runs in the node workspace (cwd) — an isolated copy of the project</span>
                  </>
                ) : (
                  <span>no tools — scripted playback</span>
                )}
              </div>
            </SectionCard>

            <SectionCard title="limits · workspaces" testid="run-review-limits">
              <div className="font-mono text-[12px]">
                context ≤ budget per node · retry ≤ 2 · isolated copy of the selected project (uncommitted included); original not mutated; retained diff; apply is explicit
              </div>
            </SectionCard>

            <SectionCard title="context packs" testid="run-review-context-packs">
              <div className="flex flex-col gap-0.5 font-mono text-[11px]">
                {packs.map((pack) => (
                  <span key={pack}>{pack}</span>
                ))}
              </div>
            </SectionCard>

            <SectionCard title="compiled input" testid="run-review-compiled">
              <div className="flex max-h-40 flex-col gap-0.5 overflow-auto font-mono text-[11px] whitespace-pre-wrap">
                {live
                  ? compiled.map((text, i) => <span key={i}>{text}</span>)
                  : <span>scripted fixture playback</span>}
              </div>
            </SectionCard>
          </div>

          {/* column B */}
          <div className="flex flex-col gap-3">
            <SectionCard title="checks" testid="run-review-checks">
              <div className="flex flex-wrap gap-1.5">
                <span className="rounded-full bg-status-green px-2 py-0.5 text-[11px]">graph ok — compiled at review</span>
                <span className="rounded-full border border-border px-2 py-0.5 text-[11px]">
                  {live ? 'cli routes — verified per node at confirm' : 'mock fixture ready'}
                </span>
              </div>
            </SectionCard>

            <SectionCard title="write gate" testid="run-review-write-gate">
              <div className="rounded-md border border-status-orange bg-status-orange/10 p-2.5 text-[12px]">
                {liveGatesUnsupported ? (
                  <div data-testid="run-review-gates-refused">
                    {gates} checker gate{gates > 1 ? 's' : ''} authored — interactive live runs do not
                    support gates yet. Remove the gates or run a mock fixture.
                  </div>
                ) : gates > 0 ? (
                  <>
                    <div>
                      {gates} checker gate{gates > 1 ? 's' : ''} authored: downstream nodes run only after the checker passes
                    </div>
                    <div className="mt-1 text-[11px] text-muted-foreground">rubric ≥ threshold · else retry ≤ 2, then blocked</div>
                  </>
                ) : (
                  <div>no gates authored: nodes run unconditionally</div>
                )}
                <div className="mt-1.5 text-[11px] text-muted-foreground">
                  fs sandbox: P9 — CLI keeps user authority · node-time publish approval: P9
                </div>
              </div>
              {gates > 0 && !liveGatesUnsupported && (
                <label data-testid="run-review-approval" className="mt-2 flex items-center gap-2 text-[12px]">
                  <input
                    type="checkbox"
                    data-testid="run-review-approve-writes"
                    checked={approved}
                    onChange={(e) => setApproved(e.target.checked)}
                  />
                  review complete — approve this run (conveyed to the run host)
                </label>
              )}
            </SectionCard>

            <SectionCard title="on failure" testid="run-review-on-failure">
              <div className="text-[12px] text-muted-foreground">stop · retry ≤ 2 per node</div>
              <div className="mt-1 text-[11px] text-muted-foreground">{checkpointNote}</div>
            </SectionCard>
          </div>
        </div>

        <div className="mt-auto flex items-center gap-3 border-t pt-4">
          <Button size="sm" variant="secondary" data-testid="run-review-cancel" onClick={onCancel}>
            Cancel
          </Button>
          <Button
            size="sm"
            data-testid="run-review-confirm"
            disabled={!confirmEnabled}
            onClick={onConfirm}
          >
            Run {nodeCount} nodes{totalBudget > 0 ? ` · ≤ ${budgetLabel(totalBudget)} tok budget` : ''}
          </Button>
          {liveGatesUnsupported && (
            <span data-testid="run-review-gates-hint" className="text-[11px] text-status-orange">
              interactive runs refuse gates
            </span>
          )}
          {gates > 0 && !liveGatesUnsupported && !approved && (
            <span data-testid="run-review-approval-hint" className="text-[11px] text-status-orange">
              approve the reviewed run to enable Run
            </span>
          )}
          <span className="ml-auto text-[11px] text-muted-foreground">esc to cancel</span>
        </div>
      </div>
    </div>
  )
})
