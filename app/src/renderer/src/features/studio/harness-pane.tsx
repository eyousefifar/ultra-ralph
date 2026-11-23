import { useState } from 'react'
import { observer } from 'mobx-react-lite'
import { studioStore } from '@/stores/studio-store'

const HARNESSES = ['zcode', 'codex', 'claude', 'gemini', 'grok'] as const

export const HarnessPane = observer(function HarnessPane() {
  const [draft, setDraft] = useState('')
  const target = studioStore.displayTarget
  return (
    <aside className="flex w-[340px] shrink-0 flex-col border-l border-border bg-card">
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <select
          aria-label="Harness"
          className="rounded-md border border-input bg-background px-2 py-1 text-[12px]"
          value={studioStore.harnessId}
          onChange={(event) => studioStore.setHarness(event.target.value)}
        >
          {HARNESSES.map((id) => (
            <option key={id} value={id}>
              {id}
            </option>
          ))}
        </select>
        <button type="button" className="text-[12px] text-primary" onClick={() => studioStore.backToAgent()}>
          Edit agent.md
        </button>
      </div>
      <p data-testid="harness-sees" className="border-b border-border px-3 py-2 text-[11px] text-muted-foreground">
        {studioStore.sees}
      </p>
      <div data-testid="harness-log" className="min-h-0 flex-1 space-y-2 overflow-auto px-3 py-2 text-[12px]">
        {studioStore.messages.map((message, index) => (
          <p key={index} className={message.role === 'operator' ? 'text-foreground' : 'text-muted-foreground'}>
            {message.role === 'operator' ? `you: ${message.text}` : message.text}
          </p>
        ))}
      </div>
      <form
        className="border-t border-border p-3"
        onSubmit={(event) => {
          event.preventDefault()
          const text = draft
          setDraft('')
          void studioStore.send(text)
        }}
      >
        <input
          data-testid="harness-line"
          className="w-full rounded-md border border-input bg-background px-2 py-1 text-[12px]"
          placeholder={`Edit ${target}…`}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
      </form>
      <p className="px-3 pb-3 text-[10px] text-muted-foreground">
        Local transcript. The harness writes the file it is editing. A live run is watched in Execution.
      </p>
    </aside>
  )
})
