import { randomBytes } from 'node:crypto'
import type { protocol as electronProtocol } from 'electron'
import {
  HARNESS_CSP,
  HARNESS_ORIGIN_PREFIX,
  HARNESS_SCHEME,
  isHarnessWindowId,
} from './policy'

type SchemeList = Parameters<typeof electronProtocol.registerSchemesAsPrivileged>[0]
type ProtocolHandler = Parameters<typeof electronProtocol.handle>[1]

/**
 * Structural subset of Electron's `protocol` module. Keeping it explicit lets
 * the pure request logic be unit-tested without importing Electron.
 */
export interface HarnessProtocolApi {
  registerSchemesAsPrivileged(schemes: SchemeList): void
  handle(scheme: string, handler: ProtocolHandler): void
}

/** A session protocol only needs `handle`; the scheme is registered globally. */
export interface HarnessProtocolHandleApi {
  handle(scheme: string, handler: ProtocolHandler): void
  isProtocolHandled?(scheme: string): boolean
}

export interface HarnessDocument {
  readonly windowId: string
  readonly nonce: string
  readonly html: string
  readonly revision: number
}

/** In-memory documents owned by the window host. */
export class HarnessDocumentStore {
  private readonly docs = new Map<string, HarnessDocument>()

  set(windowId: string, html: string): HarnessDocument {
    if (!isHarnessWindowId(windowId)) {
      throw new TypeError(`invalid harness window id: ${String(windowId)}`)
    }
    const existing = this.docs.get(windowId)
    const doc: HarnessDocument = {
      windowId,
      html,
      // A reload/update keeps the nonce: the preload captured it from the URL.
      nonce: existing?.nonce ?? createNonce(),
      revision: (existing?.revision ?? 0) + 1,
    }
    this.docs.set(windowId, doc)
    return doc
  }

  get(windowId: string): HarnessDocument | null {
    return this.docs.get(windowId) ?? null
  }

  delete(windowId: string): boolean {
    return this.docs.delete(windowId)
  }

  clear(): void {
    this.docs.clear()
  }

  get size(): number {
    return this.docs.size
  }
}

/** Shared registry for the single app-wide protocol handler. */
export const harnessDocumentStore = new HarnessDocumentStore()

/** 128 bits, URL-safe. Unique per window document, stable across updates. */
export function createNonce(): string {
  return randomBytes(16).toString('base64url')
}

const BOOTSTRAP_SCRIPT = `<script data-ultra-harness="bootstrap">
(function(){function r(){try{var a=window.ultraHarness;if(a&&typeof a.ready==='function')a.ready()}catch(e){}}
if(document.readyState==='loading'){document.addEventListener('DOMContentLoaded',r,{once:true})}else{r()}})();
</script>`

function escapeAttribute(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

function injectionHead(windowId: string, nonce: string): string {
  const id = escapeAttribute(windowId)
  const token = escapeAttribute(nonce)
  return [
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="referrer" content="no-referrer">',
    `<meta name="ultra-harness-window" content="${id}">`,
    `<meta name="ultra-harness-nonce" content="${token}">`,
    BOOTSTRAP_SCRIPT,
  ].join('')
}

/**
 * Wrap a fragment in a full document, or inject the metadata/bootstrap into a
 * complete document. The host CSP header is authoritative; this only prepares
 * the DOM and reports readiness.
 */
export function buildHarnessDocument(input: {
  html: string
  windowId: string
  nonce: string
}): string {
  const head = injectionHead(input.windowId, input.nonce)
  const html = input.html

  if (/<html[\s>]/i.test(html)) {
    if (/<\/head\s*>/i.test(html)) {
      return html.replace(/<\/head\s*>/i, `${head}</head>`)
    }
    if (/<body[\s>]/i.test(html)) {
      return html.replace(/<body([^>]*)>/i, `<head>${head}</head><body$1>`)
    }
    return html.replace(/<html([^>]*)>/i, `<html$1><head>${head}</head>`)
  }

  return `<!doctype html><html><head>${head}</head><body>${html}</body></html>`
}

/** The host part of a document URL, e.g. `window-ui-1` -> `ui-1`. */
export function harnessWindowIdFromUrl(url: string): string | null {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (parsed.protocol !== `${HARNESS_SCHEME}:`) return null
  if (parsed.username !== '' || parsed.password !== '') return null
  if (parsed.port !== '') return null
  if (parsed.pathname !== '/' && parsed.pathname !== '/index.html') return null
  const prefix = HARNESS_ORIGIN_PREFIX
  if (!parsed.hostname.startsWith(prefix)) return null
  const windowId = parsed.hostname.slice(prefix.length)
  return isHarnessWindowId(windowId) ? windowId : null
}

function nonceFromUrl(url: string): string | null {
  try {
    return new URL(url).searchParams.get('nonce')
  } catch {
    return null
  }
}

export interface HarnessDocumentReply {
  status: number
  headers: Record<string, string>
  body: string
}

const TEXT_HEADERS = {
  'content-type': 'text/plain; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
}

function reply(status: number, body: string): HarnessDocumentReply {
  return { status, headers: { ...TEXT_HEADERS }, body }
}

/**
 * Pure request resolver: every response carries the strict CSP, and only the
 * window's own URL with the current nonce can serve its document.
 */
export function resolveHarnessDocumentRequest(
  store: HarnessDocumentStore,
  url: string,
  method = 'GET',
): HarnessDocumentReply {
  if (method.toUpperCase() !== 'GET') return reply(405, 'method not allowed')

  const windowId = harnessWindowIdFromUrl(url)
  if (!windowId) return reply(404, 'not found')

  const doc = store.get(windowId)
  if (!doc) return reply(404, 'not found')

  if (nonceFromUrl(url) !== doc.nonce) return reply(403, 'forbidden')

  return {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': HARNESS_CSP,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
    body: buildHarnessDocument({
      html: doc.html,
      windowId: doc.windowId,
      nonce: doc.nonce,
    }),
  }
}

/** Register the scheme as standard + secure. MUST run before app ready. */
export function registerHarnessScheme(api: HarnessProtocolApi): void {
  api.registerSchemesAsPrivileged([
    {
      scheme: HARNESS_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: false,
        corsEnabled: false,
        stream: false,
        codeCache: false,
        allowServiceWorkers: false,
        bypassCSP: false,
        allowExtensions: false,
      },
    },
  ])
}

/** Handler shared by the default session and each window's private partition. */
export function harnessProtocolHandler(
  store: HarnessDocumentStore = harnessDocumentStore,
): ProtocolHandler {
  return (request: Request): Response => {
    try {
      const result = resolveHarnessDocumentRequest(store, request.url, request.method)
      return new Response(result.body, {
        status: result.status,
        headers: result.headers,
      })
    } catch (err) {
      console.error('[harness-protocol] failed', request.url, err)
      return new Response('harness protocol error', { status: 500 })
    }
  }
}

/** Attach to a session's protocol. A custom `partition` does NOT inherit the
 *  default session's handler, so the host calls this for every window. */
export function attachHarnessProtocol(
  api: HarnessProtocolHandleApi,
  store: HarnessDocumentStore = harnessDocumentStore,
): void {
  if (api.isProtocolHandled?.(HARNESS_SCHEME)) return
  api.handle(HARNESS_SCHEME, harnessProtocolHandler(store))
}

/** Attach the default-session handler. MUST run after app ready and only once. */
export function registerHarnessProtocol(
  api: HarnessProtocolApi,
  store: HarnessDocumentStore = harnessDocumentStore,
): void {
  attachHarnessProtocol(api, store)
}
