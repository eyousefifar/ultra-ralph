import { describe, expect, it } from 'vitest'
import {
  HARNESS_CSP,
  HARNESS_WINDOW_LIMITS,
  HARNESS_WINDOW_PARTITION,
  harnessWindowDocumentUrl,
  harnessWindowOrigin,
  isAllowedNavigation,
  isHarnessWindowId,
  sanitizeWindowSize,
} from './policy'

describe('harness window CSP', () => {
  it('denies network, frames, objects, base URI and form posts', () => {
    expect(HARNESS_CSP).toContain(`default-src 'none'`)
    expect(HARNESS_CSP).toContain(`connect-src 'none'`)
    expect(HARNESS_CSP).toContain(`frame-src 'none'`)
    expect(HARNESS_CSP).toContain(`object-src 'none'`)
    expect(HARNESS_CSP).toContain(`base-uri 'none'`)
    expect(HARNESS_CSP).toContain(`form-action 'none'`)
  })

  it('allows only inline style/script and embedded images', () => {
    expect(HARNESS_CSP).toContain(`img-src 'self' data: blob:`)
    expect(HARNESS_CSP).toContain(`style-src 'self' 'unsafe-inline'`)
    expect(HARNESS_CSP).toContain(`script-src 'unsafe-inline'`)
    expect(HARNESS_CSP).not.toContain('http:')
    expect(HARNESS_CSP).not.toContain('https:')
  })
})

describe('window ids, origins, partitions', () => {
  it('accepts only host-issued ids', () => {
    expect(isHarnessWindowId('ui-1')).toBe(true)
    expect(isHarnessWindowId('ui-abc123')).toBe(true)
    expect(isHarnessWindowId('ui-ABC')).toBe(false)
    expect(isHarnessWindowId('ui-')).toBe(false)
    expect(isHarnessWindowId('window-ui-1')).toBe(false)
    expect(isHarnessWindowId('../ui-1')).toBe(false)
    expect(isHarnessWindowId(7)).toBe(false)
  })

  it('derives a unique non-persistent partition per window', () => {
    expect(HARNESS_WINDOW_PARTITION('ui-1')).toBe('harness-ui-1')
    expect(HARNESS_WINDOW_PARTITION('ui-2')).not.toBe(
      HARNESS_WINDOW_PARTITION('ui-1'),
    )
    expect(HARNESS_WINDOW_PARTITION('ui-1').startsWith('persist:')).toBe(false)
  })

  it('refuses invalid ids before building a partition or origin', () => {
    expect(() => HARNESS_WINDOW_PARTITION('../x')).toThrow(TypeError)
    expect(() => harnessWindowOrigin('evil host')).toThrow(TypeError)
  })

  it('puts the nonce on the canonical window URL', () => {
    expect(harnessWindowOrigin('ui-1')).toBe('ultra-harness://window-ui-1')
    expect(harnessWindowDocumentUrl('ui-1', 'a b')).toBe(
      'ultra-harness://window-ui-1/?nonce=a%20b',
    )
  })
})

describe('navigation policy', () => {
  it('allows only the window own origin', () => {
    expect(isAllowedNavigation('ultra-harness://window-ui-1/', 'ui-1')).toBe(true)
    expect(
      isAllowedNavigation('ultra-harness://window-ui-1/index.html?x=1#top', 'ui-1'),
    ).toBe(true)
  })

  it('denies other windows, other schemes, credentials and ports', () => {
    expect(isAllowedNavigation('ultra-harness://window-ui-2/', 'ui-1')).toBe(false)
    expect(isAllowedNavigation('https://window-ui-1/', 'ui-1')).toBe(false)
    expect(isAllowedNavigation('ultra-harness://window-ui-1.evil.test/', 'ui-1')).toBe(
      false,
    )
    expect(isAllowedNavigation('ultra-harness://user@window-ui-1/', 'ui-1')).toBe(false)
    expect(isAllowedNavigation('ultra-harness://window-ui-1:1234/', 'ui-1')).toBe(false)
    expect(isAllowedNavigation('not a url', 'ui-1')).toBe(false)
    expect(isAllowedNavigation('ultra-harness://window-ui-1/', 'bad id')).toBe(false)
  })
})

describe('size caps', () => {
  it('uses defaults when size is absent', () => {
    expect(sanitizeWindowSize()).toEqual({
      width: HARNESS_WINDOW_LIMITS.defaultWidth,
      height: HARNESS_WINDOW_LIMITS.defaultHeight,
    })
  })

  it('clamps to 240..1600 x 160..1200', () => {
    expect(sanitizeWindowSize(100, 50)).toEqual({ width: 240, height: 160 })
    expect(sanitizeWindowSize(5000, 5000)).toEqual({ width: 1600, height: 1200 })
  })

  it('rounds and rejects non-finite values', () => {
    expect(sanitizeWindowSize(900.6, 640.2)).toEqual({ width: 901, height: 640 })
    expect(sanitizeWindowSize(Number.NaN, Number.POSITIVE_INFINITY)).toEqual({
      width: HARNESS_WINDOW_LIMITS.defaultWidth,
      height: HARNESS_WINDOW_LIMITS.defaultHeight,
    })
  })
})
