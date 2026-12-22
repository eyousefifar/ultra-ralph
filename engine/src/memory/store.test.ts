import { describe, expect, it } from "bun:test";
import { AUTHORED_EDGES, AUTHORED_FACTS, AUTHORED_UNITS } from "@shared/memory/seed";
import type { SqlDriver, SqlParam } from "./sql";
import { openMemoryStore, queryFacts, queryNeighborhood } from "./store";

function callsOf(): {
  driver: SqlDriver;
  calls: { sql: string; params: readonly SqlParam[] }[];
} {
  const calls: { sql: string; params: readonly SqlParam[] }[] = [];
  const driver: SqlDriver = {
    exec() {},
    run() {},
    all(sql, params = []) {
      calls.push({ sql, params });
      if (sql.includes("COUNT(*)") && sql.includes("subject_fold")) return [{ n: 1 }];
      if (sql.includes("COUNT(*)") && sql.includes("FROM facts")) return [{ n: 4 }];
      if (sql.includes("FROM facts")) {
        return [
          {
            id: "fr-cite",
            subject: "cite format",
            predicate: "is",
            object: "link + id",
            unit_id: "u-4877",
            state: "approved",
          },
        ];
      }
      if (sql.includes("FROM edges")) {
        return AUTHORED_EDGES.map((edge) => ({ ...edge }));
      }
      if (sql.includes("FROM units")) {
        return AUTHORED_UNITS.map((unit) => ({
          id: unit.id,
          kind: unit.kind,
          text: unit.text,
          closed: unit.closed ? 1 : 0,
        }));
      }
      if (sql.includes("unit_id")) {
        return AUTHORED_FACTS.map((fact) => ({
          subject: fact.subject,
          predicate: fact.predicate,
          object: fact.object,
          unit_id: fact.unitId,
          state: fact.state,
        }));
      }
      return [];
    },
  };
  return { driver, calls };
}

describe("memory store queries", () => {
  it("searches case-insensitively and reports N of M", () => {
    const { driver, calls } = callsOf();
    const page = queryFacts(driver, "LINK", 0, 20);
    expect(page.total).toBe(4);
    expect(page.matched).toBe(1);
    expect(page.rows[0]?.unitId).toBe("u-4877");
    const folded = calls.find((call) => call.sql.includes("subject_fold LIKE"));
    expect(folded?.params[0]).toBe("%link%");
  });

  it("returns the cite cluster under the cap", () => {
    const { driver } = callsOf();
    const graph = queryNeighborhood(driver, "u-4877");
    expect(graph.clipped).toBe(false);
    expect(graph.nodes.length).toBeLessThan(36);
    expect(graph.nodes.map((node) => node.id)).toEqual(expect.arrayContaining(["u-4877", "u-2201", "u-1944"]));
    expect(
      graph.edges.every(
        (edge) =>
          graph.nodes.some((node) => node.id === edge.source) && graph.nodes.some((node) => node.id === edge.target),
      ),
    ).toBe(true);
  });

  it("does not write the stress set until insertStress", () => {
    let runs = 0;
    const driver: SqlDriver = {
      exec() {},
      run() {
        runs += 1;
      },
      all(sql) {
        if (sql.includes("COUNT")) return [{ n: 6 }];
        return [];
      },
    };
    const store = openMemoryStore(driver);
    expect(runs).toBe(0);
    store.insertStress();
    expect(runs).toBeGreaterThan(4000);
  });
});
