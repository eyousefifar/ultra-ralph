import { configure, makeObservable, observable, computed, action, runInAction } from 'mobx'
import { Value } from '@sinclair/typebox/value'
import { RunEvent, type RunEventT, type GateEvalEventT, type RunSummaryT } from '@shared/contracts/run'
import { graphStore } from './graph-store'
import { projectStore } from './project-store'
import { attemptDiff, attemptSnapshots, buildReviewInfo, type AttemptDiff, type AttemptSnapshot, type ReviewInfo } from './run-review-support'
import { installTestBridge } from './run-store.bridge'
import { openReview, confirmRun as confirmReviewedRun, cancelReview as closeReview } from './run-review-flow'

// Engine truth arrives over the run channel; this store renders it. MobX starts here
// (GOAL engineering rule 3) — one small store for the run surface.
configure({ enforceActions: 'always' })

const EVENT_HISTORY_LIMIT = 500
const LOG_LINES_LIMIT = 400
const ACK_WINDOW = 16
/** Persisted history cap — bounded like every retained surface. */
const MAX_HISTORY = 20

export type RunEventPayload = RunEventT
/** Only node-log lines enter the timeline ring. */
export type LogLineT = Extract<RunEventT, { type: 'node-log' }>

export class RunStore {
  events: RunEventT[] = []
  /** Bounded ring of log lines for the timeline (newest last). */
  logLines: LogLineT[] = []
  nodeStatus: Record<string, string> = {}
  totals = { tokens: 0, costUsd: 0 }
  finished = false
  running = false
  lastSeq = 0
  ackedThrough = 0
  dropped = 0
  /** Host-observed ack horizon at settlement (proves the ack wire works). */
  hostAcked = 0
  currentRunId: string | null = null
  /** Last host error notice (empty when none). */
  errorMessage = ''
  /** Latest eval-gate verdict of the active run (inv.row5) — drives the timeline chip. */
  gate: GateEvalEventT | null = null
  /** All gate verdicts by edge key `at->blocks` (the contract allows several). */
  gateVerdicts: Record<string, GateEvalEventT> = {}
  /** Terminal status of the settled run, if any (drives terminal gate styling). */
  settledStatus: 'ok' | 'failed' | 'cancelled' | null = null
  /** Current refine-loop attempt per node; unstamped events count as 1 (inv.row6). */
  attempts: Record<string, number> = {}
  /** Last rubric score per node (node-result events). */
  lastResults: Record<string, number> = {}
  /** Per-node/per-attempt execution evidence (inv.row10), maintained during
   *  ingestion — the general event ring is lossy (500) and must not back the
   *  attempt comparison. Reset with the run surface. */
  attemptSummary: Record<string, Record<number, { status?: string; score?: number; tokens: number; gatePassed?: boolean; gateScore?: number }>> = {}
  /** Fixture the current/last mock run started with (replays reuse it, inv.row9).
   *  Null after a live start: live runs do not retain certified checkpoints. */
  lastFixture: string | null = null
  /** Per-run dedup for the publish version bump (inv.row5). */
  versionBumped = false
  /** Engine-certified completions (`node-complete`); the event ring is lossy. */
  completedNodes: Record<string, boolean> = {}
  /** Agent-bus structured reports per node (docs/platform/agent-bus.md) —
   *  summary/data as delivered by ultra_report, plus the fallback source. */
  reports: Record<string, { summary: string; data?: unknown; source: 'bus' | 'file' }> = {}
  /** Consult lifecycle rows keyed by consultId (nested under the caller). */
  consults: Record<string, { nodeId: string; agent: string; status: string; childSessionId?: string; question: string; detail?: string }> = {}
  /** Live routes exist host-side; resolved once at startup from main (P8 r2). */
  liveAvailable = false
  /** A packaged update was found; shown outside the run surface entirely. */
  updateNotice = false
  /** Last persistence failure (empty when healthy); saves retry at quit (r12). */
  persistenceError = ''
  /** Settled runs, newest last — persisted across relaunch (inv.row18, r4). */
  history: RunSummaryT[] = []
  /** Frame 3 (run-review): the blocking sheet is open; the run starts only after it. */
  reviewOpen = false
  /** Retained dest diff from live settle; Apply copies it onto the project. */
  retainedWorkspace: { summary: string } | null = null


  constructor() {
    makeObservable(this, {
      events: observable,
      logLines: observable,
      nodeStatus: observable,
      totals: observable,
      finished: observable,
      running: observable,
      lastSeq: observable,
      ackedThrough: observable,
      dropped: observable,
      hostAcked: observable,
      errorMessage: observable,
      gate: observable,
      gateVerdicts: observable,
      versionBumped: observable,
      completedNodes: observable,
      reports: observable,
      consults: observable,
      canPublish: computed,
      settledStatus: observable,
      attempts: observable,
      lastResults: observable,
      attemptSummary: observable,
      lastFixture: observable,
      liveAvailable: observable,
      updateNotice: observable,
      persistenceError: observable,
      history: observable,
      reviewOpen: observable,
      retainedWorkspace: observable,
      currentRunId: observable,
      handleEvent: action,
      start: action,
      cancel: action,
      replay: action,
      applyWorkspace: action,
      restoreRetained: action,
      setLiveAvailability: action,
    })
    // Live availability: the harness flag short-circuits; production asks main.
    if (typeof window !== 'undefined') {
      if (window.ultra?.flags.live) this.liveAvailable = true
      else void window.ultra?.config?.liveConfig().then((c) => this.setLiveAvailability(c.available)).catch(() => {})
    }
  }

  setLiveAvailability(available: boolean): void {
    this.liveAvailable = available
  }

  /** Hydration/test surface: reset the persistence failure notice. */
  clearPersistenceError(): void {
    runInAction(() => {
      this.persistenceError = ''
    })
  }

  /** Hydration: restore the settled-run history (validated upstream). */
  restoreHistory(runs: RunSummaryT[]): void {
    runInAction(() => {
      this.history = runs
    })
  }

  /** Hydration: restore a retained workspace without a live notice. */
  restoreRetained(input: { runId: string; summary: string }): void {
    this.retainedWorkspace = { summary: input.summary.slice(0, 16_000) }
    this.currentRunId = input.runId
    this.finished = true
    this.running = false
  }

  get canRun(): boolean {
    // A settled or failed run never locks the cockpit: only an in-flight run does.
    // (Errors and run-finished both clear `running`, re-arming the button.)
    // Mock fixtures need the harness flag; live runs need a configured route.
    if (typeof window === 'undefined' || this.running) return false
    return (window.ultra?.flags.mock ?? false) || this.liveAvailable
  }

  get tokensLabel(): string {
    return this.totals.tokens.toLocaleString('en-US')
  }

  get costLabel(): string {
    return this.totals.costUsd.toFixed(2)
  }

  /** Exact replay needs a retained mock checkpoint set; live runs have none. */
  get canReplay(): boolean {
    return this.lastFixture !== null
  }

  /** Last gate verdict wins. False if any gate failed or its `blocks` node was skipped. */
  get canPublish(): boolean {
    const verdicts = Object.values(this.gateVerdicts)
    if (verdicts.some((v) => v.passed === false)) return false
    if (verdicts.some((v) => this.nodeStatus[v.blocks] === 'skipped')) return false
    return verdicts.some((v) => v.passed && this.completedNodes[v.blocks] === true)
  }

  /** The Run control: opens the blocking pre-run review (frame 3). */
  start(): void {
    openReview(this)
  }

  /** Cancel an in-flight run (inv.run.cancel). Settlement arrives on the stream. */
  cancel(): void {
    if (!this.running || !this.currentRunId) return
    window.ultra?.run.cancel(this.currentRunId)
  }

  /** Confirm on the review sheet: start the reviewed run. */
  confirmRun(): void {
    confirmReviewedRun(this)
  }

  cancelReview(): void {
    closeReview(this)
  }

  reviewInfo(): ReviewInfo {
    return buildReviewInfo(this.liveAvailable)
  }

  /** Start a run against a named mock fixture (the cockpit's active graph in
   *  live mode; also the e2e bridge entry). Remembers it for replays. */
  startFixture(fixture: string, approved?: boolean): void {
    if (!this.canRun) return
    runInAction(() => {
      this.running = true
      this.lastFixture = fixture
    })
    window.ultra?.run.start(
      approved !== undefined
        ? { mode: 'mock', fixture, approved }
        : { mode: 'mock', fixture },
    )
  }

  /** Live run (P8 engine host): spawn the configured agent CLI per node, in an
   *  isolated copy of the selected project holding the materialized skills. */
  startLive(graph: unknown, skillsByNode?: unknown, approved?: boolean): void {
    if (!this.canRun || !this.liveAvailable) return
    const projectRoot = projectStore.path
    if (!projectRoot) {
      runInAction(() => {
        this.errorMessage = 'Select a project before starting a live run'
      })
      return
    }
    runInAction(() => {
      this.running = true
      this.lastFixture = null
      this.errorMessage = ''
    })
    // omit present-undefined keys: TypeBox Optional accepts absence, not undefined
    const request: {
      mode: 'live'
      graph: never
      projectRoot: string
      skillsByNode?: never
      approved?: boolean
    } = { mode: 'live', graph: graph as never, projectRoot }
    if (skillsByNode !== undefined) request.skillsByNode = skillsByNode as never
    if (approved !== undefined) request.approved = approved
    window.ultra?.run.start(request)
  }

  /** Replay (inv.row9): re-run from a node; upstream nodes report reused. The
   *  replay button is itself the operator's sign-off for the new run. */
  replay(nodeId: string): void {
    if (!this.canRun || !this.canReplay || !this.lastFixture) return
    runInAction(() => {
      this.running = true
    })
    window.ultra?.run.start({ mode: 'mock', fixture: this.lastFixture, fromNode: nodeId, approved: true })
  }

  /** Explicit apply: main copies the retained dest onto the selected project. */
  applyWorkspace(): void {
    if (!this.retainedWorkspace) return
    void window.ultra?.run.applyWorkspace?.()
  }

  handleEvent(raw: unknown): void {
    // Updater notices never touch run state — an update discovered mid-run must
    // not falsify the timeline (P8 review r2).
    if (typeof raw === 'object' && raw !== null && (raw as { kind?: string }).kind === 'update-available') {
      runInAction(() => {
        this.updateNotice = true
      })
      return
    }
    if (typeof raw === 'object' && raw !== null && (raw as { kind?: string }).kind === 'update-downloaded') {
      runInAction(() => {
        this.updateNotice = true
      })
      return
    }
    if (typeof raw === 'object' && raw !== null && (raw as { kind?: string }).kind === 'persistence-error') {
      const message = typeof (raw as { message?: unknown }).message === 'string'
        ? (raw as { message: string }).message.slice(0, 200)
        : 'state save failed'
      runInAction(() => {
        this.persistenceError = message
      })
      return
    }
    if (typeof raw === 'object' && raw !== null && (raw as { kind?: string }).kind === 'workspace-retained') {
      const notice = raw as { runId?: unknown; summary?: unknown }
      const summary = typeof notice.summary === 'string' ? notice.summary.slice(0, 16_000) : ''
      const runId = typeof notice.runId === 'string' ? notice.runId : ''
      if (this.currentRunId && runId !== this.currentRunId) return
      runInAction(() => {
        this.retainedWorkspace = { summary }
      })
      return
    }
    // Host error notices release the Run button so a failed start never sticks.
    if (
      typeof raw === 'object' && raw !== null &&
      (raw as { kind?: string }).kind === 'error'
    ) {
      const message = typeof (raw as { message?: unknown }).message === 'string'
        ? (raw as { message: string }).message.slice(0, 300)
        : 'run host error'
      runInAction(() => {
        this.running = false
        this.finished = true
        this.errorMessage = message.slice(0, 300)
      })
      return
    }
    // Boundary: the stream payload is untrusted until it passes the contract check.
    if (!Value.Check(RunEvent, raw)) return
    const event = raw as RunEventT
    // Run fencing: adopt the run at run-started and ignore any other run's events.
    // A genuinely new run clears the previous run's surface (fresh timeline).
    if (event.type === 'run-started') {
      if (event.runId === this.currentRunId) return // replay of the current run's start
      if (event.seq !== 1) return // a run's start is always its first event
      this.events = []
      this.logLines = []
      this.nodeStatus = {}
      this.totals = { tokens: 0, costUsd: 0 }
      this.finished = false
      this.running = true
      this.lastSeq = 0
      this.ackedThrough = 0
      this.dropped = 0
      this.hostAcked = 0
      this.errorMessage = ''
      this.gate = null
      this.gateVerdicts = {}
      this.settledStatus = null
      this.versionBumped = false
      this.completedNodes = {}
      this.reports = {}
      this.consults = {}
      this.attempts = {}
      this.lastResults = {}
      this.attemptSummary = {}
      this.retainedWorkspace = null
      this.currentRunId = event.runId
    } else if (this.currentRunId !== event.runId || this.finished) {
      // Events from another run, or anything after this run's terminal event.
      return
    } else if (event.seq !== this.lastSeq + 1) {
      // The engine stamps dense seqs and the relay is ordered, so the next event
      // must be exactly lastSeq + 1 — a gap must not be acked through.
      return
    }
    runInAction(() => {
      this.events.push(event)
      if (this.events.length > EVENT_HISTORY_LIMIT) this.events.splice(0, this.events.length - EVENT_HISTORY_LIMIT)
      this.lastSeq = event.seq
      if (event.type === 'node-log') {
        this.logLines.push(event)
        if (this.logLines.length > LOG_LINES_LIMIT) this.logLines.splice(0, this.logLines.length - LOG_LINES_LIMIT)
      }
      if (event.type === 'node-status') this.nodeStatus[event.nodeId] = event.status
      if (event.type === 'node-report') {
        this.reports[event.nodeId] = { summary: event.summary, ...(event.data !== undefined ? { data: event.data } : {}), source: event.source }
      }
      if (event.type === 'node-consult') {
        const { childSessionId, detail } = event
        this.consults[event.consultId] = { nodeId: event.nodeId, agent: event.agent, status: event.status, question: event.question, ...(childSessionId !== undefined ? { childSessionId } : {}), ...(detail !== undefined ? { detail } : {}) }
      }
      // Publish creates the next graph version (inv.row5) when the ENGINE confirms
      // the passed gate's blocked node completed — a driver-emitted `ok` is not
      // authoritative (its invocation may still reject). Per-run dedup applies.
      if (event.type === 'node-complete') {
        this.completedNodes[event.nodeId] = true
        if (!this.versionBumped) {
          const published = Object.values(this.gateVerdicts).some((v) => v.passed && v.blocks === event.nodeId)
          if (published) {
            graphStore.bumpVersion()
            this.versionBumped = true
          }
        }
      }
      if (event.type === 'node-result') this.lastResults[event.nodeId] = event.score
      if ('attempt' in event && typeof event.attempt === 'number' && 'nodeId' in event) {
        this.attempts[event.nodeId] = event.attempt
      }
      // Attempt evidence lives outside the lossy event ring (P5 review): every
      // node event updates the per-node/per-attempt summary during ingestion.
      // Immutable-style updates — aliasing a nested MobX object here loses writes.
      // ('nodeId' in event) excludes run-started/run-finished at the type level.
      if ('nodeId' in event) {
        const attempt = 'attempt' in event && typeof event.attempt === 'number' ? event.attempt : 1
        const prev = this.attemptSummary[event.nodeId]?.[attempt] ?? { tokens: 0 }
        const snap = { ...prev }
        if (event.type === 'node-status') snap.status = event.status
        if (event.type === 'node-result') snap.score = event.score
        if (event.type === 'node-usage') snap.tokens += event.tokens
        // the gate outcome is part of the attempt's evidence (P5 review r2):
        // a `status ok` attempt can still have failed its gate
        if (event.type === 'gate-eval') {
          snap.gatePassed = event.passed
          snap.gateScore = event.score
        }
        this.attemptSummary[event.nodeId] = { ...(this.attemptSummary[event.nodeId] ?? {}), [attempt]: snap }
      }
      if (event.type === 'gate-eval') {
        this.gate = event
        this.gateVerdicts[`${event.nodeId}->${event.blocks}`] = event
      }
      if (event.type === 'node-usage') {
        this.totals.tokens += event.tokens
        // full precision; the display rounds once (costLabel)
        this.totals.costUsd += event.costUsd
      }
      if (event.type === 'run-finished') {
        this.totals.tokens = event.totalTokens
        this.totals.costUsd = event.totalCostUsd
        this.dropped = event.dropped
        this.hostAcked = event.ackedThrough
        this.finished = true
        this.running = false
        this.settledStatus = event.status
        const entry: RunSummaryT = {
          runId: event.runId,
          status: event.status,
          totalTokens: event.totalTokens,
          totalCostUsd: event.totalCostUsd,
          // HOST settlement time — Date.now() is wrong under delayed ingestion (r7)
          at: event.at,
        }
        this.history = [...this.history, entry].slice(-MAX_HISTORY)
      }
    })
    this.ackIfDue(event)
  }

  attemptSnapshots(nodeId: string): Array<AttemptSnapshot> {
    return attemptSnapshots(this, nodeId)
  }

  attemptDiff(nodeId: string): AttemptDiff | null {
    return attemptDiff(this, nodeId)
  }

  private ackIfDue(event: RunEventT): void {
    if (!window.ultra) return
    if (event.type === 'run-finished' || event.seq - this.ackedThrough >= ACK_WINDOW) {
      this.ackedThrough = event.seq
      window.ultra.run.ack(event.runId, event.seq)
    }
  }
}

export const runStore = new RunStore()

/** Wire the preload run channel to the store. Idempotent. */
let channelBound = false
export function initRunChannel(): void {
  if (channelBound) return
  channelBound = true
  window.ultra?.run.onEvent((event) => runStore.handleEvent(event))
}


// Test bridge: installed only in harness mode (docs/platform/e2e-testing.md).
if (typeof window !== 'undefined' && window.ultra?.flags.test) installTestBridge()
