import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadRetainRecord, saveRetainRecord } from './retain-record'

const MUTATED_BODY = 'MUTATED_BETA'

describe('retain-record', () => {
  const cleanup: string[] = []

  afterEach(() => {
    for (const dir of cleanup.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('saves and loads a TypeBox record round-trip when dest still exists', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-retain-rec-'))
    const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-retain-dest-'))
    cleanup.push(dir, dest)
    const record = {
      runId: 'run-abc123',
      dest,
      projectRoot: '/tmp/ultra-proj-x',
      summary: `${MUTATED_BODY}\nADDED_FILE`,
    }
    saveRetainRecord(dir, record)
    expect(loadRetainRecord(dir)).toEqual(record)
  })

  it('returns null when dest is missing as a directory', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-retain-rec-'))
    const dest = path.join(dir, 'gone-dest')
    cleanup.push(dir)
    saveRetainRecord(dir, {
      runId: 'run-abc123',
      dest,
      projectRoot: '/tmp/ultra-proj-x',
      summary: MUTATED_BODY,
    })
    expect(loadRetainRecord(dir)).toBeNull()
  })

  it('returns null after the dest directory is deleted', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-retain-rec-'))
    const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-retain-dest-'))
    cleanup.push(dir, dest)
    saveRetainRecord(dir, {
      runId: 'run-abc123',
      dest,
      projectRoot: '/tmp/ultra-proj-x',
      summary: MUTATED_BODY,
    })
    fs.rmSync(dest, { recursive: true, force: true })
    expect(loadRetainRecord(dir)).toBeNull()
  })

  it('returns null when no record file exists', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-retain-fresh-'))
    cleanup.push(dir)
    expect(loadRetainRecord(dir)).toBeNull()
  })
})
