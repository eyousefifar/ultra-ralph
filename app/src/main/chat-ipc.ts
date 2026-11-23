import { ipcMain, type BrowserWindow } from 'electron'
import { Value } from '@sinclair/typebox/value'
import {
  ChatClientMessage,
  ChatHostControl,
  ChatHostStart,
  ChatNotice,
  type ChatClientMessageT,
} from '../shared/contracts/chat'

let postHost: ((msg: unknown) => void) | null = null
let hostUp: () => boolean = () => false
let relayOf: () => BrowserWindow | null = () => null
let onLive: (live: boolean) => void = () => {}
let chatLive = false
let registered = false

export function attachChatHost(post: (msg: unknown) => void, up: () => boolean): void {
  postHost = post
  hostUp = up
}

export function attachChatRelay(get: () => BrowserWindow | null): void {
  relayOf = get
}

export function setChatLiveHook(hook: (live: boolean) => void): void {
  onLive = hook
}

export function chatTurnLive(): boolean {
  return chatLive
}

export function clearChatTurnLive(): void {
  chatLive = false
}

function markLive(live: boolean): void {
  chatLive = live
  onLive(live)
}

function send(target: { send: (channel: string, payload: unknown) => void } | null, notice: unknown): void {
  if (!target || !Value.Check(ChatNotice, notice)) return
  target.send('ultra:chat-turn', notice)
}

function local(sender: Electron.WebContents, text: string): void {
  send(sender, { kind: 'error', text: text.slice(0, 500) })
  send(sender, { kind: 'ended' })
}

function hostMessage(message: ChatClientMessageT): unknown | null {
  if (message.kind === 'stop') return { kind: 'chat-stop' }
  const start = {
    kind: 'chat-start' as const,
    agent: message.agent,
    text: message.text,
    snapshot: message.snapshot,
    pins: message.pins,
  }
  return Value.Check(ChatHostStart, start) ? start : null
}

export function registerChatIpc(): void {
  if (registered) return
  registered = true
  ipcMain.on('ultra:chat-turn', (event, payload: unknown) => {
    if (!Value.Check(ChatClientMessage, payload)) {
      local(event.sender, 'invalid chat turn')
      return
    }
    if (!hostUp() || !postHost) {
      local(event.sender, 'The run host is not running. Nothing was written.')
      return
    }
    const next = hostMessage(payload)
    if (!next || !Value.Check(ChatHostControl, next)) {
      local(event.sender, 'invalid chat turn')
      return
    }
    if (payload.kind === 'start') markLive(true)
    if (payload.kind === 'stop') markLive(false)
    postHost(next)
  })
}

/** Host → renderer. Chat notices never ride the PTY channels. */
export function consumeChatNotice(msg: unknown): boolean {
  if (!Value.Check(ChatNotice, msg)) return false
  if (msg.kind === 'ended' || msg.kind === 'error') markLive(false)
  const win = relayOf()
  if (win && !win.isDestroyed()) send(win.webContents, msg)
  return true
}
