import fs from 'node:fs'
import path from 'node:path'
import { Type, type Static } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'

/**
 * Persistence (inv.row18): the cockpit's graphs, runs, prompt versions and
 * skills survive relaunch. State lives in a single JSON file inside the app's
 * userData directory; the main process owns the file and validates its shape,
 * the renderer owns the content of its slices.
 */

export const PersistedState = Type.Object(
  {
    /** Schema version — set by main, never trusted from the renderer. */
    version: Type.Literal(1),
    /** Library skills (SkillSpec[]) — content owned by the forge store. */
    skills: Type.Optional(Type.Array(Type.Unknown())),
    /** Prompt versions (PromptVersion[]) — content owned by the prompt store. */
    prompts: Type.Optional(Type.Array(Type.Unknown())),
    /** Canvas graph (runtime GraphDef) — restored on hydration. */
    graph: Type.Optional(Type.Unknown()),
    /** Per-node skill attachments (nodeId → attachment list). */
    attachments: Type.Optional(Type.Record(Type.String(), Type.Array(Type.Unknown()))),
    /** Per-node token budgets. */
    budgets: Type.Optional(Type.Record(Type.String(), Type.Integer({ minimum: 0 }))),
    /** Settled run history (RunSummary[]) — content owned by the run store. */
    runs: Type.Optional(Type.Array(Type.Unknown())),
    /** Selected project directory (absolute path from the native picker). */
    projectPath: Type.Optional(Type.String({ minLength: 1, maxLength: 4096 })),
    /** Retained workspace summary for relaunch — dest stays main-owned. */
    retained: Type.Optional(
      Type.Object(
        {
          runId: Type.String({ pattern: '^run-[a-z0-9]+$' }),
          summary: Type.String({ minLength: 0, maxLength: 16_000 }),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
)

export type PersistedStateT = Static<typeof PersistedState>

export function stateFileFor(userDataDir: string): string {
  return path.join(userDataDir, 'ultra-state.json')
}

/** Loads persisted state; returns null when absent or non-conformant — a corrupt
 *  file never crashes the app, it just starts fresh. */
export function loadState(userDataDir: string): PersistedStateT | null {
  const file = stateFileFor(userDataDir)
  let parsed: unknown
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
  if (!Value.Check(PersistedState, parsed)) return null
  return parsed
}

/** Atomic save: temp file + fsync + rename so neither a crash nor a power cut
 *  can leave a truncated state file behind. */
export function saveState(userDataDir: string, state: PersistedStateT): void {
  const file = stateFileFor(userDataDir)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  const data = JSON.stringify(state, null, 2)
  const fd = fs.openSync(tmp, 'w')
  try {
    fs.writeFileSync(fd, data, 'utf8')
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  fs.renameSync(tmp, file)
}

/** Outcome of one renderer save attempt at the IPC boundary. */
export interface StateSaveOutcome {
  /** The payload passed the PersistedState contract. */
  accepted: boolean
  /** The bytes actually reached disk. */
  saved: boolean
  error?: string
}

/**
 * Accepts one renderer save at the IPC boundary (P8 review r12): validation
 * and the fallible write are separated from the caller so a failing writer
 * (disk full, permissions, I/O) is an OUTCOME, not an uncaught exception —
 * an error escaping an ipcMain listener can terminate the main process.
 * The caller retains accepted-but-unsaved snapshots for the quit flush.
 */
export function acceptRendererState(
  payload: unknown,
  handlers: {
    isValid: (p: unknown) => boolean
    write: (state: PersistedStateT) => void
  },
): StateSaveOutcome {
  if (!handlers.isValid(payload)) {
    return { accepted: false, saved: false, error: 'non-conformant state save' }
  }
  const state = payload as PersistedStateT
  try {
    handlers.write(state)
  } catch (err) {
    return { accepted: true, saved: false, error: String(err).slice(0, 200) }
  }
  return { accepted: true, saved: true }
}

/** Minimal structural view of an Electron WebContents for notices. */
export interface DestroyableSender {
  isDestroyed(): boolean
  send(channel: string, data: unknown): void
}

/**
 * Best-effort persistence-notice delivery (P8 review r13): a destroyed
 * WebContents makes `send` THROW — inside an ipcMain listener that throw is
 * another uncaught-exception crash path, so delivery is guarded and swallowed.
 */
export function sendPersistenceNotice(
  sender: DestroyableSender | undefined | null,
  message: string,
): void {
  try {
    if (!sender || sender.isDestroyed()) return
    sender.send('ultra:event', {
      kind: 'persistence-error',
      message: message.slice(0, 200),
    })
  } catch {
    /* notification is best-effort; the quit flush still retries the save */
  }
}

/**
 * Coalescing writer (P8 review r13/r14): disk writes trail the last accepted
 * save by `delayMs` — the timer RESETS on every schedule, so a burst (e.g. a
 * graph drag) produces exactly ONE write after quiescence. `flush()` writes
 * any pending snapshot synchronously (the quit path).
 */
export function createCoalescingWriter(
  write: (state: PersistedStateT) => void,
  delayMs = 250,
): {
  schedule: (state: PersistedStateT) => void
  flush: () => void
} {
  let timer: ReturnType<typeof setTimeout> | null = null
  let latest: PersistedStateT | null = null
  return {
    schedule(state: PersistedStateT): void {
      latest = state
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = null
        if (latest) {
          const snapshot = latest
          latest = null
          write(snapshot)
        }
      }, delayMs)
    },
    flush(): void {
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      if (latest) {
        const snapshot = latest
        latest = null
        write(snapshot)
      }
    },
  }
}
