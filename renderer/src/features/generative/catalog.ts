import { Type, type Static, type TObject } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { UiElementId, UiSurfaceSpec, surfaceIssues, type UiSurfaceSpecT } from "@shared/contracts/generative-ui";
import { FormField } from "@shared/contracts/workflow";

/**
 * Curated host-rendered component catalog.
 *
 * Every entry declares a strict TypeBox props schema (`additionalProperties:
 * false` everywhere), whether it accepts element children, and a short
 * description for developer docs. Generated surfaces can only name these
 * components; anything else fails validation and renders as a safe fallback.
 */

/** Hard caps enforced by `validateSurface` (and mirrored by the renderer). */
export const MAX_SURFACE_ELEMENTS = 200;
export const MAX_SURFACE_DEPTH = 12;

const ARTIFACT_PATTERN = "^[A-Za-z0-9][A-Za-z0-9._-]*$";
const SAFE_DATA_URL_PATTERN =
  "^data:image/(?:png|jpe?g|gif|webp|avif|bmp|svg\\+xml|x-icon|tiff);base64,[A-Za-z0-9+/=\\s]+$";
const SAFE_PATH_PATTERN =
  "^(?!\\/)(?:(?!\\.\\.?(?:\\/|$))[A-Za-z0-9._@+ -]+)(?:\\/(?!\\.\\.?(?:\\/|$))[A-Za-z0-9._@+ -]+)*$";
const ACTION_PATTERN = "^[A-Za-z0-9][A-Za-z0-9_.:-]*$";

/** Turn a TypeBox error path (`/rows/0/a`) into a compact dotted path. */
function formatPath(path: string): string {
  if (!path || path === "/") return "props";
  const dotted = path
    .replace(/^\//, "")
    .split("/")
    .map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"))
    .join(".");
  return `props.${dotted}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/* -------------------------------------------------------------------------- */
/* Shared prop primitives                                                     */
/* -------------------------------------------------------------------------- */

const ShortText = (max = 160) => Type.String({ minLength: 1, maxLength: max });
const OptionalShortText = (max = 160) => Type.Optional(ShortText(max));

const ArtifactRef = Type.String({
  minLength: 1,
  maxLength: 64,
  pattern: ARTIFACT_PATTERN,
});
const SafeImageDataUrl = Type.String({
  minLength: 24,
  maxLength: 3_000_000,
  pattern: SAFE_DATA_URL_PATTERN,
});
const ActionName = Type.String({
  minLength: 1,
  maxLength: 80,
  pattern: ACTION_PATTERN,
});

const BadgeTone = Type.Union([
  Type.Literal("default"),
  Type.Literal("muted"),
  Type.Literal("info"),
  Type.Literal("success"),
  Type.Literal("warning"),
  Type.Literal("danger"),
]);

const Align = Type.Union([Type.Literal("start"), Type.Literal("center"), Type.Literal("end"), Type.Literal("stretch")]);

const ImageSourceFields = {
  artifact: Type.Optional(ArtifactRef),
  dataUrl: Type.Optional(SafeImageDataUrl),
};

const ImageRefProps = Type.Object(
  {
    ...ImageSourceFields,
    alt: Type.String({ minLength: 1, maxLength: 200 }),
    caption: Type.Optional(Type.String({ minLength: 1, maxLength: 300 })),
  },
  { additionalProperties: false },
);
export type ImageRefT = Static<typeof ImageRefProps>;

function imageSourceIssues(item: Record<string, unknown>): string {
  return typeof item.artifact === "string" || typeof item.dataUrl === "string"
    ? ""
    : "either artifact or dataUrl is required";
}

/* -------------------------------------------------------------------------- */
/* Layout & text                                                              */
/* -------------------------------------------------------------------------- */

export const StackProps = Type.Object(
  {
    direction: Type.Union([Type.Literal("row"), Type.Literal("column")]),
    gap: Type.Optional(Type.Number({ minimum: 0, maximum: 48 })),
    align: Type.Optional(Align),
  },
  { additionalProperties: false },
);
export type StackPropsT = Static<typeof StackProps>;

export const RowProps = Type.Object(
  {
    gap: Type.Optional(Type.Number({ minimum: 0, maximum: 48 })),
    align: Type.Optional(Align),
    justify: Type.Optional(
      Type.Union([Type.Literal("start"), Type.Literal("center"), Type.Literal("end"), Type.Literal("between")]),
    ),
    wrap: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);
export type RowPropsT = Static<typeof RowProps>;

export const CardProps = Type.Object(
  {
    title: OptionalShortText(),
    subtitle: Type.Optional(Type.String({ minLength: 1, maxLength: 400 })),
  },
  { additionalProperties: false },
);
export type CardPropsT = Static<typeof CardProps>;

export const HeadingProps = Type.Object(
  {
    text: Type.String({ minLength: 1, maxLength: 300 }),
    level: Type.Optional(Type.Union([Type.Literal(1), Type.Literal(2), Type.Literal(3)])),
  },
  { additionalProperties: false },
);
export type HeadingPropsT = Static<typeof HeadingProps>;

export const TextProps = Type.Object(
  {
    text: Type.String({ minLength: 1, maxLength: 4_000 }),
    tone: Type.Optional(
      Type.Union([Type.Literal("default"), Type.Literal("muted"), Type.Literal("danger"), Type.Literal("success")]),
    ),
    size: Type.Optional(Type.Union([Type.Literal("sm"), Type.Literal("md"), Type.Literal("lg")])),
  },
  { additionalProperties: false },
);
export type TextPropsT = Static<typeof TextProps>;

export const BadgeProps = Type.Object(
  {
    label: ShortText(80),
    tone: Type.Optional(BadgeTone),
  },
  { additionalProperties: false },
);
export type BadgePropsT = Static<typeof BadgeProps>;

export const DividerProps = Type.Object({}, { additionalProperties: false });
export type DividerPropsT = Static<typeof DividerProps>;

export const AlertProps = Type.Object(
  {
    tone: Type.Union([Type.Literal("info"), Type.Literal("success"), Type.Literal("warning"), Type.Literal("danger")]),
    title: OptionalShortText(),
    message: Type.String({ minLength: 1, maxLength: 2_000 }),
  },
  { additionalProperties: false },
);
export type AlertPropsT = Static<typeof AlertProps>;

export const StatProps = Type.Object(
  {
    label: ShortText(120),
    value: Type.Union([Type.String({ maxLength: 120 }), Type.Number()]),
    hint: Type.Optional(Type.String({ minLength: 1, maxLength: 240 })),
  },
  { additionalProperties: false },
);
export type StatPropsT = Static<typeof StatProps>;

/* -------------------------------------------------------------------------- */
/* Data                                                                       */
/* -------------------------------------------------------------------------- */

const KeyValueScalar = Type.Union([Type.String({ maxLength: 1_000 }), Type.Number(), Type.Boolean()]);

export const KeyValueProps = Type.Object(
  {
    items: Type.Array(
      Type.Object(
        {
          label: ShortText(120),
          value: KeyValueScalar,
        },
        { additionalProperties: false },
      ),
      { minItems: 1, maxItems: 100 },
    ),
    columns: Type.Optional(Type.Union([Type.Literal(1), Type.Literal(2)])),
  },
  { additionalProperties: false },
);
export type KeyValuePropsT = Static<typeof KeyValueProps>;

const TableCell = Type.Union([Type.String({ maxLength: 2_000 }), Type.Number(), Type.Boolean(), Type.Null()]);

const TableColumn = Type.Object(
  {
    key: Type.String({ minLength: 1, maxLength: 80 }),
    label: ShortText(160),
    align: Type.Optional(Type.Union([Type.Literal("left"), Type.Literal("center"), Type.Literal("right")])),
  },
  { additionalProperties: false },
);

export const TableProps = Type.Object(
  {
    columns: Type.Array(TableColumn, { minItems: 1, maxItems: 30 }),
    rows: Type.Array(
      Type.Record(Type.String({ minLength: 1, maxLength: 80 }), TableCell, {
        maxProperties: 40,
      }),
      { maxItems: 200 },
    ),
    caption: Type.Optional(Type.String({ minLength: 1, maxLength: 240 })),
    maxRows: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
  },
  { additionalProperties: false },
);
export type TablePropsT = Static<typeof TableProps>;

export const BarChartProps = Type.Object(
  {
    title: OptionalShortText(),
    data: Type.Array(
      Type.Object(
        {
          label: ShortText(80),
          value: Type.Number({ minimum: 0, maximum: 1_000_000_000_000 }),
        },
        { additionalProperties: false },
      ),
      { minItems: 1, maxItems: 40 },
    ),
    max: Type.Optional(Type.Number({ minimum: 0, maximum: 1_000_000_000_000 })),
  },
  { additionalProperties: false },
);
export type BarChartPropsT = Static<typeof BarChartProps>;

export const ProgressProps = Type.Object(
  {
    value: Type.Number({ minimum: 0, maximum: 1 }),
    label: OptionalShortText(),
  },
  { additionalProperties: false },
);
export type ProgressPropsT = Static<typeof ProgressProps>;

/* -------------------------------------------------------------------------- */
/* Media & content                                                            */
/* -------------------------------------------------------------------------- */

export const ImageProps = Type.Object(
  {
    ...ImageSourceFields,
    alt: Type.String({ minLength: 1, maxLength: 200 }),
    caption: Type.Optional(Type.String({ minLength: 1, maxLength: 300 })),
    width: Type.Optional(Type.Number({ minimum: 16, maximum: 4096 })),
    height: Type.Optional(Type.Number({ minimum: 16, maximum: 4096 })),
  },
  { additionalProperties: false },
);
export type ImagePropsT = Static<typeof ImageProps>;

export const ImageCompareProps = Type.Object(
  {
    before: ArtifactRef,
    after: ArtifactRef,
    labels: Type.Optional(
      Type.Object(
        {
          before: Type.Optional(ShortText(60)),
          after: Type.Optional(ShortText(60)),
        },
        { additionalProperties: false },
      ),
    ),
    caption: Type.Optional(Type.String({ minLength: 1, maxLength: 300 })),
  },
  { additionalProperties: false },
);
export type ImageComparePropsT = Static<typeof ImageCompareProps>;

export const CodeProps = Type.Object(
  {
    code: Type.String({ maxLength: 100_000 }),
    language: Type.Optional(Type.String({ maxLength: 32, pattern: "^[A-Za-z0-9_+#.-]*$" })),
    maxHeight: Type.Optional(Type.Integer({ minimum: 80, maximum: 1_200 })),
  },
  { additionalProperties: false },
);
export type CodePropsT = Static<typeof CodeProps>;

export const DiffProps = Type.Object(
  {
    before: Type.String({ maxLength: 50_000 }),
    after: Type.String({ maxLength: 50_000 }),
    caption: Type.Optional(Type.String({ minLength: 1, maxLength: 240 })),
  },
  { additionalProperties: false },
);
export type DiffPropsT = Static<typeof DiffProps>;

export const FileTreeProps = Type.Object(
  {
    paths: Type.Array(Type.String({ minLength: 1, maxLength: 240, pattern: SAFE_PATH_PATTERN }), {
      minItems: 1,
      maxItems: 200,
    }),
    selected: Type.Optional(Type.String({ minLength: 1, maxLength: 240, pattern: SAFE_PATH_PATTERN })),
  },
  { additionalProperties: false },
);
export type FileTreePropsT = Static<typeof FileTreeProps>;

export const GalleryProps = Type.Object(
  {
    images: Type.Array(ImageRefProps, { minItems: 1, maxItems: 24 }),
  },
  { additionalProperties: false },
);
export type GalleryPropsT = Static<typeof GalleryProps>;

/* -------------------------------------------------------------------------- */
/* Interactive                                                                */
/* -------------------------------------------------------------------------- */

const FormInitialValues = Type.Record(
  Type.String({ minLength: 1, maxLength: 64 }),
  Type.Union([Type.String({ maxLength: 4_000 }), Type.Number(), Type.Boolean(), Type.Null()]),
  { maxProperties: 40 },
);

export const FormProps = Type.Object(
  {
    fields: Type.Array(FormField, { minItems: 1, maxItems: 30 }),
    submitLabel: Type.Optional(ShortText(80)),
    submitAction: Type.Optional(ActionName),
    values: Type.Optional(FormInitialValues),
  },
  { additionalProperties: false },
);
export type FormPropsT = Static<typeof FormProps>;

export const ButtonProps = Type.Object(
  {
    label: ShortText(80),
    action: ActionName,
    kind: Type.Optional(Type.Union([Type.Literal("primary"), Type.Literal("secondary"), Type.Literal("danger")])),
    disabled: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);
export type ButtonPropsT = Static<typeof ButtonProps>;

const TabId = Type.String({
  minLength: 1,
  maxLength: 48,
  pattern: "^[A-Za-z][A-Za-z0-9_-]*$",
});

export const TabsProps = Type.Object(
  {
    tabs: Type.Array(
      Type.Object(
        {
          id: TabId,
          label: ShortText(80),
          children: Type.Array(UiElementId, { maxItems: 50 }),
        },
        { additionalProperties: false },
      ),
      { minItems: 1, maxItems: 10 },
    ),
    defaultTab: Type.Optional(TabId),
  },
  { additionalProperties: false },
);
export type TabsPropsT = Static<typeof TabsProps>;

/* -------------------------------------------------------------------------- */
/* Catalog                                                                    */
/* -------------------------------------------------------------------------- */

export type CatalogChildrenMode = "none" | "list";

export type CatalogEntry = {
  props: TObject;
  children: CatalogChildrenMode;
  description: string;
  /** Extra semantic checks that TypeBox cannot express on its own. */
  check?: (props: Record<string, unknown>) => string[];
};

function checkForm(props: Record<string, unknown>): string[] {
  const issues: string[] = [];
  if (!Array.isArray(props.fields)) return issues;
  const seen = new Set<string>();
  for (const field of props.fields) {
    if (!isRecord(field) || typeof field.id !== "string") continue;
    if (seen.has(field.id)) issues.push(`duplicate field id "${field.id}"`);
    seen.add(field.id);
  }
  return issues;
}

function checkTabs(props: Record<string, unknown>): string[] {
  const issues: string[] = [];
  if (!Array.isArray(props.tabs)) return issues;
  const ids = new Set<string>();
  for (const tab of props.tabs) {
    if (!isRecord(tab) || typeof tab.id !== "string") continue;
    if (ids.has(tab.id)) issues.push(`duplicate tab id "${tab.id}"`);
    ids.add(tab.id);
  }
  if (typeof props.defaultTab === "string" && !ids.has(props.defaultTab)) {
    issues.push(`defaultTab "${props.defaultTab}" does not match a tab id`);
  }
  return issues;
}

function checkGallery(props: Record<string, unknown>): string[] {
  const issues: string[] = [];
  if (!Array.isArray(props.images)) return issues;
  props.images.forEach((image, index) => {
    if (!isRecord(image)) return;
    const issue = imageSourceIssues(image);
    if (issue) issues.push(`images.${index}: ${issue}`);
  });
  return issues;
}

function checkImage(props: Record<string, unknown>): string[] {
  const issue = imageSourceIssues(props);
  return issue ? [issue] : [];
}

export const catalog = {
  Stack: {
    props: StackProps,
    children: "list",
    description: 'Flex container. direction "row" or "column", optional gap (px) and cross-axis align.',
  },
  Row: {
    props: RowProps,
    children: "list",
    description: "Horizontal flex row with wrapping by default, optional gap, align, justify and wrap.",
  },
  Card: {
    props: CardProps,
    children: "list",
    description: "Bordered panel with optional title and subtitle wrapping child elements.",
  },
  Heading: {
    props: HeadingProps,
    children: "none",
    description: "Section heading (h1–h3), level 1–3 (default 2).",
  },
  Text: {
    props: TextProps,
    children: "none",
    description: "Paragraph text with tone (default, muted, danger, success) and size (sm, md, lg).",
  },
  Badge: {
    props: BadgeProps,
    children: "none",
    description: "Compact status label with tone.",
  },
  Divider: {
    props: DividerProps,
    children: "none",
    description: "Horizontal rule separating content.",
  },
  Alert: {
    props: AlertProps,
    children: "none",
    description: "Inline callout with tone (info, success, warning, danger), optional title and message.",
  },
  Stat: {
    props: StatProps,
    children: "none",
    description: "Single metric card with label, value and optional hint.",
  },
  KeyValue: {
    props: KeyValueProps,
    children: "none",
    description: "List of label/value pairs, one or two columns.",
  },
  Table: {
    props: TableProps,
    children: "none",
    description: "Data table with typed columns, scalar rows, optional caption and maxRows truncation.",
  },
  BarChart: {
    props: BarChartProps,
    children: "none",
    description: "Simple horizontal bar chart for non-negative label/value pairs.",
  },
  Progress: {
    props: ProgressProps,
    children: "none",
    description: "Determinate progress bar for a value between 0 and 1.",
  },
  Image: {
    props: ImageProps,
    children: "none",
    description: "Image from a host artifact name or a safe base64 data:image URL.",
    check: checkImage,
  },
  ImageCompare: {
    props: ImageCompareProps,
    children: "none",
    description: "Side-by-side before/after comparison of two image artifacts.",
  },
  Code: {
    props: CodeProps,
    children: "none",
    description: "Monospace code block with optional language label and max height.",
  },
  Diff: {
    props: DiffProps,
    children: "none",
    description: "Line-based before/after text diff with added and removed lines highlighted.",
  },
  FileTree: {
    props: FileTreeProps,
    children: "none",
    description: "Nested file tree from relative paths with an optional selected path.",
  },
  Gallery: {
    props: GalleryProps,
    children: "none",
    description: "Responsive grid of images from artifacts or safe data URLs.",
    check: checkGallery,
  },
  Form: {
    props: FormProps,
    children: "none",
    description: "Form built from gate FormField definitions. Submitting emits typed values via submitAction.",
    check: checkForm,
  },
  Button: {
    props: ButtonProps,
    children: "none",
    description: "Action button. Clicking emits the action with the current form values.",
  },
  Tabs: {
    props: TabsProps,
    children: "none",
    description: "Tabbed panels. Each tab lists element ids rendered as its content.",
    check: checkTabs,
  },
} as const satisfies Record<string, CatalogEntry>;

export type CatalogComponentName = keyof typeof catalog;

/** Uppercase alias for consumers that prefer a constant-style export. */
export const CATALOG = catalog;

export function catalogEntry(type: string): CatalogEntry | undefined {
  return (catalog as Record<string, CatalogEntry>)[type];
}

/* -------------------------------------------------------------------------- */
/* Validation                                                                 */
/* -------------------------------------------------------------------------- */

export type ElementValidation =
  | { ok: true; entry: CatalogEntry; props: Record<string, unknown> }
  | { ok: false; entry?: CatalogEntry; issues: string[] };

/** Validate one element's component name and props against the catalog. */
export function validateElement(type: unknown, props: unknown): ElementValidation {
  if (typeof type !== "string" || type.length === 0) {
    return { ok: false, issues: ["component type must be a non-empty string"] };
  }
  const entry = catalogEntry(type);
  if (!entry) return { ok: false, issues: [`unknown component "${type}"`] };
  const raw = props === undefined || props === null ? {} : props;
  if (!Value.Check(entry.props, raw)) {
    const issues = [...Value.Errors(entry.props, raw)].map((error) => `${formatPath(error.path)}: ${error.message}`);
    if (issues.length === 0) issues.push("invalid props");
    return { ok: false, entry, issues };
  }
  const extra = entry.check?.(raw as Record<string, unknown>) ?? [];
  if (extra.length > 0) return { ok: false, entry, issues: extra };
  return { ok: true, entry, props: raw as Record<string, unknown> };
}

/** Element ids a node contributes to the render tree (including Tabs slots). */
export function elementChildIds(element: unknown): string[] {
  if (!isRecord(element)) return [];
  const ids: string[] = [];
  if (Array.isArray(element.children)) {
    for (const child of element.children) if (typeof child === "string") ids.push(child);
  }
  if (element.type === "Tabs" && isRecord(element.props) && Array.isArray(element.props.tabs)) {
    for (const tab of element.props.tabs) {
      if (isRecord(tab) && Array.isArray(tab.children)) {
        for (const child of tab.children) if (typeof child === "string") ids.push(child);
      }
    }
  }
  return ids;
}

export type SurfaceValidationResult = { ok: true; spec: UiSurfaceSpecT } | { ok: false; issues: string[] };

function specIssues(spec: unknown): string[] {
  const issues: string[] = [];
  if (!Value.Check(UiSurfaceSpec, spec)) {
    for (const error of Value.Errors(UiSurfaceSpec, spec)) {
      const where =
        error.path && error.path !== "/" ? `spec ${error.path.replace(/^\//, "").replaceAll("/", ".")}` : "spec";
      issues.push(`${where}: ${error.message}`);
    }
    if (issues.length === 0) issues.push("spec does not match UiSurfaceSpec");
    return issues;
  }
  return issues;
}

/**
 * Strict surface validation: contract shape + `surfaceIssues` + catalog prop
 * schemas + child acceptance + cycles + nesting depth.
 */
export function validateSurface(spec: UiSurfaceSpecT): SurfaceValidationResult {
  let issues: string[] = [];
  try {
    issues = specIssues(spec);
    if (issues.length > 0) return { ok: false, issues: Array.from(new Set(issues)) };

    issues.push(...surfaceIssues(spec));

    const elements = spec.elements as Record<string, { type: string; props?: unknown; children?: string[] }>;
    const ids = new Set(Object.keys(elements));

    if (ids.size > MAX_SURFACE_ELEMENTS) {
      issues.push(`surface has too many elements (${ids.size} > ${MAX_SURFACE_ELEMENTS})`);
    }

    for (const [id, element] of Object.entries(elements)) {
      const result = validateElement(element.type, element.props);
      if (!result.ok) {
        for (const issue of result.issues) issues.push(`element ${id} (${String(element.type)}): ${issue}`);
      } else if (result.entry.children === "none") {
        const childCount = Array.isArray(element.children) ? element.children.length : 0;
        if (childCount > 0) issues.push(`element ${id} (${String(element.type)}): does not accept children`);
      }

      if (element.type === "Tabs" && isRecord(element.props) && Array.isArray(element.props.tabs)) {
        for (const tab of element.props.tabs) {
          if (!isRecord(tab) || !Array.isArray(tab.children)) continue;
          for (const child of tab.children) {
            if (typeof child === "string" && !ids.has(child)) {
              issues.push(`element ${id} (Tabs): references missing child ${child}`);
            }
          }
        }
      }
    }

    // Cycle detection across all declared elements (not just root-reachable).
    const color = new Map<string, 1 | 2>();
    const reportedCycles = new Set<string>();
    const visit = (id: string) => {
      const state = color.get(id);
      if (state === 1) {
        if (!reportedCycles.has(id)) {
          reportedCycles.add(id);
          issues.push(`element ${id}: cycle detected`);
        }
        return;
      }
      if (state === 2) return;
      color.set(id, 1);
      for (const child of elementChildIds(elements[id])) {
        if (ids.has(child)) visit(child);
      }
      color.set(id, 2);
    };
    for (const id of ids) visit(id);

    // Longest-path depth from every node (cycles are already reported above).
    const depthMemo = new Map<string, number>();
    const active = new Set<string>();
    const depthOf = (id: string): number => {
      if (active.has(id)) return 0;
      const cached = depthMemo.get(id);
      if (cached !== undefined) return cached;
      active.add(id);
      let maxChild = 0;
      for (const child of elementChildIds(elements[id])) {
        if (!ids.has(child)) continue;
        maxChild = Math.max(maxChild, depthOf(child));
      }
      active.delete(id);
      const depth = 1 + maxChild;
      depthMemo.set(id, depth);
      return depth;
    };
    let deepest = 0;
    for (const id of ids) deepest = Math.max(deepest, depthOf(id));
    if (deepest > MAX_SURFACE_DEPTH) {
      issues.push(`surface exceeds maximum nesting depth (${deepest} > ${MAX_SURFACE_DEPTH})`);
    }
  } catch (error) {
    issues.push(`surface validation failed: ${error instanceof Error ? error.message : String(error)}`);
  }

  const unique = Array.from(new Set(issues));
  return unique.length > 0 ? { ok: false, issues: unique } : { ok: true, spec };
}

/**
 * Structural issues that make a surface unsafe or meaningless to render
 * partially. Contract failures on an individual element's `props` shape are
 * recoverable: the renderer turns that element into an inline fallback notice
 * while its siblings keep rendering.
 */
export function isFatalSurfaceIssue(issue: string): boolean {
  if (/^spec elements\.[^.]+\.props\b/.test(issue)) return false;
  return (
    /^spec\b/.test(issue) ||
    /^surface validation failed/.test(issue) ||
    /is not an element/.test(issue) ||
    /too many elements/.test(issue) ||
    /cycle detected/.test(issue) ||
    /maximum nesting depth/.test(issue)
  );
}
