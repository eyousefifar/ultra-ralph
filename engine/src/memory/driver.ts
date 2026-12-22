import { Database } from "bun:sqlite";
import type { SqlDriver, SqlParam } from "./sql";

/**
 * The only module in the engine that imports bun:sqlite. The memory role opens
 * this file; the run role and renderer never do. SQLite, not Postgres: the
 * cockpit is local. The memory-nexus scale profile is the wrong install.
 */
export function openDatabase(file: string): SqlDriver & { close(): void } {
  const db = new Database(file, { create: true });
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");
  const bind = (params?: readonly SqlParam[]): SqlParam[] => (params ? [...params] : []);
  return {
    exec(sql: string) {
      db.exec(sql);
    },
    run(sql: string, params?: readonly SqlParam[]) {
      db.prepare(sql).run(...bind(params));
    },
    all(sql: string, params?: readonly SqlParam[]) {
      return db.prepare(sql).all(...bind(params)) as Record<string, unknown>[];
    },
    close() {
      db.close();
    },
  };
}
