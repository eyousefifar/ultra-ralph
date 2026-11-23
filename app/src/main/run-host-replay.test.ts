import { describe, expect, it, vi } from 'vitest'
import { Value } from '@sinclair/typebox/value'
import { HostMessage } from '../shared/contracts/protocol'
import { createRunEventBuffer } from './run-host-replay'

// M0 renderer reattachment: main buffers already-emitted host messages so a
// reloaded or retargeted renderer can observe the in-flight run and cancel.
// Pure — no Electron in this file.

const startA = { runId: 'run-aaa', seq: 1, at: 1, type: 'run-started' as const }
const statusA = {
  runId: 'run-aaa',
  seq: 2,
  at: 2,
  type: 'node-status' as const,
  nodeId: 'node-spec',
  status: 'running' as const,
}
const logA = {
  runId: 'run-aaa',
  seq: 3,
  at: 3,
  type: 'node-status' as const,
  nodeId: 'node-spec',
  status: 'ok' as const,
  sentence: 'hello',
}
const startB = { runId: 'run-bbb', seq: 1, at: 4, type: 'run-started' as const }

describe('createRunEventBuffer', () => {
  it('fixtures are TypeBox-valid host messages (run events)', () => {
    expect(Value.Check(HostMessage, startA)).toBe(true)
    expect(Value.Check(HostMessage, statusA)).toBe(true)
    expect(Value.Check(HostMessage, logA)).toBe(true)
    expect(Value.Check(HostMessage, startB)).toBe(true)
  })

  it('after three events including run-started, snapshot has 3', () => {
    const buf = createRunEventBuffer()
    buf.push(startA)
    buf.push(statusA)
    buf.push(logA)
    expect(buf.snapshot()).toEqual([startA, statusA, logA])
    expect(buf.snapshot()).toHaveLength(3)
  })

  it('a new run-started with a new runId resets then records that start', () => {
    const buf = createRunEventBuffer()
    buf.push(startA)
    buf.push(statusA)
    buf.push(logA)
    buf.push(startB)
    expect(buf.snapshot()).toEqual([startB])
  })

  it('seq 1 of a new run also resets (same as a new runId start)', () => {
    const buf = createRunEventBuffer()
    buf.push(startA)
    buf.push(statusA)
    const next = { runId: 'run-ccc', seq: 1, at: 9, type: 'run-started' as const }
    expect(Value.Check(HostMessage, next)).toBe(true)
    buf.push(next)
    expect(buf.snapshot()).toEqual([next])
  })

  it('replay invokes send once per retained message in original order', () => {
    const buf = createRunEventBuffer()
    buf.push(startA)
    buf.push(statusA)
    buf.push(logA)
    const send = vi.fn()
    buf.replay(send)
    expect(send).toHaveBeenCalledTimes(3)
    expect(send.mock.calls.map((c) => c[0])).toEqual([startA, statusA, logA])
  })

  it('shutdown-ack is not retained', () => {
    const buf = createRunEventBuffer()
    const ack = { kind: 'shutdown-ack' as const }
    expect(Value.Check(HostMessage, ack)).toBe(true)
    buf.push(startA)
    buf.push(ack)
    buf.push(statusA)
    expect(buf.snapshot()).toEqual([startA, statusA])
    const send = vi.fn()
    buf.replay(send)
    expect(send.mock.calls.map((c) => c[0])).toEqual([startA, statusA])
  })

  it('a duplicate run-started of the current run does not wipe the buffer', () => {
    const buf = createRunEventBuffer()
    buf.push(startA)
    buf.push(statusA)
    buf.push(startA)
    expect(buf.snapshot()).toEqual([startA, statusA, startA])
  })

  it('already-validated host error notices are retained (and replayed)', () => {
    const buf = createRunEventBuffer()
    const notice = { kind: 'error' as const, message: 'run host exited' }
    expect(Value.Check(HostMessage, notice)).toBe(true)
    buf.push(startA)
    buf.push(notice)
    expect(buf.snapshot()).toEqual([startA, notice])
  })

  it('clear drops every retained message', () => {
    const buf = createRunEventBuffer()
    buf.push(startA)
    buf.push(statusA)
    buf.clear()
    expect(buf.snapshot()).toEqual([])
    const send = vi.fn()
    buf.replay(send)
    expect(send).not.toHaveBeenCalled()
  })
})
