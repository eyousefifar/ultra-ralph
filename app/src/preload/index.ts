import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { PreloadApi } from '../shared/preload-api'

// Sandboxed preload: bridges the run-host IPC channel and the appearance/env test
// surface into the renderer world.
const test = process.env.ULTRA_TEST === '1'

const eventListeners = new Set<(event: unknown) => void>()

function forward(event: unknown): void {
  for (const listener of eventListeners) listener(event)
}

ipcRenderer.on('ultra:event', (_event, data: unknown) => forward(data))

const api: PreloadApi = {
  flags: {
    test,
    // Mock-engine flags are honored only in harness mode: env alone must never put
    // a packaged app into scripted playback (review 2026-09-01).
    mock: test && process.env.ULTRA_MOCK === '1',
    mockScript: test ? (process.env.ULTRA_MOCK_SCRIPT ?? null) : null,
    // Live mode (P8 engine host): configured CLI must exist on the host
    live: process.env.ULTRA_LIVE === '1',
  },
  appearance: {
    sync: () => ipcRenderer.sendSync('ultra:appearance-sync') === true,
    subscribe(listener: (dark: boolean) => void) {
      const onChange = (_event: IpcRendererEvent, dark: unknown) => listener(dark === true)
      ipcRenderer.on('ultra:appearance', onChange)
      return () => ipcRenderer.removeListener('ultra:appearance', onChange)
    },
  },
  setWindowBackground(hex: string) {
    ipcRenderer.send('ultra:window-background', hex)
  },
  run: {
    start(request: {
      graphPath: string
      approved: boolean
      transport: 'mock' | 'live'
      fixture?: string
    }) {
      ipcRenderer.send('ultra:run-start', { kind: 'start-run', ...request })
    },
    ack(runId: string, upTo: number) {
      ipcRenderer.send('ultra:run-ack', runId, upTo)
    },
    cancel(runId: string) {
      ipcRenderer.send('ultra:run-cancel', runId)
    },
    onEvent(listener: (event: unknown) => void) {
      const onChange = (_event: IpcRendererEvent, data: unknown) => listener(data)
      ipcRenderer.on('ultra:event', onChange)
      return () => ipcRenderer.removeListener('ultra:event', onChange)
    },
  },
  pty: {
    onSession(listener: (notice: unknown) => void) {
      const onChange = (_event: IpcRendererEvent, data: unknown) => listener(data)
      ipcRenderer.on('ultra:pty', onChange)
      return () => ipcRenderer.removeListener('ultra:pty', onChange)
    },
    onData(listener: (notice: unknown) => void) {
      const onChange = (_event: IpcRendererEvent, data: unknown) => listener(data)
      ipcRenderer.on('ultra:pty:data', onChange)
      return () => ipcRenderer.removeListener('ultra:pty:data', onChange)
    },
    attach(sessionId: string) {
      ipcRenderer.send('ultra:pty-cmd', { kind: 'pty-attach', sessionId })
    },
    detach(sessionId: string, token: string) {
      ipcRenderer.send('ultra:pty-cmd', { kind: 'pty-detach', sessionId, token })
    },
    write(sessionId: string, bytes: Uint8Array) {
      ipcRenderer.send('ultra:pty-cmd', { kind: 'pty-write', sessionId, bytes })
    },
    resize(sessionId: string, cols: number, rows: number) {
      ipcRenderer.send('ultra:pty-cmd', { kind: 'pty-resize', sessionId, cols, rows })
    },
    ack(sessionId: string, bytes: number) {
      ipcRenderer.send('ultra:pty-cmd', { kind: 'pty-ack', sessionId, bytes })
    },
    kill(sessionId: string) {
      ipcRenderer.send('ultra:pty-cmd', { kind: 'pty-kill', sessionId })
    },
  },
  state: {
    load: () => ipcRenderer.invoke('ultra:state-load'),
    save: (data: unknown) => ipcRenderer.send('ultra:state-save', data),
    flushSync: (data: unknown) => ipcRenderer.sendSync('ultra:state-flush', data) === true,
  },
  config: {
    liveConfig: () => ipcRenderer.invoke('ultra:live-config'),
    models: (agent: string) =>
      ipcRenderer.invoke('ultra:models-list', agent) as Promise<{
        models: Array<{ id: string; displayName?: string; isDefault?: boolean }>
        unavailable?: string
      }>,
  },
  update: {
    download: () => ipcRenderer.send('ultra:update-download'),
    install: () => ipcRenderer.send('ultra:update-install'),
  },
  project: {
    select: () => ipcRenderer.invoke('ultra:project-select') as Promise<string | null>,
    recent: () => ipcRenderer.invoke('ultra:project-recent') as Promise<string[]>,
    openRecent: (dir: string) => ipcRenderer.invoke('ultra:project-open-recent', dir) as Promise<string | null>,
    list: () => ipcRenderer.invoke('ultra:project-list') as Promise<{ paths: string[] } | { refused: string }>,
    read: (req: { path: string }) => ipcRenderer.invoke('ultra:project-read', req) as Promise<{ path: string; text: string } | { path: string; reason: string }>,
    write: (req: { path: string; text: string; createOnly?: boolean }) =>
      ipcRenderer.invoke('ultra:project-write', req) as Promise<{ ok: true; path: string } | { path: string; reason: string }>,
    delete: (req: { path: string }) =>
      ipcRenderer.invoke('ultra:project-delete', req) as Promise<{ ok: true; path: string } | { path: string; reason: string }>,
  },
  chat: {
    read: () => ipcRenderer.invoke('ultra:chat-read') as Promise<unknown>,
    write: (file: unknown) => ipcRenderer.send('ultra:chat-write', file),
    turn: (message: unknown) => ipcRenderer.send('ultra:chat-turn', message),
    onTurn(listener: (notice: unknown) => void) {
      const onNotice = (_event: IpcRendererEvent, data: unknown) => listener(data)
      ipcRenderer.on('ultra:chat-turn', onNotice)
      return () => ipcRenderer.removeListener('ultra:chat-turn', onNotice)
    },
  },
  studio: {
    read: () => ipcRenderer.invoke('ultra:studio-read') as Promise<unknown>,
    write: (file: unknown) => ipcRenderer.send('ultra:studio-write', file),
    session: (message: unknown) => ipcRenderer.send('ultra:studio-session', message),
    onSession(listener: (notice: unknown) => void) {
      const onNotice = (_event: IpcRendererEvent, data: unknown) => listener(data)
      ipcRenderer.on('ultra:studio-session', onNotice)
      return () => ipcRenderer.removeListener('ultra:studio-session', onNotice)
    },
  },
  graph: {
    list: () => ipcRenderer.invoke('ultra:graph-list') as Promise<string[]>,
    open: (name: string) => ipcRenderer.invoke('ultra:graph-open', name) as Promise<string | null>,
    read: (name: string) => ipcRenderer.invoke('ultra:graph-read', name) as Promise<unknown>,
    ensure: () => ipcRenderer.invoke('ultra:graph-ensure') as Promise<unknown>,
    write: (graph: unknown) => ipcRenderer.send('ultra:graph-write', graph),
    onRefused(listener: (message: string) => void) {
      const onRefused = (_event: IpcRendererEvent, message: unknown) => {
        if (typeof message === 'string') listener(message)
      }
      ipcRenderer.on('ultra:graph-refused', onRefused)
      return () => ipcRenderer.removeListener('ultra:graph-refused', onRefused)
    },
  },
  package: {
    open: () =>
      ipcRenderer.invoke('ultra:package-open') as Promise<
        { root: string } | { cancelled: true } | { refused: string }
      >,
    root: () => ipcRenderer.invoke('ultra:package-root') as Promise<{ root: string | null }>,
    close: () => ipcRenderer.invoke('ultra:package-close') as Promise<{ ok: true }>,
    list: () =>
      ipcRenderer.invoke('ultra:package-list') as Promise<{ root: string; paths: string[] } | { refused: string }>,
    read: (req: { path: string }) =>
      ipcRenderer.invoke('ultra:package-read', req) as Promise<
        { path: string; text: string } | { path: string; reason: string }
      >,
    write: (req: { path: string; text: string; createOnly?: boolean }) =>
      ipcRenderer.invoke('ultra:package-write', req) as Promise<
        { ok: true; path: string } | { path: string; reason: string }
      >,
    compile: () =>
      ipcRenderer.invoke('ultra:package-compile') as Promise<
        | { ok: true; lock: unknown }
        | { ok: false; issues: Array<{ file: string; field: string; message: string }> }
      >,
  },
  memory: {
    connect: (body) => ipcRenderer.invoke('ultra:memory', { kind: 'connect', ...body }),
    disconnect: () => ipcRenderer.invoke('ultra:memory', { kind: 'disconnect' }),
    ask: (body) => ipcRenderer.invoke('ultra:memory', { kind: 'ask', text: body.text }),
    facts: (query) => ipcRenderer.invoke('ultra:memory', { kind: 'facts', ...query }),
    memories: (query) => ipcRenderer.invoke('ultra:memory', { kind: 'memories', ...query }),
    neighborhood: (query) => ipcRenderer.invoke('ultra:memory', { kind: 'neighborhood', ...query }),
  },
}

contextBridge.exposeInMainWorld('ultra', api)
