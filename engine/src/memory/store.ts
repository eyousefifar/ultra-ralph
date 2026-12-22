import type { FactWindowT, NeighborhoodT, UnitWindowT } from "@shared/contracts/memory";
import { MEM_EDGE_CAP, memoryNeighborhood } from "@shared/memory/neighborhood";
import {
  FACT_COUNT_SQL,
  FACT_MATCH_SQL,
  FACT_PAGE_ALL_SQL,
  FACT_PAGE_SQL,
  SCHEMA_SQL,
  UNIT_COUNT_SQL,
  UNIT_MATCH_SQL,
  UNIT_PAGE_ALL_SQL,
  UNIT_PAGE_SQL,
  foldText,
  repeatNeedle,
} from "@shared/memory/search";
import {
  AUTHORED_EDGES,
  AUTHORED_FACTS,
  AUTHORED_UNITS,
  type SeedEdge,
  type SeedFact,
  type SeedUnit,
} from "@shared/memory/seed";
import type { SqlDriver, SqlParam } from "./sql";
import { buildStressCorpus } from "./stress";

function num(value: unknown): number {
  return typeof value === "number" ? value : Number(value ?? 0);
}

function insertUnit(driver: SqlDriver, unit: SeedUnit): void {
  driver.run("INSERT INTO units (id, kind, text, closed, text_fold, kind_fold) VALUES (?, ?, ?, ?, ?, ?)", [
    unit.id,
    unit.kind,
    unit.text,
    unit.closed ? 1 : 0,
    foldText(unit.text),
    foldText(unit.kind),
  ]);
}

function insertFact(driver: SqlDriver, fact: SeedFact): void {
  driver.run(
    `INSERT INTO facts (
      id, subject, predicate, object, unit_id, state,
      subject_fold, predicate_fold, object_fold, unit_fold, state_fold
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      fact.id,
      fact.subject,
      fact.predicate,
      fact.object,
      fact.unitId,
      fact.state,
      foldText(fact.subject),
      foldText(fact.predicate),
      foldText(fact.object),
      foldText(fact.unitId),
      foldText(fact.state),
    ],
  );
}

function insertEdge(driver: SqlDriver, edge: SeedEdge): void {
  if (edge.type !== "SUPERSEDES" && edge.type !== "DERIVED_FROM") return;
  driver.run("INSERT INTO edges (id, source, target, type) VALUES (?, ?, ?, ?)", [
    edge.id,
    edge.source,
    edge.target,
    edge.type,
  ]);
}

function writeRows(
  driver: SqlDriver,
  units: readonly SeedUnit[],
  facts: readonly SeedFact[],
  edges: readonly SeedEdge[],
): void {
  driver.exec("BEGIN");
  try {
    for (const unit of units) insertUnit(driver, unit);
    for (const fact of facts) insertFact(driver, fact);
    for (const edge of edges) insertEdge(driver, edge);
    driver.exec("COMMIT");
  } catch (err) {
    try {
      driver.exec("ROLLBACK");
    } catch {
      /* the original error is the one that matters */
    }
    throw err;
  }
}

export function queryFacts(driver: SqlDriver, q: string, offset: number, limit: number): FactWindowT {
  const total = num(driver.all(FACT_COUNT_SQL)[0]?.n);
  const trimmed = q.trim();
  if (!trimmed) {
    const rows = driver.all(FACT_PAGE_ALL_SQL, [limit, offset]).map(factFrom);
    return { total, matched: total, rows };
  }
  const needle = repeatNeedle(trimmed, 5);
  const matched = num(driver.all(FACT_MATCH_SQL, needle)[0]?.n);
  const rows = driver.all(FACT_PAGE_SQL, [...needle, limit, offset]).map(factFrom);
  return { total, matched, rows };
}

export function queryUnits(driver: SqlDriver, q: string, offset: number, limit: number): UnitWindowT {
  const total = num(driver.all(UNIT_COUNT_SQL)[0]?.n);
  const trimmed = q.trim();
  if (!trimmed) {
    const rows = driver.all(UNIT_PAGE_ALL_SQL, [limit, offset]).map(unitFrom);
    return { total, matched: total, rows };
  }
  const needle = repeatNeedle(trimmed, 3);
  const matched = num(driver.all(UNIT_MATCH_SQL, needle)[0]?.n);
  const rows = driver.all(UNIT_PAGE_SQL, [...needle, limit, offset]).map(unitFrom);
  return { total, matched, rows };
}

function factFrom(row: Record<string, unknown>): FactWindowT["rows"][number] {
  return {
    id: String(row.id),
    subject: String(row.subject),
    predicate: String(row.predicate),
    object: String(row.object),
    unitId: String(row.unit_id),
    state: row.state === "closed" ? "closed" : "approved",
  };
}

function unitFrom(row: Record<string, unknown>): UnitWindowT["rows"][number] {
  const kind = row.kind === "source" ? "source" : "fact";
  return {
    id: String(row.id),
    kind,
    text: String(row.text),
    closed: row.closed === 1 || row.closed === true,
  };
}

export function queryNeighborhood(driver: SqlDriver, focusId: string): NeighborhoodT {
  const stored = driver.all("SELECT id, source, target, type FROM edges").map((row) => ({
    id: String(row.id),
    source: String(row.source),
    target: String(row.target),
    type: String(row.type),
  }));
  const walk = memoryNeighborhood(focusId, stored);
  if (walk.nodes.length === 0) return { nodes: [], edges: [], clipped: false };
  const ids = walk.nodes.slice(0, 36);
  const marks = ids.map(() => "?").join(", ");
  const params = ids as SqlParam[];
  const units = new Map(
    driver
      .all(`SELECT id, kind, text, closed FROM units WHERE id IN (${marks})`, params)
      .map((row) => [String(row.id), row]),
  );
  const facts = new Map(
    driver
      .all(`SELECT subject, predicate, object, unit_id, state FROM facts WHERE unit_id IN (${marks})`, params)
      .map((row) => [String(row.unit_id), row]),
  );
  const depthOf = new Map<string, number>();
  walk.layers.forEach((layer, depth) => {
    for (const id of layer) depthOf.set(id, depth);
  });
  const nodes: NeighborhoodT["nodes"] = [];
  for (const id of ids) {
    const unit = units.get(id);
    if (!unit) continue;
    const fact = facts.get(id);
    const kind = unit.kind === "source" ? "source" : "fact";
    const text = String(unit.text);
    const line = fact ? `${String(fact.subject)} ${String(fact.predicate)} ${String(fact.object)}` : text;
    nodes.push({
      id,
      kind,
      text,
      closed: unit.closed === 1 || unit.closed === true,
      depth: depthOf.get(id) ?? 0,
      line,
    });
  }
  const kept = new Set(nodes.map((node) => node.id));
  const allEdges = walk.edges.filter(
    (edge): edge is NeighborhoodT["edges"][number] =>
      kept.has(edge.source) && kept.has(edge.target) && (edge.type === "SUPERSEDES" || edge.type === "DERIVED_FROM"),
  );
  const edges = allEdges.slice(0, MEM_EDGE_CAP);
  return { nodes, edges, clipped: walk.clipped || allEdges.length > MEM_EDGE_CAP };
}

export interface MemoryDb {
  facts(q: string, offset: number, limit: number): FactWindowT;
  memories(q: string, offset: number, limit: number): UnitWindowT;
  neighborhood(focusId: string): NeighborhoodT;
  insertStress(): void;
}

export function openMemoryStore(driver: SqlDriver): MemoryDb {
  driver.exec(SCHEMA_SQL);
  const existing = num(driver.all(UNIT_COUNT_SQL)[0]?.n);
  if (existing === 0) writeRows(driver, AUTHORED_UNITS, AUTHORED_FACTS, AUTHORED_EDGES);
  return {
    facts: (q, offset, limit) => queryFacts(driver, q, offset, limit),
    memories: (q, offset, limit) => queryUnits(driver, q, offset, limit),
    neighborhood: (focusId) => queryNeighborhood(driver, focusId),
    insertStress() {
      const corpus = buildStressCorpus();
      writeRows(driver, corpus.units, corpus.facts, corpus.edges);
    },
  };
}
