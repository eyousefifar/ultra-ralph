/**
 * Safe-by-default wrappers around `Bun.markdown`.
 *
 * Bun's raw Markdown APIs are **unsanitized**: `Bun.markdown.html()` passes
 * through raw HTML (including `<script>` and event handlers) and leaves
 * `javascript:`/`data:` URLs in links and images. This module provides:
 * - `renderMarkdownHtml(input)` — renders GFM Markdown to HTML with raw HTML
 *   escaped and unsafe URL schemes removed. Passing `allowRawHtml: true` opts
 *   into raw `Bun.markdown.html()` passthrough and is **not safe for untrusted
 *   input**.
 * - `renderMarkdownText(input)` — formatting-free plain text.
 * - `extractHeadings(input)` / `inspectMarkdown(input)` — structural metadata
 *   (headings with ids, links, images, code blocks) for workflow checks.
 *
 * All inputs are capped (default 100 KiB) and outputs are capped (default
 * 512 KiB). Pure, synchronous, deterministic; no dynamic imports or eval.
 */

export const MARKDOWN_DEFAULT_MAX_BYTES = 100_000;
export const MARKDOWN_DEFAULT_MAX_OUTPUT_BYTES = 512_000;

export type MarkdownErrorCode = "invalid_input" | "invalid_options" | "input_too_large" | "output_too_large";

export class MarkdownError extends Error {
  readonly code: MarkdownErrorCode;

  constructor(code: MarkdownErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "MarkdownError";
    this.code = code;
  }
}

export interface MarkdownOptions {
  /** Maximum input UTF-8 bytes. Default 100,000. */
  maxBytes?: number;
  /** Maximum rendered output UTF-8 bytes. Default 512,000. */
  maxOutputBytes?: number;
  /** Parser options forwarded to `Bun.markdown`. */
  parser?: Bun.markdown.Options;
}

export interface MarkdownHtmlOptions extends MarkdownOptions {
  /**
   * Pass raw Markdown HTML through unchanged. Default `false`.
   * WARNING: `Bun.markdown` is unsanitized; only enable for trusted input.
   */
  allowRawHtml?: boolean;
  /** Keep `javascript:`, `vbscript:` and `data:` URLs. Default `false`. */
  allowUnsafeUrls?: boolean;
}

export interface MarkdownHeading {
  level: number;
  text: string;
  id?: string;
}

export interface MarkdownLink {
  href: string;
  text: string;
  title?: string;
}

export interface MarkdownImage {
  src: string;
  alt: string;
  title?: string;
}

export interface MarkdownCodeBlock {
  language?: string;
  text: string;
}

export interface MarkdownStructure {
  headings: MarkdownHeading[];
  links: MarkdownLink[];
  images: MarkdownImage[];
  codeBlocks: MarkdownCodeBlock[];
}

interface ResolvedMarkdownLimits {
  maxBytes: number;
  maxOutputBytes: number;
}

function positiveInt(value: number | undefined, fallback: number, name: string): number {
  const resolved = value ?? fallback;
  if (!Number.isSafeInteger(resolved) || resolved < 1) {
    throw new MarkdownError("invalid_options", `${name} must be a positive safe integer`);
  }
  return resolved;
}

function resolveLimits(options: MarkdownOptions): ResolvedMarkdownLimits {
  return {
    maxBytes: positiveInt(options.maxBytes, MARKDOWN_DEFAULT_MAX_BYTES, "maxBytes"),
    maxOutputBytes: positiveInt(options.maxOutputBytes, MARKDOWN_DEFAULT_MAX_OUTPUT_BYTES, "maxOutputBytes"),
  };
}

function assertMarkdownInput(input: unknown, limits: ResolvedMarkdownLimits): string {
  if (typeof input !== "string") {
    throw new MarkdownError("invalid_input", "markdown input must be a string");
  }
  const bytes = Buffer.byteLength(input, "utf8");
  if (bytes > limits.maxBytes) {
    throw new MarkdownError(
      "input_too_large",
      `markdown input is ${bytes} bytes, above the ${limits.maxBytes} byte cap`,
    );
  }
  return input;
}

/** Escape text for HTML using Bun's native escaping. */
export function escapeMarkdownHtml(value: string): string {
  return Bun.escapeHTML(value);
}

function escapeAttr(value: string): string {
  return Bun.escapeHTML(value);
}

function sanitizeMarkdownUrl(raw: string, kind: "link" | "image", allowUnsafe: boolean): string | null {
  const trimmed = raw.trim();
  if (trimmed === "") return "";
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  if (allowUnsafe) return trimmed;
  const normalized = trimmed.replace(/[\u0000-\u0020\u007f]+/g, "");
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(normalized)?.[1]?.toLowerCase();
  if (scheme !== undefined) {
    const allowed =
      kind === "link"
        ? scheme === "http" || scheme === "https" || scheme === "mailto"
        : scheme === "http" || scheme === "https";
    if (!allowed) return null;
  }
  return trimmed;
}

function buildSafeCallbacks(options: MarkdownHtmlOptions): Bun.markdown.RenderCallbacks {
  const allowUnsafe = options.allowUnsafeUrls === true;
  const text = (value: string): string => Bun.escapeHTML(value);
  return {
    text,
    html: (children) => children,
    heading: (children, meta) => {
      const level = Math.min(6, Math.max(1, Math.trunc(meta.level)));
      const id = meta.id !== undefined ? ` id="${escapeAttr(meta.id)}"` : "";
      return `<h${level}${id}>${children}</h${level}>\n`;
    },
    paragraph: (children) => `<p>${children}</p>\n`,
    blockquote: (children) => `<blockquote>\n${children}</blockquote>\n`,
    code: (children, meta) => {
      const language = meta?.language;
      const cls = language !== undefined && language !== "" ? ` class="language-${escapeAttr(language)}"` : "";
      return `<pre><code${cls}>${children}</code></pre>\n`;
    },
    list: (children, meta) => {
      if (meta.ordered) {
        const start = meta.start !== undefined && meta.start !== 1 ? ` start="${escapeAttr(String(meta.start))}"` : "";
        return `<ol${start}>\n${children}</ol>\n`;
      }
      return `<ul>\n${children}</ul>\n`;
    },
    listItem: (children, meta) => {
      if (meta.checked !== undefined) {
        const checked = meta.checked ? " checked" : "";
        return `<li class="task-list-item"><input type="checkbox" class="task-list-item-checkbox" disabled${checked}>${children}</li>\n`;
      }
      return `<li>${children}</li>\n`;
    },
    hr: () => "<hr>\n",
    table: (children) => `<table>\n${children}</table>\n`,
    thead: (children) => `<thead>\n${children}</thead>\n`,
    tbody: (children) => `<tbody>\n${children}</tbody>\n`,
    tr: (children) => `<tr>\n${children}</tr>\n`,
    th: (children, meta) => {
      const align = meta?.align !== undefined ? ` align="${escapeAttr(meta.align)}"` : "";
      return `<th${align}>${children}</th>\n`;
    },
    td: (children, meta) => {
      const align = meta?.align !== undefined ? ` align="${escapeAttr(meta.align)}"` : "";
      return `<td${align}>${children}</td>\n`;
    },
    strong: (children) => `<strong>${children}</strong>`,
    emphasis: (children) => `<em>${children}</em>`,
    strikethrough: (children) => `<del>${children}</del>`,
    codespan: (children) => `<code>${children}</code>`,
    link: (children, meta) => {
      const url = sanitizeMarkdownUrl(meta.href, "link", allowUnsafe);
      if (url === null) return children;
      const title = meta.title !== undefined && meta.title !== "" ? ` title="${escapeAttr(meta.title)}"` : "";
      return `<a href="${escapeAttr(url)}"${title}>${children}</a>`;
    },
    image: (children, meta) => {
      const url = sanitizeMarkdownUrl(meta.src, "image", allowUnsafe);
      if (url === null) return children;
      const title = meta.title !== undefined && meta.title !== "" ? ` title="${escapeAttr(meta.title)}"` : "";
      return `<img src="${escapeAttr(url)}" alt="${children}"${title} />`;
    },
  };
}

/**
 * Render Markdown to HTML. By default raw HTML is escaped and unsafe URL
 * schemes are dropped; `allowRawHtml: true` delegates to raw
 * `Bun.markdown.html()` (unsanitized).
 */
export function renderMarkdownHtml(input: string, options: MarkdownHtmlOptions = {}): string {
  const limits = resolveLimits(options);
  const text = assertMarkdownInput(input, limits);
  let html: string;
  try {
    if (options.allowRawHtml === true) {
      html = Bun.markdown.html(text, { ...options.parser });
    } else {
      const parserOptions: Bun.markdown.Options = {
        ...options.parser,
        noHtmlBlocks: true,
        noHtmlSpans: true,
        tagFilter: true,
      };
      html = Bun.markdown.render(text, buildSafeCallbacks(options), parserOptions);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new MarkdownError("invalid_input", `markdown could not be rendered: ${message}`, { cause: error });
  }
  const bytes = Buffer.byteLength(html, "utf8");
  if (bytes > limits.maxOutputBytes) {
    throw new MarkdownError(
      "output_too_large",
      `markdown output is ${bytes} bytes, above the ${limits.maxOutputBytes} byte cap`,
    );
  }
  return html;
}

/** Render Markdown to formatting-free plain text (raw HTML is disabled). */
export function renderMarkdownText(input: string, options: MarkdownOptions = {}): string {
  const limits = resolveLimits(options);
  const text = assertMarkdownInput(input, limits);
  let output: string;
  try {
    output = Bun.markdown.render(
      text,
      {
        text: (value) => value,
        html: (children) => children,
        heading: (children) => `${children.trim()}\n`,
        paragraph: (children) => `${children.trim()}\n`,
        blockquote: (children) => `${children.trim()}\n`,
        code: (children) => `${children.trimEnd()}\n`,
        list: (children) => children,
        listItem: (children, meta) => {
          const indent = "  ".repeat(Math.max(0, meta.depth));
          const check = meta.checked === true ? "[x] " : meta.checked === false ? "[ ] " : "";
          return `${indent}${check}${children.trimEnd()}\n`;
        },
        hr: () => "---\n",
        table: (children) => children,
        thead: (children) => children,
        tbody: (children) => children,
        tr: (children) => `${children.trimEnd()}\n`,
        th: (children) => `${children.trim()} `,
        td: (children) => `${children.trim()} `,
        strong: (children) => children,
        emphasis: (children) => children,
        strikethrough: (children) => children,
        codespan: (children) => children,
        link: (children) => children,
        image: (children) => children,
      },
      { ...options.parser, noHtmlBlocks: true, noHtmlSpans: true },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new MarkdownError("invalid_input", `markdown could not be rendered as text: ${message}`, { cause: error });
  }
  const normalized = output.replace(/\n{3,}/g, "\n\n").trim();
  const bytes = Buffer.byteLength(normalized, "utf8");
  if (bytes > limits.maxOutputBytes) {
    throw new MarkdownError(
      "output_too_large",
      `markdown text output is ${bytes} bytes, above the ${limits.maxOutputBytes} byte cap`,
    );
  }
  return normalized;
}

function headingsParserOption(parser: Bun.markdown.Options | undefined): Bun.markdown.Options {
  const existing = parser?.headings;
  const headings: { ids: true; autolink?: boolean } = {
    ids: true,
    ...(typeof existing === "object" && existing !== null && existing.autolink !== undefined
      ? { autolink: existing.autolink }
      : {}),
  };
  return {
    ...parser,
    noHtmlBlocks: parser?.noHtmlBlocks ?? true,
    noHtmlSpans: parser?.noHtmlSpans ?? true,
    headings,
  };
}

/**
 * Extract headings in document order, including generated ids (GitHub-style
 * slugs). Inline Markdown formatting is stripped from heading text.
 */
export function extractHeadings(input: string, options: MarkdownOptions = {}): MarkdownHeading[] {
  const limits = resolveLimits(options);
  const text = assertMarkdownInput(input, limits);
  const headings: MarkdownHeading[] = [];
  try {
    Bun.markdown.render(
      text,
      {
        heading: (children, meta) => {
          headings.push({
            level: Math.min(6, Math.max(1, Math.trunc(meta.level))),
            text: children.trim(),
            ...(meta.id !== undefined ? { id: meta.id } : {}),
          });
          return children;
        },
      },
      headingsParserOption(options.parser),
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new MarkdownError("invalid_input", `markdown headings could not be extracted: ${message}`, { cause: error });
  }
  return headings;
}

/**
 * Inspect Markdown structure for content/structure checks: headings with ids,
 * links, images and fenced/indented code blocks in document order.
 */
export function inspectMarkdown(input: string, options: MarkdownOptions = {}): MarkdownStructure {
  const limits = resolveLimits(options);
  const text = assertMarkdownInput(input, limits);
  const headings: MarkdownHeading[] = [];
  const links: MarkdownLink[] = [];
  const images: MarkdownImage[] = [];
  const codeBlocks: MarkdownCodeBlock[] = [];
  try {
    Bun.markdown.render(
      text,
      {
        heading: (children, meta) => {
          headings.push({
            level: Math.min(6, Math.max(1, Math.trunc(meta.level))),
            text: children.trim(),
            ...(meta.id !== undefined ? { id: meta.id } : {}),
          });
          return children;
        },
        link: (children, meta) => {
          links.push({
            href: meta.href,
            text: children,
            ...(meta.title !== undefined ? { title: meta.title } : {}),
          });
          return children;
        },
        image: (children, meta) => {
          images.push({
            src: meta.src,
            alt: children,
            ...(meta.title !== undefined ? { title: meta.title } : {}),
          });
          return children;
        },
        code: (children, meta) => {
          codeBlocks.push({
            ...(meta?.language !== undefined && meta.language !== "" ? { language: meta.language } : {}),
            text: children.replace(/\n$/, ""),
          });
          return children;
        },
      },
      headingsParserOption(options.parser),
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new MarkdownError("invalid_input", `markdown structure could not be inspected: ${message}`, { cause: error });
  }
  return { headings, links, images, codeBlocks };
}
