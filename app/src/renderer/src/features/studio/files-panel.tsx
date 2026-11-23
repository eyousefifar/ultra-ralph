import { useState } from 'react'
import { observer } from 'mobx-react-lite'
import { readPaths } from '@shared/studio/document'
import { studioStore } from '@/stores/studio-store'

export const FilesPanel = observer(function FilesPanel() {
  const [name, setName] = useState('')
  const reads = readPaths(studioStore.doc?.selectedText ?? '')
  const onAgent = studioStore.panelPath !== '' && reads.includes(studioStore.panelPath)
  const draft = studioStore.isDraft
  return (
    <div
      data-testid="studio-files"
      className="absolute inset-y-0 right-0 z-20 flex w-[420px] flex-col border-l border-border bg-card shadow-lg"
    >
      <div className="flex items-center justify-between border-b border-border px-3 py-2">
        <span className="text-[12px] font-medium">Files</span>
        <button type="button" className="text-[12px]" onClick={() => studioStore.closeFiles()}>
          Close
        </button>
      </div>
      <ul className="max-h-40 overflow-auto border-b border-border text-[12px]">
        {studioStore.paths.map((path) => (
          <li key={path}>
            <button
              type="button"
              className={`block w-full px-3 py-1 text-left ${path === studioStore.panelPath ? 'bg-accent' : ''}`}
              onClick={() => void studioStore.selectListed(path)}
            >
              {path}
            </button>
          </li>
        ))}
      </ul>
      <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap px-3 py-2 font-mono text-[12px]">
        {studioStore.panelText}
      </pre>
      <div className="flex flex-wrap gap-2 border-t border-border p-3">
        <button
          type="button"
          data-testid="files-edit"
          className="rounded-md border border-input px-2 py-1 text-[12px]"
          disabled={studioStore.panelPath === ''}
          onClick={() => {
            if (!studioStore.panelPath) return
            studioStore.editTarget(studioStore.panelPath)
            studioStore.closeFiles()
          }}
        >
          Edit with harness
        </button>
        <button
          type="button"
          className="rounded-md border border-input px-2 py-1 text-[12px] disabled:opacity-50"
          disabled={!draft || onAgent || studioStore.panelPath === ''}
          onClick={() => studioStore.addToAgent(studioStore.panelPath)}
        >
          {onAgent ? 'On this agent' : 'Add to agent'}
        </button>
      </div>
      <form
        className="flex gap-2 border-t border-border p-3"
        onSubmit={(event) => {
          event.preventDefault()
          void studioStore.createFile(name)
          setName('')
        }}
      >
        <input
          aria-label="New file"
          className="min-w-0 flex-1 rounded-md border border-input bg-background px-2 py-1 text-[12px]"
          placeholder="voice or docs/voice"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <button type="submit" data-testid="files-add" className="rounded-md border border-input px-2 py-1 text-[12px]">
          Add
        </button>
      </form>
    </div>
  )
})
