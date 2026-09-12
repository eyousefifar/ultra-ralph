import fs from 'node:fs'
import path from 'node:path'
import { Type, type Static } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'

export const RetainRecordSchema = Type.Object(
  {
    runId: Type.String({ pattern: '^run-[a-z0-9]+$' }),
    dest: Type.String({ minLength: 1, maxLength: 4096 }),
    projectRoot: Type.String({ minLength: 1, maxLength: 4096 }),
    summary: Type.String({ minLength: 0, maxLength: 16_000 }),
  },
  { additionalProperties: false },
)

export type RetainRecord = Static<typeof RetainRecordSchema>

const RECORD_FILE = 'ultra-retain.json'

function recordPath(dir: string): string {
  return path.join(dir, RECORD_FILE)
}

function isExistingDirectory(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory()
  } catch {
    return false
  }
}

export function saveRetainRecord(dir: string, record: RetainRecord): void {
  fs.mkdirSync(dir, { recursive: true })
  const file = recordPath(dir)
  const payload: RetainRecord = {
    runId: record.runId,
    dest: record.dest,
    projectRoot: record.projectRoot,
    summary: record.summary,
  }
  const tmp = `${file}.tmp`
  const data = JSON.stringify(payload, null, 2)
  const fd = fs.openSync(tmp, 'w')
  try {
    fs.writeFileSync(fd, data, 'utf8')
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  fs.renameSync(tmp, file)
}

export function loadRetainRecord(dir: string): RetainRecord | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(fs.readFileSync(recordPath(dir), 'utf8'))
  } catch {
    return null
  }
  if (!Value.Check(RetainRecordSchema, parsed)) return null
  if (!isExistingDirectory(parsed.dest)) return null
  return parsed
}
