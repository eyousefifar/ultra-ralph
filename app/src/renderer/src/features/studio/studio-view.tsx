import { useEffect, useState } from 'react'
import { observer } from 'mobx-react-lite'
import { PromptEditor } from '@/components/prompt/prompt-editor'
import { graphStore } from '@/stores/graph-store'
import { studioStore } from '@/stores/studio-store'
import { FileWindow } from './file-window'
import { FilesPanel } from './files-panel'
import { HarnessPane } from './harness-pane'
import { PackageView } from './package/package-view'

type StudioMode = 'agent' | 'workflows'

export const StudioView = observer(function StudioView() {
  const selected = graphStore.selectedNodeIds.find((id) => graphStore.nodes.has(id))
  const agentId = selected ?? graphStore.order[0] ?? ''
  const [mode, setMode] = useState<StudioMode>('agent')
  useEffect(() => {
    studioStore.focus(agentId)
  }, [agentId])

  const tokens = studioStore.meterTokens
  const [meter, setMeter] = useState('0 tok')
  useEffect(() => {
    const timer = setTimeout(() => setMeter(`${tokens.toLocaleString('en-US')} tok`), 150)
    return () => clearTimeout(timer)
  }, [tokens])

  if (mode === 'workflows') {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex items-center gap-2 border-b border-border px-3 py-2 text-[12px]">
          <button type="button" data-testid="studio-mode-agent" className="text-primary" onClick={() => setMode('agent')}>
            Agent
          </button>
          <span className="font-medium">Workflows</span>
        </div>
        <div className="min-h-0 flex-1">
          <PackageView />
        </div>
      </div>
    )
  }

  if (!agentId) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex items-center gap-2 border-b border-border px-3 py-2 text-[12px]">
          <span className="font-medium">Agent</span>
          <button type="button" data-testid="studio-mode-workflows" className="text-primary" onClick={() => setMode('workflows')}>
            Workflows
          </button>
        </div>
        <div className="flex flex-1 items-center justify-center text-[13px] text-muted-foreground">
          Add an agent on the graph to edit it here.
        </div>
      </div>
    )
  }

  const doc = studioStore.doc
  const row = doc?.selected
  const readOnly = row?.label !== 'draft'
  return (
    <div className="relative flex h-full min-h-0">
      <section className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-3 border-b border-border px-3 py-2 text-[12px]">
          <span className="font-medium">{graphStore.node(agentId)?.label}</span>
          <span className="text-muted-foreground">{graphStore.node(agentId)?.md}</span>
          <button type="button" className="ml-auto text-primary" onClick={() => void studioStore.openFiles()}>
            Files
          </button>
        </div>
        <PromptEditor
          text={doc?.selectedText ?? ''}
          readOnly={readOnly}
          onChange={(text) => studioStore.setText(text)}
          onOpenPath={(path) => void studioStore.openPath(path)}
        />
        <footer className="flex items-center gap-2 border-t border-border px-3 py-2 text-[12px]">
          <span data-testid="prompt-status-strip" className="text-muted-foreground">
            {row ? `v${row.version} ${row.label} · hash ${row.hash}` : 'no version'}
          </span>
          <div data-testid="prompt-version-list" className="flex gap-1">
            {doc?.versions.map((version) => (
              <button
                key={version.version}
                type="button"
                data-testid={`prompt-version-${version.version}`}
                className={`rounded-full px-2 py-0.5 ${version.version === doc.selectedVersion ? 'bg-accent' : ''}`}
                onClick={() => studioStore.select(version.version)}
              >
                v{version.version}
              </button>
            ))}
          </div>
          {row && row.label !== 'draft' ? (
            <button type="button" data-testid={`prompt-restore-${row.version}`} onClick={() => studioStore.restore()}>
              Restore
            </button>
          ) : null}
          <span data-testid="studio-meter" className="ml-auto font-mono">
            {meter}
          </span>
          <button type="button" data-testid="compile-btn" onClick={() => void studioStore.compile()}>
            Compile
          </button>
          <button
            type="button"
            data-testid="prompt-publish"
            disabled={readOnly}
            onClick={() => studioStore.publish()}
          >
            Publish
          </button>
        </footer>
        {studioStore.lastError ? (
          <p data-testid="studio-error" className="px-3 pb-2 text-[11px] text-destructive">
            {studioStore.lastError}
          </p>
        ) : null}
      </section>
      <HarnessPane />
      {studioStore.filesOpen ? <FilesPanel /> : null}
      <FileWindow />
    </div>
  )
})
