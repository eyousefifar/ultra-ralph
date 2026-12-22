import { render } from "@testing-library/react";
import { EditorState } from "@codemirror/state";
import { EditorView } from "codemirror";
import { indentMore } from "@codemirror/commands";
import { PromptEditor } from "./prompt-editor";

describe("PromptEditor (CodeMirror lifecycle, P6 review r4)", () => {
  it("a read-only editor blocks mutations and exposes the readOnly facet", () => {
    const { unmount } = render(<PromptEditor text="draft text" />);
    const host = document.querySelector<HTMLElement>('[data-testid="prompt-editor"]')!;
    const view = EditorView.findFromDOM(host) as EditorView;
    expect(view).not.toBeNull();
    // view chrome blocks user edits
    expect(view.contentDOM.getAttribute("contenteditable")).toBe("false");
    // the state facet commands consult is set
    expect(view.state.facet(EditorState.readOnly)).toBe(true);
    // a mutation command is a no-op: refused and the document unchanged
    expect(indentMore(view)).toBe(false);
    expect(view.state.doc.toString()).toBe("draft text");
    unmount();
  });

  it("text swaps dispatch into the live view without remounting", () => {
    const { rerender } = render(<PromptEditor text="version seven" />);
    rerender(<PromptEditor text="version eight" />);
    const host = document.querySelector<HTMLElement>('[data-testid="prompt-editor"]')!;
    const view = EditorView.findFromDOM(host) as EditorView;
    expect(view.state.doc.toString()).toBe("version eight");
  });

  it("the read-only compartment flips editable without destroying the view", () => {
    const { rerender } = render(<PromptEditor text="draft text" readOnly />);
    const host = document.querySelector<HTMLElement>('[data-testid="prompt-editor"]')!;
    const view = EditorView.findFromDOM(host) as EditorView;
    expect(view.state.facet(EditorState.readOnly)).toBe(true);
    expect(view.contentDOM.getAttribute("contenteditable")).toBe("false");
    rerender(<PromptEditor text="draft text" readOnly={false} />);
    const again = EditorView.findFromDOM(host) as EditorView;
    expect(again).toBe(view);
    expect(again.state.facet(EditorState.readOnly)).toBe(false);
    expect(again.state.facet(EditorView.editable)).toBe(true);
    expect(again.contentDOM.getAttribute("contenteditable")).toBe("true");
  });
});
