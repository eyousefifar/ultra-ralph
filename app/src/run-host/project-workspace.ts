import fs from 'node:fs'
import path from 'node:path'

function isExistingDirectory(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory()
  } catch {
    return false
  }
}

function resolveExistingOrJoin(p: string): string {
  if (fs.existsSync(p)) return fs.realpathSync(p)
  const resolved = path.resolve(p)
  const parent = path.dirname(resolved)
  if (fs.existsSync(parent)) return path.join(fs.realpathSync(parent), path.basename(resolved))
  return resolved
}

function nestedOrEqual(a: string, b: string): boolean {
  return a === b || a.startsWith(b + path.sep) || b.startsWith(a + path.sep)
}

function assertIsolated(projectRoot: string, dest: string): void {
  if (nestedOrEqual(projectRoot, dest)) {
    throw new Error(
      'seedIsolatedWorkspace: dest must not equal or nest inside projectRoot (or vice versa)',
    )
  }
}

/** Recursive working-tree copy. Skips node_modules. Does not git clone/checkout. */
function copyTree(src: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true })
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue
    const from = path.join(src, entry.name)
    const to = path.join(dest, entry.name)
    if (entry.isSymbolicLink()) {
      fs.symlinkSync(fs.readlinkSync(from), to)
      continue
    }
    if (entry.isDirectory()) {
      copyTree(from, to)
      continue
    }
    if (entry.isFile()) fs.copyFileSync(from, to)
  }
}

/**
 * Seed a live node workspace from the selected project's on-disk working tree,
 * including uncommitted and untracked files. dest must not equal or nest inside
 * projectRoot (or vice versa). The original project is not mutated.
 */
export function seedIsolatedWorkspace(projectRoot: string, dest: string): void {
  if (!isExistingDirectory(projectRoot)) {
    throw new Error('seedIsolatedWorkspace: projectRoot is not a directory')
  }
  const srcReal = fs.realpathSync(projectRoot)
  const destResolved = resolveExistingOrJoin(dest)
  assertIsolated(srcReal, destResolved)
  fs.mkdirSync(dest, { recursive: true })
  const destReal = fs.realpathSync(dest)
  assertIsolated(srcReal, destReal)
  copyTree(srcReal, destReal)
}
