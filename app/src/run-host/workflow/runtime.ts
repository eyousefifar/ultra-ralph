import { randomUUID } from 'node:crypto'
import type {
  ArtifactRecordT,
  RunErrorT,
  WorkflowRunEventDraft,
  WorkflowRunManifestT,
  WorkflowRunStatusT,
} from '../../shared/contracts/workflow-run'
import { evaluateCondition } from '../../shared/workflow/conditions'
import type { WorkflowLockT } from '../../shared/workflow/lockfile'
import { RUN_MANIFEST, RUN_STATE, ArtifactStore, readJsonFile, writeJsonAtomic, type StoredInput } from './artifact-store'
import type { CheckRunner } from './checks'
import type { StepExecutor } from './executor'
import { RunLog, isWorkflowRunState, type WorkflowRunState } from './run-log'
import { acceptedByName, allStepsSettled, createStepRecords, descendants, readyEntries, type WorkflowStepEntry } from './scheduler'
import { StepRunner } from './step-runner'
import { errorOf, resolvedRun, type StepOutcome } from './runtime-support'

export type WorkflowRunInputs = Readonly<Record<string, StoredInput>>

export type WorkflowRuntimeOptions = {
  lock: WorkflowLockT
  runDir: string
  executor: StepExecutor
  checks: CheckRunner
  inputs?: WorkflowRunInputs
  runId?: string
  /** Continue from state.json. A fresh run refuses an existing checkpoint. */
  resume?: boolean
  clock?: () => number
  signal?: AbortSignal
}

export type WorkflowRunResult = {
  status: WorkflowRunStatusT
  manifest: WorkflowRunManifestT
  runDir: string
  error?: RunErrorT
}

type PrepareResult =
  | { ok: true }
  | { ok: false; error: RunErrorT; stateReady: boolean }

/** A sequential, headless runtime over a compiled workflow lock. */
export class WorkflowRuntime {
  private readonly options: WorkflowRuntimeOptions
  private readonly store: ArtifactStore
  private readonly entries: readonly WorkflowStepEntry[]
  private readonly clock: () => number
  private state: WorkflowRunState | null = null
  private log: RunLog | null = null
  private runId = ''

  constructor(options: WorkflowRuntimeOptions) {
    this.options = options
    this.store = new ArtifactStore(options.runDir)
    this.entries = options.lock.ir.steps
    this.clock = options.clock ?? Date.now
  }

  private now(): number {
    return Math.floor(this.clock())
  }

  private get current(): WorkflowRunState {
    if (this.state === null) throw new Error('run state is not initialized')
    return this.state
  }

  private emit(draft: WorkflowRunEventDraft): void {
    if (this.log === null) throw new Error('event log is not initialized')
    this.log.append(draft)
  }

  private statePath(): string {
    const full = this.store.pathFor(RUN_STATE)
    if (full === null) throw new Error('state.json path is unsafe')
    return full
  }

  private manifestPath(): string {
    const full = this.store.pathFor(RUN_MANIFEST)
    if (full === null) throw new Error('run.json path is unsafe')
    return full
  }

  private buildManifest(state: WorkflowRunState): WorkflowRunManifestT {
    return {
      runId: state.runId,
      workflow: state.workflow,
      status: state.status,
      inputs: state.inputs,
      resolved: resolvedRun(),
      steps: state.steps,
      outputs: state.outputs,
      budgets: { startedAt: state.createdAt },
      cost: state.cost,
      createdAt: state.createdAt,
      ...(state.finishedAt === undefined ? {} : { finishedAt: state.finishedAt }),
      ...(state.error === undefined ? {} : { error: state.error }),
    }
  }

  private failureManifest(error: RunErrorT): WorkflowRunManifestT {
    const createdAt = this.state?.createdAt ?? this.now()
    const runId = this.runId === '' ? this.options.runId ?? 'run-unavailable' : this.runId
    return {
      runId,
      workflow: {
        id: this.options.lock.workflow.id,
        version: this.options.lock.workflow.version,
        irHash: this.options.lock.irHash,
      },
      status: 'failed',
      inputs: this.state?.inputs ?? {},
      resolved: resolvedRun(),
      steps: this.state?.steps ?? createStepRecords(this.entries),
      outputs: this.state?.outputs ?? [],
      budgets: { startedAt: createdAt },
      cost: this.state?.cost ?? { usd: 0, tokens: 0, calls: 0 },
      createdAt,
      finishedAt: this.now(),
      error,
    }
  }

  private save(): void {
    const state = this.current
    state.updatedAt = this.now()
    state.fingerprints = this.fingerprints()
    writeJsonAtomic(this.statePath(), state)
    writeJsonAtomic(this.manifestPath(), this.buildManifest(state))
  }

  private checkpoint(): void {
    this.save()
  }

  private prepare(): PrepareResult {
    this.store.prepare()
    return this.options.resume === true ? this.restore() : this.start()
  }

  private start(): PrepareResult {
    if (this.store.exists(RUN_STATE)) {
      const error = errorOf('contract_error', 'run directory already contains state.json; use resume')
      return { ok: false, error, stateReady: false }
    }
    this.runId = this.options.runId ?? randomUUID()
    this.state = {
      version: 1,
      runId: this.runId,
      workflow: {
        id: this.options.lock.workflow.id,
        version: this.options.lock.workflow.version,
        irHash: this.options.lock.irHash,
      },
      status: 'running',
      createdAt: this.now(),
      updatedAt: this.now(),
      inputs: {},
      steps: createStepRecords(this.entries),
      outputs: [],
      fingerprints: {},
      cost: { usd: 0, tokens: 0, calls: 0 },
    }
    this.log = new RunLog(this.store, this.runId, this.clock)
    this.emit({ type: 'run.started', workflow: this.state.workflow })
    const staged = this.store.stageInputs(this.options.lock.ir.inputs, this.options.inputs ?? {})
    if (!staged.ok) {
      return { ok: false, error: errorOf(staged.code, staged.message, { detail: staged.detail }), stateReady: true }
    }
    for (const artifact of staged.artifacts) this.state.inputs[artifact.name] = artifact
    this.state.fingerprints = this.fingerprints()
    this.save()
    return { ok: true }
  }

  private restore(): PrepareResult {
    const stored = readJsonFile<unknown>(this.statePath())
    if (stored === null) {
      if (!this.store.exists(RUN_STATE)) {
        return { ok: false, error: errorOf('contract_error', 'run checkpoint state.json is missing'), stateReady: false }
      }
      return { ok: false, error: errorOf('checkpoint_mismatch', 'state.json is not valid JSON'), stateReady: false }
    }
    if (!isWorkflowRunState(stored)) {
      return { ok: false, error: errorOf('checkpoint_mismatch', 'state.json does not match the run checkpoint shape'), stateReady: false }
    }
    if (
      stored.workflow.irHash !== this.options.lock.irHash
      || stored.workflow.id !== this.options.lock.workflow.id
      || stored.workflow.version !== this.options.lock.workflow.version
    ) {
      return { ok: false, error: errorOf('checkpoint_mismatch', 'checkpoint belongs to a different workflow lock'), stateReady: false }
    }
    if (this.options.runId !== undefined && this.options.runId !== stored.runId) {
      return { ok: false, error: errorOf('contract_error', 'checkpoint belongs to a different run id'), stateReady: false }
    }
    this.runId = stored.runId
    this.state = stored
    this.log = new RunLog(this.store, this.runId, this.clock)
    for (const record of Object.values(stored.inputs)) {
      if (!this.store.verify(record)) {
        return { ok: false, error: errorOf('checkpoint_mismatch', `input artifact ${record.name} changed since the checkpoint`), stateReady: true }
      }
    }
    for (const step of Object.values(stored.steps)) {
      for (const record of step.artifacts) {
        if (!this.store.verify(record)) {
          return { ok: false, error: errorOf('checkpoint_mismatch', `accepted artifact ${record.name} changed since the checkpoint`), stateReady: true }
        }
      }
    }
    stored.status = 'running'
    stored.error = undefined
    stored.finishedAt = undefined
    this.emit({ type: 'run.started', workflow: stored.workflow, resumed: true })
    this.save()
    return { ok: true }
  }

  private fingerprints(): Record<string, string> {
    const state = this.current
    const out: Record<string, string> = {}
    for (const record of Object.values(state.inputs)) out[record.path] = record.sha256
    for (const step of Object.values(state.steps)) {
      for (const record of step.artifacts) out[record.path] = record.sha256
    }
    return out
  }

  private artifactValues(): Record<string, unknown> {
    const out: Record<string, unknown> = {}
    for (const record of Object.values(acceptedByName(this.current))) {
      const bytes = this.store.read(record.path)
      if (bytes === null) continue
      if (record.mediaType === 'application/json') {
        try {
          out[record.name] = JSON.parse(bytes.toString('utf8'))
        } catch {
          /* an invalid JSON artifact cannot satisfy a condition */
        }
      } else {
        out[record.name] = bytes.toString('utf8')
      }
    }
    return out
  }

  private markDownstreamSkipped(failedId: string): void {
    const state = this.current
    for (const id of descendants(this.entries, failedId)) {
      const record = state.steps[id]
      if (record === undefined) continue
      if (!['pending', 'ready', 'retrying', 'running'].includes(record.status)) continue
      record.status = 'skipped'
      record.finishedAt = this.now()
      this.emit({ type: 'step.skipped', stepId: id, reason: `upstream ${failedId} failed` })
    }
  }

  private markRemainingSkipped(reason: string): void {
    const state = this.current
    for (const entry of this.entries) {
      const record = state.steps[entry.step.id]
      if (record === undefined) continue
      if (!['pending', 'ready', 'retrying', 'running'].includes(record.status)) continue
      record.status = 'skipped'
      record.finishedAt = this.now()
      this.emit({ type: 'step.skipped', stepId: entry.step.id, reason })
    }
  }

  private finishFailed(error: RunErrorT): WorkflowRunResult {
    const state = this.current
    this.markRemainingSkipped(error.message)
    state.status = 'failed'
    state.error = error
    state.finishedAt = this.now()
    this.save()
    this.emit({ type: 'run.failed', error })
    return { status: 'failed', manifest: this.buildManifest(state), runDir: this.store.runDir, error }
  }

  private finishCancelled(reason: string): WorkflowRunResult {
    const state = this.current
    for (const record of Object.values(state.steps)) {
      if (record.status === 'running' || record.status === 'checking') record.status = 'ready'
    }
    state.status = 'cancelled'
    state.finishedAt = this.now()
    this.save()
    this.emit({ type: 'run.cancelled', reason })
    return { status: 'cancelled', manifest: this.buildManifest(state), runDir: this.store.runDir }
  }

  private finishInterrupted(): WorkflowRunResult {
    const state = this.current
    for (const record of Object.values(state.steps)) {
      if (record.status === 'running' || record.status === 'checking') record.status = 'ready'
    }
    state.status = 'interrupted'
    state.finishedAt = this.now()
    this.save()
    return { status: 'interrupted', manifest: this.buildManifest(state), runDir: this.store.runDir }
  }

  private finishDone(): WorkflowRunResult {
    const available = acceptedByName(this.current)
    const outputs: ArtifactRecordT[] = []
    for (const decl of this.options.lock.ir.outputs) {
      const record = available[decl.name]
      if (record === undefined) {
        return this.finishFailed(errorOf('contract_error', `workflow output ${decl.name} was not produced`))
      }
      outputs.push(record)
    }
    const state = this.current
    state.outputs = outputs
    state.status = 'done'
    state.finishedAt = this.now()
    state.error = undefined
    this.save()
    this.emit({ type: 'run.done', outputs })
    return { status: 'done', manifest: this.buildManifest(state), runDir: this.store.runDir }
  }

  private async loop(): Promise<WorkflowRunResult> {
    for (;;) {
      if (this.options.signal?.aborted) return this.finishCancelled('the operator cancelled the run')
      const ready = readyEntries(this.entries, this.current.steps)
      if (ready.length === 0) {
        if (allStepsSettled(this.entries, this.current.steps)) return this.finishDone()
        return this.finishFailed(errorOf('contract_error', 'no steps are ready and the graph is not settled'))
      }
      const entry = ready[0] as WorkflowStepEntry
      const step = entry.step
      const record = this.current.steps[step.id]
      if (step.type === 'gate') {
        return this.finishFailed(errorOf('ui_failed', `gate step ${step.id} is not supported by this runtime slice`, { stepId: step.id }))
      }
      if (step.when !== undefined && !evaluateCondition(step.when, this.artifactValues())) {
        record.status = 'skipped'
        record.finishedAt = this.now()
        this.emit({ type: 'step.skipped', stepId: step.id, reason: 'when condition was false' })
        this.checkpoint()
        continue
      }
      if (record.status === 'pending') {
        record.visits += 1
        if (record.visits > (step.maxVisits ?? 1)) {
          return this.finishFailed(errorOf('cycle_limit', `step ${step.id} exceeded maxVisits`, { stepId: step.id }))
        }
        record.status = 'ready'
        this.emit({ type: 'step.ready', stepId: step.id })
      }
      const runner = new StepRunner({
        runId: this.runId,
        state: this.current,
        lock: this.options.lock,
        store: this.store,
        executor: this.options.executor,
        checks: this.options.checks,
        clock: this.clock,
        signal: this.options.signal,
        emit: (draft) => this.emit(draft),
        checkpoint: () => this.checkpoint(),
        markDownstreamSkipped: (failedId) => this.markDownstreamSkipped(failedId),
      })
      const outcome: StepOutcome = await runner.run(entry)
      if (outcome.kind === 'done') continue
      if (outcome.kind === 'failed') return this.finishFailed(outcome.error)
      if (outcome.kind === 'interrupted') return this.finishInterrupted()
      return this.finishCancelled(outcome.reason)
    }
  }

  async run(): Promise<WorkflowRunResult> {
    const prepared = this.prepare()
    if (!prepared.ok) {
      if (prepared.stateReady) return this.finishFailed(prepared.error)
      return {
        status: 'failed',
        manifest: this.failureManifest(prepared.error),
        runDir: this.store.runDir,
        error: prepared.error,
      }
    }
    try {
      return await this.loop()
    } catch (error) {
      const message = error instanceof Error ? error.message : 'runtime failed'
      return this.finishFailed(errorOf('harness_error', message))
    }
  }
}
