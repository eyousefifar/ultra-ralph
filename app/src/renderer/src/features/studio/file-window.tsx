import { observer } from 'mobx-react-lite'
import { studioStore } from '@/stores/studio-store'

export const FileWindow = observer(function FileWindow() {
  const sheet = studioStore.window
  if (!sheet) return null
  return (
    <div
      data-testid="studio-files"
      className="absolute inset-y-0 right-0 z-20 flex w-[480px] flex-col border-l border-border bg-card shadow-lg"
    >
      <div className="flex items-center justify-between border-b border-border px-3 py-2">
        <span className="text-[12px] font-medium">{sheet.title}</span>
        <button type="button" className="text-[12px]" onClick={() => studioStore.closeWindow()}>
          Close
        </button>
      </div>
      <pre
        data-testid="studio-window-text"
        className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap px-3 py-2 font-mono text-[12px]"
      >
        {sheet.text}
      </pre>
      {sheet.edit ? (
        <div className="border-t border-border p-3">
          <button
            type="button"
            data-testid="window-edit"
            className="rounded-md border border-input px-2 py-1 text-[12px]"
            onClick={() => {
              studioStore.editTarget(sheet.path)
              studioStore.closeWindow()
            }}
          >
            Edit with harness
          </button>
        </div>
      ) : null}
    </div>
  )
})
