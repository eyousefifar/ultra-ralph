import { describe, expect, it } from "bun:test";
import {
  MARKDOWN_DEFAULT_MAX_BYTES,
  MarkdownError,
  escapeMarkdownHtml,
  extractHeadings,
  inspectMarkdown,
  renderMarkdownHtml,
  renderMarkdownText,
} from "./markdown";

describe("markdown utilities", () => {
  it("escapes raw HTML and unsafe URLs by default", () => {
    expect(MARKDOWN_DEFAULT_MAX_BYTES).toBe(100_000);
    expect(escapeMarkdownHtml('<b>&"x"')).toBe("&lt;b&gt;&amp;&quot;x&quot;");

    const html = renderMarkdownHtml(
      [
        "# Title",
        "",
        "<script>alert(1)</script>",
        "",
        "<img src=x onerror=alert(1)>",
        "",
        'Hello **bold** and [safe](https://example.com "t") and [bad](javascript:alert(1)).',
        "",
        "![bad-img](javascript:alert(1)) ![ok](https://example.com/a.png)",
      ].join("\n"),
    );
    expect(html).toContain("<h1>Title</h1>");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain('<a href="https://example.com" title="t">safe</a>');
    expect(html).toContain('<img src="https://example.com/a.png" alt="ok" />');
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).not.toContain('href="javascript:');
    expect(html).not.toContain('src="javascript:');
    expect(html).toContain("bad");
  });

  it("supports raw passthrough only when explicitly allowed", () => {
    const input = "<script>alert(1)</script>\n\n[x](javascript:alert(1))";
    const safe = renderMarkdownHtml(input);
    expect(safe).not.toContain("<script>");
    expect(safe).not.toContain("javascript:");

    const raw = renderMarkdownHtml(input, { allowRawHtml: true });
    expect(raw).toContain("<script>alert(1)</script>");
    expect(raw).toContain('href="javascript:alert(1)"');

    const unsafe = renderMarkdownHtml("[x](javascript:alert(1))", {
      allowUnsafeUrls: true,
    });
    expect(unsafe).toContain('href="javascript:alert(1)"');
  });

  it("renders GFM structure safely", () => {
    const html = renderMarkdownHtml(
      [
        "| A | B |",
        "|---|---|",
        "| 1 | 2 |",
        "",
        "- [x] done",
        "- [ ] todo",
        "",
        "```js",
        "const x = 1 < 2",
        "```",
      ].join("\n"),
    );
    expect(html).toContain("<table>");
    expect(html).toContain("<th>A</th>");
    expect(html).toContain("<td>1</td>");
    expect(html).toContain('type="checkbox"');
    expect(html).toContain(" checked");
    expect(html).toContain('<pre><code class="language-js">');
    expect(html).toContain("const x = 1 &lt; 2");
  });

  it("extracts headings and inspects structure deterministically", () => {
    const markdown = [
      "# One",
      "",
      "## Two `code`",
      "",
      "### Three *em*",
      "",
      'Visit [Docs](https://example.com/docs "Docs title") and [Mail](mailto:a@example.com).',
      "",
      '![Logo](https://example.com/logo.png "Logo title")',
      "",
      "```ts",
      "const n = 1",
      "```",
      "",
      "```",
      "plain",
      "```",
    ].join("\n");

    expect(extractHeadings(markdown)).toEqual([
      { level: 1, text: "One", id: "one" },
      { level: 2, text: "Two code", id: "two-code" },
      { level: 3, text: "Three em", id: "three-em" },
    ]);

    const structure = inspectMarkdown(markdown);
    expect(structure.headings.map((heading) => heading.id)).toEqual(["one", "two-code", "three-em"]);
    expect(structure.links).toEqual([
      { href: "https://example.com/docs", text: "Docs", title: "Docs title" },
      { href: "mailto:a@example.com", text: "Mail" },
    ]);
    expect(structure.images).toEqual([{ src: "https://example.com/logo.png", alt: "Logo", title: "Logo title" }]);
    expect(structure.codeBlocks).toEqual([{ language: "ts", text: "const n = 1" }, { text: "plain" }]);
  });

  it("renders plain text without formatting markup", () => {
    const text = renderMarkdownText("# Title\n\nHello **world** and *em* with `code`.\n\n- [x] done\n- item\n");
    expect(text).toContain("Title");
    expect(text).toContain("Hello world and em with code.");
    expect(text).toContain("[x] done");
    expect(text).toContain("item");
    expect(text).not.toContain("<strong>");
    expect(text).not.toContain("**");
  });

  it("enforces input and output caps", () => {
    expect(() => renderMarkdownHtml("a".repeat(11), { maxBytes: 10 })).toThrow(MarkdownError);
    try {
      renderMarkdownHtml("a".repeat(11), { maxBytes: 10 });
    } catch (error) {
      expect((error as MarkdownError).code).toBe("input_too_large");
    }
    expect(() => renderMarkdownHtml(123 as never)).toThrow(MarkdownError);
    expect(() => renderMarkdownHtml("#".repeat(50) + " title", { maxOutputBytes: 10 })).toThrow(MarkdownError);
    expect(() => extractHeadings("a".repeat(11), { maxBytes: 10 })).toThrow(MarkdownError);
    expect(() => inspectMarkdown("a".repeat(11), { maxBytes: 10 })).toThrow(MarkdownError);
    expect(() => renderMarkdownText("a".repeat(11), { maxBytes: 10 })).toThrow(MarkdownError);
    expect(() => renderMarkdownHtml("a", { maxBytes: 0 })).toThrow(MarkdownError);
  });
});
