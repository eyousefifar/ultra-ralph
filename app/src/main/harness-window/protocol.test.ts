import { describe, expect, it } from 'vitest'
import { HARNESS_CSP, harnessWindowDocumentUrl } from './policy'
import {
  HarnessDocumentStore,
  buildHarnessDocument,
  createNonce,
  harnessWindowIdFromUrl,
  resolveHarnessDocumentRequest,
} from './protocol'

describe('harness document store', () => {
  it('keeps the nonce across an update and bumps the revision', () => {
    const store = new HarnessDocumentStore()
    const first = store.set('ui-1', '<p>one</p>')
    const second = store.set('ui-1', '<p>two</p>')

    expect(second.nonce).toBe(first.nonce)
    expect(second.revision).toBe(first.revision + 1)
    expect(store.get('ui-1')?.html).toBe('<p>two</p>')
  })

  it('deletes documents and refuses malformed ids', () => {
    const store = new HarnessDocumentStore()
    store.set('ui-1', '<p>x</p>')
    expect(store.size).toBe(1)
    expect(store.delete('ui-1')).toBe(true)
    expect(store.get('ui-1')).toBeNull()
    expect(() => store.set('../x', '<p>x</p>')).toThrow(TypeError)
  })
})

describe('nonces', () => {
  it('are URL-safe and unique per document', () => {
    const seen = new Set<string>()
    for (let index = 0; index < 32; index += 1) {
      const nonce = createNonce()
      expect(nonce).toMatch(/^[A-Za-z0-9_-]+$/)
      expect(nonce.length).toBeGreaterThanOrEqual(20)
      expect(seen.has(nonce)).toBe(false)
      seen.add(nonce)
    }
  })
})

describe('document wrapping', () => {
  it('wraps a fragment and injects metadata plus the ready bootstrap', () => {
    const html = buildHarnessDocument({
      html: '<button id="go">Go</button>',
      windowId: 'ui-1',
      nonce: 'nonce-123',
    })

    expect(html.startsWith('<!doctype html>')).toBe(true)
    expect(html).toContain('<button id="go">Go</button>')
    expect(html).toContain('<meta name="ultra-harness-window" content="ui-1">')
    expect(html).toContain('<meta name="ultra-harness-nonce" content="nonce-123">')
    expect(html).toContain('data-ultra-harness="bootstrap"')
    expect(html).toContain('window.ultraHarness')
    expect(html).toContain('a.ready()')
  })

  it('injects into a complete document head without nesting html tags', () => {
    const html = buildHarnessDocument({
      html: '<!doctype html><html><head><title>x</title></head><body><p>hi</p></body></html>',
      windowId: 'ui-2',
      nonce: 'n2',
    })

    expect(html.match(/<html/gi)?.length).toBe(1)
    expect(html).toContain('<title>x</title>')
    expect(html).toContain('<p>hi</p>')
    const bootstrapAt = html.indexOf('data-ultra-harness="bootstrap"')
    const headCloseAt = html.indexOf('</head>')
    expect(bootstrapAt).toBeGreaterThan(0)
    expect(bootstrapAt).toBeLessThan(headCloseAt)
  })

  it('adds a head when a complete document has none', () => {
    const html = buildHarnessDocument({
      html: '<html><body><p>bare</p></body></html>',
      windowId: 'ui-3',
      nonce: 'n3',
    })

    expect(html).toContain('<head><meta charset="utf-8">')
    expect(html).toContain('<body><p>bare</p></body>')
  })

  it('escapes metadata attributes', () => {
    const html = buildHarnessDocument({
      html: '<p>x</p>',
      windowId: 'ui-4',
      nonce: '"><script>alert(1)</script>',
    })

    expect(html).not.toContain('"><script>alert(1)</script>')
    expect(html).toContain('&quot;&gt;&lt;script&gt;')
  })
})

describe('URL parsing', () => {
  it('extracts the window id from its own URL only', () => {
    expect(harnessWindowIdFromUrl('ultra-harness://window-ui-1/')).toBe('ui-1')
    expect(harnessWindowIdFromUrl('ultra-harness://window-ui-abc/index.html')).toBe(
      'ui-abc',
    )
    expect(harnessWindowIdFromUrl('ultra-harness://window-ui-1/asset.js')).toBeNull()
    expect(harnessWindowIdFromUrl('https://window-ui-1/')).toBeNull()
    expect(harnessWindowIdFromUrl('ultra-harness://window-ui-1.evil.test/')).toBeNull()
    expect(harnessWindowIdFromUrl('ultra-harness://user@window-ui-1/')).toBeNull()
    expect(harnessWindowIdFromUrl('ultra-harness://window-ui-1:99/')).toBeNull()
    expect(harnessWindowIdFromUrl('nonsense')).toBeNull()
  })
})

describe('protocol request resolution', () => {
  it('serves the document with the strict CSP header', () => {
    const store = new HarnessDocumentStore()
    const doc = store.set('ui-1', '<p>hello</p>')
    const url = harnessWindowDocumentUrl('ui-1', doc.nonce)

    const result = resolveHarnessDocumentRequest(store, url)

    expect(result.status).toBe(200)
    expect(result.headers['content-security-policy']).toBe(HARNESS_CSP)
    expect(result.headers['content-type']).toContain('text/html')
    expect(result.headers['cache-control']).toBe('no-store')
    expect(result.body).toContain('<p>hello</p>')
    expect(result.body).toContain(doc.nonce)
  })

  it('rejects a missing or wrong nonce and unknown windows', () => {
    const store = new HarnessDocumentStore()
    const doc = store.set('ui-1', '<p>x</p>')

    expect(
      resolveHarnessDocumentRequest(store, 'ultra-harness://window-ui-1/').status,
    ).toBe(403)
    expect(
      resolveHarnessDocumentRequest(
        store,
        harnessWindowDocumentUrl('ui-1', `${doc.nonce}-wrong`),
      ).status,
    ).toBe(403)
    expect(
      resolveHarnessDocumentRequest(
        store,
        harnessWindowDocumentUrl('ui-2', doc.nonce),
      ).status,
    ).toBe(404)
  })

  it('rejects non-GET methods and unknown paths', () => {
    const store = new HarnessDocumentStore()
    const doc = store.set('ui-1', '<p>x</p>')
    const url = harnessWindowDocumentUrl('ui-1', doc.nonce)

    expect(resolveHarnessDocumentRequest(store, url, 'POST').status).toBe(405)
    expect(
      resolveHarnessDocumentRequest(
        store,
        `ultra-harness://window-ui-1/asset.js?nonce=${encodeURIComponent(doc.nonce)}`,
      ).status,
    ).toBe(404)
  })

  it('returns plain text, not HTML, for denied requests', () => {
    const store = new HarnessDocumentStore()
    store.set('ui-1', '<p>x</p>')
    const result = resolveHarnessDocumentRequest(
      store,
      'ultra-harness://window-ui-1/',
    )

    expect(result.status).toBe(403)
    expect(result.headers['content-type']).toContain('text/plain')
    expect(result.headers['content-security-policy']).toBeUndefined()
    expect(result.body).toBe('forbidden')
  })
})
