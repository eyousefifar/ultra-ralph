import { basicSetup } from "codemirror";
import { markdown } from "@codemirror/lang-markdown";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { readsClick, readsPlugin } from "./reads-marks";

const studioTheme = EditorView.theme({
  "&": {
    color: "var(--foreground)",
    backgroundColor: "var(--background)",
    fontSize: "12px",
  },
  ".cm-gutters": {
    backgroundColor: "var(--muted)",
    color: "var(--muted-foreground)",
    border: "none",
  },
  ".cm-activeLine": { backgroundColor: "var(--accent-soft)" },
  ".cm-activeLineGutter": { backgroundColor: "var(--accent-soft)" },
  ".cm-content": {
    fontFamily: "var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace)",
  },
  ".cm-file-link": {
    color: "var(--accent-ink)",
    textDecoration: "underline",
    cursor: "pointer",
  },
});

export const readOnlyCompartment = new Compartment();

/** Both facets: `editable` drives the chrome, `readOnly` blocks commands. */
export function readOnlyExtensions(readOnly: boolean) {
  return [EditorView.editable.of(!readOnly), EditorState.readOnly.of(readOnly)];
}

export function studioCodeMirrorExtensions() {
  return [basicSetup, markdown(), studioTheme, readsPlugin, readsClick, EditorView.lineWrapping];
}
