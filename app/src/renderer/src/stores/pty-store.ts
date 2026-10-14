import { action, computed, makeObservable, observable } from 'mobx'
import { Value } from '@sinclair/typebox/value'
import { PtyAttachedNotice, PtySessionNotice, type PtyAttachedNoticeT, type PtySessionNoticeT, type PtySessionStateT } from '@shared/contracts/pty'

/**
 * Session metadata for the Execution tab (docs/platform/terminal-ui.md §2):
 * MobX sees ONLY state — session identity, harness state, attach tokens.
 * Terminal BYTES never pass through here; the TerminalPool consumes the
 * `ultra:pty:data` channel directly (a full run's bytes would flood the
 * observable graph for zero benefit).
 *
 * The store validates every notice against the pty contracts before acting —
 * same boundary discipline as RunStore.handleEvent.
 */

export interface PtySessionView {
  readonly sessionId: string
  readonly runId: string
  readonly nodeId: string
  readonly agent: string
  state: PtySessionStateT
  detail?: string
  /** Generation token handed out by the run-host on attach. */
  token?: string
}

const TERMINAL_STATES: ReadonlySet<PtySessionStateT> = new Set(['completed', 'failed', 'killed'])

class PtyStore {
  /** Insertion-ordered session map (creation order == scheduling order). */
  readonly sessions = observable.map<string, PtySessionView>({}, { deep: false })
  readonly activeId = observable.box<string | null>(null)
  private initialized = false

  constructor() {
    // Legacy `@computed` decorators don't survive esbuild's transform without
    // `experimentalDecorators` (and don't typecheck under MobX 7's signatures)
    // — annotate the computed getters explicitly instead.
    makeObservable(this, { ordered: computed, displayId: computed })
  }

  /** Idempotent: the shell mounts once; the Execution tab may mount many times. */
  init(): void {
    if (this.initialized || typeof window === 'undefined' || !window.ultra?.pty) return
    this.initialized = true
    window.ultra.pty.onSession((notice) => this.handleSession(notice))
  }

  private handleSession = (raw: unknown): void => {
    if (Value.Check(PtySessionNotice, raw)) {
      this.upsert(raw as PtySessionNoticeT)
      return
    }
    if (Value.Check(PtyAttachedNotice, raw)) {
      this.attached(raw as PtyAttachedNoticeT)
    }
  }

  private upsert = action((notice: PtySessionNoticeT): void => {
    const existing = this.sessions.get(notice.sessionId)
    // A different runId means the previous run's sessions are history.
    if (existing !== undefined && existing.runId !== notice.runId) this.reset()
    this.sessions.set(notice.sessionId, {
      sessionId: notice.sessionId,
      runId: notice.runId,
      nodeId: notice.nodeId,
      agent: notice.agent,
      state: notice.state,
      ...(notice.detail !== undefined ? { detail: notice.detail } : {}),
      ...(existing?.token !== undefined ? { token: existing.token } : {}),
    })
    // Follow the run: a fresh session takes focus when nothing is focused or
    // the focused session already settled (the user can click back).
    const focused = this.activeId.get()
    const focusedSession = focused !== null ? this.sessions.get(focused) : undefined
    const focusedSettled = focusedSession === undefined || TERMINAL_STATES.has(focusedSession.state)
    if (focusedSettled && (notice.state === 'starting' || notice.state === 'running')) {
      this.activeId.set(notice.sessionId)
    }
  })

  private attached = action((notice: PtyAttachedNoticeT): void => {
    const session = this.sessions.get(notice.sessionId)
    if (session === undefined) return
    session.token = notice.token
    // Attach reply for a session nobody views anymore (fast tab switch,
    // StrictMode double-mount): release the sink immediately.
    if (this.activeId.get() !== notice.sessionId) {
      window.ultra?.pty?.detach(notice.sessionId, notice.token)
    }
  })

  /** Focus a session's terminal. Attach is sent by the TerminalView when its
   *  container actually mounts — attaching headless would drop replay bytes. */
  focus = action((sessionId: string): void => {
    if (this.sessions.has(sessionId)) this.activeId.set(sessionId)
  })

  tokenOf(sessionId: string): string | undefined {
    return this.sessions.get(sessionId)?.token
  }

  /** Insertion-ordered session list. */
  get ordered(): PtySessionView[] {
    return [...this.sessions.values()]
  }

  /** Session to display: the focused one while it exists; else the first live
   *  one; else the newest (a finished session stays inspectable). */
  get displayId(): string | null {
    const focused = this.activeId.get()
    if (focused !== null && this.sessions.has(focused)) return focused
    const all = this.ordered
    if (all.length === 0) return null
    const live = all.find((s) => s.state === 'starting' || s.state === 'running')
    return live?.sessionId ?? all[all.length - 1]!.sessionId
  }

  /** New run → previous sessions are dead weight in the list. */
  reset = action((): void => {
    this.sessions.clear()
    this.activeId.set(null)
  })
}

export const ptyStore = new PtyStore()
