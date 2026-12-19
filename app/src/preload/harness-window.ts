import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import {
  HARNESS_CONTEXT_CHANNEL,
  HARNESS_EVENT_CHANNEL,
  type HarnessBridgeMessage,
  type HarnessContextMessage,
  type HarnessPageEvent,
} from '../main/harness-window/channels'

/**
 * Minimal preload for harness-authored HTML. It exposes three functions and no
 * Electron objects. Events are UX signals, not authorization: main validates
 * every message against the sender WebContents and the per-document nonce.
 */
interface HarnessBridgeApi {
  ready(): void
  event(payload: HarnessPageEvent): void
  onContext(listener: (context: HarnessContextMessage) => void): () => void
}

function bridgeContext(): { windowId: string; nonce: string } | null {
  if (typeof location === 'undefined') return null
  try {
    const url = new URL(location.href)
    if (url.protocol !== 'ultra-harness:') return null
    const match = /^window-(ui-[a-z0-9]+)$/.exec(url.hostname)
    const nonce = url.searchParams.get('nonce')
    if (!match || !nonce) return null
    return { windowId: match[1], nonce }
  } catch {
    return null
  }
}

function post(message: Pick<HarnessBridgeMessage, 'kind' | 'event'>): void {
  const context = bridgeContext()
  if (!context) return
  try {
    ipcRenderer.send(HARNESS_EVENT_CHANNEL, { ...context, ...message })
  } catch {
    // The window is already tearing down; nothing useful to report.
  }
}

let readySent = false
function sendReady(): void {
  if (readySent) return
  readySent = true
  post({ kind: 'ready' })
}

function selectorFor(element: Element): string {
  const parts: string[] = []
  let current: Element | null = element
  while (current && parts.length < 4) {
    const node: Element = current
    const id = node.getAttribute('id')
    if (id && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(id)) {
      parts.unshift(`#${id}`)
      break
    }

    let part = node.tagName.toLowerCase()
    const parent = node.parentElement
    if (parent) {
      const siblings = Array.from(parent.children)
      const sameTag = siblings.filter((sibling) => sibling.tagName === node.tagName)
      if (sameTag.length > 1) {
        part += `:nth-of-type(${sameTag.indexOf(node) + 1})`
      }
    }
    parts.unshift(part)
    current = parent
  }
  return parts.join(' > ').slice(0, 512)
}

function readValue(element: Element): string {
  const value = (element as { value?: unknown }).value
  return typeof value === 'string' ? value : ''
}

function onClick(event: Event): void {
  const target = event.target
  if (!(target instanceof Element)) return
  const selector = selectorFor(target)
  if (!selector) return
  const mouse = event as MouseEvent
  const x = Number.isFinite(mouse.clientX) ? mouse.clientX : 0
  const y = Number.isFinite(mouse.clientY) ? mouse.clientY : 0
  post({
    kind: 'event',
    event: {
      type: 'click',
      selector,
      x: Math.round(x),
      y: Math.round(y),
    },
  })
}

function onInput(event: Event): void {
  const target = event.target
  if (!(target instanceof Element)) return
  const tag = target.tagName.toLowerCase()
  if (tag !== 'input' && tag !== 'textarea' && tag !== 'select') return
  if (tag === 'input') {
    const type = target.getAttribute('type')?.toLowerCase() ?? 'text'
    // Password and file values never leave the page; file picking is a
    // host-mediated capability, not a raw input read.
    if (type === 'password' || type === 'file' || type === 'hidden') return
  }
  const selector = selectorFor(target)
  if (!selector) return
  post({
    kind: 'event',
    event: {
      type: 'input',
      selector,
      value: readValue(target).slice(0, 16_000),
    },
  })
}

function onSubmit(event: Event): void {
  const target = event.target
  if (!(target instanceof HTMLFormElement)) return
  const values: Record<string, unknown> = {}
  let count = 0
  try {
    new FormData(target).forEach((value, key) => {
      if (count >= 100) return
      count += 1
      if (typeof value === 'string') {
        values[key] = value.slice(0, 16_000)
      } else {
        values[key] = {
          name: value.name.slice(0, 255),
          size: value.size,
          mediaType: value.type.slice(0, 120),
        }
      }
    })
  } catch {
    return
  }
  post({ kind: 'event', event: { type: 'submit', values } })
}

function installCapture(): void {
  if (typeof document === 'undefined') return
  document.addEventListener('click', onClick, true)
  document.addEventListener('input', onInput, true)
  document.addEventListener('submit', onSubmit, true)
}

function isContext(value: unknown): value is HarnessContextMessage {
  if (typeof value !== 'object' || value === null) return false
  const context = value as Record<string, unknown>
  return (
    typeof context.windowId === 'string' &&
    typeof context.title === 'string' &&
    typeof context.at === 'number'
  )
}

const api: HarnessBridgeApi = {
  ready: sendReady,
  event(payload) {
    if (typeof payload !== 'object' || payload === null) return
    const type = (payload as { type?: unknown }).type
    if (type !== 'click' && type !== 'input' && type !== 'submit') return
    post({ kind: 'event', event: payload })
  },
  onContext(listener) {
    const handler = (_event: IpcRendererEvent, context: unknown): void => {
      if (isContext(context)) listener(context)
    }
    ipcRenderer.on(HARNESS_CONTEXT_CHANNEL, handler)
    return () => ipcRenderer.removeListener(HARNESS_CONTEXT_CHANNEL, handler)
  },
}

contextBridge.exposeInMainWorld('ultraHarness', api)

installCapture()

// The protocol-injected bootstrap also calls ready; the flag makes it one event.
if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', sendReady, { once: true })
  } else {
    sendReady()
  }
}
