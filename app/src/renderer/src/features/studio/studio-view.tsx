import { observer } from 'mobx-react-lite'
import { useState } from 'react'
import { promptStore } from '@/stores/prompt-store'
import { MergeDiff } from '@/components/prompt/merge-diff'
import { PromptEditor } from '@/components/prompt/prompt-editor'
import { countLines } from '@shared/prompt-studio/line-diff'
import { Button } from '@/components/ui/button'

const labelDot = (label: string): string =>
  label === 'draft' ? 'bg-status-yellow' : label === 'frozen' ? 'bg-status-green' : 'bg-muted-foreground'

const FILES = [
  { name: 'agent.md', selected: true },
  { name: 'card.json', selected: false },
  { name: 'evals/', selected: false },
  { name: 'skills/', selected: false },
]

const ATTACHED_CONTEXT = [
  { name: 'skill: pdf', tokens: 410 },
  { name: 'ADR-0008', tokens: 220 },
  { name: 'block: tone', tokens: 96 },
]

const CONTEXT_CHIPS = ['agent.md §Procedure', 'skill: pdf', 'ADR-0008', '+ context']
const MODE_CHIPS = ['patch', 'ask', 'audit']

/** Studio screen (prompt-studio frame, inv.row11): FILES + ATTACHED CONTEXT
 *  sidebar, markdown editor with status strip and VERSIONS panel, and the AI
 *  patch panel. The prompt store owns versions and proposals. */
export const StudioView = observer(function StudioView() {
  const [instruction, setInstruction] = useState('')
  const versions = promptStore.versions
  const selected = promptStore.selectedVersion
  const selectedVersion = versions.find((v) => v.version === selected)
  const proposal = promptStore.proposal
  const patchRows = promptStore.diffRows
  const stats = promptStore.diffStats

  return (
    <div className="flex h-full min-h-0">
      {/* FILES + ATTACHED CONTEXT sidebar */}
      <aside className="flex w-60 shrink-0 flex-col border-r">
        <div className="border-b px-3 py-2 text-[11px] uppercase tracking-[0.06em] text-muted-foreground">Files</div>
        <div className="flex flex-col gap-1 px-3 py-2">
          {FILES.map((f) => (
            <span
              key={f.name}
              className={`rounded px-1 py-0.5 text-[12px] ${f.selected ? 'bg-accent-soft text-accent-ink' : 'text-muted-foreground'}`}
            >
              {f.name}
            </span>
          ))}
        </div>
        <div className="border-b px-3 py-2 text-[11px] uppercase tracking-[0.06em] text-muted-foreground">
          Attached context
        </div>
        <div className="flex flex-col gap-1 px-3 py-2 text-[12px]">
          {ATTACHED_CONTEXT.map((row) => (
            <span key={row.name} className="flex justify-between">
              <span>{row.name}</span>
              <span className="text-muted-foreground">{row.tokens} tok</span>
            </span>
          ))}
          <span className="mt-1 inline-flex w-fit rounded-full border px-2 py-0.5 text-[10px] text-muted-foreground">
            + from library
          </span>
        </div>
      </aside>

      {/* Editor column: toolbar, editor, status strip, VERSIONS */}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-3 border-b px-3 py-2 text-[12px] text-muted-foreground">
          <span className="font-medium">B</span>
          <span className="italic">I</span>
          <span className="font-mono">`</span>
          <span className="ml-2">agent.md</span>
        </div>
        {proposal ? (
          <MergeDiff baseText={promptStore.selectedText} proposedText={proposal.newText} />
        ) : (
          <PromptEditor text={promptStore.selectedText} />
        )}
        <div className="flex items-center gap-2 border-t px-3 py-2 text-[11px] text-muted-foreground">
          <span data-testid="prompt-status-strip" className="font-mono">
            agent.md · v{selected} · {countLines(promptStore.selectedText)} lines · hash {selectedVersion?.hash}
          </span>
          <span className="ml-auto rounded-full border border-status-yellow px-2 py-0.5 text-[10px] uppercase tracking-wide text-status-yellow">
            v{selected} · {selectedVersion?.label}
          </span>
          <span className="rounded-full border px-2 py-0.5 text-[10px] uppercase tracking-wide text-muted-foreground">
            history
          </span>
          <Button
            size="sm"
            data-testid="prompt-publish"
            disabled={selectedVersion?.label !== 'draft'}
            onClick={() => promptStore.freezeDraft()}
          >
            {`Publish → v${(versions.at(-1)?.version ?? 0) + 1}`}
          </Button>
        </div>
        {/* VERSIONS panel below the editor */}
        <div className="max-h-56 shrink-0 overflow-auto border-t">
          <div className="px-3 py-2 text-[11px] uppercase tracking-[0.06em] text-muted-foreground">Versions</div>
          <div data-testid="prompt-version-list" className="flex flex-col px-3 pb-2">
            {versions.map((v) => (
              <div key={v.version} className="flex items-center gap-2 text-[12px]">
                <button
                  data-testid={`prompt-version-${v.version}`}
                  onClick={() => promptStore.select(v.version)}
                  className={`flex flex-1 items-center gap-2 rounded px-1 py-1 text-left ${
                    v.version === selected ? 'bg-accent-soft' : ''
                  }`}
                >
                  <span className={`size-2 rounded-full ${labelDot(v.label)}`} />
                  <span className="font-mono">v{v.version}</span>
                  <span className="text-muted-foreground">· {v.label}</span>
                </button>
                {v.label !== 'draft' && (
                  <Button
                    size="sm"
                    variant="ghost"
                    data-testid={`prompt-restore-${v.version}`}
                    onClick={() => promptStore.restore(v.version)}
                  >
                    restore
                  </Button>
                )}
              </div>
            ))}
          </div>
          <p className="px-3 pb-2 text-[11px] text-muted-foreground">
            published versions are immutable hashes; restore copies into a new draft
          </p>
        </div>
      </div>

      {/* AI patch panel */}
      <aside className="flex w-80 shrink-0 flex-col border-l">
        <div className="flex flex-wrap gap-1 border-b px-3 py-2">
          {CONTEXT_CHIPS.map((chip) => (
            <span key={chip} className="rounded-full border px-2 py-0.5 text-[10px] text-muted-foreground">
              {chip}
            </span>
          ))}
        </div>
        {proposal ? (
          <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-auto p-3">
            {proposal.instruction && (
              <p className="ml-auto w-fit max-w-full rounded-md bg-accent-soft px-2 py-1 text-[12px]">
                {proposal.instruction}
              </p>
            )}
            <div data-testid="patch-diff" className="rounded-md border font-mono text-[11px]">
              {patchRows
                .filter((r) => r.kind !== 'same')
                .map((row, i) => (
                  <div
                    key={i}
                    data-kind={row.kind}
                    className={`whitespace-pre-wrap ${
                      row.kind === 'added'
                        ? 'bg-status-green/10 px-2 text-status-green'
                        : 'bg-status-red/10 px-2 text-status-red'
                    }`}
                  >
                    {row.kind === 'added' ? '+ ' : '- '}
                    {row.text}
                  </div>
                ))}
            </div>
            <span data-testid="diff-stats" className="font-mono text-[11px] text-muted-foreground">
              +{stats.added} / −{stats.removed} lines
            </span>
            <div className="flex gap-2">
              <Button size="sm" variant="secondary" data-testid="patch-reject" onClick={() => promptStore.reject()}>
                Reject
              </Button>
              <Button size="sm" data-testid="patch-accept" onClick={() => promptStore.accept()}>
                Accept
              </Button>
              <Button size="sm" variant="ghost" disabled>
                Edit
              </Button>
            </div>
            {(proposal.groundedIn?.length ?? 0) > 0 && (
              <div>
                <div className="text-[10px] uppercase tracking-[0.06em] text-muted-foreground">Grounded in</div>
                {proposal.groundedIn?.map((g) => (
                  <div key={g} className="text-[12px] text-muted-foreground">
                    · {g}
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="flex flex-1 items-center justify-center p-3 text-center text-[12px] text-muted-foreground">
            No pending patch — ask for one below.
          </div>
        )}
        {promptStore.lastError !== '' && (
          <p data-testid="studio-error" className="px-3 pb-2 text-[12px] text-status-red">
            {promptStore.lastError}
          </p>
        )}
        <div className="flex items-center gap-2 border-t p-3">
          <input
            data-testid="patch-instruction"
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
            placeholder="Ask for a patch…"
            maxLength={500}
            className="min-w-0 flex-1 rounded-md border bg-transparent px-2 py-1 text-[12px]"
          />
          <Button size="sm" data-testid="patch-generate" onClick={() => promptStore.requestPatch(instruction)}>
            Generate
          </Button>
        </div>
        <div className="flex gap-1 px-3 pb-3">
          {MODE_CHIPS.map((chip) => (
            <span key={chip} className="rounded-full border px-2 py-0.5 text-[10px] text-muted-foreground">
              {chip}
            </span>
          ))}
        </div>
      </aside>
    </div>
  )
})
