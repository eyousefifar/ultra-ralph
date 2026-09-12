import { basicSetup } from 'codemirror'
import { markdown } from '@codemirror/lang-markdown'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'

/**
 * Token-backed CodeMirror extensions shared by the Studio's editor AND merge
 * views — one source of truth so a pending MergeDiff gets the same theme,
 * markdown support and typography as the editor (P6 review r2). CSS variables
 * resolve per [data-theme]: both cupertino and midnight, no hardcoded colors
 * (inv.frontend.theme_tokens).
 */
export function studioCodeMirrorExtensions(readOnly: boolean) {
  const studioTheme = EditorView.theme(
    {
      '&': {
        color: 'var(--foreground)',
        backgroundColor: 'var(--background)',
        fontSize: '12px',
      },
      '.cm-gutters': {
        backgroundColor: 'var(--muted)',
        color: 'var(--muted-foreground)',
        border: 'none',
      },
      '.cm-activeLine': { backgroundColor: 'var(--accent-soft)' },
      '.cm-activeLineGutter': { backgroundColor: 'var(--accent-soft)' },
      '.cm-content': { fontFamily: 'var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace)' },
    },
    {},
  )
  return [
    basicSetup,
    markdown(),
    studioTheme,
    // both facets: `editable` drives the view chrome, `readOnly` blocks commands
    // and drop handlers — either alone leaves the document mutable (P6 review r4)
    EditorView.editable.of(!readOnly),
    EditorState.readOnly.of(readOnly),
    EditorView.lineWrapping,
  ]
}
