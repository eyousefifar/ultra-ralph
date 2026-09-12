import { describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadState, saveState } from './persistence'

describe('persistence (inv.row18)', () => {
  it('saves and loads state round-trip', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-persist-'))
    saveState(dir, { version: 1, skills: [{ id: 'skill-a' }], prompts: [] })
    const loaded = loadState(dir)
    expect(loaded?.version).toBe(1)
    expect(loaded?.skills).toEqual([{ id: 'skill-a' }])
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('absent state loads as null (fresh install)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-fresh-'))
    expect(loadState(dir)).toBeNull()
  })

  it('a corrupt state file loads as null instead of crashing', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-corrupt-'))
    fs.writeFileSync(path.join(dir, 'ultra-state.json'), '{ truncated')
    expect(loadState(dir)).toBeNull()
  })

  it('a non-conformant state file (unknown properties) loads as null', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-bad-'))
    fs.writeFileSync(path.join(dir, 'ultra-state.json'), JSON.stringify({ version: 1, rogue: true }))
    expect(loadState(dir)).toBeNull()
  })
})

import { acceptRendererState } from './persistence'

describe('acceptRendererState — failing writer at the IPC boundary (P8 review r12)', () => {
  const state = { version: 1 as const, skills: [] }

  it('returns an outcome instead of throwing when the writer fails', () => {
    const outcome = acceptRendererState(state, {
      isValid: () => true,
      write: () => {
        throw new Error('ENOSPC: no space left on device')
      },
    })
    // accepted (it conforms) but NOT saved — the caller retains it for retry
    expect(outcome).toEqual({
      accepted: true,
      saved: false,
      error: expect.stringContaining('ENOSPC'),
    })
  })

  it('reports a clean save on the happy path', () => {
    const written: unknown[] = []
    const outcome = acceptRendererState(state, {
      isValid: () => true,
      write: (st) => written.push(st),
    })
    expect(outcome).toEqual({ accepted: true, saved: true })
    expect(written).toHaveLength(1)
  })

  it('refuses non-conformant payloads without touching the writer', () => {
    const write = vi.fn()
    const outcome = acceptRendererState({ version: 2, rogue: true }, {
      isValid: (p) => (p as { version?: number }).version === 1,
      write,
    })
    expect(outcome.accepted).toBe(false)
    expect(outcome.saved).toBe(false)
    expect(write).not.toHaveBeenCalled()
  })
})

import { sendPersistenceNotice } from './persistence'

describe('sendPersistenceNotice — best-effort delivery (P8 review r13)', () => {
  const message = 'ENOSPC: no space left on device'

  it('a destroyed sender is never messaged', () => {
    const sent: unknown[] = []
    const sender = {
      isDestroyed: () => true,
      send: (_channel: string, data: unknown) => {
        sent.push(data)
      },
    }
    sendPersistenceNotice(sender, message)
    expect(sent).toHaveLength(0)
  })

  it('a THROWING sender does not propagate the error (crash path, R13-01)', () => {
    const sender = {
      isDestroyed: () => false,
      send: () => {
        throw new Error('Object has been destroyed')
      },
    }
    expect(() => sendPersistenceNotice(sender, message)).not.toThrow()
  })

  it('a healthy sender receives the truncated notice', () => {
    const sent: Array<{ kind: string; message: string }> = []
    const sender = {
      isDestroyed: () => false,
      send: (_channel: string, data: unknown) => {
        sent.push(data as { kind: string; message: string })
      },
    }
    sendPersistenceNotice(sender, 'x'.repeat(500))
    expect(sent).toHaveLength(1)
    expect(sent[0].kind).toBe('persistence-error')
    expect(sent[0].message.length).toBeLessThanOrEqual(200)
  })
})

import { createCoalescingWriter, type PersistedStateT } from './persistence'

describe('createCoalescingWriter — old-async vs new-sync ordering (P8 review r15)', () => {
  it('a sync flush replaces a pending async write: one write, latest state, no stale overwrite', async () => {
    vi.useFakeTimers()
    try {
      const written: Array<{ tag: string }> = []
      const writer = createCoalescingWriter((state) => written.push(state as unknown as { tag: string }), 250)

      // an async save lands in the debounce window (the OLD snapshot)
      writer.schedule({ version: 1 as const, tag: 'old' } as unknown as PersistedStateT)

      // the synchronous unload flush carries the NEW snapshot: schedule
      // replaces the pending one, flush writes immediately
      writer.schedule({ version: 1 as const, tag: 'new' } as unknown as PersistedStateT)
      writer.flush()

      expect(written).toEqual([{ version: 1, tag: 'new' }])

      // the stale debounce timer must NOT fire a second, older write
      await vi.advanceTimersByTimeAsync(1_000)
      expect(written).toEqual([{ version: 1, tag: 'new' }])
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('createCoalescingWriter — burst coalescing (P8 review r14)', () => {
  it('a burst of saves produces exactly ONE write, with the latest state, after quiescence', () => {
    vi.useFakeTimers()
    try {
      const written: PersistedStateT[] = []
      const writer = createCoalescingWriter((state) => written.push(state), 250)
      const stateOf = (n: number) => ({ version: 1 as const, skills: [], budgets: { n: n } })
      for (let i = 1; i <= 20; i++) writer.schedule(stateOf(i))
      // nothing written before the debounce window elapses
      vi.advanceTimersByTime(249)
      expect(written).toHaveLength(0)
      // one write, carrying the LAST accepted snapshot
      vi.advanceTimersByTime(1)
      expect(written).toHaveLength(1)
      expect(written[0]).toEqual(stateOf(20))
    } finally {
      vi.useRealTimers()
    }
  })

  it('flush() writes the pending snapshot synchronously exactly once', () => {
    vi.useFakeTimers()
    try {
      const written: PersistedStateT[] = []
      const writer = createCoalescingWriter((state) => written.push(state), 250)
      writer.schedule({ version: 1 as const })
      writer.schedule({ version: 1 as const })
      writer.flush()
      expect(written).toHaveLength(1)
      // a second flush is a no-op — nothing pending
      writer.flush()
      expect(written).toHaveLength(1)
      // and the debounce timer is gone
      vi.advanceTimersByTime(1_000)
      expect(written).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })
})
