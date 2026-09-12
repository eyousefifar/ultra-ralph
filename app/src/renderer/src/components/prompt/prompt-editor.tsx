import { useEffect, useRef } from 'react'
import { EditorView } from 'codemirror'
import { studioCodeMirrorExtensions } from './studio-extensions'

export interface PromptEditorProps {
  text: string
  /** Read-only for P6: the edit path is the AI patch (accept/reject), not free-form edits. */
  readOnly?: boolean
}

/** PromptEditor: CodeMirror 6 view of the selected prompt version. Text swaps
 *  (version selection, acceptance) dispatch into the live view. */
export function PromptEditor({ text, readOnly = true }: PromptEditorProps) {
  const hostRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const view = new EditorView({
      doc: text,
      parent: host,
      extensions: studioCodeMirrorExtensions(readOnly),
    })
    viewRef.current = view
    return () => view.destroy()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the view is created once; text flows through dispatch
  }, [])

  useEffect(() => {
    const view = viewRef.current
    if (view && view.state.doc.toString() !== text) {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } })
    }
  }, [text])

  return <div ref={hostRef} data-testid="prompt-editor" className="min-h-0 flex-1 overflow-auto font-mono text-[12px]" />
}
