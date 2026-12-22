import { Facet, RangeSetBuilder, type ChangeSet } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";

/** Click handler lives in the editor. The plugin does not import the store. */
export const openPathFacet = Facet.define<(path: string) => void, (path: string) => void>({
  combine: (values) => values[0] ?? (() => {}),
});

const linkMark = (path: string) => Decoration.mark({ class: "cm-file-link", attributes: { "data-path": path } });

function readsSpan(doc: string): { from: number; to: number } | null {
  const start = doc.search(/^## Reads\s*$/m);
  if (start < 0) return null;
  const rest = doc.slice(start + 1);
  const next = rest.search(/^## /m);
  const end = next < 0 ? doc.length : start + 1 + next;
  return { from: start, to: end };
}

function buildMarks(doc: string): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const span = readsSpan(doc);
  if (!span) return builder.finish();
  let offset = span.from;
  for (const line of doc.slice(span.from, span.to).split("\n")) {
    const found = line.match(/^-\s+(\S+)/);
    if (found?.[1]) {
      const at = line.indexOf(found[1]);
      builder.add(offset + at, offset + at + found[1].length, linkMark(found[1]));
    }
    offset += line.length + 1;
  }
  return builder.finish();
}

function touchesReads(changes: ChangeSet, oldDoc: string): boolean {
  const oldSpan = readsSpan(oldDoc);
  if (!oldSpan) {
    let inserted = "";
    changes.iterChanges((_from, _to, _f, _t, text) => {
      inserted += text.toString();
    });
    return inserted.includes("## Reads");
  }
  let hit = false;
  changes.iterChanges((from, to) => {
    if (to >= oldSpan.from && from <= oldSpan.to) hit = true;
  });
  return hit;
}

export const readsPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = buildMarks(view.state.doc.toString());
    }
    update(update: ViewUpdate): void {
      if (!update.docChanged) {
        this.decorations = this.decorations.map(update.changes);
        return;
      }
      const oldDoc = update.startState.doc.toString();
      this.decorations = touchesReads(update.changes, oldDoc)
        ? buildMarks(update.state.doc.toString())
        : this.decorations.map(update.changes);
    }
  },
  { decorations: (value) => value.decorations },
);

export const readsClick = EditorView.domEventHandlers({
  mousedown(event, view) {
    const node = event.target;
    const el = node instanceof Element ? node : node instanceof Node ? node.parentElement : null;
    const path = el?.closest(".cm-file-link")?.getAttribute("data-path");
    if (!path) return false;
    event.preventDefault();
    view.state.facet(openPathFacet)(path);
    return true;
  },
});
