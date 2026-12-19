import fs from 'node:fs'
import path from 'node:path'
import { isPlainDirectory } from '../project-catalog'

const MAX_FILES = 500
const MAX_TEXT_BYTES = 512_000

const TEXT_EXT = new Set([
  '.md', '.json', '.html', '.css', '.js', '.mjs', '.cjs', '.ts', '.tsx',
  '.py', '.sh', '.toml', '.yaml', '.yml', '.txt', '.svg',
])
const ASSET_EXT = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.woff', '.woff2', '.ttf', '.otf',
  '.mp4', '.webm', '.mov', '.pdf', '.zip',
])

function safeRel(rel: string): boolean {
  if (rel.length < 1 || rel.length > 255) return false
  if (rel.includes('\\') || rel.includes('\0')) return false
  if (path.isAbsolute(rel)) return false
  const parts = rel.split('/')
  if (parts.some((part) => part === '' || part === '.' || part === '..')) return false
  if (parts.some((part) => part === 'node_modules' || part === '.git' || part === '.ultra')) return false
  return true
}

export function isSafePackagePath(rel: string): boolean {
  if (!safeRel(rel)) return false
  const ext = path.extname(rel).toLowerCase()
  return TEXT_EXT.has(ext) || ASSET_EXT.has(ext)
}

function packageRoot(root: string): string | null {
  if (!isPlainDirectory(root)) return null
  try {
    return fs.realpathSync(root)
  } catch {
    return null
  }
}

function underRoot(root: string, full: string): boolean {
  const prefix = root.endsWith(path.sep) ? root : root + path.sep
  return full.startsWith(prefix)
}

/** Refuse a symlink at any component and keep the real file under the root. */
function resolveFileInside(root: string, rel: string): string | null {
  if (!isSafePackagePath(rel)) return null
  const parts = rel.split('/')
  let current = root
  for (let i = 0; i < parts.length; i += 1) {
    current = path.join(current, parts[i])
    try {
      const stat = fs.lstatSync(current)
      if (stat.isSymbolicLink()) return null
    } catch {
      return null
    }
  }
  try {
    const rootReal = fs.realpathSync(root)
    const fileReal = fs.realpathSync(current)
    return underRoot(rootReal, fileReal) ? current : null
  } catch {
    return null
  }
}

/** Allow a new final file, but verify every parent directory is real and inside. */
function resolveParentInside(root: string, rel: string): string | null {
  if (!safeRel(rel)) return null
  const parts = rel.split('/')
  let current = root
  for (const part of parts.slice(0, -1)) {
    current = path.join(current, part)
    try {
      const stat = fs.lstatSync(current)
      if (stat.isSymbolicLink() || !stat.isDirectory()) return null
    } catch {
      return null
    }
  }
  try {
    const rootReal = fs.realpathSync(root)
    const parentReal = fs.realpathSync(current)
    if (!underRoot(rootReal, parentReal)) return null
  } catch {
    return null
  }
  const full = path.join(root, ...parts)
  try {
    const stat = fs.lstatSync(full)
    if (stat.isSymbolicLink() || !stat.isFile()) return null
  } catch {
    /* a new file is allowed */
  }
  return full
}

/** A directory is a workflow package only when `workflow.json` is a regular,
 *  non-symlink file at its top level. */
export function isWorkflowPackageDir(root: string): boolean {
  if (!isPlainDirectory(root)) return false
  try {
    const stat = fs.lstatSync(path.join(root, 'workflow.json'))
    return stat.isFile() && !stat.isSymbolicLink()
  } catch {
    return false
  }
}

export function listPackageFiles(root: string, cap = MAX_FILES): string[] {
  const real = packageRoot(root)
  if (!real) return []
  const out: string[] = []
  const walk = (dir: string, prefix: string): void => {
    if (out.length >= cap) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (out.length >= cap) return
      if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === '.ultra') continue
      if (entry.isSymbolicLink()) continue
      const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`
      if (entry.isDirectory()) {
        if (safeRel(rel)) walk(path.join(dir, entry.name), rel)
      } else if (entry.isFile() && isSafePackagePath(rel)) {
        out.push(rel)
      }
    }
  }
  walk(real, '')
  return out
}

export type PackageRead =
  | { path: string; text: string }
  | { path: string; reason: string }

export function readPackageText(root: string, rel: string): PackageRead {
  const full = resolveFileInside(root, rel)
  if (!full) return { path: rel, reason: 'path is outside the package or is not a regular file' }
  if (!TEXT_EXT.has(path.extname(rel).toLowerCase())) {
    return { path: rel, reason: 'this file is not a text package file' }
  }
  try {
    const stat = fs.lstatSync(full)
    if (!stat.isFile()) return { path: rel, reason: 'not a regular file' }
    if (stat.size > MAX_TEXT_BYTES) return { path: rel, reason: `file is larger than ${MAX_TEXT_BYTES} bytes` }
    return { path: rel, text: fs.readFileSync(full, 'utf8') }
  } catch {
    return { path: rel, reason: 'file could not be read' }
  }
}

export type PackageWrite =
  | { ok: true; path: string }
  | { path: string; reason: string }

export function writePackageText(root: string, rel: string, text: string, createOnly = false): PackageWrite {
  if (Buffer.byteLength(text, 'utf8') > MAX_TEXT_BYTES) {
    return { path: rel, reason: `file is larger than ${MAX_TEXT_BYTES} bytes` }
  }
  if (!TEXT_EXT.has(path.extname(rel).toLowerCase())) {
    return { path: rel, reason: 'this file is not a text package file' }
  }
  const full = resolveParentInside(root, rel)
  if (!full) return { path: rel, reason: 'path is outside the package or a parent is not a directory' }
  if (createOnly && fs.existsSync(full)) return { path: rel, reason: 'file already exists' }
  try {
    const tmp = `${full}.tmp-${process.pid}`
    fs.writeFileSync(tmp, text, 'utf8')
    fs.renameSync(tmp, full)
    return { ok: true, path: rel }
  } catch {
    return { path: rel, reason: 'file could not be written' }
  }
}
