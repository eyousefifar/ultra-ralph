import { createHash } from 'node:crypto'
import type {
  UiCloseInputT,
  UiOpenInputT,
  UiOpenResultT,
  UiScreenshotInputT,
  UiScreenshotResultT,
  UiUpdateInputT,
  UiWaitInputT,
  UiWaitResultT,
} from '../../shared/contracts/ui'
import { UiToolFailure, type UiHost } from './tool-server'

/** A 1x1 transparent PNG. Tests need a stable image, not a real screenshot. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)

interface FakeWindow {
  html: string
  title: string
  width: number
  height: number
  createdAt: number
}

export interface FakeUiHostOptions {
  maxWindows?: number
  event?: UiWaitResultT
  now?: () => number
}

/** Deterministic host for the tool server. It never opens a real window. */
export class FakeUiHost implements UiHost {
  private readonly windows = new Map<string, FakeWindow>()
  private readonly screenshots = new Map<string, Buffer>()
  private next = 0
  private readonly maxWindows: number
  private readonly event: UiWaitResultT | null
  private readonly now: () => number

  constructor(options: FakeUiHostOptions = {}) {
    this.maxWindows = options.maxWindows ?? 4
    this.event = options.event ?? null
    this.now = options.now ?? Date.now
  }

  get windowIds(): string[] {
    return [...this.windows.keys()]
  }

  htmlOf(id: string): string | null {
    return this.windows.get(id)?.html ?? null
  }

  async open(input: UiOpenInputT): Promise<UiOpenResultT> {
    if (this.windows.size >= this.maxWindows) {
      throw new UiToolFailure('window_cap', `at most ${this.maxWindows} windows may be open`)
    }
    const id = `ui-${this.next + 1}`
    this.next += 1
    this.windows.set(id, {
      html: input.html,
      title: input.title,
      width: input.width ?? 900,
      height: input.height ?? 640,
      createdAt: this.now(),
    })
    return { id }
  }

  async update(input: UiUpdateInputT): Promise<{ ok: true }> {
    const window = this.require(input.id)
    if (input.html !== undefined) window.html = input.html
    if (input.title !== undefined) window.title = input.title
    if (input.width !== undefined) window.width = input.width
    if (input.height !== undefined) window.height = input.height
    return { ok: true }
  }

  async wait(input: UiWaitInputT): Promise<UiWaitResultT> {
    this.require(input.id)
    if (this.event && this.event.windowId === input.id) return this.event
    return {
      type: 'click',
      windowId: input.id,
      selector: '#approve',
      x: 10,
      y: 20,
      at: this.now(),
    }
  }

  async screenshot(input: UiScreenshotInputT): Promise<UiScreenshotResultT> {
    this.require(input.id)
    const name = 'screenshot.png'
    const handle = `artifact://${input.id}/${name}`
    this.screenshots.set(handle, PNG)
    return {
      windowId: input.id,
      artifact: {
        name,
        mediaType: 'image/png',
        sha256: createHash('sha256').update(PNG).digest('hex'),
        handle,
        width: 1,
        height: 1,
      },
    }
  }

  async close(input: UiCloseInputT): Promise<{ ok: true }> {
    this.require(input.id)
    this.windows.delete(input.id)
    return { ok: true }
  }

  private require(id: string): FakeWindow {
    const window = this.windows.get(id)
    if (!window) throw new UiToolFailure('not_found', `window ${id} is not open`)
    return window
  }
}
