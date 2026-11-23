import { DatabaseSync } from 'node:sqlite'
import type { SqlDriver, SqlParam } from './sql'

/**
 * The only module that imports node:sqlite. Main, the renderer, and run-host
 * do not open this file. SQLite, not Postgres: the cockpit is local. The
 * memory-nexus scale profile is the wrong install.
 */
export function openDatabase(file: string): SqlDriver & { close(): void } {
  const db = new DatabaseSync(file)
  const bind = (params?: readonly SqlParam[]): SqlParam[] => (params ? [...params] : [])
  return {
    exec(sql: string) {
      db.exec(sql)
    },
    run(sql: string, params?: readonly SqlParam[]) {
      db.prepare(sql).run(...bind(params))
    },
    all(sql: string, params?: readonly SqlParam[]) {
      return db.prepare(sql).all(...bind(params))
    },
    close() {
      db.close()
    },
  }
}
