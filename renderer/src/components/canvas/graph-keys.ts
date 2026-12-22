import { graphStore } from "@/stores/graph-store";

function blockedTarget(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest('input, textarea, select, [contenteditable="true"], .cm-editor') !== null
  );
}

/** Palette, review, project menu, and Studio file sheet swallow graph shortcuts. */
export function graphKeyBlocked(event: KeyboardEvent): boolean {
  if (blockedTarget(event.target) || blockedTarget(document.activeElement)) return true;
  return (
    document.querySelector(
      '[data-testid="command-palette-input"], [data-testid="run-review"], [data-testid="studio-files"], [data-testid="project-menu"]',
    ) !== null
  );
}

export function bindGraphKeys(): () => void {
  const onKey = (event: KeyboardEvent): void => {
    if (graphKeyBlocked(event)) return;
    const meta = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    if (key === "escape") {
      if (graphStore.linking) {
        graphStore.suppressConnect();
        event.preventDefault();
        return;
      }
      graphStore.clearSelection();
      event.preventDefault();
      return;
    }
    if (meta && key === "z") {
      if (event.shiftKey) graphStore.redo();
      else graphStore.undo();
      event.preventDefault();
      return;
    }
    if (meta && key === "y") {
      graphStore.redo();
      event.preventDefault();
      return;
    }
    if (meta && key === "a") {
      graphStore.selectAll();
      event.preventDefault();
      return;
    }
    if (meta && key === "c") {
      graphStore.copy();
      event.preventDefault();
      return;
    }
    if (meta && key === "x") {
      graphStore.cut();
      event.preventDefault();
      return;
    }
    if (meta && key === "v") {
      graphStore.paste();
      event.preventDefault();
      return;
    }
    if (meta && key === "d") {
      graphStore.duplicate();
      event.preventDefault();
      return;
    }
    if (event.key === "Delete" || event.key === "Backspace") {
      graphStore.removeSelection();
      event.preventDefault();
    }
  };
  window.addEventListener("keydown", onKey);
  return () => window.removeEventListener("keydown", onKey);
}
