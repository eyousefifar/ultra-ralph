import { describe, expect, it } from 'vitest'
import { resolveLiveRoute } from './live-routing'

describe('live route resolution (P9 groundwork)', () => {
  it('per-agent command wins over the fallback', () => {
    const route = resolveLiveRoute(
      { ULTRA_LIVE_CLI: '/bin/fallback', ULTRA_LIVE_CLI_ZCODE: '/bin/zcode' },
      'zcode',
    )
    expect(route).toEqual({ command: '/bin/zcode', args: [] })
  })

  it('falls back to the generic command when no agent command exists', () => {
    const route = resolveLiveRoute({ ULTRA_LIVE_CLI: '/bin/fallback' }, 'claude')
    expect(route).toEqual({ command: '/bin/fallback', args: [] })
  })

  it('returns null when nothing is configured', () => {
    expect(resolveLiveRoute({}, 'zcode')).toBeNull()
  })

  it('parses quoted-free args lists deterministically', () => {
    const route = resolveLiveRoute(
      { ULTRA_LIVE_CLI: '/bin/cli', ULTRA_LIVE_CLI_ARGS: '--json -p task' },
      'codex',
    )
    expect(route?.args).toEqual(['--json', '-p', 'task'])
  })
})
