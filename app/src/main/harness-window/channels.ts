/**
 * Channels and message shapes shared by main and the harness-window preload.
 * This file must stay dependency-free: the sandboxed preload bundles it.
 */

/** Window -> main: `{ kind: 'ready' | 'event', windowId, nonce, event? }`. */
export const HARNESS_EVENT_CHANNEL = 'ultra:harness-window:event'

/** Main -> window: context notice after the document reports ready. */
export const HARNESS_CONTEXT_CHANNEL = 'ultra:harness-window:context'

export interface HarnessContextMessage {
  windowId: string
  title: string
  at: number
}

export type HarnessPageEvent =
  | { type: 'click'; selector: string; x: number; y: number }
  | { type: 'input'; selector: string; value: string }
  | { type: 'submit'; values: Record<string, unknown> }

export interface HarnessBridgeMessage {
  windowId: string
  nonce: string
  kind: 'ready' | 'event'
  event?: unknown
}
