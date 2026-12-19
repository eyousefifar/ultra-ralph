import { join } from 'node:path'
import { app, BrowserWindow, ipcMain, session } from 'electron'
import { Value } from '@sinclair/typebox/value'
import {
  UiCloseInput,
  UiOpenInput,
  UiScreenshotInput,
  UiUpdateInput,
  UiWaitInput,
  type UiCloseInputT,
  type UiOpenInputT,
  type UiOpenResultT,
  type UiScreenshotInputT,
  type UiScreenshotResultT,
  type UiUpdateInputT,
  type UiWaitInputT,
  type UiWaitResultT,
} from '../../shared/contracts/ui'
import type { UiHost } from '../../run-host/ui/tool-server'
import {
  HARNESS_CONTEXT_CHANNEL,
  HARNESS_EVENT_CHANNEL,
  type HarnessContextMessage,
} from './channels'
import { readBridgeMessage, toWaitEvent } from './events'
import {
  DEFAULT_WAIT_TIMEOUT_MS,
  HarnessWindowError,
  HARNESS_WINDOW_LIMITS,
  HARNESS_WINDOW_PARTITION,
  harnessWindowDocumentUrl,
  sanitizeWindowSize,
} from './policy'
import {
  attachHarnessProtocol,
  harnessDocumentStore,
  type HarnessDocumentStore,
} from './protocol'
import { writeScreenshotArtifact } from './screenshot'
import { harnessBrowserWindowOptions } from './window-options'
import {
  boundedInt,
  securePartition,
  trackHarnessWindow,
  type WindowRecord,
} from './window-record'

export interface HarnessWindowHostOptions {
  /** Caller-owned directory; screenshots land in `<artifactDir>/<windowId>/`. */
  artifactDir: string
  /** Shared with `registerHarnessProtocol`. Defaults to the app-wide registry. */
  documents?: HarnessDocumentStore
  /** Smaller than the hard cap of 4 is allowed; larger is clamped. */
  maxWindows?: number
  /** Smaller than 30 minutes is allowed; larger is clamped. */
  lifetimeMs?: number
  now?: () => number
}

/**
 * Owns the real BrowserWindows for harness-authored HTML. One host can serve a
 * run; multiple hosts may share the app-wide document store and protocol.
 *
 * Every window is ephemeral: unique in-memory session, no Node, sandboxed,
 * denied popups/navigation/webviews/permissions/network, 30-minute lifetime,
 * four-window cap.
 */
export class HarnessWindowHost implements UiHost {
  readonly documents: HarnessDocumentStore
  private readonly artifactDir: string
  private readonly maxWindows: number
  private readonly lifetimeMs: number
  private readonly now: () => number
  private readonly windows = new Map<string, WindowRecord>()
  private readonly closedAt = new Map<string, number>()
  private nextId = 0
  private disposed = false

  constructor(options: HarnessWindowHostOptions) {
    if (options.artifactDir.trim() === '') {
      throw new TypeError('artifactDir is required')
    }
    this.artifactDir = options.artifactDir
    this.documents = options.documents ?? harnessDocumentStore
    this.maxWindows = boundedInt(
      options.maxWindows,
      HARNESS_WINDOW_LIMITS.maxWindows,
      1,
      HARNESS_WINDOW_LIMITS.maxWindows,
    )
    this.lifetimeMs = boundedInt(
      options.lifetimeMs,
      HARNESS_WINDOW_LIMITS.lifetimeMs,
      1_000,
      HARNESS_WINDOW_LIMITS.lifetimeMs,
    )
    this.now = options.now ?? Date.now
    ipcMain.on(HARNESS_EVENT_CHANNEL, this.onIpcEvent)
    app.on('will-quit', this.onQuit)
  }

  async open(input: UiOpenInputT): Promise<UiOpenResultT> {
    if (!Value.Check(UiOpenInput, input)) {
      throw new HarnessWindowError('bad_request', 'invalid ui.open input')
    }
    this.expireDue()
    if (this.windows.size >= this.maxWindows) {
      throw new HarnessWindowError(
        'window_cap',
        `at most ${this.maxWindows} harness windows may be open`,
      )
    }

    const id = this.createId()
    const doc = this.documents.set(id, input.html)
    let win: BrowserWindow | null = null

    try {
      const partition = HARNESS_WINDOW_PARTITION(id)
      securePartition(partition)
      // A custom partition does not inherit the default session's protocol
      // handler, so attach the same document handler before loadURL.
      attachHarnessProtocol(session.fromPartition(partition).protocol, this.documents)
      win = new BrowserWindow(
        harnessBrowserWindowOptions(
          input,
          partition,
          join(import.meta.dirname, '../preload/harness-window.cjs'),
        ),
      )

      const record = trackHarnessWindow(
        win,
        id,
        doc.nonce,
        input.title,
        this.now(),
        this.lifetimeMs,
        (gone) => this.finish(gone),
      )
      this.windows.set(id, record)

      await win.loadURL(harnessWindowDocumentUrl(id, doc.nonce))
      if (record.closed) {
        throw new HarnessWindowError('closed', `window ${id} closed while loading`)
      }
      if (!win.isDestroyed()) win.show()
      return { id }
    } catch (err) {
      this.documents.delete(id)
      const record = this.windows.get(id)
      if (record) this.finish(record)
      else if (win && !win.isDestroyed()) win.destroy()
      if (err instanceof HarnessWindowError) throw err
      const message = err instanceof Error ? err.message : 'failed to open harness window'
      throw new HarnessWindowError('host_error', message.slice(0, 300))
    }
  }

  async update(input: UiUpdateInputT): Promise<{ ok: true }> {
    if (!Value.Check(UiUpdateInput, input)) {
      throw new HarnessWindowError('bad_request', 'invalid ui.update input')
    }
    this.expireDue()
    const record = this.requireActive(input.id)

    if (input.html !== undefined) {
      this.documents.set(record.id, input.html)
      record.win.webContents.reload()
    }
    if (input.title !== undefined) {
      record.title = input.title
      record.win.setTitle(input.title)
    }
    if (input.width !== undefined || input.height !== undefined) {
      const [currentWidth, currentHeight] = record.win.getSize()
      const next = sanitizeWindowSize(
        input.width ?? currentWidth,
        input.height ?? currentHeight,
      )
      record.win.setSize(next.width, next.height)
    }
    return { ok: true }
  }

  async wait(input: UiWaitInputT): Promise<UiWaitResultT> {
    if (!Value.Check(UiWaitInput, input)) {
      throw new HarnessWindowError('bad_request', 'invalid ui.wait input')
    }
    this.expireDue()

    const closedAt = this.closedAt.get(input.id)
    if (closedAt !== undefined) {
      return { type: 'close', windowId: input.id, at: closedAt }
    }

    const record = this.requireActive(input.id)
    const queued = record.queue.shift()
    if (queued) return queued
    if (record.waiter) {
      throw new HarnessWindowError(
        'bad_request',
        'a wait is already pending for this window',
      )
    }

    const timeoutMs = input.timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS
    return new Promise<UiWaitResultT>((resolve) => {
      const timer = setTimeout(() => {
        if (record.waiter?.timer === timer) record.waiter = null
        resolve({ type: 'timeout', windowId: record.id, at: this.now() })
      }, timeoutMs)
      timer.unref()
      record.waiter = { resolve, timer }
    })
  }

  async screenshot(input: UiScreenshotInputT): Promise<UiScreenshotResultT> {
    if (!Value.Check(UiScreenshotInput, input)) {
      throw new HarnessWindowError('bad_request', 'invalid ui.screenshot input')
    }
    this.expireDue()
    const record = this.requireActive(input.id)

    let png: Buffer
    let width: number
    let height: number
    try {
      const image = await record.win.webContents.capturePage()
      if (image.isEmpty()) {
        throw new HarnessWindowError('host_error', 'window capture was empty')
      }
      const size = image.getSize()
      png = image.toPNG()
      width = size.width
      height = size.height
    } catch (err) {
      if (err instanceof HarnessWindowError) throw err
      const message = err instanceof Error ? err.message : 'capture failed'
      throw new HarnessWindowError('host_error', message.slice(0, 300))
    }

    if (record.closed || record.win.isDestroyed()) {
      throw new HarnessWindowError('closed', `window ${record.id} is closed`)
    }

    const artifact = await writeScreenshotArtifact({
      artifactDir: this.artifactDir,
      windowId: record.id,
      png,
      width,
      height,
    })
    return { windowId: record.id, artifact }
  }

  async close(input: UiCloseInputT): Promise<{ ok: true }> {
    if (!Value.Check(UiCloseInput, input)) {
      throw new HarnessWindowError('bad_request', 'invalid ui.close input')
    }
    this.expireDue()
    const record = this.windows.get(input.id)
    if (!record) {
      if (this.closedAt.has(input.id)) return { ok: true }
      throw new HarnessWindowError('not_found', `window ${input.id} is not open`)
    }
    this.finish(record)
    return { ok: true }
  }

  /** Close every open window. Called by app quit and by the run-host teardown. */
  closeAll(): void {
    for (const record of [...this.windows.values()]) this.finish(record)
  }

  /** Remove the app/IPC listeners. Call after `closeAll` when the owner dies. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.closeAll()
    ipcMain.removeListener(HARNESS_EVENT_CHANNEL, this.onIpcEvent)
    app.removeListener('will-quit', this.onQuit)
  }

  private readonly onQuit = (): void => {
    this.closeAll()
  }

  private readonly onIpcEvent = (
    event: Electron.IpcMainEvent,
    payload: unknown,
  ): void => {
    const message = readBridgeMessage(payload)
    if (!message) return

    const record = this.windows.get(message.windowId)
    if (!record || record.closed) return
    if (record.nonce !== message.nonce) return
    // Bind the message to the exact WebContents: another window cannot inject.
    if (event.sender !== record.win.webContents) return

    if (message.kind === 'ready') {
      const context: HarnessContextMessage = {
        windowId: record.id,
        title: record.title,
        at: this.now(),
      }
      record.win.webContents.send(HARNESS_CONTEXT_CHANNEL, context)
      return
    }

    const pageEvent = toWaitEvent(record.id, message.event, this.now())
    if (pageEvent) this.enqueue(record, pageEvent)
  }

  private createId(): string {
    for (;;) {
      this.nextId += 1
      const id = `ui-${this.nextId.toString(36)}`
      if (!this.windows.has(id) && !this.closedAt.has(id)) return id
    }
  }

  private requireActive(id: string): WindowRecord {
    const record = this.windows.get(id)
    if (!record || record.closed || record.win.isDestroyed()) {
      if (this.closedAt.has(id)) {
        throw new HarnessWindowError('closed', `window ${id} is closed`)
      }
      throw new HarnessWindowError('not_found', `window ${id} is not open`)
    }
    return record
  }

  private expireDue(): void {
    const now = this.now()
    for (const record of [...this.windows.values()]) {
      if (now - record.createdAt >= this.lifetimeMs) this.finish(record)
    }
  }

  private enqueue(record: WindowRecord, event: UiWaitResultT): void {
    if (record.closed) return
    const waiter = record.waiter
    if (waiter) {
      record.waiter = null
      clearTimeout(waiter.timer)
      waiter.resolve(event)
      return
    }
    record.queue.push(event)
    while (record.queue.length > 32) record.queue.shift()
  }

  private finish(record: WindowRecord): void {
    if (record.closed) return
    record.closed = true
    if (record.lifetime) clearTimeout(record.lifetime)
    this.windows.delete(record.id)
    this.documents.delete(record.id)

    const at = this.now()
    this.closedAt.set(record.id, at)
    while (this.closedAt.size > 64) {
      const oldest = this.closedAt.keys().next()
      if (oldest.done) break
      this.closedAt.delete(oldest.value)
    }

    const event: UiWaitResultT = {
      type: 'close',
      windowId: record.id,
      at,
    }
    const waiter = record.waiter
    if (waiter) {
      record.waiter = null
      clearTimeout(waiter.timer)
      waiter.resolve(event)
    }

    if (!record.win.isDestroyed()) record.win.destroy()
  }
}

