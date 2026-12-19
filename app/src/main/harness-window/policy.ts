import type { UiErrorCodeT } from '../../shared/contracts/ui'

/** Custom scheme that serves a single harness-authored document. */
export const HARNESS_SCHEME = 'ultra-harness'

/** The only origin a window may navigate inside. `window-<id>` is the host. */
export const HARNESS_ORIGIN_PREFIX = 'window-'

/**
 * Strict CSP for generated HTML. No network, no frames, no plugins, no base
 * URL, no form posts. Inline style/script stay allowed because the harness
 * emits a self-contained document; images may be data/blob/self.
 */
export const HARNESS_CSP = `default-src 'none'; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'unsafe-inline'`

/**
 * Host-side caps from docs/product/03-surfaces-and-marketplace.md. The class
 * may accept smaller limits (for tests) but never larger ones.
 */
export const HARNESS_WINDOW_LIMITS = {
  maxWindows: 4,
  maxWidth: 1600,
  maxHeight: 1200,
  minWidth: 240,
  minHeight: 160,
  defaultWidth: 900,
  defaultHeight: 640,
  lifetimeMs: 30 * 60 * 1000,
} as const

export const DEFAULT_WAIT_TIMEOUT_MS = 30_000

/** Window ids are host-issued and match the shared UI contract. */
export function isHarnessWindowId(value: unknown): value is string {
  return typeof value === 'string' && /^ui-[a-z0-9]+$/.test(value)
}

function assertWindowId(windowId: string): void {
  if (!isHarnessWindowId(windowId)) {
    throw new TypeError(`invalid harness window id: ${String(windowId)}`)
  }
}

/**
 * Unique, non-persistent session partition per window. Electron treats a
 * partition without the `persist:` prefix as in-memory only.
 */
export function HARNESS_WINDOW_PARTITION(windowId: string): string {
  assertWindowId(windowId)
  return `harness-${windowId}`
}

/** Canonical origin for one window, e.g. `ultra-harness://window-ui-1`. */
export function harnessWindowOrigin(windowId: string): string {
  assertWindowId(windowId)
  return `${HARNESS_SCHEME}://${HARNESS_ORIGIN_PREFIX}${windowId}`
}

/** The document URL includes the nonce so the preload can bind messages. */
export function harnessWindowDocumentUrl(windowId: string, nonce: string): string {
  return `${harnessWindowOrigin(windowId)}/?nonce=${encodeURIComponent(nonce)}`
}

/**
 * Navigation is allowed only inside the window's own origin: same scheme,
 * same host, no credentials, no explicit port. Path/query/hash are irrelevant
 * because the protocol handler serves a single document.
 */
export function isAllowedNavigation(url: string, windowId: string): boolean {
  if (!isHarnessWindowId(windowId)) return false
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  if (parsed.protocol !== `${HARNESS_SCHEME}:`) return false
  if (parsed.username !== '' || parsed.password !== '') return false
  if (parsed.port !== '') return false
  return parsed.hostname === `${HARNESS_ORIGIN_PREFIX}${windowId}`
}

export interface HarnessWindowSize {
  width: number
  height: number
}

function clampSize(value: number | undefined, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.round(value)))
}

/** Clamp requested content size to the hard 240..1600 x 160..1200 cap. */
export function sanitizeWindowSize(
  width?: number,
  height?: number,
): HarnessWindowSize {
  return {
    width: clampSize(
      width,
      HARNESS_WINDOW_LIMITS.minWidth,
      HARNESS_WINDOW_LIMITS.maxWidth,
      HARNESS_WINDOW_LIMITS.defaultWidth,
    ),
    height: clampSize(
      height,
      HARNESS_WINDOW_LIMITS.minHeight,
      HARNESS_WINDOW_LIMITS.maxHeight,
      HARNESS_WINDOW_LIMITS.defaultHeight,
    ),
  }
}

/**
 * Error shape returned by the tool server. Main keeps a local equivalent so
 * the window host does not import run-host code at runtime.
 */
export class HarnessWindowError extends Error {
  constructor(
    readonly code: UiErrorCodeT,
    message: string,
  ) {
    super(message)
    this.name = 'HarnessWindowError'
  }
}
