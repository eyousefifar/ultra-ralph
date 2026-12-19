import { Value } from '@sinclair/typebox/value'
import {
  UiCloseInput,
  UiOpenInput,
  UiScreenshotInput,
  UiUpdateInput,
  UiWaitInput,
  type UiCloseInputT,
  type UiErrorCodeT,
  type UiOpenInputT,
  type UiScreenshotInputT,
  type UiUpdateInputT,
  type UiWaitInputT,
} from '../../shared/contracts/ui'
import { UiHostRequest, type UiHostOpT } from '../../shared/contracts/ui-ipc'
import { UiToolFailure, type UiHost } from '../../run-host/ui/tool-server'

export type UiRelayPost = (message: unknown) => void

/**
 * Main-process relay for run-host UI requests. Validates the request and each
 * op's arguments at the process boundary, then calls the window host. Screenshot
 * bytes stay in main; the response carries only the artifact handle/hash.
 */
export function createUiHostRelay(host: UiHost, post: UiRelayPost): (message: unknown) => Promise<boolean> {
  return async (message: unknown): Promise<boolean> => {
    if (!Value.Check(UiHostRequest, message)) return false
    try {
      const result = await dispatch(host, message.op, message.args)
      post({ kind: 'ui-host-response', reqId: message.reqId, result })
    } catch (err) {
      const failure = err instanceof UiToolFailure ? err : null
      post({
        kind: 'ui-host-response',
        reqId: message.reqId,
        error: {
          code: failure?.code ?? ('host_error' satisfies UiErrorCodeT),
          message: (failure ?? (err instanceof Error ? err : new Error(String(err)))).message,
        },
      })
    }
    return true
  }
}

async function dispatch(host: UiHost, op: UiHostOpT, args: unknown): Promise<unknown> {
  if (op === 'open') return host.open(checked<UiOpenInputT>(UiOpenInput, args, op))
  if (op === 'update') return host.update(checked<UiUpdateInputT>(UiUpdateInput, args, op))
  if (op === 'wait') return host.wait(checked<UiWaitInputT>(UiWaitInput, args, op))
  if (op === 'screenshot') return host.screenshot(checked<UiScreenshotInputT>(UiScreenshotInput, args, op))
  return host.close(checked<UiCloseInputT>(UiCloseInput, args, op))
}

function checked<T>(schema: Parameters<typeof Value.Check>[0], value: unknown, op: string): T {
  if (!Value.Check(schema, value)) {
    const first = [...Value.Errors(schema, value)][0]
    throw new UiToolFailure(
      'bad_request',
      first ? `${op}: ${first.path || '(root)'} ${first.message}` : `${op}: invalid arguments`,
    )
  }
  return value as T
}
