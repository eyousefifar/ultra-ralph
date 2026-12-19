import { describe, expect, it } from 'vitest'
import { resolveFixturePath } from './mock-fixtures'

const existsIn = (files: string[]) => (file: string) => files.includes(file)

describe('mock fixture resolution', () => {
  it('uses the source tree in development', () => {
    const file = '/repo/app/fixtures/graph-run.json'
    expect(
      resolveFixturePath('graph-run.json', {
        packaged: false,
        resourcesPath: '/Applications/Ultra Ralph.app/Contents/Resources',
        appPath: '/repo/app',
        cwd: '/repo/app',
        exists: existsIn([file]),
      }),
    ).toBe(file)
  })

  it('uses resourcesPath in a packaged app', () => {
    const file = '/Applications/Ultra Ralph.app/Contents/Resources/fixtures/graph-run.json'
    expect(
      resolveFixturePath('graph-run.json', {
        packaged: true,
        resourcesPath: '/Applications/Ultra Ralph.app/Contents/Resources',
        appPath: '/repo/app',
        cwd: '/',
        exists: existsIn([file]),
      }),
    ).toBe(file)
  })

  it('falls back to cwd for a source checkout launched elsewhere', () => {
    const file = '/repo/app/fixtures/slow.json'
    expect(
      resolveFixturePath('slow.json', {
        packaged: false,
        resourcesPath: '/r',
        appPath: '/missing',
        cwd: '/repo/app',
        exists: existsIn([file]),
      }),
    ).toBe(file)
  })

  it('refuses traversal and non-json names', () => {
    const paths = {
      packaged: true,
      resourcesPath: '/r',
      appPath: '/a',
      cwd: '/',
      exists: () => true,
    }
    expect(resolveFixturePath('../secrets.json', paths)).toBeNull()
    expect(resolveFixturePath('graph-run.txt', paths)).toBeNull()
    expect(resolveFixturePath('Graph-Run.json', paths)).toBeNull()
  })

  it('returns null when the fixture is missing', () => {
    expect(
      resolveFixturePath('graph-run.json', {
        packaged: true,
        resourcesPath: '/r',
        appPath: '/a',
        cwd: '/',
        exists: () => false,
      }),
    ).toBeNull()
  })
})
