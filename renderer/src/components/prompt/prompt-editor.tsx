import { useEffect, useRef } from "react";
import { EditorView } from "codemirror";
import { openPathFacet } from "./reads-marks";
import { readOnlyCompartment, readOnlyExtensions, studioCodeMirrorExtensions } from "./studio-extensions";

export interface PromptEditorProps {
  text: string;
  readOnly?: boolean;
  onChange?: (text: string) => void;
  onOpenPath?: (path: string) => void;
}

/** CodeMirror 6 view of the agent document. The view is created once.
 *  Read-only flips through a compartment. Store text is dispatched only when it differs. */
export function PromptEditor({ text, readOnly = true, onChange, onOpenPath }: PromptEditorProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const onOpenRef = useRef(onOpenPath);
  const syncingRef = useRef(false);
  onChangeRef.current = onChange;
  onOpenRef.current = onOpenPath;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const view = new EditorView({
      doc: text,
      parent: host,
      extensions: [
        ...studioCodeMirrorExtensions(),
        readOnlyCompartment.of(readOnlyExtensions(readOnly)),
        openPathFacet.of((path) => onOpenRef.current?.(path)),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && !syncingRef.current) onChangeRef.current?.(update.state.doc.toString());
        }),
      ],
    });
    viewRef.current = view;
    return () => view.destroy();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the view is created once; text and read-only flow through dispatch
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: readOnlyCompartment.reconfigure(readOnlyExtensions(readOnly)),
    });
  }, [readOnly]);

  useEffect(() => {
    const view = viewRef.current;
    if (view && view.state.doc.toString() !== text) {
      syncingRef.current = true;
      try {
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: text },
        });
      } finally {
        syncingRef.current = false;
      }
    }
  }, [text]);

  return (
    <div ref={hostRef} data-testid="prompt-editor" className="min-h-0 flex-1 overflow-auto font-mono text-[12px]" />
  );
}
