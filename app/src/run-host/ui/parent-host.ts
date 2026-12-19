import { Value } from '@sinclair/typebox/value'
import {
  type UiCloseInputT,
  type UiErrorCodeT,
  type UiOpenInputT,
  type UiOpenResultT,
  type UiScreenshotInputT,
  type UiScreenshotResultT,
  type UiUpdateInputT,
  type UiWaitInputT,
  type UiWaitResultT,
} from '../../shared/contracts/ui'
import { UiHostResponse, type UiHostOpT } from '../../shared/contracts/ui-ipc'
import { UiToolFailure, type UiHost } from './tool-server'

export interface ParentPortLike {
  postMessage(message: unknown): void
  on(event: 'message', listener: (event: { data: unknown }) => void): void
}

interface Pending {
  resolve: (value: unknown) => void
  reject: (err: Error) => void
  timer: NodeJS.Timeout
}

/**
 * Run-host side of the UI host. It forwards to main over `parentPort`; main
 * owns the actual BrowserWindow/WebContentsView. Every request is correlated
 * and timeout-bounded so a dead main process cannot hang a harness turn.
 */
export class ParentPortUiHost implements UiHost {
  private next = 1
  private readonly pending = new Map<number, Pending>()

  constructor(
    private readonly port: ParentPortLike,
    private readonly timeoutMs = 30_000,
  ) {
    port.on('message', (event) => this.consume(event.data))
  }

  open(input: UiOpenInputT): Promise<UiOpenResultT> {
    return this.request('open', input, this.timeoutMs)
  }

  update(input: UiUpdateInputT): Promise<{ ok: true }> {
    return this.request('update', input, this.timeoutMs)
  }

  wait(input: UiWaitInputT): Promise<UiWaitResultT> {
    return this.request('wait', input, Math.max(this.timeoutMs, (input.timeoutMs ?? 0) + 5_000))
  }

  screenshot(input: UiScreenshotInputT): Promise<UiScreenshotResultT> {
    return this.request('screenshot', input, this.timeoutMs)
  }

  close(input: UiCloseInputT): Promise<{ ok: true }> {
    return this.request('close', input, this.timeoutMs)
  }

  dispose(): void {
    for (const waiter of this.pending.values()) {
      clearTimeout(waiter.timer)
      waiter.reject(new UiToolFailure('closed', 'ui host closed'))
    }
    this.pending.clear()
  }

  private request<T>(op: UiHostOpT, args: unknown, timeoutMs: number): Promise<T> {
    const reqId = this.next
    this.next += 1
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqId)
        reject(new UiToolFailure('timeout', `ui ${op} timed out`))
      }, timeoutMs)
      this.pending.set(reqId, { resolve: (value) => resolve(value as T), reject, timer })
      this.port.postMessage({ kind: 'ui-host-request', reqId, op, args })
    })
  }

  private consume(message: unknown): void {
    if (!Value.Check(UiHostResponse, message)) return
    const waiter = this.pending.get(message.reqId)
    if (!waiter) return
    this.pending.delete(message.reqId)
    clearTimeout(waiter.timer)
    if (message.error) {
      waiter.reject(new UiToolFailure(message.error.code as UiErrorCodeT, message.error.message))
    } else {
      waiter.resolve(message.result)
    }
  }
}
