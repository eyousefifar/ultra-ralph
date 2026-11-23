import { describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Value } from '@sinclair/typebox/value'
import { loadState, PersistedState, saveState } from './persistence'

const provider = {
  where: 'local' as const,
  endpoint: 'http://127.0.0.1:11434',
  model: 'embed',
  remoteEndpoint: '',
  remoteModel: '',
}

describe('persistence (inv.row18)', () => {
  it('round-trips a version-2 envelope and drops a version-1 save', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-persist-'))
    const envelope = {
      version: 2 as const,
      recentProjects: ['/tmp/proj'],
      open: { projectPath: '/tmp/proj', graphFile: 'run.graph' },
      memory: { embed: provider, llm: { ...provider, model: 'chat' } },
      runs: {
        '/tmp/proj/run.graph': [
          {
            id: 'run-abc',
            graphPath: '/tmp/proj/run.graph',
            transport: 'mock' as const,
            phase: 'finished' as const,
            startedAt: 1,
            finishedAt: 2,
            agents: [{ id: 'node-a', status: 'ok' as const, sentence: 'done' }],
          },
        ],
      },
    }
    saveState(dir, envelope)
    const written = JSON.parse(fs.readFileSync(path.join(dir, 'ultra-state.json'), 'utf8')) as unknown
    expect(Value.Check(PersistedState, written)).toBe(true)
    expect(loadState(dir)).toEqual(envelope)

    const legacy = {
      version: 1,
      skills: [{ id: 'skill-a' }],
      attachments: { 'node-a': [{ id: 'att' }] },
      budgets: { 'node-a': 100 },
      graph: { nodes: [{ id: 'node-old' }] },
      prompts: [{ id: 'prompt-a' }],
      retained: { runId: 'run-abc', summary: 'kept diff' },
      projectPath: '/tmp/old',
      recentProjects: ['/tmp/kept'],
    }
    saveState(dir, legacy)
    const text = fs.readFileSync(path.join(dir, 'ultra-state.json'), 'utf8')
    const again = JSON.parse(text) as Record<string, unknown>
    expect(again.version).toBe(2)
    expect(Value.Check(PersistedState, again)).toBe(true)
    for (const key of ['skills', 'attachments', 'budgets', 'graph', 'prompts', 'retained', 'projectPath']) {
      expect(again).not.toHaveProperty(key)
    }
    expect(text).not.toContain('skill-a')
    expect(text).not.toContain('node-old')
    expect(again.recentProjects).toEqual(['/tmp/kept'])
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
  const state = { version: 2 as const, recentProjects: [] as string[] }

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
    const outcome = acceptRendererState({ version: 1, skills: [{ id: 'skill-a' }], rogue: true }, {
      isValid: (p) => Value.Check(PersistedState, p),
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
      writer.schedule({ version: 2, recentProjects: ['/tmp/old'] })

      // the synchronous unload flush carries the NEW snapshot: schedule
      // replaces the pending one, flush writes immediately
      writer.schedule({ version: 2, recentProjects: ['/tmp/new'] })
      writer.flush()

      expect(written).toEqual([{ version: 2, recentProjects: ['/tmp/new'] }])

      // the stale debounce timer must NOT fire a second, older write
      await vi.advanceTimersByTimeAsync(1_000)
      expect(written).toEqual([{ version: 2, recentProjects: ['/tmp/new'] }])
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
      const stateOf = (n: number): PersistedStateT => ({ version: 2, recentProjects: [`/tmp/p${n}`] })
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
      writer.schedule({ version: 2, recentProjects: [] })
      writer.schedule({ version: 2, recentProjects: [] })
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
