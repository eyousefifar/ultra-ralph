import { Type, type Static } from '@sinclair/typebox'
import { UiErrorCode, UiWindowId } from './ui'

export const UiHostOp = Type.Union([
  Type.Literal('open'),
  Type.Literal('update'),
  Type.Literal('wait'),
  Type.Literal('screenshot'),
  Type.Literal('close'),
])

/** Run-host → main. Request/response is correlated; no HTML or screenshot
 *  bytes ride the run event firehose. */
export const UiHostRequest = Type.Object(
  {
    kind: Type.Literal('ui-host-request'),
    reqId: Type.Integer({ minimum: 1 }),
    op: UiHostOp,
    args: Type.Unknown(),
  },
  { additionalProperties: false },
)

export const UiHostError = Type.Object(
  {
    code: UiErrorCode,
    message: Type.String({ minLength: 1, maxLength: 300 }),
  },
  { additionalProperties: false },
)

export const UiHostResponse = Type.Object(
  {
    kind: Type.Literal('ui-host-response'),
    reqId: Type.Integer({ minimum: 1 }),
    result: Type.Optional(Type.Unknown()),
    error: Type.Optional(UiHostError),
  },
  { additionalProperties: false },
)

export const UiWindowState = Type.Union([Type.Literal('open'), Type.Literal('closed')])

/** Main → renderer. Layout/focus only; the renderer never receives the page. */
export const UiWindowNotice = Type.Object(
  {
    kind: Type.Literal('ui-window'),
    windowId: UiWindowId,
    state: UiWindowState,
    title: Type.Optional(Type.String({ maxLength: 120 })),
  },
  { additionalProperties: false },
)

export type UiHostOpT = Static<typeof UiHostOp>
export type UiHostRequestT = Static<typeof UiHostRequest>
export type UiHostErrorT = Static<typeof UiHostError>
export type UiHostResponseT = Static<typeof UiHostResponse>
export type UiWindowNoticeT = Static<typeof UiWindowNotice>
