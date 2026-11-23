import fs from 'node:fs'
import path from 'node:path'
import { Type, type Static } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { MemoryPrefs } from '../shared/contracts/memory'
import { RunSummary, type RunSummaryT } from '../shared/contracts/run'

/**
 * userData prefs (`00-architecture.md`). The graph lives in the project
 * `*.graph` file. This envelope is version 2 and nothing else.
 */

const AbsPath = Type.String({ minLength: 1, maxLength: 4096 })

const OpenGraph = Type.Object(
  {
    projectPath: AbsPath,
    graphFile: Type.String({ minLength: 1, maxLength: 255 }),
  },
  { additionalProperties: false },
)

export const PersistedState = Type.Object(
  {
    version: Type.Literal(2),
    /** Absolute directories, most recent first, max 8. */
    recentProjects: Type.Array(AbsPath, { maxItems: 8 }),
    open: Type.Optional(OpenGraph),
    memory: Type.Optional(MemoryPrefs),
    /** Keyed by the absolute graph path. At most 20 summaries per graph. */
    runs: Type.Optional(Type.Record(Type.String(), Type.Array(RunSummary, { maxItems: 20 }))),
  },
  { additionalProperties: false },
)

export type PersistedStateT = Static<typeof PersistedState>

/** Version 1 is accepted only as input to the launch rule. It is never written. */
export const Version1Prefs = Type.Object(
  {
    version: Type.Literal(1),
    skills: Type.Optional(Type.Unknown()),
    prompts: Type.Optional(Type.Unknown()),
    graph: Type.Optional(Type.Unknown()),
    attachments: Type.Optional(Type.Unknown()),
    budgets: Type.Optional(Type.Unknown()),
    runs: Type.Optional(Type.Unknown()),
    projectPath: Type.Optional(AbsPath),
    recentProjects: Type.Optional(Type.Array(AbsPath, { maxItems: 8 })),
    open: Type.Optional(OpenGraph),
    memory: Type.Optional(MemoryPrefs),
    retained: Type.Optional(Type.Unknown()),
  },
  { additionalProperties: false },
)

export type Version1PrefsT = Static<typeof Version1Prefs>

/** Selected directory: the most recent project, or the open graph's directory. */
export function selectedProjectDir(
  state: { recentProjects?: readonly string[]; open?: { projectPath?: string } | null } | null | undefined,
): string | null {
  const recent = state?.recentProjects?.[0]
  if (typeof recent === 'string' && recent !== '') return recent
  const open = state?.open?.projectPath
  return typeof open === 'string' && open !== '' ? open : null
}

function validRuns(value: unknown): PersistedStateT['runs'] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const runs: Record<string, RunSummaryT[]> = {}
  for (const [key, list] of Object.entries(value as Record<string, unknown>)) {
    if (key.length < 1 || key.length > 4096 || !Array.isArray(list)) continue
    const rows = list.filter((row): row is RunSummaryT => Value.Check(RunSummary, row)).slice(-20)
    if (rows.length > 0) runs[key] = rows
  }
  return Object.keys(runs).length > 0 ? runs : undefined
}

/** Version 2 fields only. Skills, the canvas, budgets, and projectPath are omitted. */
export function normalizePrefs(input: unknown): PersistedStateT {
  if (Value.Check(PersistedState, input)) return input
  const raw = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
  const recentProjects = Array.isArray(raw.recentProjects)
    ? raw.recentProjects
        .filter((dir): dir is string => typeof dir === 'string' && dir.length > 0 && dir.length <= 4096)
        .slice(0, 8)
    : []
  const next: PersistedStateT = { version: 2, recentProjects }
  if (Value.Check(OpenGraph, raw.open)) next.open = raw.open
  if (Value.Check(MemoryPrefs, raw.memory)) next.memory = raw.memory
  const runs = validRuns(raw.runs)
  if (runs) next.runs = runs
  return next
}

export function stateFileFor(userDataDir: string): string {
  return path.join(userDataDir, 'ultra-state.json')
}

/** Parsed prefs file, or null when the file is missing or not JSON. */
export function readStateFile(userDataDir: string): unknown | null {
  try {
    return JSON.parse(fs.readFileSync(stateFileFor(userDataDir), 'utf8'))
  } catch {
    return null
  }
}

/** Loads a version-2 envelope. A version-1 file is not a PersistedState — the
 *  launch rule in project-catalog accepts it. Anything else starts empty. */
export function loadState(userDataDir: string): PersistedStateT | null {
  const parsed = readStateFile(userDataDir)
  if (!Value.Check(PersistedState, parsed)) return null
  return parsed
}

/** Atomic save: temp file + fsync + rename so neither a crash nor a power cut
 *  can leave a truncated state file behind. */
export function saveState(userDataDir: string, state: unknown): void {
  const next = normalizePrefs(state)
  const file = stateFileFor(userDataDir)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  const data = JSON.stringify(next, null, 2)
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
