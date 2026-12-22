export function foldText(value: string): string {
  return value.toLowerCase();
}

/** Case-folded LIKE needle. `%`, `_`, and `\` in the query are literals. */
export function likeNeedle(query: string): string {
  const folded = foldText(query.trim());
  const escaped = folded.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");
  return `%${escaped}%`;
}

export function countLabel(matched: number, total: number): string {
  const full = total.toLocaleString("en-US");
  if (matched === total) return full;
  return `${matched.toLocaleString("en-US")} of ${full}`;
}

const LIKE = "LIKE ? ESCAPE '\\'";

export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS units (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  closed INTEGER NOT NULL,
  text_fold TEXT NOT NULL,
  kind_fold TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS facts (
  id TEXT PRIMARY KEY,
  subject TEXT NOT NULL,
  predicate TEXT NOT NULL,
  object TEXT NOT NULL,
  unit_id TEXT NOT NULL,
  state TEXT NOT NULL,
  subject_fold TEXT NOT NULL,
  predicate_fold TEXT NOT NULL,
  object_fold TEXT NOT NULL,
  unit_fold TEXT NOT NULL,
  state_fold TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS edges (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  target TEXT NOT NULL,
  type TEXT NOT NULL
);
`;

export const FACT_COUNT_SQL = "SELECT COUNT(*) AS n FROM facts";
export const UNIT_COUNT_SQL = "SELECT COUNT(*) AS n FROM units";

export const FACT_MATCH_SQL = `SELECT COUNT(*) AS n FROM facts WHERE subject_fold ${LIKE} OR predicate_fold ${LIKE} OR object_fold ${LIKE} OR unit_fold ${LIKE} OR state_fold ${LIKE}`;

export const FACT_PAGE_SQL = `SELECT id, subject, predicate, object, unit_id, state FROM facts WHERE subject_fold ${LIKE} OR predicate_fold ${LIKE} OR object_fold ${LIKE} OR unit_fold ${LIKE} OR state_fold ${LIKE} ORDER BY id LIMIT ? OFFSET ?`;

export const FACT_PAGE_ALL_SQL =
  "SELECT id, subject, predicate, object, unit_id, state FROM facts ORDER BY id LIMIT ? OFFSET ?";

export const UNIT_MATCH_SQL = `SELECT COUNT(*) AS n FROM units WHERE text_fold ${LIKE} OR id ${LIKE} OR kind_fold ${LIKE}`;

export const UNIT_PAGE_SQL = `SELECT id, kind, text, closed FROM units WHERE text_fold ${LIKE} OR id ${LIKE} OR kind_fold ${LIKE} ORDER BY id LIMIT ? OFFSET ?`;

export const UNIT_PAGE_ALL_SQL = "SELECT id, kind, text, closed FROM units ORDER BY id LIMIT ? OFFSET ?";

export function repeatNeedle(query: string, times: number): string[] {
  const needle = likeNeedle(query);
  return Array.from({ length: times }, () => needle);
}
