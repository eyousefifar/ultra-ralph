import fs from 'node:fs'
import path from 'node:path'
import type { SkillSpecT } from '../contracts/skills'


export interface MaterializeOptions {
  /**
   * REQUIRED app-owned directory for the ownership manifest (P7 review r10).
   * The node workspace is agent-writable, so a manifest inside it could be
   * forged to authorize overwriting or deleting foreign files — the directory
   * must resolve OUTSIDE the workspace and is validated as such.
   */
  manifestDir: string
}

/** lstat-based link detection: distinguishes a DANGLING symlink (true) from
 *  ENOENT (false) — existsSync would miss dangling links entirely. */
function isLink(p: string): boolean {
  try {
    return fs.lstatSync(p).isSymbolicLink()
  } catch {
    return false
  }
}

/** Contained write: refuses nothing, but never follows a symlink at the target —
 *  a link is dropped first, then a UNIQUE temporary file is created exclusively
 *  ('wx') and atomically renamed into place. */
function writeContained(file: string, bytes: string): void {
  if (isLink(file)) fs.rmSync(file, { force: true })
  let tmp = `${file}.ultra-${Math.random().toString(36).slice(2)}`
  while (fs.existsSync(tmp)) tmp = `${file}.ultra-${Math.random().toString(36).slice(2)}`
  fs.writeFileSync(tmp, bytes, { flag: 'wx' })
  fs.renameSync(tmp, file)
}

/** Contained recursive removal: refuses symlinked targets, derives the path from
 *  a validated relative key beneath the root. */
function removeOwned(root: string, key: string): void {
  const target = path.join(root, key)
  if (isLink(target)) {
    fs.rmSync(target, { force: true })
    return
  }
  if (fs.existsSync(target)) fs.rmSync(target, { recursive: true, force: true })
}

/**
 * Materializes attached skills into a node workspace (inv.row13): every attached
 * skill becomes a native `<dir>/<id>/SKILL.md` package in BOTH `.agents/skills/`
 * and `.grok/skills/` (L3-by-path lookup for headless CLIs). L1/L2 exposure
 * decisions belong to the compiler.
 *
 * Safety (P7 reviews): the ownership manifest lives OUTSIDE the agent-writable
 * workspace and is validated before any mutation; every existing path component
 * is lstat-checked for symlinks; created directories must resolve inside the
 * workspace root; foreign (unowned) packages are never overwritten. Detached
 * skills are reconciled on the next call. The import source directory is never
 * written to.
 */
export function materializeSkills(workspace: string, skills: SkillSpecT[], options: MaterializeOptions): string[] {
  const root = fs.realpathSync(workspace)
  // The manifest directory is app-owned state: it must resolve OUTSIDE the
  // agent-writable workspace or ownership could be forged (P7 review r10).
  fs.mkdirSync(options.manifestDir, { recursive: true })
  const manifestDir = fs.realpathSync(options.manifestDir)
  if (manifestDir === root || manifestDir.startsWith(root + path.sep)) {
    throw new Error('materialize: manifestDir must live outside the agent-writable workspace')
  }
  fs.mkdirSync(manifestDir, { recursive: true })
  const manifestPath = path.join(manifestDir, `${Buffer.from(root).toString('base64url')}.json`)

  /** Atomic, lstat-checked manifest write (P7 review r11): a crash mid-write can
   *  never corrupt or strand ownership state. */
  const writeManifest = (owned: Record<string, true>): void => {
    if (isLink(manifestPath)) fs.rmSync(manifestPath, { force: true })
    const tmp = `${manifestPath}.ultra-${Math.random().toString(36).slice(2)}`
    fs.writeFileSync(tmp, JSON.stringify(owned, null, 2), { flag: 'wx' })
    fs.renameSync(tmp, manifestPath)
  }

  // 1. Load and validate the ownership manifest BEFORE touching anything.
  const prior: Record<string, true> = {}
  if (fs.existsSync(manifestPath)) {
    let parsed: unknown
    try {
      parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    } catch {
      throw new Error('materialize: corrupt ownership manifest — refusing to touch the workspace')
    }
    if (typeof parsed !== 'object' || parsed === null) {
      throw new Error('materialize: corrupt ownership manifest — refusing to touch the workspace')
    }
    for (const key of Object.keys(parsed as Record<string, unknown>)) {
      if (!/^\.(agents|grok)\/skills\/[a-z0-9-]+$/.test(key) || (parsed as Record<string, unknown>)[key] !== true) {
        throw new Error(`materialize: manifest contains a non-conformant key "${key}"`)
      }
      prior[key] = true
    }
  }

  // 2. Pre-flight: every path component is lstat-checked for symlinks (including
  // `skills`), the resolved skills dirs must stay inside root, and
  // foreign/unowned package collisions are refused before any mutation.
  const resolvedSkillDirs: Record<string, string> = {}
  for (const dir of ['.agents', '.grok']) {
    let probe = root
    for (const part of [dir, 'skills']) {
      probe = path.join(probe, part)
      if (isLink(probe)) {
        throw new Error(`materialize: refusing symlinked path component ${probe}`)
      }
    }
    const skillDir = path.join(root, dir, 'skills')
    fs.mkdirSync(skillDir, { recursive: true })
    const resolvedSkillDir = fs.realpathSync(skillDir)
    if (!resolvedSkillDir.startsWith(root + path.sep)) {
      throw new Error(`materialize: ${dir}/skills resolves outside the workspace — refusing`)
    }
    resolvedSkillDirs[dir] = resolvedSkillDir
    for (const skill of skills) {
      const pkg = path.join(skillDir, skill.id)
      if (isLink(pkg)) {
        throw new Error(`materialize: refusing symlinked package ${dir}/skills/${skill.id}`)
      }
      if (fs.existsSync(pkg) && !prior[`${dir}/skills/${skill.id}`]) {
        throw new Error(`materialize: refusing to overwrite unowned package ${dir}/skills/${skill.id}`)
      }
    }
  }

  // 3. Write/refresh the canonical packages (paths derived from relative keys).
  // Canonical bytes are re-rendered and compared on EVERY call — drifted or
  // missing SKILL.md files are repaired (P7 review r5).
  const written: string[] = []
  const owned: Record<string, true> = { ...prior }
  for (const dir of ['.agents', '.grok']) {
    const skillDir = resolvedSkillDirs[dir]
    for (const skill of skills) {
      const pkg = path.join(skillDir, skill.id)
      fs.mkdirSync(pkg, { recursive: true })
      const file = path.join(pkg, 'SKILL.md')
      const bytes = `---\nname: ${skill.id}\nid: ${skill.id}\ndescription: ${JSON.stringify(skill.description)}\ntokens: ${skill.tokens}\n---\n\n${skill.content.endsWith('\n') ? skill.content : `${skill.content}\n`}`
      if (isLink(file)) fs.rmSync(file, { force: true })
      if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== bytes) {
        writeContained(file, bytes)
      }
      owned[`${dir}/skills/${skill.id}`] = true
      written.push(file)
    }
  }

  // 4. Reconcile: remove packages we own that are no longer attached.
  const attachedKeys = new Set<string>()
  for (const dir of ['.agents', '.grok']) {
    for (const skill of skills) attachedKeys.add(`${dir}/skills/${skill.id}`)
  }
  for (const key of Object.keys(owned)) {
    if (!attachedKeys.has(key)) {
      removeOwned(root, key)
      delete owned[key]
    }
  }

  writeManifest(owned)
  return written
}
