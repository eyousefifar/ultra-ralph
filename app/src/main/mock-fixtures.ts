import path from 'node:path'

export const FIXTURE_NAME = /^[a-z0-9-]+\.json$/

export interface FixturePaths {
  packaged: boolean
  resourcesPath: string
  appPath: string
  cwd: string
  exists: (file: string) => boolean
}

/**
 * Resolve a mock fixture from packaged resources or the source tree. The name
 * is a bare `[a-z0-9-]+.json`; traversal is refused before any path join.
 */
export function resolveFixturePath(name: string, paths: FixturePaths): string | null {
  const base = name.split(/[/\\]/).pop() ?? ''
  if (name !== base) return null
  if (!FIXTURE_NAME.test(base)) return null
  const dir = paths.packaged ? path.join(paths.resourcesPath, 'fixtures') : path.join(paths.appPath, 'fixtures')
  const primary = path.join(dir, base)
  if (paths.exists(primary)) return primary
  const dev = path.join(paths.cwd, 'fixtures', base)
  return paths.exists(dev) ? dev : null
}
