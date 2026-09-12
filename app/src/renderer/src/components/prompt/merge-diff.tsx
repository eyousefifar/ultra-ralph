import { useEffect, useRef } from 'react'
import { MergeView } from '@codemirror/merge'
import { studioCodeMirrorExtensions } from './studio-extensions'

export interface MergeDiffProps {
  baseText: string
  proposedText: string
}

/**
 * MergeDiff (inv.row11): renders the AI patch proposal as a side-by-side
 * CodeMirror merge view (@codemirror/merge). Read-only — acceptance is a
 * store action, not an edit inside the view.
 */
export function MergeDiff({ baseText, proposedText }: MergeDiffProps) {
  const hostRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const view = new MergeView({
      a: { doc: baseText, extensions: studioCodeMirrorExtensions(true) },
      b: { doc: proposedText, extensions: studioCodeMirrorExtensions(true) },
      parent: host,
      gutter: true,
    })
    return () => view.destroy()
  }, [baseText, proposedText])

  return <div ref={hostRef} data-testid="merge-diff" className="min-h-0 flex-1 overflow-auto" />
}
