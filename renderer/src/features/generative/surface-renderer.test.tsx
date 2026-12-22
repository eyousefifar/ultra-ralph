import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { UiSurfaceSpecT } from "@shared/contracts/generative-ui";
import { SurfaceRenderer, computeLineDiff, isSafeImageDataUrl } from "./SurfaceRenderer";
import type { ArtifactResolver } from "./SurfaceRenderer";

function makeSpec(title: string, root: string, elements: UiSurfaceSpecT["elements"]): UiSurfaceSpecT {
  return { version: 1, title, root, elements };
}

describe("SurfaceRenderer layout & content", () => {
  it("renders title and layout/text/data components", () => {
    const spec = makeSpec("Run summary", "root", {
      root: {
        type: "Stack",
        props: { direction: "column", gap: 12 },
        children: ["card", "alert", "stats", "kv", "chart", "progress", "code"],
      },
      card: {
        type: "Card",
        props: { title: "Overview", subtitle: "Latest run" },
        children: ["heading", "text", "badge", "divider"],
      },
      heading: { type: "Heading", props: { text: "Agent results", level: 1 } },
      text: {
        type: "Text",
        props: { text: "All checks passed.", tone: "success", size: "lg" },
      },
      badge: { type: "Badge", props: { label: "Green", tone: "success" } },
      divider: { type: "Divider", props: {} },
      alert: {
        type: "Alert",
        props: {
          tone: "warning",
          title: "Heads up",
          message: "One file changed.",
        },
      },
      stats: {
        type: "Row",
        props: { gap: 8 },
        children: ["stat"],
      },
      stat: {
        type: "Stat",
        props: { label: "Files", value: 7, hint: "3 added" },
      },
      kv: {
        type: "KeyValue",
        props: {
          columns: 2,
          items: [
            { label: "Branch", value: "main" },
            { label: "Clean", value: true },
          ],
        },
      },
      chart: {
        type: "BarChart",
        props: {
          title: "Tokens",
          data: [
            { label: "Plan", value: 4 },
            { label: "Build", value: 8 },
          ],
        },
      },
      progress: { type: "Progress", props: { value: 0.42, label: "Build" } },
      code: {
        type: "Code",
        props: { code: "const answer = 42", language: "ts" },
      },
    });

    render(<SurfaceRenderer spec={spec} surfaceId="ui-demo" />);

    expect(screen.getByRole("heading", { name: "Run summary" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Agent results" })).toBeInTheDocument();
    expect(screen.getByText("All checks passed.")).toBeInTheDocument();
    expect(screen.getByText("Green")).toBeInTheDocument();
    expect(screen.getByText("Heads up")).toBeInTheDocument();
    expect(screen.getByText("One file changed.")).toBeInTheDocument();
    expect(screen.getByText("Files")).toBeInTheDocument();
    expect(screen.getByText("7")).toBeInTheDocument();
    expect(screen.getByText("3 added")).toBeInTheDocument();
    expect(screen.getByText("Branch")).toBeInTheDocument();
    expect(screen.getByText("main")).toBeInTheDocument();
    expect(screen.getByText("true")).toBeInTheDocument();
    expect(screen.getByText("Plan")).toBeInTheDocument();
    expect(screen.getByText("Tokens")).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "Build" })).toHaveAttribute("aria-valuenow", "42");
    expect(screen.getByText("const answer = 42")).toBeInTheDocument();
    expect(screen.getByText("ts")).toBeInTheDocument();
    expect(screen.getByText("ui-demo")).toBeInTheDocument();
  });

  it("renders unknown components and invalid props as inline fallbacks without hiding siblings", () => {
    const spec = makeSpec("Mixed", "root", {
      root: {
        type: "Stack",
        props: { direction: "column" },
        children: ["ok", "mystery", "bad", "leafWithChildren"],
      },
      ok: { type: "Text", props: { text: "Still here" } },
      mystery: { type: "UnknownThing", props: {} },
      bad: { type: "Text", props: { text: 123 } },
      leafWithChildren: {
        type: "Heading",
        props: { text: "No kids" },
        children: ["ok"],
      },
    });

    render(<SurfaceRenderer spec={spec} />);

    expect(screen.getByText("Still here")).toBeInTheDocument();
    expect(screen.getByText('Unknown component "UnknownThing"')).toBeInTheDocument();
    expect(screen.getByText("Invalid props for Text")).toBeInTheDocument();
    expect(screen.getByText("Invalid children for Heading")).toBeInTheDocument();
    expect(screen.queryByTestId("surface-error")).not.toBeInTheDocument();
    expect(screen.getAllByTestId("surface-fallback")).toHaveLength(3);
  });

  it("shows a fatal error state for missing roots, cycles and malformed specs", () => {
    const missingRoot = makeSpec("Broken", "ghost", {
      root: { type: "Text", props: { text: "unused" } },
    });
    const { unmount } = render(<SurfaceRenderer spec={missingRoot} />);
    expect(screen.getByTestId("surface-error")).toBeInTheDocument();
    expect(screen.getByText(/ghost is not an element/i)).toBeInTheDocument();
    unmount();

    const cyclic = makeSpec("Loop", "a", {
      a: { type: "Stack", props: { direction: "column" }, children: ["b"] },
      b: { type: "Stack", props: { direction: "column" }, children: ["a"] },
    });
    const second = render(<SurfaceRenderer spec={cyclic} />);
    expect(screen.getByTestId("surface-error")).toBeInTheDocument();
    expect(screen.getByText(/cycle detected/i)).toBeInTheDocument();
    second.unmount();

    render(<SurfaceRenderer spec={null as unknown as UiSurfaceSpecT} />);
    expect(screen.getByTestId("surface-error")).toBeInTheDocument();
  });

  it("reports missing child elements and malformed props shapes inline", () => {
    const spec = makeSpec("Missing child", "root", {
      root: {
        type: "Stack",
        props: { direction: "column" },
        children: ["ghost", "ok", "badShape"],
      },
      ok: { type: "Text", props: { text: "Present" } },
      badShape: {
        type: "Text",
        props: "not-an-object" as unknown as Record<string, unknown>,
      },
    });
    render(<SurfaceRenderer spec={spec} />);
    expect(screen.getByText("Present")).toBeInTheDocument();
    expect(screen.getByText('Missing element "ghost"')).toBeInTheDocument();
    expect(screen.getByText("Invalid props for Text")).toBeInTheDocument();
    expect(screen.queryByTestId("surface-error")).not.toBeInTheDocument();
  });
});

describe("SurfaceRenderer data & media", () => {
  it("renders tables with caption, alignment, null cells and maxRows truncation", () => {
    const spec = makeSpec("Table", "table", {
      table: {
        type: "Table",
        props: {
          caption: "Changed files",
          maxRows: 2,
          columns: [
            { key: "name", label: "Name" },
            { key: "lines", label: "Lines", align: "right" },
            { key: "ok", label: "OK" },
          ],
          rows: [
            { name: "a.ts", lines: 12, ok: true },
            { name: "b.ts", lines: null, ok: false },
            { name: "c.ts", lines: 3, ok: true },
          ],
        },
      },
    });
    render(<SurfaceRenderer spec={spec} />);
    const table = screen.getByRole("table");
    expect(within(table).getByText("Changed files")).toBeInTheDocument();
    expect(within(table).getByRole("columnheader", { name: "Lines" })).toHaveClass("text-right");
    expect(within(table).getByText("a.ts")).toBeInTheDocument();
    expect(within(table).getByText("b.ts")).toBeInTheDocument();
    expect(within(table).getByText("—")).toBeInTheDocument();
    expect(within(table).queryByText("c.ts")).not.toBeInTheDocument();
    expect(screen.getByText("Showing 2 of 3 rows.")).toBeInTheDocument();
  });

  it("resolves images from artifacts, safe data URLs and svg text", () => {
    const resolver: ArtifactResolver = (name) => {
      if (name === "shot") return { mediaType: "image/png", base64: "iVBORw0KGgo=" };
      if (name === "vector") {
        return {
          mediaType: "image/svg+xml",
          text: '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
        };
      }
      if (name === "html") return { mediaType: "text/html", text: "<script>alert(1)</script>" };
      return null;
    };
    const spec = makeSpec("Media", "root", {
      root: {
        type: "Stack",
        props: { direction: "column" },
        children: ["png", "svg", "inline", "missing", "wrongType"],
      },
      png: {
        type: "Image",
        props: { artifact: "shot", alt: "Screenshot", caption: "PNG artifact" },
      },
      svg: { type: "Image", props: { artifact: "vector", alt: "Vector" } },
      inline: {
        type: "Image",
        props: {
          dataUrl: "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==",
          alt: "Inline GIF",
        },
      },
      missing: {
        type: "Image",
        props: { artifact: "nope", alt: "Missing shot" },
      },
      wrongType: {
        type: "Image",
        props: { artifact: "html", alt: "Wrong type" },
      },
    });

    render(<SurfaceRenderer spec={spec} resolveArtifact={resolver} />);

    const png = screen.getByAltText("Screenshot");
    expect(png).toHaveAttribute("src", "data:image/png;base64,iVBORw0KGgo=");
    expect(screen.getByText("PNG artifact")).toBeInTheDocument();

    const svg = screen.getByAltText("Vector");
    expect(svg.getAttribute("src")).toContain("data:image/svg+xml;charset=utf-8,%3Csvg");

    const inline = screen.getByAltText("Inline GIF");
    expect(inline.getAttribute("src")).toMatch(/^data:image\/gif;base64,/);

    expect(screen.queryByAltText("Missing shot")).not.toBeInTheDocument();
    expect(screen.queryByAltText("Wrong type")).not.toBeInTheDocument();
    expect(screen.getByText(/Image artifact "nope" was not found/i)).toBeInTheDocument();
    expect(screen.getByText(/not a supported image/i)).toBeInTheDocument();
    expect(screen.getAllByTestId("image-fallback")).toHaveLength(2);
  });

  it("rejects unsafe data URLs and remote URLs", () => {
    expect(isSafeImageDataUrl("data:image/png;base64,AAAA")).toBe(true);
    expect(isSafeImageDataUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeImageDataUrl("https://example.com/a.png")).toBe(false);
    expect(isSafeImageDataUrl("data:text/html;base64,PHNjcmlwdD4=")).toBe(false);

    for (const dataUrl of ["javascript:alert(1)", "https://evil.example/x.png"]) {
      const spec = makeSpec("Unsafe", "img", {
        img: { type: "Image", props: { alt: "Evil", dataUrl } },
      });
      const view = render(<SurfaceRenderer spec={spec} />);
      expect(screen.queryByRole("img")).not.toBeInTheDocument();
      expect(screen.getByTestId("surface-fallback")).toHaveTextContent("Invalid props for Image");
      expect(screen.queryByTestId("surface-error")).not.toBeInTheDocument();
      view.unmount();
    }
  });

  it("renders ImageCompare labels and Gallery items", () => {
    const resolver: ArtifactResolver = (name) => {
      if (name === "before-art" || name === "after-art" || name === "g1") {
        return { mediaType: "image/png", base64: "AAAA" };
      }
      return undefined;
    };
    const spec = makeSpec("Gallery", "root", {
      root: {
        type: "Stack",
        props: { direction: "column" },
        children: ["compare", "gallery"],
      },
      compare: {
        type: "ImageCompare",
        props: {
          before: "before-art",
          after: "after-art",
          labels: { before: "Draft", after: "Final" },
          caption: "Side by side",
        },
      },
      gallery: {
        type: "Gallery",
        props: {
          images: [
            { artifact: "g1", alt: "First", caption: "One" },
            { artifact: "missing-g", alt: "Second" },
          ],
        },
      },
    });
    render(<SurfaceRenderer spec={spec} resolveArtifact={resolver} />);
    expect(screen.getByText("Draft")).toBeInTheDocument();
    expect(screen.getByText("Final")).toBeInTheDocument();
    expect(screen.getByAltText("Draft: before-art")).toHaveAttribute("src", "data:image/png;base64,AAAA");
    expect(screen.getByAltText("Final: after-art")).toBeInTheDocument();
    expect(screen.getByText("Side by side")).toBeInTheDocument();
    expect(screen.getByAltText("First")).toBeInTheDocument();
    expect(screen.getByText("One")).toBeInTheDocument();
    expect(screen.getByText(/Image artifact "missing-g" was not found/i)).toBeInTheDocument();
  });

  it("renders diff lines, file tree selection and tabs", () => {
    const diff = computeLineDiff("one\ntwo\nfour", "one\nthree\nfour");
    expect(diff.map((row) => [row.kind, row.text])).toEqual([
      ["same", "one"],
      ["del", "two"],
      ["add", "three"],
      ["same", "four"],
    ]);

    const spec = makeSpec("Tools", "root", {
      root: {
        type: "Stack",
        props: { direction: "column" },
        children: ["diff", "tree", "tabs"],
      },
      diff: {
        type: "Diff",
        props: {
          before: "one\ntwo\nfour",
          after: "one\nthree\nfour",
          caption: "Patch",
        },
      },
      tree: {
        type: "FileTree",
        props: {
          paths: ["src/index.ts", "src/lib/util.ts", "README.md"],
          selected: "src/index.ts",
        },
      },
      tabs: {
        type: "Tabs",
        props: {
          defaultTab: "second",
          tabs: [
            { id: "first", label: "First", children: ["firstText"] },
            { id: "second", label: "Second", children: ["secondText"] },
          ],
        },
      },
      firstText: { type: "Text", props: { text: "First panel" } },
      secondText: { type: "Text", props: { text: "Second panel" } },
    });

    const { container } = render(<SurfaceRenderer spec={spec} />);

    expect(container.querySelectorAll('[data-diff-kind="add"]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-diff-kind="del"]')).toHaveLength(1);
    expect(container.querySelector('[data-diff-kind="add"]')?.textContent).toContain("three");
    expect(container.querySelector('[data-diff-kind="del"]')?.textContent).toContain("two");

    const tree = screen.getByRole("tree", { name: "File tree" });
    expect(within(tree).getByText("src")).toBeInTheDocument();
    expect(within(tree).getByText("util.ts")).toBeInTheDocument();
    const selected = within(tree).getByText("index.ts").closest('[role="treeitem"]');
    expect(selected).toHaveAttribute("aria-selected", "true");
    const readme = within(tree).getByText("README.md").closest('[role="treeitem"]');
    expect(readme).not.toHaveAttribute("aria-selected");

    expect(screen.getByText("Second panel")).toBeInTheDocument();
    expect(screen.queryByText("First panel")).not.toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole("tab", { name: "First" }));
    expect(screen.getByText("First panel")).toBeInTheDocument();
  });
});

describe("SurfaceRenderer forms & actions", () => {
  function formSpec(): UiSurfaceSpecT {
    return makeSpec("Apply patch", "root", {
      root: {
        type: "Stack",
        props: { direction: "column", gap: 10 },
        children: ["form", "save", "disabledButton"],
      },
      form: {
        type: "Form",
        props: {
          submitLabel: "Apply",
          submitAction: "apply-changes",
          values: { enabled: true, role: "dev", color: "#112233" },
          fields: [
            {
              id: "name",
              label: "Name",
              kind: "text",
              required: true,
              maxLength: 20,
            },
            { id: "count", label: "Count", kind: "number", required: true },
            { id: "enabled", label: "Enabled", kind: "boolean" },
            {
              id: "role",
              label: "Role",
              kind: "select",
              options: [
                { value: "dev", label: "Developer" },
                { value: "ops", label: "Operations" },
              ],
            },
            { id: "notes", label: "Notes", kind: "textarea" },
            { id: "color", label: "Color", kind: "color" },
          ],
        },
      },
      save: {
        type: "Button",
        props: { label: "Save draft", action: "save-draft", kind: "primary" },
      },
      disabledButton: {
        type: "Button",
        props: {
          label: "Blocked",
          action: "blocked",
          kind: "danger",
          disabled: true,
        },
      },
    });
  }

  it("validates required fields, emits typed values on submit and emits button actions", () => {
    const onAction = vi.fn();
    render(<SurfaceRenderer spec={formSpec()} onAction={onAction} surfaceId="ui-form" />);

    expect(screen.getByLabelText("Name")).toHaveValue("");
    expect(screen.getByLabelText("Enabled")).toBeChecked();
    expect(screen.getByLabelText("Role")).toHaveValue("dev");

    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(onAction).not.toHaveBeenCalled();
    expect(screen.getByText("Name is required.")).toBeInTheDocument();
    expect(screen.getByText("Count is required.")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Ada" },
    });
    expect(screen.queryByText("Name is required.")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Count"), {
      target: { value: "3" },
    });
    fireEvent.click(screen.getByLabelText("Enabled"));
    fireEvent.change(screen.getByLabelText("Role"), {
      target: { value: "ops" },
    });
    fireEvent.change(screen.getByLabelText("Notes"), {
      target: { value: "Ship it" },
    });
    fireEvent.change(screen.getByLabelText("Color"), {
      target: { value: "#ff0000" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Apply" }));

    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onAction).toHaveBeenCalledWith("apply-changes", {
      name: "Ada",
      count: 3,
      enabled: false,
      role: "ops",
      notes: "Ship it",
      color: "#ff0000",
    });
    const emitted = onAction.mock.calls[0][1] as Record<string, unknown>;
    expect(typeof emitted.count).toBe("number");

    // A free-standing button emits the current form values.
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    expect(onAction).toHaveBeenCalledTimes(2);
    expect(onAction).toHaveBeenLastCalledWith("save-draft", {
      name: "Ada",
      count: 3,
      enabled: false,
      role: "ops",
      notes: "Ship it",
      color: "#ff0000",
    });

    fireEvent.click(screen.getByRole("button", { name: "Blocked" }));
    expect(onAction).toHaveBeenCalledTimes(2);
  });

  it("validates maxLength on surface form fields", () => {
    const onAction = vi.fn();
    render(<SurfaceRenderer spec={formSpec()} onAction={onAction} />);
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "A".repeat(21) },
    });
    fireEvent.change(screen.getByLabelText("Count"), {
      target: { value: "3" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(onAction).not.toHaveBeenCalled();
    expect(screen.getByText("Must be 20 characters or fewer.")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Ada" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it("emits an empty object from a button when there are no forms, and supports close/busy states", () => {
    const onAction = vi.fn();
    const onClose = vi.fn();
    const bare = makeSpec("Bare", "root", {
      root: { type: "Stack", props: { direction: "column" }, children: ["go"] },
      go: {
        type: "Button",
        props: { label: "Go", action: "go", kind: "secondary" },
      },
    });
    const view = render(<SurfaceRenderer spec={bare} onAction={onAction} onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Go" }));
    expect(onAction).toHaveBeenCalledWith("go", {});
    fireEvent.click(screen.getByRole("button", { name: "Close surface" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    view.unmount();

    onAction.mockClear();
    render(<SurfaceRenderer spec={bare} onAction={onAction} busy />);
    expect(screen.getByText("Working…")).toBeInTheDocument();
    expect(screen.getByTestId("surface")).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("button", { name: "Go" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Go" }));
    expect(onAction).not.toHaveBeenCalled();
  });
});
