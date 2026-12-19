import fs from 'node:fs'
import path from 'node:path'
import type { ArtifactRecordT, RunCostT, RunErrorT, StepRecordT } from '../../shared/contracts/workflow-run'
import type {
  WorkflowRunEventDraft,
  WorkflowRunEventT,
  WorkflowRunRefT,
  WorkflowRunStatusT,
} from '../../shared/contracts/workflow-run'
import { RUN_EVENTS, type ArtifactStore } from './artifact-store'

/** Durable checkpoint. `run.json` is the public manifest; this is resume state. */
export type WorkflowRunState = {
  version: 1
  runId: string
  workflow: WorkflowRunRefT
  status: WorkflowRunStatusT
  createdAt: number
  updatedAt: number
  finishedAt?: number
  inputs: Record<string, ArtifactRecordT>
  steps: Record<string, StepRecordT>
  outputs: ArtifactRecordT[]
  fingerprints: Record<string, string>
  cost: RunCostT
  error?: RunErrorT
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function isWorkflowRunState(value: unknown): value is WorkflowRunState {
  if (!isRecord(value)) return false
  if (value.version !== 1) return false
  if (typeof value.runId !== 'string' || typeof value.status !== 'string') return false
  if (!isRecord(value.workflow) || typeof value.workflow.irHash !== 'string') return false
  if (!isRecord(value.steps) || !isRecord(value.inputs) || !isRecord(value.fingerprints)) return false
  if (!Array.isArray(value.outputs) || !isRecord(value.cost)) return false
  return typeof value.createdAt === 'number' && typeof value.updatedAt === 'number'
}

export class RunLog {
  private readonly store: ArtifactStore
  private readonly runId: string
  private readonly clock: () => number
  private nextSeq: number

  constructor(store: ArtifactStore, runId: string, clock: () => number) {
    this.store = store
    this.runId = runId
    this.clock = clock
    this.nextSeq = this.highestSeq() + 1
  }

  private file(): string {
    const full = this.store.pathFor(RUN_EVENTS)
    if (full === null) throw new Error('events.jsonl path is unsafe')
    return full
  }

  private highestSeq(): number {
    let text = ''
    try {
      text = fs.readFileSync(this.file(), 'utf8')
    } catch {
      return 0
    }
    let highest = 0
    for (const line of text.split('\n')) {
      if (line.trim().length === 0) continue
      try {
        const value: unknown = JSON.parse(line)
        if (isRecord(value) && typeof value.seq === 'number' && value.seq > highest) highest = value.seq
      } catch {
        /* a torn final line is ignored; the next append still has a fresh seq */
      }
    }
    return highest
  }

  append(draft: WorkflowRunEventDraft): WorkflowRunEventT {
    const event = {
      ...draft,
      runId: this.runId,
      seq: this.nextSeq,
      at: this.clock(),
    } as WorkflowRunEventT
    this.nextSeq += 1
    fs.mkdirSync(path.dirname(this.file()), { recursive: true })
    fs.appendFileSync(this.file(), `${JSON.stringify(event)}\n`, 'utf8')
    return event
  }

  read(): WorkflowRunEventT[] {
    let text = ''
    try {
      text = fs.readFileSync(this.file(), 'utf8')
    } catch {
      return []
    }
    const events: WorkflowRunEventT[] = []
    for (const line of text.split('\n')) {
      if (line.trim().length === 0) continue
      try {
        events.push(JSON.parse(line) as WorkflowRunEventT)
      } catch {
        /* ignore a torn final line */
      }
    }
    return events
  }
}
