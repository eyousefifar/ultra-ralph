import { observer } from 'mobx-react-lite'
import { useState } from 'react'
import { forgeStore } from '@/stores/forge-store'
import { graphStore } from '@/stores/graph-store'
import { Button } from '@/components/ui/button'

const SOURCES = [
  { name: 'skills.sh (remote)', detail: '1,204 skills' },
  { name: 'app docs — memory vault', detail: '86 files' },
  { name: 'memory blocks', detail: '312 units' },
  { name: 'registry cards', detail: '24 agents' },
]

export interface LibrarySurfaceProps {
  nodeId: string | null
  onNodeChange: (nodeId: string) => void
}

/** LIBRARY surface (library-attach frame, inv.row14): Sources sidebar, search +
 *  results, add/import forms, and batch-attach to the picked node. */
export const LibrarySurface = observer(function LibrarySurface({ nodeId, onNodeChange }: LibrarySurfaceProps) {
  const [search, setSearch] = useState('')
  const [selectedResultIds, setSelectedResultIds] = useState<string[]>([])
  const [newName, setNewName] = useState('')
  const [newContent, setNewContent] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [importDir, setImportDir] = useState('')

  const nodes = graphStore.nodesList
  const attachments = nodeId ? (forgeStore.attachments[nodeId] ?? []) : []
  const results = forgeStore.skills.filter((s) => s.name.toLowerCase().includes(search.toLowerCase()))

  const toggleResult = (id: string): void => {
    setSelectedResultIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]))
  }

  const batchAttach = (): void => {
    if (!nodeId) return
    for (const id of selectedResultIds) {
      if (!attachments.some((a) => a.skillId === id)) forgeStore.attach(nodeId, id, 'available')
    }
    setSelectedResultIds([])
  }

  return (
    <>
      <aside className="flex w-60 shrink-0 flex-col border-r">
        <div className="border-b px-3 py-2 text-[11px] uppercase tracking-[0.06em] text-muted-foreground">Sources</div>
        <div className="flex flex-col gap-1 px-3 py-2 text-[12px]">
          {SOURCES.map((source) => (
            <span key={source.name} className="flex justify-between">
              <span className="truncate">{source.name}</span>
              <span className="text-muted-foreground">{source.detail}</span>
            </span>
          ))}
        </div>
        <div className="border-t px-3 py-2 text-[11px] uppercase tracking-[0.06em] text-muted-foreground">
          Add to library
        </div>
        <div className="flex flex-col gap-2 p-3 pt-2">
          <input
            data-testid="library-skill-name"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="skill name"
            className="w-full rounded-md border bg-transparent px-2 py-1 text-[12px]"
          />
          <textarea
            data-testid="library-skill-content"
            value={newContent}
            onChange={(e) => setNewContent(e.target.value)}
            placeholder="skill content (markdown)"
            rows={3}
            className="w-full rounded-md border bg-transparent px-2 py-1 font-mono text-[11px]"
          />
          <Button
            size="sm"
            data-testid="library-add"
            onClick={() => {
              // the form clears ONLY on a successful mutation (P7 review r7) —
              // a rejected edit keeps the user's draft and the visible error
              if (editingId) {
                if (forgeStore.updateSkill(editingId, { name: newName, content: newContent })) {
                  setEditingId(null)
                  setNewName('')
                  setNewContent('')
                }
              } else if (forgeStore.addSkill({ name: newName, content: newContent })) {
                setNewName('')
                setNewContent('')
              }
            }}
          >
            {editingId ? 'Update skill' : 'Add skill'}
          </Button>
        </div>
        <div className="mt-auto border-t p-3">
          <input
            data-testid="library-import-dir"
            value={importDir}
            onChange={(e) => setImportDir(e.target.value)}
            placeholder="path to a folder of .md skills"
            className="mb-2 w-full rounded-md border bg-transparent px-2 py-1 text-[11px]"
          />
          <Button
            size="sm"
            variant="secondary"
            data-testid="library-import"
            onClick={() => {
              void forgeStore.importFromDir(importDir)
              setImportDir('')
            }}
          >
            Import folder (read-only)
          </Button>
          {forgeStore.lastImport && forgeStore.lastImport.rejected.length > 0 && (
            <div data-testid="import-rejects" className="mt-2 text-[11px] text-status-red">
              {forgeStore.lastImport.rejected.map((r) => (
                <div key={`${r.name}:${r.reason}`}>
                  {r.name}: {r.reason}
                </div>
              ))}
            </div>
          )}
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <div className="border-b px-3 py-2">
          <input
            data-testid="library-search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="search all information — skills, docs, memory…"
            className="w-full rounded-md border bg-transparent px-2 py-1 text-[12px]"
          />
        </div>
        <div data-testid="library-list" className="min-h-0 flex-1 overflow-auto px-3 py-2">
          {results.map((skill) => (
            <div
              key={skill.id}
              data-testid={`library-skill-${skill.id}`}
              data-selected={selectedResultIds.includes(skill.id)}
              onClick={() => toggleResult(skill.id)}
              className={`flex cursor-pointer items-center gap-2 rounded px-1 py-1 text-[12px] ${
                selectedResultIds.includes(skill.id) ? 'bg-accent-soft' : ''
              }`}
            >
              <span className="min-w-0 flex-1 truncate">{skill.name}</span>
              <span className="font-mono text-[11px] text-muted-foreground">{skill.tokens} tok</span>
              <Button
                size="sm"
                variant="ghost"
                data-testid={`library-edit-${skill.id}`}
                onClick={(e) => {
                  e.stopPropagation()
                  setEditingId(skill.id)
                  setNewName(skill.name)
                  setNewContent(skill.content)
                }}
              >
                edit
              </Button>
              <Button
                size="sm"
                variant="ghost"
                data-testid={`library-remove-${skill.id}`}
                onClick={(e) => {
                  e.stopPropagation()
                  forgeStore.removeSkill(skill.id)
                  // stale local state: selection and edit mode follow the skill
                  setSelectedResultIds((ids) => ids.filter((x) => x !== skill.id))
                  if (editingId === skill.id) setEditingId(null)
                }}
              >
                ✕
              </Button>
            </div>
          ))}
          {results.length === 0 && (
            <p className="text-[12px] text-muted-foreground">Library empty — add or import skills.</p>
          )}
        </div>
        {forgeStore.lastError !== '' && (
          <p data-testid="forge-error" className="px-3 pb-2 text-[12px] text-status-red">
            {forgeStore.lastError}
          </p>
        )}
      </div>

      <aside className="flex w-72 shrink-0 flex-col border-l">
        <div className="border-b px-3 py-2 text-[11px] uppercase tracking-[0.06em] text-muted-foreground">Batch attach</div>
        <div className="flex flex-col gap-2 p-3">
          <div className="text-[11px] text-muted-foreground">Target node</div>
          <select
            data-testid="attach-node-select"
            value={nodeId ?? ''}
            onChange={(e) => onNodeChange(e.target.value)}
            className="rounded-md border bg-transparent px-2 py-1 text-[12px]"
          >
            {nodes.length === 0 && <option value="">(no nodes — build a graph first)</option>}
            {nodes.map((n) => (
              <option key={n.id} value={n.id}>
                {n.label}
              </option>
            ))}
          </select>
          <Button size="sm" data-testid="batch-attach" disabled={selectedResultIds.length === 0 || !nodeId} onClick={batchAttach}>
            Attach {selectedResultIds.length} selected →
          </Button>
          {selectedResultIds.length === 0 && (
            <p className="text-[11px] text-muted-foreground">Select results on the left, then batch-attach them to the node.</p>
          )}
        </div>
      </aside>
    </>
  )
})
