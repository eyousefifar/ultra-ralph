import { describe, expect, it } from "vitest";
import { Value } from "@sinclair/typebox/value";
import type { UiSurfaceSpecT } from "@shared/contracts/generative-ui";
import { CATALOG, MAX_SURFACE_DEPTH, catalog, elementChildIds, validateElement, validateSurface } from "./catalog";

function textSpec(extra?: Partial<UiSurfaceSpecT>): UiSurfaceSpecT {
  return {
    version: 1,
    title: "Demo",
    root: "root",
    elements: {
      root: {
        type: "Stack",
        props: { direction: "column" },
        children: ["hello"],
      },
      hello: { type: "Text", props: { text: "Hello" } },
    },
    ...extra,
  };
}

function allComponentsSpec(): UiSurfaceSpecT {
  return {
    version: 1,
    title: "Everything",
    root: "root",
    elements: {
      root: {
        type: "Stack",
        props: { direction: "column", gap: 12, align: "stretch" },
        children: [
          "card",
          "row",
          "alerts",
          "kv",
          "table",
          "chart",
          "progress",
          "image",
          "imageData",
          "compare",
          "code",
          "diff",
          "tree",
          "gallery",
          "form",
          "button",
          "tabs",
        ],
      },
      card: {
        type: "Card",
        props: { title: "Overview", subtitle: "A summary" },
        children: ["heading", "text", "badge", "divider"],
      },
      heading: { type: "Heading", props: { text: "Heading", level: 1 } },
      text: {
        type: "Text",
        props: { text: "Body", tone: "muted", size: "sm" },
      },
      badge: { type: "Badge", props: { label: "Ready", tone: "success" } },
      divider: { type: "Divider", props: {} },
      row: {
        type: "Row",
        props: { gap: 8, justify: "between", align: "start", wrap: true },
        children: ["stat"],
      },
      stat: {
        type: "Stat",
        props: { label: "Files", value: 12, hint: "Changed" },
      },
      alerts: {
        type: "Alert",
        props: { tone: "warning", title: "Heads up", message: "Check this" },
      },
      kv: {
        type: "KeyValue",
        props: {
          columns: 2,
          items: [
            { label: "Name", value: "Ada" },
            { label: "Count", value: 3 },
            { label: "Enabled", value: true },
          ],
        },
      },
      table: {
        type: "Table",
        props: {
          caption: "Rows",
          maxRows: 5,
          columns: [
            { key: "name", label: "Name" },
            { key: "count", label: "Count", align: "right" },
          ],
          rows: [
            { name: "a", count: 1 },
            { name: "b", count: null, extra: true },
          ],
        },
      },
      chart: {
        type: "BarChart",
        props: {
          title: "Totals",
          max: 10,
          data: [
            { label: "One", value: 3 },
            { label: "Two", value: 7 },
          ],
        },
      },
      progress: { type: "Progress", props: { value: 0.42, label: "Build" } },
      image: {
        type: "Image",
        props: {
          artifact: "chart-1",
          alt: "Chart",
          caption: "Caption",
          width: 400,
          height: 300,
        },
      },
      imageData: {
        type: "Image",
        props: { dataUrl: "data:image/png;base64,iVBORw0KGgo=", alt: "Inline" },
      },
      compare: {
        type: "ImageCompare",
        props: {
          before: "before-shot",
          after: "after-shot",
          labels: { before: "Old", after: "New" },
          caption: "Comparison",
        },
      },
      code: {
        type: "Code",
        props: { code: "const x = 1", language: "ts", maxHeight: 200 },
      },
      diff: {
        type: "Diff",
        props: { before: "a\nb", after: "a\nc", caption: "Changes" },
      },
      tree: {
        type: "FileTree",
        props: {
          paths: ["src/index.ts", "src/lib/util.ts", "README.md"],
          selected: "src/index.ts",
        },
      },
      gallery: {
        type: "Gallery",
        props: {
          images: [
            { artifact: "one", alt: "One", caption: "First" },
            { dataUrl: "data:image/png;base64,AAAA", alt: "Two" },
          ],
        },
      },
      form: {
        type: "Form",
        props: {
          submitLabel: "Send",
          submitAction: "submit-form",
          values: { name: "Ada", count: 2, agree: true },
          fields: [
            { id: "name", label: "Name", kind: "text", required: true },
            { id: "count", label: "Count", kind: "number" },
            { id: "agree", label: "Agree", kind: "boolean" },
            { id: "color", label: "Color", kind: "color" },
          ],
        },
      },
      button: {
        type: "Button",
        props: { label: "Run", action: "run", kind: "primary" },
      },
      tabs: {
        type: "Tabs",
        props: {
          defaultTab: "two",
          tabs: [
            { id: "one", label: "One", children: ["tabText"] },
            { id: "two", label: "Two", children: [] },
          ],
        },
      },
      tabText: { type: "Text", props: { text: "Inside tab" } },
    },
  };
}

describe("catalog", () => {
  it("defines a strict schema and description for every component", () => {
    const names = Object.keys(CATALOG);
    expect(names).toContain("Stack");
    expect(names).toContain("Form");
    expect(names).toContain("Image");
    expect(CATALOG).toBe(catalog);
    for (const name of names) {
      const entry = CATALOG[name as keyof typeof CATALOG];
      expect(entry.description.length).toBeGreaterThan(10);
      expect(["none", "list"]).toContain(entry.children);
      // Every schema is closed: unknown props are rejected.
      expect(Value.Check(entry.props, { __unexpected: true })).toBe(false);
    }
  });

  it("accepts a valid surface using every catalog component", () => {
    const result = validateSurface(allComponentsSpec());
    expect(result).toEqual({ ok: true, spec: allComponentsSpec() });
  });

  it("accepts a minimal valid surface", () => {
    expect(validateSurface(textSpec()).ok).toBe(true);
  });

  it("rejects malformed input without throwing", () => {
    expect(validateSurface(null as unknown as UiSurfaceSpecT).ok).toBe(false);
    expect(validateSurface({} as UiSurfaceSpecT).ok).toBe(false);
    const missingTitle = { ...textSpec(), title: "" };
    expect(validateSurface(missingTitle).ok).toBe(false);
  });

  it("rejects unknown components and invalid props", () => {
    const unknown = textSpec();
    unknown.elements.root = {
      type: "Stack",
      props: { direction: "column" },
      children: ["mystery"],
    };
    unknown.elements.mystery = { type: "Script", props: {} };
    const unknownResult = validateSurface(unknown);
    expect(unknownResult.ok).toBe(false);
    if (!unknownResult.ok) expect(unknownResult.issues.join(" ")).toMatch(/unknown component/i);

    const badProps = textSpec();
    badProps.elements.hello = {
      type: "Text",
      props: { text: "hi", extra: true },
    };
    const propsResult = validateSurface(badProps);
    expect(propsResult.ok).toBe(false);
    if (!propsResult.ok) expect(propsResult.issues.join(" ")).toMatch(/Unexpected property|invalid/i);

    const wrongType = textSpec();
    wrongType.elements.hello = { type: "Text", props: { text: 42 } };
    expect(validateSurface(wrongType).ok).toBe(false);
  });

  it("rejects children on leaf components", () => {
    const spec = textSpec();
    spec.elements.hello = {
      type: "Text",
      props: { text: "hi" },
      children: ["root"],
    };
    const result = validateSurface(spec);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues.join(" ")).toMatch(/does not accept children/i);
  });

  it("rejects missing child references and cycles", () => {
    const missing = textSpec();
    missing.elements.root = {
      type: "Stack",
      props: { direction: "column" },
      children: ["ghost"],
    };
    const missingResult = validateSurface(missing);
    expect(missingResult.ok).toBe(false);
    if (!missingResult.ok) expect(missingResult.issues.join(" ")).toMatch(/missing child/i);

    const cyclic: UiSurfaceSpecT = {
      version: 1,
      title: "Cycle",
      root: "a",
      elements: {
        a: { type: "Stack", props: { direction: "column" }, children: ["b"] },
        b: { type: "Stack", props: { direction: "column" }, children: ["a"] },
      },
    };
    const cycleResult = validateSurface(cyclic);
    expect(cycleResult.ok).toBe(false);
    if (!cycleResult.ok) expect(cycleResult.issues.join(" ")).toMatch(/cycle/i);
  });

  it("rejects excessive nesting depth", () => {
    const depth = MAX_SURFACE_DEPTH + 2;
    const elements: UiSurfaceSpecT["elements"] = {};
    for (let i = 0; i < depth; i += 1) {
      const id = `n${i}`;
      elements[id] = {
        type: "Stack",
        props: { direction: "column" },
        children: i + 1 < depth ? [`n${i + 1}`] : [],
      };
    }
    const spec: UiSurfaceSpecT = {
      version: 1,
      title: "Deep",
      root: "n0",
      elements,
    };
    const result = validateSurface(spec);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues.join(" ")).toMatch(/nesting depth/i);
  });

  it("rejects more than the element cap", () => {
    const elements: UiSurfaceSpecT["elements"] = {
      root: {
        type: "Stack",
        props: { direction: "column" },
        children: Array.from({ length: 100 }, (_, i) => `t${i}`),
      },
    };
    for (let i = 0; i < 100; i += 1) {
      elements[`t${i}`] = { type: "Text", props: { text: `row ${i}` } };
    }
    for (let i = 0; i < 105; i += 1) {
      elements[`x${i}`] = { type: "Text", props: { text: `extra ${i}` } };
    }
    const result = validateSurface({
      version: 1,
      title: "Big",
      root: "root",
      elements,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues.join(" ")).toMatch(/too many elements/i);
  });

  it("requires exactly one safe image source", () => {
    const missing = textSpec();
    missing.elements.root = {
      type: "Stack",
      props: { direction: "column" },
      children: ["img"],
    };
    missing.elements.img = { type: "Image", props: { alt: "Nothing" } };
    expect(validateSurface(missing).ok).toBe(false);

    const unsafe = textSpec();
    unsafe.elements.root = {
      type: "Stack",
      props: { direction: "column" },
      children: ["img"],
    };
    unsafe.elements.img = {
      type: "Image",
      props: { alt: "Bad", dataUrl: "javascript:alert(1)" },
    };
    expect(validateSurface(unsafe).ok).toBe(false);

    const remote = textSpec();
    remote.elements.root = {
      type: "Stack",
      props: { direction: "column" },
      children: ["img"],
    };
    remote.elements.img = {
      type: "Image",
      props: { alt: "Remote", dataUrl: "https://example.com/a.png" },
    };
    expect(validateSurface(remote).ok).toBe(false);

    const unsafeGallery = textSpec();
    unsafeGallery.elements.root = {
      type: "Stack",
      props: { direction: "column" },
      children: ["g"],
    };
    unsafeGallery.elements.g = {
      type: "Gallery",
      props: { images: [{ alt: "No source" }] },
    };
    expect(validateSurface(unsafeGallery).ok).toBe(false);
  });

  it("validates tabs semantics and slot children", () => {
    const base = (): UiSurfaceSpecT => {
      const spec = textSpec();
      spec.elements.root = {
        type: "Stack",
        props: { direction: "column" },
        children: ["tabs"],
      };
      spec.elements.tabs = {
        type: "Tabs",
        props: {
          tabs: [
            { id: "one", label: "One", children: ["hello"] },
            { id: "two", label: "Two", children: [] },
          ],
        },
      };
      return spec;
    };
    expect(validateSurface(base()).ok).toBe(true);

    const badDefault = base();
    badDefault.elements.tabs = {
      type: "Tabs",
      props: {
        ...(badDefault.elements.tabs.props as object),
        defaultTab: "nope",
      },
    };
    expect(validateSurface(badDefault).ok).toBe(false);

    const missingSlot = base();
    missingSlot.elements.tabs = {
      type: "Tabs",
      props: { tabs: [{ id: "one", label: "One", children: ["ghost"] }] },
    };
    const missingResult = validateSurface(missingSlot);
    expect(missingResult.ok).toBe(false);
    if (!missingResult.ok) expect(missingResult.issues.join(" ")).toMatch(/missing child/i);

    const duplicate = base();
    duplicate.elements.tabs = {
      type: "Tabs",
      props: {
        tabs: [
          { id: "one", label: "One", children: [] },
          { id: "one", label: "Again", children: [] },
        ],
      },
    };
    expect(validateSurface(duplicate).ok).toBe(false);
  });

  it("rejects duplicate form field ids and unsafe file paths", () => {
    const dupForm = textSpec();
    dupForm.elements.root = {
      type: "Stack",
      props: { direction: "column" },
      children: ["form"],
    };
    dupForm.elements.form = {
      type: "Form",
      props: {
        fields: [
          { id: "name", label: "Name", kind: "text" },
          { id: "name", label: "Again", kind: "text" },
        ],
      },
    };
    expect(validateSurface(dupForm).ok).toBe(false);

    const badTree = textSpec();
    badTree.elements.root = {
      type: "Stack",
      props: { direction: "column" },
      children: ["tree"],
    };
    badTree.elements.tree = {
      type: "FileTree",
      props: { paths: ["../secret"] },
    };
    expect(validateSurface(badTree).ok).toBe(false);
  });

  it("validateElement reports issues directly", () => {
    expect(validateElement("Nope", {})).toMatchObject({ ok: false });
    expect(validateElement("Text", {}).ok).toBe(false);
    expect(validateElement("Text", { text: "ok" })).toMatchObject({ ok: true });
    expect(validateElement(42, {})).toMatchObject({ ok: false });
  });

  it("elementChildIds includes tab children and defends against malformed nodes", () => {
    expect(
      validateElement("Tabs", {
        tabs: [
          { id: "a", label: "A", children: ["x"] },
          { id: "b", label: "B", children: ["y"] },
        ],
      }),
    ).toMatchObject({ ok: true });
    expect(validateElement("Tabs", { tabs: [{ id: "a", label: "A" }] }).ok).toBe(false);
    expect(
      elementChildIds({
        type: "Tabs",
        props: {
          tabs: [
            { id: "a", label: "A", children: ["x", "y"] },
            { id: "b", label: "B", children: ["z"] },
          ],
        },
      }),
    ).toEqual(["x", "y", "z"]);
    expect(elementChildIds({ type: "Stack", children: ["c1", 5] })).toEqual(["c1"]);
    expect(elementChildIds(null)).toEqual([]);
  });
});
