import { session, type BrowserWindow } from 'electron'
import type { UiWaitResultT } from '../../shared/contracts/ui'
import { HARNESS_SCHEME, isAllowedNavigation } from './policy'

export interface Waiter {
  resolve: (event: UiWaitResultT) => void
  timer: NodeJS.Timeout
}

export interface WindowRecord {
  id: string
  nonce: string
  title: string
  win: BrowserWindow
  createdAt: number
  lifetime: NodeJS.Timeout | null
  queue: UiWaitResultT[]
  waiter: Waiter | null
  closed: boolean
}

export function boundedInt(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === undefined || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.floor(value)))
}

/**
 * Deny every permission and every request that is not the custom scheme.
 * data:/blob: image assets are not network requests and remain allowed by CSP.
 */
export function securePartition(partition: string): void {
  const ses = session.fromPartition(partition)
  ses.setPermissionRequestHandler((_contents, _permission, callback) => {
    callback(false)
  })
  ses.setPermissionCheckHandler(() => false)
  ses.setDevicePermissionHandler(() => false)
  ses.on('will-download', (event) => event.preventDefault())
  ses.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !details.url.startsWith(`${HARNESS_SCHEME}://`) })
  })
}

/** Popups, top navigation, webviews and failures are all terminal for a window. */
export function hardenHarnessWindow(
  win: BrowserWindow,
  id: string,
  onGone: () => void,
): void {
  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) win.show()
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedNavigation(url, id)) event.preventDefault()
  })
  win.webContents.on('will-redirect', (event) => {
    if (!isAllowedNavigation(event.url, id)) event.preventDefault()
  })
  win.webContents.on('will-attach-webview', (event) => event.preventDefault())
  win.webContents.on('did-fail-load', (_event, code, _desc, _url, isMainFrame) => {
    // -3 is ERR_ABORTED, which a reload/update can produce.
    if (isMainFrame && code !== -3) onGone()
  })
  win.webContents.on('render-process-gone', () => onGone())
}

/** Create the record and bind every terminal event to the host's cleanup. */
export function trackHarnessWindow(
  win: BrowserWindow,
  id: string,
  nonce: string,
  title: string,
  createdAt: number,
  lifetimeMs: number,
  onGone: (record: WindowRecord) => void,
): WindowRecord {
  const record: WindowRecord = {
    id,
    nonce,
    title,
    win,
    createdAt,
    lifetime: null,
    queue: [],
    waiter: null,
    closed: false,
  }
  record.lifetime = setTimeout(() => onGone(record), lifetimeMs)
  record.lifetime.unref()
  win.on('closed', () => onGone(record))
  hardenHarnessWindow(win, id, () => onGone(record))
  return record
}
