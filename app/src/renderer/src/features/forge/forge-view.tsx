import { observer } from 'mobx-react-lite'
import { useState } from 'react'
import { forgeStore } from '@/stores/forge-store'
import { graphStore } from '@/stores/graph-store'
import { LibrarySurface } from './library-surface'
import { ForgePipeline } from './forge-pipeline'
import { TokenMeter } from '@/components/meter/token-meter'
import { Button } from '@/components/ui/button'

/** Forge screen (forge + library-attach frames): the LIBRARY surface
 *  (search/sources/results/batch-attach) and the ATTACH & DRY RUN workbench
 *  (per-node skills, budget meter, compiled-prompt preview). */
export const ForgeView = observer(function ForgeView() {
  const [surface, setSurface] = useState<'library' | 'forge' | 'pipeline'>('library')
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null)
  const [budgetInput, setBudgetInput] = useState('2000')
  const [task, setTask] = useState('Summarize the brief for platform engineers.')

  const nodes = graphStore.nodesList
  const nodeId = selectedNodeId ?? nodes[0]?.id ?? null
  const attachments = nodeId ? (forgeStore.attachments[nodeId] ?? []) : []
  const meter = nodeId ? forgeStore.meterFor(nodeId) : { used: 0, budget: 2_000, within: true }
  const compiled = nodeId ? forgeStore.compileForNode(nodeId, task) : null

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Forge pipeline strip (forge frame) */}
      <div data-testid="forge-pipeline" className="flex items-center gap-2 border-b px-3 py-2">
        <span className="text-[13px] font-semibold">Forge</span>
        <span className="text-[11px] text-muted-foreground">skills · agent cards → dry run</span>
        <span className="ml-4 flex items-center gap-1">
          {['Sources', 'Distiller', 'Draft', 'Eval', 'Registry'].map((stage, i) => (
            <span key={stage} className="flex items-center gap-1">
              {i > 0 && <span className="text-muted-foreground">→</span>}
              <span
                data-testid={`pipeline-stage-${stage.toLowerCase()}`}
                className="rounded-full border px-2 py-0.5 text-[10px] uppercase tracking-wide text-muted-foreground"
              >
                {stage}
              </span>
            </span>
          ))}
        </span>
        <span className="ml-auto flex rounded-md border">
          <button
            data-testid="surface-pipeline"
            onClick={() => setSurface('pipeline')}
            className={`px-2 py-1 text-[11px] ${surface === 'pipeline' ? 'bg-accent-soft text-accent-ink' : 'text-muted-foreground'}`}
          >
            Pipeline
          </button>
          <button
            data-testid="surface-library"
            onClick={() => setSurface('library')}
            className={`px-2 py-1 text-[11px] ${surface === 'library' ? 'bg-accent-soft text-accent-ink' : 'text-muted-foreground'}`}
          >
            Library
          </button>
          <button
            data-testid="surface-forge"
            onClick={() => setSurface('forge')}
            className={`px-2 py-1 text-[11px] ${surface === 'forge' ? 'bg-accent-soft text-accent-ink' : 'text-muted-foreground'}`}
          >
            Attach &amp; dry run
          </button>
        </span>
      </div>

      <div className="flex min-h-0 flex-1">
        {surface === 'pipeline' ? (
          <ForgePipeline />
        ) : surface === 'library' ? (
          <LibrarySurface nodeId={nodeId} onNodeChange={setSelectedNodeId} />
        ) : (
          <>
            {/* ATTACH workbench + budget meter */}
            <div className="flex min-w-0 flex-1 flex-col">
              <div className="flex items-center gap-2 border-b px-3 py-2">
                <span className="text-[11px] uppercase tracking-[0.06em] text-muted-foreground">Node</span>
                <select
                  data-testid="attach-node-select"
                  value={nodeId ?? ''}
                  onChange={(e) => setSelectedNodeId(e.target.value)}
                  className="rounded-md border bg-transparent px-2 py-1 text-[12px]"
                >
                  {nodes.length === 0 && <option value="">(no nodes — build a graph first)</option>}
                  {nodes.map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.label}
                    </option>
                  ))}
                </select>
                <span className="ml-auto text-[11px] text-muted-foreground">
                  {nodeId ? `attached skills of ${nodeId}` : 'attach skills per node'}
                </span>
              </div>
              <div className="min-h-0 flex-1 overflow-auto p-3">
                {nodeId && (
                  <div data-testid="attached-skills" className="flex flex-col gap-2">
                    {attachments.map((a) => {
                      const skill = forgeStore.skills.find((s) => s.id === a.skillId)
                      return (
                        <div key={a.skillId} data-testid={`attached-${a.skillId}`} className="flex items-center gap-2 rounded-md border px-2 py-1 text-[12px]">
                          <span className="min-w-0 flex-1 truncate">{skill?.name ?? a.skillId}</span>
                          <select
                            data-testid={`attach-mode-${a.skillId}`}
                            value={a.mode}
                            onChange={(e) => forgeStore.setMode(nodeId, a.skillId, e.target.value as 'pinned' | 'available')}
                            className="rounded border bg-transparent px-1 py-0.5 text-[11px]"
                          >
                            <option value="pinned">pinned</option>
                            <option value="available">available</option>
                          </select>
                          <Button size="sm" variant="ghost" data-testid={`detach-${a.skillId}`} onClick={() => forgeStore.detach(nodeId, a.skillId)}>
                            ✕
                          </Button>
                        </div>
                      )
                    })}
                    {attachments.length === 0 && (
                      <p className="text-[12px] text-muted-foreground">No skills attached to this node yet.</p>
                    )}
                    <div className="mt-1 flex flex-wrap gap-2">
                      {forgeStore.skills
                        .filter((s) => !attachments.some((a) => a.skillId === s.id))
                        .map((s) => (
                          <Button
                            key={s.id}
                            size="sm"
                            variant="secondary"
                            data-testid={`attach-skill-${s.id}`}
                            onClick={() => nodeId && forgeStore.attach(nodeId, s.id, 'pinned')}
                          >
                            + {s.name}
                          </Button>
                        ))}
                    </div>
                  </div>
                )}
              </div>
              {forgeStore.lastError !== '' && (
                <p data-testid="forge-error" className="px-3 pb-2 text-[12px] text-status-red">
                  {forgeStore.lastError}
                </p>
              )}
              <div className="border-t p-3">
                <div className="mb-1 text-[11px] text-muted-foreground">Budget meter</div>
                <div className="mb-2 flex items-center gap-2">
                  <input
                    data-testid="budget-input"
                    type="number"
                    min={50}
                    max={100000}
                    value={budgetInput}
                    onChange={(e) => setBudgetInput(e.target.value)}
                    className="w-24 rounded-md border bg-transparent px-2 py-1 font-mono text-[11px]"
                  />
                  <Button
                    size="sm"
                    variant="secondary"
                    data-testid="budget-set"
                    onClick={() => nodeId && forgeStore.setBudget(nodeId, Number(budgetInput))}
                  >
                    Set budget
                  </Button>
                </div>
                <TokenMeter used={meter.used} budget={meter.budget} />
              </div>

              {/* DRY RUN preview (inv.row16) */}
              <div className="flex min-h-0 flex-1 flex-col border-t">
                <div className="border-b px-3 py-2 text-[11px] uppercase tracking-[0.06em] text-muted-foreground">
                  Dry run — compiled prompt
                </div>
                <div className="p-3">
                  <textarea
                    data-testid="dryrun-task"
                    value={task}
                    onChange={(e) => setTask(e.target.value)}
                    rows={2}
                    className="w-full rounded-md border bg-transparent px-2 py-1 font-mono text-[11px]"
                  />
                </div>
                <div data-testid="dryrun-output" className="min-h-0 flex-1 overflow-auto px-3 pb-3">
                  {compiled?.sections.map((section) => (
                    <div
                      key={section.name}
                      data-testid={`dryrun-section-${(section.key ?? section.name).replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`}
                      className="mb-2 rounded-md border p-2"
                    >
                      <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                        <span className="uppercase tracking-wide">{section.name}</span>
                        <span className="font-mono">{section.tokens} tok{section.truncated ? ' · truncated' : ''}</span>
                      </div>
                      <pre className="mt-1 whitespace-pre-wrap font-mono text-[11px]">{section.text}</pre>
                    </div>
                  ))}
                  {compiled && (
                    <>
                      <pre data-testid="dryrun-prompttext" className="whitespace-pre-wrap rounded-md border bg-muted/40 p-2 font-mono text-[11px]">
                        {compiled.promptText}
                      </pre>
                      <span data-testid="dryrun-total" className="font-mono text-[11px] text-muted-foreground">
                        {compiled.totalTokens} / {compiled.budgetTokens} tok · {compiled.withinBudget ? 'within budget' : 'OVER BUDGET'}
                      </span>
                    </>
                  )}
                </div>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  )
})
