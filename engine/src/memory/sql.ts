export type SqlParam = string | number | bigint | null;

/** Implemented by the utility driver. Tests pass a fake. The renderer never opens the file. */
export interface SqlDriver {
  exec(sql: string): void;
  run(sql: string, params?: readonly SqlParam[]): void;
  all(sql: string, params?: readonly SqlParam[]): Record<string, unknown>[];
}
