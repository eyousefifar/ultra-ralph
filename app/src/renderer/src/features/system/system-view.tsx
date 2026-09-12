interface Card {
  num: string
  id: string
  heading: string
  points: string[]
}

// Frame 8 — System Shape: a spatial architecture diagram, per the design shot.
// Hierarchy: Ultra Ralph is a BOUNDARY containing the runner/forge/registry/
// timeline cards; the (external, unnumbered) Memory Service exchanges
// recall/observations across the boundary; execution is the headless CLI rail
// with the five provider nodes; Orca is an ADJACENT cockpit (dashed). Every
// line is truthful to the shipped build (outcome-1 image review).

const CARDS: Card[] = [
  {
    num: '01',
    id: 'graph-runner',
    heading: 'Graph Runner',
    points: ['topological execution order', 'refine loops · retry ≤ 2', 'replay from certified checkpoints'],
  },
  {
    num: '02',
    id: 'forge',
    heading: 'Forge',
    points: ['skill library: create · import · validate', 'attach pinned / available per node', 'compile → budgeted prompt (dry-run)'],
  },
  {
    num: '03',
    id: 'registry',
    heading: 'Registry',
    points: ['prompt versions v1…vN', 'content-hashed prompt text', 'typed contracts in / out'],
  },
  {
    num: '04',
    id: 'timeline',
    heading: 'Timeline UI',
    points: ['runs · payloads · live log', 'attempt comparison · replay', 'open run in Orca (P9)'],
  },
]

const EXECUTION_CLIS = ['zcode', 'codex', 'grok', 'claude', 'gemini']

const PRINCIPLE_1 =
  'nodes = optimized agents: frozen prompt · tuned model · typed schema.'
const PRINCIPLE_2 =
  'the graph is plumbing — efficiency lives in the contracts and in compiled, budgeted context.'

const Arrow = ({ label }: { label: string }) => (
  <div className="flex items-center gap-1 font-mono text-[10px] text-muted-foreground">
    <span className="inline-block h-px w-6 bg-muted-foreground" aria-hidden />
    <span>{label}</span>
  </div>
)

export function SystemView() {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="border-b px-3 py-2 text-[12px] font-semibold">
        ULTRA RALPH — <span className="font-mono text-[11px] text-muted-foreground">system shape</span>
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-4">
        <p className="mb-3 text-[12px] text-muted-foreground">
          typed graph runner over coding-agent CLIs · context compiled from memory
        </p>

        <div className="flex min-h-[560px] flex-col gap-3">
          <div className="flex flex-1 gap-3">
            {/* Ultra Ralph boundary: the cockpit's own components (01-04) */}
            <div className="flex flex-1 flex-col rounded-xl border-2 border-accent-ink p-4">
              <div className="mb-3 flex items-baseline gap-2">
                <span className="text-[15px] font-semibold">Ultra Ralph — cockpit</span>
                <span className="font-mono text-[10px] text-muted-foreground">electron main + utilityProcess run host</span>
              </div>
              <div className="grid flex-1 grid-cols-2 gap-3">
                {CARDS.map((card) => (
                  <div
                    key={card.id}
                    data-testid={`card-${card.id}`}
                    className="rounded-xl border bg-card p-4"
                  >
                    <div className="mb-1.5 flex items-baseline gap-2">
                      <span className="font-mono text-[18px] text-muted-foreground">{card.num}</span>
                      <span className="text-[14px] font-semibold">{card.heading}</span>
                    </div>
                    <div className="flex flex-col gap-1 text-[12px] text-muted-foreground">
                      {card.points.map((point) => (
                        <span key={point}>{point}</span>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* recall / observation exchange across the boundary */}
            <div data-testid="memory-exchange" className="flex flex-col justify-center gap-3 py-6">
              <Arrow label="recall →" />
              <Arrow label="← obs" />
              <Arrow label="recall →" />
              <Arrow label="← obs" />
            </div>

            {/* external system: Memory Service */}
            <div className="flex w-72 flex-col">
              <div data-testid="card-memory" className="flex flex-1 flex-col rounded-xl border-2 border-dashed p-4">
                <div className="mb-1.5">
                  <span className="text-[14px] font-semibold">Memory Service</span>
                  <span className="ml-2 font-mono text-[10px] uppercase tracking-wide text-muted-foreground">external</span>
                </div>
                <div className="flex flex-col gap-1 text-[12px] text-muted-foreground">
                  <span>spaces · blocks · units</span>
                  <span>recall: standard / deep</span>
                  <span>fact-write pipeline</span>
                  <span>activity · dreaming</span>
                </div>
                <div className="mt-auto rounded-md border bg-card p-2 text-[11px] text-muted-foreground">
                  your vault spec → V1 HTTP API
                  <br />
                  V1 today: in-app mock service
                </div>
              </div>

              {/* adjacent cockpit, dashed like the design's Orca adjacency */}
              <div data-testid="orca-panel" className="mt-3 rounded-xl border border-dashed bg-card p-4">
                <div className="text-[14px] font-semibold">Orca — interactive cockpit</div>
                <div className="mt-1 text-[12px] text-muted-foreground">worktrees · terminals · diffs · human debugging of any node run</div>
                <div className="mt-2 font-mono text-[10px] text-muted-foreground">adjacent tool — open run here (P9)</div>
              </div>
            </div>
          </div>

          {/* execution rail */}
          <div data-testid="system-execution" className="rounded-xl border-2 border-accent-ink p-4">
            <div className="mb-2 flex items-baseline gap-3">
              <span className="text-[14px] font-semibold">execution — headless CLI (-p · --json)</span>
              <span className="text-[11px] text-muted-foreground">isolated copy of the selected project · uncommitted included · original not mutated</span>
            </div>
            <div className="flex items-center gap-2">
              {EXECUTION_CLIS.map((cli, i) => (
                <div key={cli} className="flex items-center gap-2">
                  {i > 0 && <span className="text-muted-foreground">···</span>}
                  <span data-testid={`cli-${cli}`} className="rounded-md border bg-card px-3 py-1.5 font-mono text-[12px]">
                    {cli}
                  </span>
                </div>
              ))}
              <span className="ml-3 text-[11px] text-muted-foreground">one CLI per node · sequential · isolated copy per node · cleaned at settle</span>
            </div>
          </div>

          <div className="rounded-xl border bg-card p-3 text-[13px]">
            {PRINCIPLE_1}
            <br />
            <span className="text-muted-foreground">{PRINCIPLE_2}</span>
          </div>
        </div>
      </div>
    </div>
  )
}
