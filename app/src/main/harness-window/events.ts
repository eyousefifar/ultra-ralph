import { Value } from '@sinclair/typebox/value'
import { UiWaitResult, type UiWaitResultT } from '../../shared/contracts/ui'
import type { HarnessBridgeMessage } from './channels'
import { isHarnessWindowId } from './policy'

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function readText(value: unknown, max: number): string | null {
  return typeof value === 'string' && value.length <= max ? value : null
}

function readFinite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function payloadSize(value: unknown): number {
  try {
    return JSON.stringify(value)?.length ?? 0
  } catch {
    return Number.POSITIVE_INFINITY
  }
}

/** Narrow the preload's IPC payload before it touches a window record. */
export function readBridgeMessage(value: unknown): HarnessBridgeMessage | null {
  const message = asRecord(value)
  if (!message) return null
  if (!isHarnessWindowId(message.windowId)) return null
  if (typeof message.nonce !== 'string' || message.nonce.length > 128) return null
  if (message.kind !== 'ready' && message.kind !== 'event') return null
  return {
    windowId: message.windowId,
    nonce: message.nonce,
    kind: message.kind,
    event: message.event,
  }
}

/**
 * Main-side validation of page events. The preload is minimal and defensive,
 * but the page is untrusted, so never let its shape reach the tool result raw.
 */
export function toWaitEvent(
  windowId: string,
  value: unknown,
  at: number,
): UiWaitResultT | null {
  const raw = asRecord(value)
  if (!raw) return null

  if (raw.type === 'click') {
    const selector = readText(raw.selector, 512)
    const x = readFinite(raw.x)
    const y = readFinite(raw.y)
    if (selector === null || x === null || y === null) return null
    const event: UiWaitResultT = { type: 'click', windowId, at, selector, x, y }
    return Value.Check(UiWaitResult, event) ? event : null
  }

  if (raw.type === 'input') {
    const selector = readText(raw.selector, 512)
    const text = readText(raw.value, 16_000)
    if (selector === null || text === null) return null
    const event: UiWaitResultT = {
      type: 'input',
      windowId,
      at,
      selector,
      value: text,
    }
    return Value.Check(UiWaitResult, event) ? event : null
  }

  if (raw.type === 'submit') {
    const values = asRecord(raw.values)
    if (!values || payloadSize(values) > 64_000) return null
    const event: UiWaitResultT = { type: 'submit', windowId, at, values }
    return Value.Check(UiWaitResult, event) ? event : null
  }

  if (raw.type === 'file') {
    const selector = readText(raw.selector, 512)
    const name = readText(raw.name, 255)
    const mediaType = readText(raw.mediaType, 120)
    const handle = readText(raw.handle, 512)
    if (!selector || !name || !mediaType || !handle) return null
    const event: UiWaitResultT = {
      type: 'file',
      windowId,
      at,
      selector,
      name,
      mediaType,
      handle,
    }
    return Value.Check(UiWaitResult, event) ? event : null
  }

  return null
}
