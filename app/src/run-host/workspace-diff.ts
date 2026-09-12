import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export type WorkspaceDiffArtifact = {
  summary: string
}

const SKIP_DIRS = new Set(['node_modules', '.agents', '.grok', '.git'])

function isExistingDirectory(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory()
  } catch {
    return false
  }
}

function nestedOrEqual(a: string, b: string): void {
  if (a === b || a.startsWith(b + path.sep) || b.startsWith(a + path.sep)) {
    throw new Error('applyWorkspace: dest must not equal or nest inside projectRoot (or vice versa)')
  }
}

function assertIsolated(projectRoot: string, dest: string): void {
  nestedOrEqual(projectRoot, dest)
}

function isFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile()
  } catch {
    return false
  }
}

function walkFiles(root: string, rel = ''): string[] {
  const dir = rel ? path.join(root, rel) : root
  const out: string[] = []
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue
    const childRel = rel ? path.join(rel, entry.name) : entry.name
    if (entry.isDirectory()) {
      out.push(...walkFiles(root, childRel))
      continue
    }
    if (entry.isFile()) out.push(childRel)
  }
  return out
}

function collectMutations(projectRoot: string, dest: string): Array<{ relPath: string; destAbs: string; bytes: Buffer }> {
  const mutations: Array<{ relPath: string; destAbs: string; bytes: Buffer }> = []
  for (const relPath of walkFiles(dest)) {
    const destAbs = path.join(dest, relPath)
    if (!isFile(destAbs)) continue
    const bytes = fs.readFileSync(destAbs)
    const projAbs = path.join(projectRoot, relPath)
    if (isFile(projAbs) && bytes.equals(fs.readFileSync(projAbs))) continue
    mutations.push({ relPath, destAbs, bytes })
  }
  return mutations
}

function artifactFromMutations(mutations: Array<{ relPath: string; bytes: Buffer }>): WorkspaceDiffArtifact {
  const parts: string[] = []
  for (const m of mutations) {
    parts.push(`=== ${m.relPath} ===\n${m.bytes.toString('utf8')}`)
  }
  return { summary: parts.join('\n') }
}

/**
 * Recursive compare of dest against projectRoot. No git. The artifact summary
 * includes dest bytes of added and mutated files so a reviewer can inspect them.
 */
export function diffWorkspace(projectRoot: string, dest: string): WorkspaceDiffArtifact {
  if (!isExistingDirectory(projectRoot)) {
    throw new Error('diffWorkspace: projectRoot is not a directory')
  }
  if (!isExistingDirectory(dest)) {
    throw new Error('diffWorkspace: dest is not a directory')
  }
  return artifactFromMutations(collectMutations(projectRoot, dest))
}

/**
 * Copy dest files onto the project. Refuses when dest equals or nests inside
 * projectRoot (or vice versa). Skips node_modules. Does not git clone.
 */
export function applyWorkspace(projectRoot: string, dest: string): void {
  if (!isExistingDirectory(projectRoot)) {
    throw new Error('applyWorkspace: projectRoot is not a directory')
  }
  if (!isExistingDirectory(dest)) {
    throw new Error('applyWorkspace: dest is not a directory')
  }
  const projReal = fs.realpathSync(projectRoot)
  const destReal = fs.realpathSync(dest)
  assertIsolated(projReal, destReal)
  for (const m of collectMutations(projReal, destReal)) {
    const to = path.join(projReal, m.relPath)
    fs.mkdirSync(path.dirname(to), { recursive: true })
    fs.copyFileSync(m.destAbs, to)
  }
}

/**
 * Copy dest files that differ from projectRoot onto retainRoot (sparse tree).
 * Skill materialization dirs and node_modules are skipped so apply does not
 * write agent packages onto the selected project.
 */
function copyMutations(projectRoot: string, dest: string, retainRoot: string): void {
  for (const m of collectMutations(projectRoot, dest)) {
    const to = path.join(retainRoot, m.relPath)
    fs.mkdirSync(path.dirname(to), { recursive: true })
    fs.copyFileSync(m.destAbs, to)
  }
}

function copyRetainTree(src: string, dest: string): void {
  for (const rel of walkFiles(src)) {
    const from = path.join(src, rel)
    if (!isFile(from)) continue
    const to = path.join(dest, rel)
    fs.mkdirSync(path.dirname(to), { recursive: true })
    fs.copyFileSync(from, to)
  }
}

/**
 * Copy (or move-equivalent via copy) a sparse retain tree under retainBase.
 * Skips .git / node_modules. After the original tmp dest is deleted the
 * durable dest still holds the mutation files.
 */
export function relocateRetainDest(src: string, retainBase: string): string {
  if (!isExistingDirectory(src)) {
    throw new Error('relocateRetainDest: src is not a directory')
  }
  fs.mkdirSync(retainBase, { recursive: true })
  const dest = fs.mkdtempSync(path.join(retainBase, 'ultra-retain-'))
  copyRetainTree(src, dest)
  return dest
}

/**
 * Retain a reviewable snapshot of dest mutations and a sparse dest the operator
 * can apply later. Live temp cwds may be deleted after this returns.
 * When retainBase is passed, the retained dest is created under that directory.
 */
export function retainWorkspaces(
  projectRoot: string,
  dests: string[],
  retainBase?: string,
): { summary: string; dest: string } {
  const parent = retainBase ?? os.tmpdir()
  fs.mkdirSync(parent, { recursive: true })
  const retainRoot = fs.mkdtempSync(path.join(parent, 'ultra-retain-'))
  const parts: string[] = []
  for (const dest of dests) {
    const artifact = diffWorkspace(projectRoot, dest)
    if (artifact.summary !== '') parts.push(artifact.summary)
    copyMutations(projectRoot, dest, retainRoot)
  }
  return { summary: parts.join('\n'), dest: retainRoot }
}
