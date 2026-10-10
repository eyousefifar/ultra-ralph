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
      mode: 'mock' | 'live'
      fixture?: string
      fromNode?: string
      graph?: unknown
      skillsByNode?: unknown
      approved?: boolean
      projectRoot?: string
    }) {
      ipcRenderer.send('ultra:run-start', { kind: 'start-run', ...request })
    },
    ack(runId: string, upTo: number) {
      ipcRenderer.send('ultra:run-ack', runId, upTo)
    },
    cancel(runId: string) {
      ipcRenderer.send('ultra:run-cancel', runId)
    },
    applyWorkspace() {
      return ipcRenderer.invoke('ultra:apply-workspace', { kind: 'apply-workspace' }) as Promise<{
        ok: boolean
        error?: string
      }>
    },
    onEvent(listener: (event: unknown) => void) {
      const onChange = (_event: IpcRendererEvent, data: unknown) => listener(data)
      ipcRenderer.on('ultra:event', onChange)
      return () => ipcRenderer.removeListener('ultra:event', onChange)
    },
  },
  library: {
    importFromDir: (dir: string) => ipcRenderer.invoke('ultra:library-import', dir),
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
  project: {
    select: () => ipcRenderer.invoke('ultra:project-select') as Promise<string | null>,
  },
}

contextBridge.exposeInMainWorld('ultra', api)
