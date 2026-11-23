import { ipcMain, type BrowserWindow } from 'electron'
import { Value } from '@sinclair/typebox/value'
import {
  StudioClientMessage,
  StudioHostControl,
  StudioHostStart,
  StudioNotice,
  type StudioClientMessageT,
} from '../shared/contracts/studio'

import { selectedProjectDir, type PersistedStateT } from './persistence'

type ProjectState = PersistedStateT | null

let projectOf: () => ProjectState = () => null
let postHost: ((msg: unknown) => void) | null = null
let hostUp: () => boolean = () => false
let relayOf: () => BrowserWindow | null = () => null
let onLive: (live: boolean) => void = () => {}
let studioLive = false
let registered = false

export function setStudioProject(get: () => ProjectState): void {
  projectOf = get
}

export function attachStudioHost(post: (msg: unknown) => void, up: () => boolean): void {
  postHost = post
  hostUp = up
}

export function attachStudioRelay(get: () => BrowserWindow | null): void {
  relayOf = get
}

export function setStudioLiveHook(hook: (live: boolean) => void): void {
  onLive = hook
}

export function studioSessionLive(): boolean {
  return studioLive
}

export function clearStudioSessionLive(): void {
  studioLive = false
}

function markLive(live: boolean): void {
  studioLive = live
  onLive(live)
}

function send(target: { send: (channel: string, payload: unknown) => void } | null, notice: unknown): void {
  if (!target || !Value.Check(StudioNotice, notice)) return
  target.send('ultra:studio-session', notice)
}

function local(sender: Electron.WebContents, text: string): void {
  send(sender, { kind: 'text', text })
  send(sender, { kind: 'ended' })
}

function hostMessage(message: StudioClientMessageT, projectRoot: string): unknown | null {
  if (message.kind === 'end') return { kind: 'studio-end' }
  if (message.kind === 'send') return { kind: 'studio-send', text: message.text }
  const start = {
    kind: 'studio-start' as const,
    projectRoot,
    agent: message.agent,
    target: message.target,
    instruction: message.instruction,
    document: message.document,
    files: message.files,
    memory: message.memory,
  }
  return Value.Check(StudioHostStart, start) ? start : null
}

export function registerStudioIpc(): void {
  if (registered) return
  registered = true
  ipcMain.on('ultra:studio-session', (event, payload: unknown) => {
    if (!Value.Check(StudioClientMessage, payload)) {
      local(event.sender, 'invalid studio session')
      return
    }
    const root = selectedProjectDir(projectOf())
    if (typeof root !== 'string' || root === '') {
      local(event.sender, 'No project is open. Nothing was written.')
      return
    }
    if (!hostUp() || !postHost) {
      local(event.sender, 'The run host is not running. Nothing was written.')
      return
    }
    const next = hostMessage(payload, root)
    if (!next || !Value.Check(StudioHostControl, next)) {
      local(event.sender, 'invalid studio session')
      return
    }
    if (payload.kind === 'start') markLive(true)
    if (payload.kind === 'end') markLive(false)
    postHost(next)
  })
}

/** Host → renderer. Studio notices never ride the PTY channels. */
export function consumeStudioNotice(msg: unknown): boolean {
  if (!Value.Check(StudioNotice, msg)) return false
  if (msg.kind === 'ended') markLive(false)
  const win = relayOf()
  if (win && !win.isDestroyed()) send(win.webContents, msg)
  return true
}
