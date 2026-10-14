import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  composeConsultPrompt,
  createConsultManager,
  DEFAULT_CONSULT_LIMITS,
  parseConsultArgs,
  type ConsultSegmentRequest,
  type ConsultSegmentResult,
} from './consult'
import type { EmitInput } from '../../shared/run-host/run-engine-types'

function harness(segment: (req: ConsultSegmentRequest) => Promise<ConsultSegmentResult>, limits?: { concurrent?: number; total?: number }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bus-consult-test-'))
  const events: EmitInput[] = []
  const manager = createConsultManager({
    runId: 'run-test',
    segment,
    callerWorkspace: (nodeId) => {
      const ws = path.join(dir, nodeId)
      fs.mkdirSync(ws, { recursive: true })
      return ws
    },
    emitExternal: (event) => {
      events.push(event as EmitInput)
      return true
    },
    limits,
  })
  return { dir, events, manager }
}

const ARGS = { agent: 'node-b', question: 'what broke?' } as const

describe('consult manager', () => {
  let dirs: string[] = []
  beforeEach(() => {
    dirs = []
  })
  afterEach(() => {
    // rm the mkdtemp dirs THEMSELVES — dirname() would be the shared system
    // temp root.
    for (const dir of dirs.splice(0)) {
      try {
        fs.rmSync(dir, { recursive: true, force: true })
      } catch {
        /* best effort */
      }
    }
  })

  it('runs a consult: events, result file, outcome', async () => {
    const ctx = harness(async (req) => {
      req.onSpawned(`pty-fake-${req.consultId}`)
      expect(req.busKey).toBe(`consult:${req.consultId}`)
      return { summary: 'the answer', data: { n: 2 }, full: 'the answer', via: 'bus' }
    })
    dirs.push(ctx.dir)
    const signal = new AbortController().signal
    const outcome = await ctx.manager.consult('node-a', ARGS, signal, 'consult-1')
    expect(outcome.consultId).toBe('consult-1')
    expect(outcome.summary).toBe('the answer')
    expect(outcome.data).toEqual({ n: 2 })
    expect(outcome.resultFile.endsWith('consult-1.md')).toBe(true)
    expect(fs.readFileSync(outcome.resultFile, 'utf8')).toBe('the answer')
    const statuses = ctx.events.map((e) => (e as { status: string }).status)
    expect(statuses).toEqual(['running', 'ok'])
    const running = ctx.events[0] as { childSessionId?: string; question: string }
    expect(running.childSessionId).toBe('pty-fake-consult-1')
    expect(running.question).toBe('what broke?')
  })

  it('caps: one consult per caller at a time', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const ctx = harness(async () => {
      await gate
      return { summary: 's', full: 's', via: 'bus' }
    })
    dirs.push(ctx.dir)
    const signal = new AbortController().signal
    const first = ctx.manager.consult('node-a', ARGS, signal, 'consult-1')
    await expect(ctx.manager.consult('node-a', ARGS, signal, 'consult-2')).rejects.toThrow('already has a consult in flight')
    release()
    await first
  })

  it('caps: concurrent and total budgets', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const ctx = harness(
      async () => {
        await gate
        return { summary: 's', full: 's', via: 'bus' }
      },
      { concurrent: 2, total: 3 },
    )
    dirs.push(ctx.dir)
    const signal = new AbortController().signal
    const a = ctx.manager.consult('node-a', ARGS, signal, 'consult-1')
    const b = ctx.manager.consult('node-b', ARGS, signal, 'consult-2')
    await expect(ctx.manager.consult('node-c', ARGS, signal, 'consult-3')).rejects.toThrow('consult limit reached')
    release()
    await Promise.all([a, b])
    const c = ctx.manager.consult('node-c', ARGS, signal, 'consult-3')
    // total budget (3) is now spent — the honest refusal is the budget one
    await expect(ctx.manager.consult('node-d', ARGS, signal, 'consult-4')).rejects.toThrow('budget exhausted')
    await c
    await expect(ctx.manager.consult('node-a', ARGS, signal, 'consult-5')).rejects.toThrow('budget exhausted')
    expect(DEFAULT_CONSULT_LIMITS.concurrent).toBe(2)
  })

  it('dispose cancels an in-flight consult and reports cancelled', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const ctx = harness(async () => {
      await gate
      return { summary: 'never', full: 'never', via: 'bus' }
    })
    dirs.push(ctx.dir)
    const signal = new AbortController().signal
    const pending = ctx.manager.consult('node-a', ARGS, signal, 'consult-1')
    ctx.manager.dispose()
    await expect(pending).rejects.toThrow('cancelled')
    const statuses = ctx.events.map((e) => (e as { status: string }).status)
    expect(statuses).toEqual(['cancelled'])
    release()
  })

  it('segment failure emits failed with the detail', async () => {
    const ctx = harness(async () => {
      throw new Error('CLI not found')
    })
    dirs.push(ctx.dir)
    const signal = new AbortController().signal
    await expect(ctx.manager.consult('node-a', ARGS, signal, 'consult-1')).rejects.toThrow('CLI not found')
    const failed = ctx.events.at(-1) as { status: string; detail?: string }
    expect(failed.status).toBe('failed')
    expect(failed.detail).toContain('CLI not found')
  })

  it('composes the consult prompt with optional context', () => {
    expect(composeConsultPrompt('q', undefined)).toBe('q')
    expect(composeConsultPrompt('q', 'ctx')).toBe('q\n\n--- context from the caller ---\nctx')
  })

  it('parse enforces the consult contract', () => {
    expect(parseConsultArgs({ agent: 'node-b', question: 'q' })).not.toBeNull()
    expect(parseConsultArgs({ agent: 'node-b', question: 'q', context: 'c' })).not.toBeNull()
    expect(parseConsultArgs({ agent: 'bogus', question: 'q' })).toBeNull()
    expect(parseConsultArgs({ agent: 'node-b' })).toBeNull()
    expect(parseConsultArgs(null)).toBeNull()
  })
})
