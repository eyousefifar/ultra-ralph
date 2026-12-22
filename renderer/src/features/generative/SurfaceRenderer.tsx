import * as React from "react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  CircleAlert,
  CircleCheck,
  File as FileIcon,
  Folder as FolderIcon,
  ImageOff,
  Info,
  Loader2,
  Sparkles,
  TriangleAlert,
  X,
} from "lucide-react";
import type { QuestionFieldT, UiSurfaceSpecT } from "@shared/contracts/generative-ui";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import {
  MAX_SURFACE_DEPTH,
  isFatalSurfaceIssue,
  validateElement,
  validateSurface,
  type AlertPropsT,
  type BadgePropsT,
  type BarChartPropsT,
  type ButtonPropsT,
  type CardPropsT,
  type CodePropsT,
  type DiffPropsT,
  type FileTreePropsT,
  type FormPropsT,
  type GalleryPropsT,
  type HeadingPropsT,
  type ImageComparePropsT,
  type ImagePropsT,
  type KeyValuePropsT,
  type ProgressPropsT,
  type RowPropsT,
  type StackPropsT,
  type StatPropsT,
  type TablePropsT,
  type TabsPropsT,
  type TextPropsT,
} from "./catalog";
import { FieldControl, normalizeQuestionValues, validateQuestionValues, type QuestionErrors } from "./QuestionForm";

/* -------------------------------------------------------------------------- */
/* Public types                                                               */
/* -------------------------------------------------------------------------- */

export type ResolvedArtifact = {
  mediaType: string;
  text?: string;
  base64?: string;
};

export type ArtifactResolver = (name: string) => ResolvedArtifact | null | undefined;

export type SurfaceActionHandler = (action: string, values: Record<string, unknown>) => void;

export type SurfaceRendererProps = {
  spec: UiSurfaceSpecT;
  surfaceId?: string;
  onAction?: SurfaceActionHandler;
  onClose?: () => void;
  resolveArtifact?: ArtifactResolver;
  busy?: boolean;
  /** Suppress the built-in title header when a host already provides one. */
  showHeader?: boolean;
  className?: string;
};

/* -------------------------------------------------------------------------- */
/* Small helpers                                                              */
/* -------------------------------------------------------------------------- */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const ALIGN_CLASS = {
  start: "items-start",
  center: "items-center",
  end: "items-end",
  stretch: "items-stretch",
} as const;

const JUSTIFY_CLASS = {
  start: "justify-start",
  center: "justify-center",
  end: "justify-end",
  between: "justify-between",
} as const;

const TEXT_ALIGN_CLASS = {
  left: "text-left",
  center: "text-center",
  right: "text-right",
} as const;

const TEXT_TONE_CLASS = {
  default: "text-foreground",
  muted: "text-muted-foreground",
  danger: "text-destructive",
  success: "text-status-green",
} as const;

const TEXT_SIZE_CLASS = {
  sm: "text-[12px] leading-relaxed",
  md: "text-[13px] leading-relaxed",
  lg: "text-[15px] leading-relaxed",
} as const;

const BADGE_TONE_CLASS = {
  default: "border-border bg-secondary text-secondary-foreground",
  muted: "border-transparent bg-muted text-muted-foreground",
  info: "border-accent-ink/25 bg-accent-soft text-accent-ink",
  success: "border-status-green/30 bg-status-green/10 text-status-green",
  warning: "border-status-orange/30 bg-status-orange/10 text-status-orange",
  danger: "border-destructive/30 bg-destructive/10 text-destructive",
} as const;

const ALERT_TONE = {
  info: {
    Icon: Info,
    box: "border-accent-ink/20 bg-accent-soft/50",
    icon: "text-accent-ink",
  },
  success: {
    Icon: CircleCheck,
    box: "border-status-green/25 bg-status-green/10",
    icon: "text-status-green",
  },
  warning: {
    Icon: TriangleAlert,
    box: "border-status-orange/30 bg-status-orange/10",
    icon: "text-status-orange",
  },
  danger: {
    Icon: CircleAlert,
    box: "border-destructive/30 bg-destructive/10",
    icon: "text-destructive",
  },
} as const;

const EMPTY_ANCESTORS: ReadonlySet<string> = new Set();

/* -------------------------------------------------------------------------- */
/* Image safety                                                               */
/* -------------------------------------------------------------------------- */

const SAFE_IMAGE_MEDIA_TYPE = /^image\/(?:png|jpe?g|gif|webp|avif|bmp|svg\+xml|x-icon|tiff)$/i;
const SAFE_IMAGE_DATA_URL =
  /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp|svg\+xml|x-icon|tiff);base64,[A-Za-z0-9+/=\s]+$/i;
const BASE64_PATTERN = /^[A-Za-z0-9+/=\s]+$/;

/** Only base64 `data:image/*` URLs from an allow-listed media type are accepted. */
export function isSafeImageDataUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= 3_000_000 && SAFE_IMAGE_DATA_URL.test(trimmed);
}

type ImageSourceResult = { src: string } | { error: string };

function imageFromArtifact(name: string, resolveArtifact?: ArtifactResolver): ImageSourceResult {
  if (!resolveArtifact) return { error: `No artifact resolver is available for "${name}".` };
  let resolved: ResolvedArtifact | null | undefined;
  try {
    resolved = resolveArtifact(name);
  } catch {
    return { error: `Could not resolve image artifact "${name}".` };
  }
  if (!resolved || !isRecord(resolved)) {
    return { error: `Image artifact "${name}" was not found.` };
  }
  const mediaType = typeof resolved.mediaType === "string" ? resolved.mediaType.trim() : "";
  if (!SAFE_IMAGE_MEDIA_TYPE.test(mediaType)) {
    return { error: `Artifact "${name}" is not a supported image.` };
  }
  if (typeof resolved.base64 === "string" && resolved.base64.trim() !== "") {
    const compact = resolved.base64.replace(/\s+/g, "");
    if (!BASE64_PATTERN.test(compact)) {
      return { error: `Artifact "${name}" contains invalid base64 data.` };
    }
    return { src: `data:${mediaType};base64,${compact}` };
  }
  if (typeof resolved.text === "string" && resolved.text.length > 0 && mediaType.toLowerCase() === "image/svg+xml") {
    return {
      src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(resolved.text)}`,
    };
  }
  return { error: `Image artifact "${name}" has no image data.` };
}

function resolveImageSource(
  source: { artifact?: string; dataUrl?: string },
  resolveArtifact?: ArtifactResolver,
): ImageSourceResult {
  if (source.artifact) return imageFromArtifact(source.artifact, resolveArtifact);
  if (source.dataUrl) {
    if (!isSafeImageDataUrl(source.dataUrl)) {
      return {
        error: "Blocked image source: only safe base64 data:image URLs are allowed.",
      };
    }
    return { src: source.dataUrl.trim() };
  }
  return { error: "No image source was provided." };
}

function ImageFallback({ message }: { message: string }) {
  return (
    <div
      role="alert"
      data-testid="image-fallback"
      className="flex items-center gap-2 rounded-md border border-dashed border-border bg-muted/40 px-3 py-2.5 text-[12px] leading-snug text-muted-foreground"
    >
      <ImageOff className="size-4 shrink-0" aria-hidden />
      <span className="min-w-0 break-words">{message}</span>
    </div>
  );
}

function ImageFigure({
  source,
  alt,
  caption,
  width,
  height,
  resolveArtifact,
}: {
  source: { artifact?: string; dataUrl?: string };
  alt: string;
  caption?: string;
  width?: number;
  height?: number;
  resolveArtifact?: ArtifactResolver;
}) {
  const result = resolveImageSource(source, resolveArtifact);
  return (
    <figure className="flex min-w-0 flex-col gap-1.5">
      {"error" in result ? (
        <ImageFallback message={result.error} />
      ) : (
        <img
          src={result.src}
          alt={alt}
          width={width}
          height={height}
          loading="lazy"
          className="max-w-full rounded-md border border-border bg-muted/30 object-contain"
          style={{ maxWidth: "100%", height: "auto" }}
        />
      )}
      {caption ? <figcaption className="text-[11px] leading-snug text-muted-foreground">{caption}</figcaption> : null}
    </figure>
  );
}

/* -------------------------------------------------------------------------- */
/* Diff                                                                       */
/* -------------------------------------------------------------------------- */

type DiffRow = { kind: "same" | "add" | "del"; text: string };

function splitDiffLines(text: string): string[] {
  if (text === "") return [];
  return text.replace(/\r\n?/g, "\n").split("\n");
}

/** Simple, bounded LCS line diff. Huge inputs fall back to remove-all/add-all. */
export function computeLineDiff(before: string, after: string): DiffRow[] {
  const a = splitDiffLines(before);
  const b = splitDiffLines(after);

  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }

  const rows: DiffRow[] = [];
  for (let i = 0; i < start; i += 1) rows.push({ kind: "same", text: a[i] });

  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const n = midA.length;
  const m = midB.length;

  if (n * m > 400_000) {
    for (const line of midA) rows.push({ kind: "del", text: line });
    for (const line of midB) rows.push({ kind: "add", text: line });
  } else if (n > 0 || m > 0) {
    const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i -= 1) {
      for (let j = m - 1; j >= 0; j -= 1) {
        dp[i][j] = midA[i] === midB[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (midA[i] === midB[j]) {
        rows.push({ kind: "same", text: midA[i] });
        i += 1;
        j += 1;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        rows.push({ kind: "del", text: midA[i] });
        i += 1;
      } else {
        rows.push({ kind: "add", text: midB[j] });
        j += 1;
      }
    }
    while (i < n) {
      rows.push({ kind: "del", text: midA[i] });
      i += 1;
    }
    while (j < m) {
      rows.push({ kind: "add", text: midB[j] });
      j += 1;
    }
  }

  for (let i = endA; i < a.length; i += 1) rows.push({ kind: "same", text: a[i] });
  return rows;
}

function DiffView({ before, after, caption }: { before: string; after: string; caption?: string }) {
  const rows = useMemo(() => computeLineDiff(before, after), [before, after]);
  return (
    <div className="min-w-0 overflow-hidden rounded-md border border-border bg-code">
      {caption ? (
        <div className="border-b border-border px-3 py-1.5 text-[11px] text-muted-foreground">{caption}</div>
      ) : null}
      <div
        className="max-h-[360px] overflow-auto py-1 font-mono text-[12px] leading-5"
        role="group"
        aria-label={caption ?? "Line diff"}
      >
        {rows.length === 0 ? (
          <p className="px-3 py-1.5 text-[12px] text-muted-foreground">No changes.</p>
        ) : (
          rows.map((row, index) => (
            <div
              key={index}
              data-diff-kind={row.kind}
              className={cn(
                "flex min-w-max px-1",
                row.kind === "add" ? "bg-status-green/10" : row.kind === "del" ? "bg-destructive/10" : "",
              )}
            >
              <span
                aria-hidden="true"
                className={cn(
                  "w-5 shrink-0 text-center select-none",
                  row.kind === "add" ? "text-status-green" : row.kind === "del" ? "text-destructive" : "text-text-3",
                )}
              >
                {row.kind === "add" ? "+" : row.kind === "del" ? "-" : " "}
              </span>
              <span className="pr-2 whitespace-pre text-foreground">{row.text || " "}</span>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* File tree                                                                  */
/* -------------------------------------------------------------------------- */

type TreeNode = { name: string; path: string; children: Map<string, TreeNode> };

function buildFileTree(paths: readonly string[]): TreeNode[] {
  const roots = new Map<string, TreeNode>();
  for (const rawPath of paths) {
    if (typeof rawPath !== "string") continue;
    const segments = rawPath.split("/").filter((segment) => segment.length > 0);
    let level = roots;
    let prefix = "";
    for (const segment of segments) {
      prefix = prefix ? `${prefix}/${segment}` : segment;
      let node = level.get(segment);
      if (!node) {
        node = { name: segment, path: prefix, children: new Map() };
        level.set(segment, node);
      }
      level = node.children;
    }
  }
  const toSorted = (level: Map<string, TreeNode>): TreeNode[] =>
    [...level.values()].sort((a, b) => {
      const aDir = a.children.size > 0;
      const bDir = b.children.size > 0;
      if (aDir !== bDir) return aDir ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
  const freeze = (nodes: TreeNode[]): TreeNode[] =>
    nodes.map((node) => ({
      ...node,
      children: new Map(freeze(toSorted(node.children)).map((child) => [child.name, child])),
    }));
  return freeze(toSorted(roots));
}

function FileTreeNodeView({ node, selected, depth }: { node: TreeNode; selected?: string; depth: number }) {
  const isDir = node.children.size > 0;
  const active = selected === node.path;
  const children = isDir
    ? [...node.children.values()].sort((a, b) => {
        const aDir = a.children.size > 0;
        const bDir = b.children.size > 0;
        if (aDir !== bDir) return aDir ? -1 : 1;
        return a.name.localeCompare(b.name);
      })
    : [];
  return (
    <li role="treeitem" aria-selected={active || undefined} aria-expanded={isDir ? true : undefined}>
      <div
        className={cn(
          "flex items-center gap-1.5 rounded px-1.5 py-0.5 text-[12px]",
          active ? "bg-accent-soft font-medium text-accent-ink" : "text-foreground",
        )}
        style={{ paddingLeft: `${depth * 14 + 6}px` }}
      >
        {isDir ? (
          <FolderIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        ) : (
          <FileIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        )}
        <span className="truncate font-mono">{node.name}</span>
      </div>
      {isDir ? (
        <ul role="group">
          {children.map((child) => (
            <FileTreeNodeView key={child.path} node={child} selected={selected} depth={depth + 1} />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

function FileTreeView({ paths, selected }: { paths: string[]; selected?: string }) {
  const tree = useMemo(() => buildFileTree(paths), [paths]);
  return (
    <div
      className="min-w-0 overflow-auto rounded-md border border-border bg-background/40 p-1.5"
      style={{ maxHeight: 280 }}
    >
      {tree.length === 0 ? (
        <p className="px-2 py-1.5 text-[12px] text-muted-foreground">No files.</p>
      ) : (
        <ul role="tree" aria-label="File tree" className="flex flex-col gap-0.5">
          {tree.map((node) => (
            <FileTreeNodeView key={node.path} node={node} selected={selected} depth={0} />
          ))}
        </ul>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Notices                                                                    */
/* -------------------------------------------------------------------------- */

function InlineNotice({ title, detail }: { title: string; detail?: string }) {
  return (
    <div
      role="alert"
      data-testid="surface-fallback"
      className="flex items-start gap-2.5 rounded-md border border-dashed border-border bg-muted/40 px-3 py-2.5 text-[12px] leading-snug text-muted-foreground"
    >
      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-status-orange" aria-hidden />
      <div className="min-w-0 space-y-0.5">
        <p className="font-medium break-words text-foreground">{title}</p>
        {detail ? <p className="break-words">{detail}</p> : null}
      </div>
    </div>
  );
}

function SurfaceErrorState({ issues }: { issues: string[] }) {
  return (
    <div
      role="alert"
      data-testid="surface-error"
      className="flex items-start gap-2.5 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2.5 text-[12px]"
    >
      <CircleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
      <div className="min-w-0 space-y-1">
        <p className="font-medium text-foreground">This surface cannot be displayed.</p>
        <ul className="list-disc space-y-0.5 pl-4 text-muted-foreground">
          {issues.slice(0, 6).map((issue, index) => (
            <li key={index} className="break-words">
              {issue}
            </li>
          ))}
          {issues.length > 6 ? <li>…and {issues.length - 6} more issue(s).</li> : null}
        </ul>
      </div>
    </div>
  );
}

type ErrorBoundaryProps = { children: React.ReactNode; resetKey: unknown };
type ErrorBoundaryState = { hasError: boolean; message: string };

class SurfaceErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, message: "" };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return {
      hasError: true,
      message: error instanceof Error ? error.message : "Unexpected render error.",
    };
  }

  componentDidUpdate(previous: ErrorBoundaryProps) {
    if (this.state.hasError && previous.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, message: "" });
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          role="alert"
          data-testid="surface-error"
          className="flex items-start gap-2.5 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2.5 text-[12px]"
        >
          <CircleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
          <div className="min-w-0 space-y-0.5">
            <p className="font-medium text-foreground">This surface could not be rendered.</p>
            <p className="break-words text-muted-foreground">{this.state.message}</p>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

/* -------------------------------------------------------------------------- */
/* Shared render context                                                      */
/* -------------------------------------------------------------------------- */

type RenderContext = {
  spec: UiSurfaceSpecT;
  domId: string;
  validation: Map<string, ReturnType<typeof validateElement>>;
  resolveArtifact?: ArtifactResolver;
  onAction?: SurfaceActionHandler;
  busy: boolean;
  formValues: Record<string, unknown>;
  setFieldValue: (fieldId: string, value: unknown) => void;
};

function initialFormValues(spec: UiSurfaceSpecT): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  if (!spec || typeof spec !== "object" || !isRecord(spec.elements)) return result;
  for (const element of Object.values(spec.elements)) {
    if (!isRecord(element) || element.type !== "Form") continue;
    const validation = validateElement("Form", element.props);
    if (!validation.ok) continue;
    const props = validation.props as unknown as FormPropsT;
    const fields = props.fields as unknown as QuestionFieldT[];
    const initial = isRecord(props.values) ? (props.values as Record<string, unknown>) : undefined;
    Object.assign(result, normalizeQuestionValues(fields, initial));
  }
  return result;
}

/* -------------------------------------------------------------------------- */
/* Interactive blocks                                                         */
/* -------------------------------------------------------------------------- */

function FormBlock({ elementId, props, ctx }: { elementId: string; props: FormPropsT; ctx: RenderContext }) {
  const fields = props.fields as unknown as QuestionFieldT[];
  const [errors, setErrors] = useState<QuestionErrors>({});
  const idPrefix = `${ctx.domId}-${elementId}`;

  const handleChange = (fieldId: string, value: unknown) => {
    ctx.setFieldValue(fieldId, value);
    setErrors((previous) => {
      if (!(fieldId in previous)) return previous;
      const next = { ...previous };
      delete next[fieldId];
      return next;
    });
  };

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (ctx.busy) return;
    const current: Record<string, unknown> = {};
    for (const field of fields) current[field.id] = ctx.formValues[field.id];
    const normalized = normalizeQuestionValues(fields, current);
    const nextErrors = validateQuestionValues(fields, normalized);
    setErrors(nextErrors);
    const invalidIds = Object.keys(nextErrors);
    if (invalidIds.length > 0) {
      const first = fields.find((field) => invalidIds.includes(field.id));
      if (first) document.getElementById(`${idPrefix}-${first.id}`)?.focus();
      return;
    }
    for (const field of fields) ctx.setFieldValue(field.id, normalized[field.id]);
    ctx.onAction?.(props.submitAction ?? "submit", normalized);
  };

  return (
    <form
      noValidate
      onSubmit={handleSubmit}
      aria-busy={ctx.busy || undefined}
      data-testid={`surface-form-${elementId}`}
      className="flex min-w-0 flex-col gap-3.5 rounded-md border border-border bg-background/40 p-3.5"
    >
      <div className="flex flex-col gap-3.5">
        {fields.map((field) => (
          <FieldControl
            key={field.id}
            field={field}
            value={ctx.formValues[field.id]}
            error={errors[field.id]}
            disabled={ctx.busy}
            idPrefix={idPrefix}
            onChange={handleChange}
          />
        ))}
      </div>
      <div className="flex justify-end">
        <Button type="submit" size="sm" disabled={ctx.busy}>
          {props.submitLabel ?? "Submit"}
        </Button>
      </div>
    </form>
  );
}

function ButtonBlock({ props, ctx }: { props: ButtonPropsT; ctx: RenderContext }) {
  const disabled = ctx.busy || props.disabled === true;
  const variant = props.kind === "secondary" ? "secondary" : props.kind === "danger" ? "destructive" : "default";
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <Button
        type="button"
        size="sm"
        variant={variant}
        disabled={disabled}
        onClick={() => {
          if (disabled) return;
          ctx.onAction?.(props.action, { ...ctx.formValues });
        }}
      >
        {props.label}
      </Button>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Element renderer                                                           */
/* -------------------------------------------------------------------------- */

type ElementNodeProps = {
  elementId: string;
  ctx: RenderContext;
  depth: number;
  ancestors: ReadonlySet<string>;
};

function ElementNode({ elementId, ctx, depth, ancestors }: ElementNodeProps) {
  const elements = isRecord(ctx.spec?.elements) ? ctx.spec.elements : {};
  const element = elements[elementId];

  if (!element) {
    return <InlineNotice title={`Missing element "${elementId}"`} />;
  }
  if (ancestors.has(elementId)) {
    return <InlineNotice title={`Cycle detected at "${elementId}"`} />;
  }
  if (depth > MAX_SURFACE_DEPTH) {
    return <InlineNotice title="Nesting is too deep to render." />;
  }

  const validation = ctx.validation.get(elementId) ?? validateElement(element.type, element.props);
  if (!validation.ok) {
    if (validation.entry) {
      return (
        <InlineNotice
          title={`Invalid props for ${String(element.type)}`}
          detail={validation.issues.slice(0, 3).join("; ")}
        />
      );
    }
    return <InlineNotice title={`Unknown component "${String(element.type)}"`} />;
  }

  const entry = validation.entry;
  const props = validation.props;
  const rawChildren = Array.isArray(element.children) ? element.children : [];

  if (entry.children === "none" && rawChildren.length > 0) {
    return <InlineNotice title={`Invalid children for ${String(element.type)}`} />;
  }

  const nextAncestors = new Set(ancestors);
  nextAncestors.add(elementId);

  const renderChildren = (ids: readonly string[] | undefined) =>
    (ids ?? []).map((childId, index) => (
      <ElementNode
        key={`${childId}-${index}`}
        elementId={childId}
        ctx={ctx}
        depth={depth + 1}
        ancestors={nextAncestors}
      />
    ));

  switch (element.type) {
    case "Stack": {
      const p = props as unknown as StackPropsT;
      return (
        <div
          className={cn(
            "flex min-w-0",
            p.direction === "row" ? "flex-row" : "flex-col",
            p.align ? ALIGN_CLASS[p.align] : "",
          )}
          style={{ gap: p.gap ?? (p.direction === "row" ? 8 : 12) }}
        >
          {renderChildren(rawChildren)}
        </div>
      );
    }
    case "Row": {
      const p = props as unknown as RowPropsT;
      return (
        <div
          className={cn(
            "flex min-w-0 flex-row",
            p.align ? ALIGN_CLASS[p.align] : "items-center",
            p.justify ? JUSTIFY_CLASS[p.justify] : "justify-start",
            p.wrap === false ? "flex-nowrap" : "flex-wrap",
          )}
          style={{ gap: p.gap ?? 8 }}
        >
          {renderChildren(rawChildren)}
        </div>
      );
    }
    case "Card": {
      const p = props as unknown as CardPropsT;
      return (
        <section className="flex min-w-0 flex-col gap-3 rounded-lg border border-border bg-background/40 p-3.5">
          {p.title || p.subtitle ? (
            <header className="flex min-w-0 flex-col gap-0.5">
              {p.title ? (
                <h3 className="text-[13px] leading-tight font-semibold tracking-tight text-foreground">{p.title}</h3>
              ) : null}
              {p.subtitle ? <p className="text-[12px] leading-snug text-muted-foreground">{p.subtitle}</p> : null}
            </header>
          ) : null}
          {renderChildren(rawChildren)}
        </section>
      );
    }
    case "Heading": {
      const p = props as unknown as HeadingPropsT;
      const level = p.level ?? 2;
      if (level === 1) {
        return (
          <h1 className="text-[18px] leading-tight font-semibold tracking-tight break-words text-foreground">
            {p.text}
          </h1>
        );
      }
      if (level === 3) {
        return (
          <h3 className="text-[13px] leading-tight font-semibold tracking-tight break-words text-foreground">
            {p.text}
          </h3>
        );
      }
      return (
        <h2 className="text-[15px] leading-tight font-semibold tracking-tight break-words text-foreground">{p.text}</h2>
      );
    }
    case "Text": {
      const p = props as unknown as TextPropsT;
      return (
        <p
          className={cn(
            "break-words whitespace-pre-wrap",
            TEXT_SIZE_CLASS[p.size ?? "md"],
            TEXT_TONE_CLASS[p.tone ?? "default"],
          )}
        >
          {p.text}
        </p>
      );
    }
    case "Badge": {
      const p = props as unknown as BadgePropsT;
      return (
        <span
          className={cn(
            "inline-flex w-fit items-center rounded-full border px-2 py-0.5 text-[11px] leading-none font-medium",
            BADGE_TONE_CLASS[p.tone ?? "default"],
          )}
        >
          {p.label}
        </span>
      );
    }
    case "Divider":
      return <hr className="h-px w-full border-0 bg-border" />;
    case "Alert": {
      const p = props as unknown as AlertPropsT;
      const tone = ALERT_TONE[p.tone];
      return (
        <div role="note" className={cn("flex items-start gap-2.5 rounded-md border px-3 py-2.5", tone.box)}>
          <tone.Icon className={cn("mt-0.5 size-4 shrink-0", tone.icon)} aria-hidden />
          <div className="flex min-w-0 flex-col gap-0.5">
            {p.title ? (
              <p className="text-[12px] leading-snug font-semibold break-words text-foreground">{p.title}</p>
            ) : null}
            <p className="text-[12px] leading-relaxed break-words text-foreground/90">{p.message}</p>
          </div>
        </div>
      );
    }
    case "Stat": {
      const p = props as unknown as StatPropsT;
      return (
        <div className="flex min-w-0 flex-col gap-1 rounded-lg border border-border bg-background/40 px-3.5 py-3">
          <p className="text-[11px] leading-none font-medium tracking-wide text-muted-foreground uppercase">
            {p.label}
          </p>
          <p className="text-[18px] leading-tight font-semibold tracking-tight break-words text-foreground tabular-nums">
            {String(p.value)}
          </p>
          {p.hint ? <p className="text-[11px] leading-snug text-muted-foreground">{p.hint}</p> : null}
        </div>
      );
    }
    case "KeyValue": {
      const p = props as unknown as KeyValuePropsT;
      return (
        <dl className={cn("grid min-w-0 gap-2", p.columns === 2 ? "sm:grid-cols-2" : "grid-cols-1")}>
          {p.items.map((item, index) => (
            <div
              key={`${item.label}-${index}`}
              className="flex min-w-0 flex-col gap-0.5 rounded-md border border-border bg-background/40 px-3 py-2"
            >
              <dt className="text-[11px] leading-snug text-muted-foreground">{item.label}</dt>
              <dd className="text-[13px] leading-snug font-medium break-words text-foreground">
                {typeof item.value === "boolean" ? (item.value ? "true" : "false") : String(item.value)}
              </dd>
            </div>
          ))}
        </dl>
      );
    }
    case "Table": {
      const p = props as unknown as TablePropsT;
      const rows = p.rows.slice(0, p.maxRows ?? p.rows.length);
      const hidden = p.rows.length - rows.length;
      return (
        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="overflow-x-auto rounded-md border border-border">
            <table className="w-full border-collapse text-left text-[12px]">
              {p.caption ? (
                <caption className="border-b border-border bg-secondary/30 px-3 py-2 text-left text-[11px] text-muted-foreground">
                  {p.caption}
                </caption>
              ) : null}
              <thead className="bg-secondary/60">
                <tr>
                  {p.columns.map((column) => (
                    <th
                      key={column.key}
                      scope="col"
                      className={cn(
                        "px-3 py-2 text-[11px] font-medium tracking-wide whitespace-nowrap text-muted-foreground uppercase",
                        TEXT_ALIGN_CLASS[column.align ?? "left"],
                      )}
                    >
                      {column.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 ? (
                  <tr>
                    <td colSpan={p.columns.length} className="px-3 py-3 text-center text-[12px] text-muted-foreground">
                      No rows.
                    </td>
                  </tr>
                ) : (
                  rows.map((row, rowIndex) => (
                    <tr key={rowIndex} className="border-t border-border align-top">
                      {p.columns.map((column) => {
                        const cell = row[column.key];
                        const display =
                          cell === null || cell === undefined
                            ? "—"
                            : typeof cell === "boolean"
                              ? cell
                                ? "true"
                                : "false"
                              : String(cell);
                        return (
                          <td
                            key={column.key}
                            className={cn(
                              "px-3 py-2 leading-snug break-words text-foreground",
                              TEXT_ALIGN_CLASS[column.align ?? "left"],
                              typeof cell === "number" ? "tabular-nums" : "",
                            )}
                          >
                            {display}
                          </td>
                        );
                      })}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          {hidden > 0 ? (
            <p className="text-[11px] text-muted-foreground">
              Showing {rows.length} of {p.rows.length} rows.
            </p>
          ) : null}
        </div>
      );
    }
    case "BarChart": {
      const p = props as unknown as BarChartPropsT;
      const computedMax = Math.max(...p.data.map((item) => item.value), 0);
      const maxValue = p.max !== undefined && p.max > 0 ? p.max : computedMax > 0 ? computedMax : 1;
      return (
        <div className="flex min-w-0 flex-col gap-2">
          {p.title ? <p className="text-[12px] font-medium text-foreground">{p.title}</p> : null}
          <ul aria-label={p.title ?? "Bar chart"} className="flex flex-col gap-2">
            {p.data.map((item, index) => {
              const pct = Math.max(0, Math.min(100, (item.value / maxValue) * 100));
              return (
                <li
                  key={`${item.label}-${index}`}
                  className="grid grid-cols-[minmax(70px,130px)_minmax(0,1fr)_auto] items-center gap-2.5"
                >
                  <span className="truncate text-[12px] text-muted-foreground" title={item.label}>
                    {item.label}
                  </span>
                  <span className="h-2.5 overflow-hidden rounded-full bg-muted" aria-hidden="true">
                    <span className="block h-full rounded-full bg-accent-ink" style={{ width: `${pct}%` }} />
                  </span>
                  <span className="min-w-[2.5rem] text-right font-mono text-[11px] text-foreground tabular-nums">
                    {String(item.value)}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      );
    }
    case "Progress": {
      const p = props as unknown as ProgressPropsT;
      const pct = Math.round(Math.max(0, Math.min(1, p.value)) * 100);
      return (
        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="flex items-baseline justify-between gap-2 text-[12px]">
            <span className="font-medium text-foreground">{p.label ?? "Progress"}</span>
            <span className="font-mono text-[11px] text-muted-foreground tabular-nums">{pct}%</span>
          </div>
          <div
            role="progressbar"
            aria-label={p.label ?? "Progress"}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={pct}
            className="h-2 w-full overflow-hidden rounded-full bg-muted"
          >
            <div className="h-full rounded-full bg-accent-ink transition-[width]" style={{ width: `${pct}%` }} />
          </div>
        </div>
      );
    }
    case "Image": {
      const p = props as unknown as ImagePropsT;
      return (
        <ImageFigure
          source={{ artifact: p.artifact, dataUrl: p.dataUrl }}
          alt={p.alt}
          caption={p.caption}
          width={p.width}
          height={p.height}
          resolveArtifact={ctx.resolveArtifact}
        />
      );
    }
    case "ImageCompare": {
      const p = props as unknown as ImageComparePropsT;
      const panels = [
        {
          key: "before" as const,
          label: p.labels?.before ?? "Before",
          artifact: p.before,
          result: imageFromArtifact(p.before, ctx.resolveArtifact),
        },
        {
          key: "after" as const,
          label: p.labels?.after ?? "After",
          artifact: p.after,
          result: imageFromArtifact(p.after, ctx.resolveArtifact),
        },
      ];
      return (
        <figure className="flex min-w-0 flex-col gap-2">
          <div className="grid gap-3 sm:grid-cols-2">
            {panels.map((panel) => (
              <div key={panel.key} className="flex min-w-0 flex-col gap-1.5">
                <span className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                  {panel.label}
                </span>
                {"error" in panel.result ? (
                  <ImageFallback message={panel.result.error} />
                ) : (
                  <img
                    src={panel.result.src}
                    alt={`${panel.label}: ${panel.artifact}`}
                    loading="lazy"
                    className="max-w-full rounded-md border border-border bg-muted/30 object-contain"
                  />
                )}
              </div>
            ))}
          </div>
          {p.caption ? (
            <figcaption className="text-[11px] leading-snug text-muted-foreground">{p.caption}</figcaption>
          ) : null}
        </figure>
      );
    }
    case "Code": {
      const p = props as unknown as CodePropsT;
      return (
        <div className="min-w-0 overflow-hidden rounded-md border border-border bg-code">
          {p.language ? (
            <div className="flex items-center justify-between border-b border-border px-3 py-1.5">
              <span className="font-mono text-[10px] tracking-wide text-muted-foreground uppercase">{p.language}</span>
            </div>
          ) : null}
          <pre
            className="overflow-auto p-3 font-mono text-[12px] leading-relaxed text-foreground"
            style={{ maxHeight: p.maxHeight ?? 320 }}
          >
            <code>{p.code}</code>
          </pre>
        </div>
      );
    }
    case "Diff": {
      const p = props as unknown as DiffPropsT;
      return <DiffView before={p.before} after={p.after} caption={p.caption} />;
    }
    case "FileTree": {
      const p = props as unknown as FileTreePropsT;
      return <FileTreeView paths={p.paths} selected={p.selected} />;
    }
    case "Gallery": {
      const p = props as unknown as GalleryPropsT;
      const cols =
        p.images.length === 1
          ? "grid-cols-1"
          : p.images.length >= 3
            ? "sm:grid-cols-2 lg:grid-cols-3"
            : "sm:grid-cols-2";
      return (
        <div className={cn("grid min-w-0 gap-3", cols)}>
          {p.images.map((image, index) => (
            <ImageFigure
              key={index}
              source={{ artifact: image.artifact, dataUrl: image.dataUrl }}
              alt={image.alt}
              caption={image.caption}
              resolveArtifact={ctx.resolveArtifact}
            />
          ))}
        </div>
      );
    }
    case "Form": {
      const p = props as unknown as FormPropsT;
      return <FormBlock elementId={elementId} props={p} ctx={ctx} />;
    }
    case "Button": {
      const p = props as unknown as ButtonPropsT;
      return <ButtonBlock props={p} ctx={ctx} />;
    }
    case "Tabs": {
      const p = props as unknown as TabsPropsT;
      const initial = p.defaultTab && p.tabs.some((tab) => tab.id === p.defaultTab) ? p.defaultTab : p.tabs[0]?.id;
      if (!initial) return <InlineNotice title="Tabs requires at least one tab" />;
      return (
        <Tabs defaultValue={initial} className="min-w-0 gap-2.5">
          <TabsList className="max-w-full overflow-x-auto">
            {p.tabs.map((tab) => (
              <TabsTrigger key={tab.id} value={tab.id} className="text-[12px]">
                {tab.label}
              </TabsTrigger>
            ))}
          </TabsList>
          {p.tabs.map((tab) => (
            <TabsContent key={tab.id} value={tab.id} className="flex min-w-0 flex-col gap-3">
              {renderChildren(tab.children)}
            </TabsContent>
          ))}
        </Tabs>
      );
    }
    default:
      return <InlineNotice title={`Unknown component "${String(element.type)}"`} />;
  }
}

/* -------------------------------------------------------------------------- */
/* SurfaceRenderer                                                            */
/* -------------------------------------------------------------------------- */

export function SurfaceRenderer({
  spec,
  surfaceId,
  onAction,
  onClose,
  resolveArtifact,
  busy = false,
  showHeader = true,
  className,
}: SurfaceRendererProps) {
  const reactId = useId();
  const domId = surfaceId ?? `ui-preview-${reactId.replace(/:/g, "")}`;
  const [formValues, setFormValues] = useState<Record<string, unknown>>(() => initialFormValues(spec));
  const specRef = useRef(spec);

  useEffect(() => {
    if (specRef.current !== spec) {
      specRef.current = spec;
      setFormValues(initialFormValues(spec));
    }
  }, [spec]);

  const setFieldValue = useCallback((fieldId: string, value: unknown) => {
    setFormValues((previous) => ({ ...previous, [fieldId]: value }));
  }, []);

  const validation = useMemo(() => {
    try {
      return validateSurface(spec);
    } catch (error) {
      return {
        ok: false as const,
        issues: [error instanceof Error ? error.message : "Invalid surface spec."],
      };
    }
  }, [spec]);

  const elementValidations = useMemo(() => {
    const map = new Map<string, ReturnType<typeof validateElement>>();
    if (isRecord(spec) && isRecord((spec as { elements?: unknown }).elements)) {
      for (const [id, element] of Object.entries((spec as UiSurfaceSpecT).elements)) {
        if (isRecord(element)) {
          map.set(id, validateElement((element as { type?: unknown }).type, (element as { props?: unknown }).props));
        }
      }
    }
    return map;
  }, [spec]);

  const title = typeof spec?.title === "string" && spec.title.length > 0 ? spec.title : "Surface";
  const hasSpecShape = isRecord(spec) && isRecord((spec as { elements?: unknown }).elements);
  const elements = hasSpecShape ? (spec as UiSurfaceSpecT).elements : undefined;
  const rootId = typeof spec?.root === "string" ? spec.root : "";
  const rootElement = elements && rootId ? elements[rootId] : undefined;

  let body: React.ReactNode;
  if (!hasSpecShape) {
    body = <SurfaceErrorState issues={validation.ok ? ["Spec is not a valid surface object."] : validation.issues} />;
  } else if (!validation.ok && validation.issues.some(isFatalSurfaceIssue)) {
    body = <SurfaceErrorState issues={validation.issues} />;
  } else if (!rootElement) {
    body = <SurfaceErrorState issues={["root element is missing"]} />;
  } else {
    const ctx: RenderContext = {
      spec,
      domId,
      validation: elementValidations,
      resolveArtifact,
      onAction,
      busy,
      formValues,
      setFieldValue,
    };
    body = <ElementNode elementId={rootId} ctx={ctx} depth={1} ancestors={EMPTY_ANCESTORS} />;
  }

  return (
    <section
      data-testid="surface"
      data-surface-id={surfaceId}
      aria-busy={busy || undefined}
      className={cn(
        "flex min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-card text-card-foreground shadow-card",
        className,
      )}
    >
      {showHeader ? (
        <header className="flex min-w-0 items-center gap-2.5 border-b border-border px-4 py-2.5">
          <span
            className="flex size-6 shrink-0 items-center justify-center rounded-md bg-accent-soft text-accent-ink"
            aria-hidden="true"
          >
            <Sparkles className="size-3.5" />
          </span>
          <h2 className="min-w-0 flex-1 truncate text-[13px] leading-none font-semibold tracking-tight text-foreground">
            {title}
          </h2>
          {surfaceId ? (
            <span className="hidden shrink-0 font-mono text-[10px] text-muted-foreground sm:inline">{surfaceId}</span>
          ) : null}
          {busy ? (
            <span role="status" className="flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground">
              <Loader2 className="size-3 animate-spin" aria-hidden />
              Working…
            </span>
          ) : null}
          {onClose ? (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close surface"
              className="-mr-1 inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
            >
              <X className="size-3.5" aria-hidden />
            </button>
          ) : null}
        </header>
      ) : null}
      <div className="flex min-w-0 flex-col gap-3 p-4 text-[13px]">
        <SurfaceErrorBoundary resetKey={spec}>{body}</SurfaceErrorBoundary>
      </div>
    </section>
  );
}

export default SurfaceRenderer;
