export const DEFAULT_FOCUS_ID = "u-4877";

export interface SeedUnit {
  id: string;
  kind: "source" | "fact";
  text: string;
  closed: boolean;
}

export interface SeedFact {
  id: string;
  subject: string;
  predicate: string;
  object: string;
  unitId: string;
  state: "approved" | "closed";
}

export interface SeedEdge {
  id: string;
  source: string;
  target: string;
  type: "SUPERSEDES" | "DERIVED_FROM";
}

/** Authored seed from design/ui/data.js. The 4,000-fact stress set is not part of this. */
export const AUTHORED_UNITS: readonly SeedUnit[] = [
  {
    id: "u-3001",
    kind: "source",
    text: "Project brief b-2941.",
    closed: false,
  },
  {
    id: "u-4821",
    kind: "fact",
    text: "Concise. Name the audience in the first line.",
    closed: false,
  },
  {
    id: "u-5102",
    kind: "fact",
    text: "Audience is platform engineers.",
    closed: false,
  },
  {
    id: "u-2201",
    kind: "source",
    text: "ADR-0008. Cite format is link + id.",
    closed: false,
  },
  {
    id: "u-4877",
    kind: "fact",
    text: "Cite format is link + id. No free text.",
    closed: false,
  },
  {
    id: "u-1944",
    kind: "fact",
    text: "Cite format was free text.",
    closed: true,
  },
];

export const AUTHORED_FACTS: readonly SeedFact[] = [
  {
    id: "fr-tone",
    subject: "tone",
    predicate: "is",
    object: "concise",
    unitId: "u-4821",
    state: "approved",
  },
  {
    id: "fr-audience",
    subject: "audience",
    predicate: "is",
    object: "platform engineers",
    unitId: "u-5102",
    state: "approved",
  },
  {
    id: "fr-cite",
    subject: "cite format",
    predicate: "is",
    object: "link + id",
    unitId: "u-4877",
    state: "approved",
  },
  {
    id: "fr-cite-old",
    subject: "cite format",
    predicate: "was",
    object: "free text",
    unitId: "u-1944",
    state: "closed",
  },
];

export const AUTHORED_EDGES: readonly SeedEdge[] = [
  { id: "me-1", source: "u-4821", target: "u-3001", type: "DERIVED_FROM" },
  { id: "me-2", source: "u-5102", target: "u-3001", type: "DERIVED_FROM" },
  { id: "me-3", source: "u-4877", target: "u-2201", type: "DERIVED_FROM" },
  { id: "me-4", source: "u-4877", target: "u-1944", type: "SUPERSEDES" },
];
