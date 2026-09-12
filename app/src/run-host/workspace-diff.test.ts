import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { seedIsolatedWorkspace } from './project-workspace'
import { applyWorkspace, diffWorkspace, relocateRetainDest, retainWorkspaces } from './workspace-diff'

const COMMITTED_BODY = 'COMMITTED_MARKER'
const DIRTY_BODY = 'UNCOMMITTED_ALPHA'
const MUTATED_BODY = 'MUTATED_BETA'
const ADDED_BODY = 'ADDED_FILE'

function git(cwd: string, args: string[]): void {
  execFileSync('git', args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Ultra Test',
      GIT_AUTHOR_EMAIL: 'ultra@test.local',
      GIT_COMMITTER_NAME: 'Ultra Test',
      GIT_COMMITTER_EMAIL: 'ultra@test.local',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
    },
  })
}

function makeDirtyRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-proj-'))
  git(dir, ['init'])
  git(dir, ['config', 'user.email', 'ultra@test.local'])
  git(dir, ['config', 'user.name', 'Ultra Test'])
  fs.writeFileSync(path.join(dir, 'README.md'), COMMITTED_BODY)
  git(dir, ['add', 'README.md'])
  git(dir, ['-c', 'commit.gpgsign=false', 'commit', '-m', 'init'])
  fs.writeFileSync(path.join(dir, 'dirty.txt'), DIRTY_BODY)
  return dir
}

function artifactText(artifact: unknown): string {
  if (typeof artifact === 'string') return artifact
  if (artifact && typeof artifact === 'object' && 'summary' in artifact) {
    const summary = (artifact as { summary: unknown }).summary
    if (typeof summary === 'string') return summary
  }
  return JSON.stringify(artifact)
}

describe('diffWorkspace / applyWorkspace', () => {
  const cleanup: string[] = []

  afterEach(() => {
    for (const dir of cleanup.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('retains a reviewable snapshot of dest mutations without git, then apply copies them onto the project', () => {
    const projectRoot = makeDirtyRepo()
    const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-ws-'))
    cleanup.push(projectRoot, dest)

    seedIsolatedWorkspace(projectRoot, dest)
    fs.writeFileSync(path.join(dest, 'dirty.txt'), MUTATED_BODY)
    fs.writeFileSync(path.join(dest, 'new.txt'), ADDED_BODY)

    const artifact = diffWorkspace(projectRoot, dest)

    const text = artifactText(artifact)
    expect(text).toContain(MUTATED_BODY)
    expect(text).toContain(ADDED_BODY)

    expect(fs.readFileSync(path.join(projectRoot, 'dirty.txt'), 'utf8')).toBe(DIRTY_BODY)
    expect(fs.existsSync(path.join(projectRoot, 'new.txt'))).toBe(false)

    applyWorkspace(projectRoot, dest)

    expect(fs.readFileSync(path.join(projectRoot, 'dirty.txt'), 'utf8')).toBe(MUTATED_BODY)
    expect(fs.readFileSync(path.join(projectRoot, 'new.txt'), 'utf8')).toBe(ADDED_BODY)
    expect(fs.readFileSync(path.join(projectRoot, 'README.md'), 'utf8')).toBe(COMMITTED_BODY)
  })

  it('does not require git: a non-repo working tree still yields a reviewable artifact', () => {
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-nongit-'))
    const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-ws-'))
    cleanup.push(projectRoot, dest)
    fs.writeFileSync(path.join(projectRoot, 'README.md'), COMMITTED_BODY)
    fs.writeFileSync(path.join(projectRoot, 'dirty.txt'), DIRTY_BODY)

    seedIsolatedWorkspace(projectRoot, dest)
    fs.writeFileSync(path.join(dest, 'dirty.txt'), MUTATED_BODY)
    fs.writeFileSync(path.join(dest, 'new.txt'), ADDED_BODY)

    const artifact = diffWorkspace(projectRoot, dest)
    const text = artifactText(artifact)
    expect(text).toContain(MUTATED_BODY)
    expect(text).toContain(ADDED_BODY)
  })

  it('control: skipping apply leaves the original project bytes, including uncommitted files', () => {
    const projectRoot = makeDirtyRepo()
    const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-ws-'))
    cleanup.push(projectRoot, dest)

    seedIsolatedWorkspace(projectRoot, dest)
    fs.writeFileSync(path.join(dest, 'dirty.txt'), MUTATED_BODY)
    fs.writeFileSync(path.join(dest, 'new.txt'), ADDED_BODY)
    diffWorkspace(projectRoot, dest)

    expect(fs.readFileSync(path.join(projectRoot, 'dirty.txt'), 'utf8')).toBe(DIRTY_BODY)
    expect(fs.existsSync(path.join(projectRoot, 'new.txt'))).toBe(false)
  })

  it('apply refuses when dest equals or nests inside the project (or vice versa)', () => {
    const projectRoot = makeDirtyRepo()
    cleanup.push(projectRoot)
    expect(() => applyWorkspace(projectRoot, projectRoot)).toThrow(/nest|equal/i)

    const nested = path.join(projectRoot, 'nested-ws')
    fs.mkdirSync(nested)
    expect(() => applyWorkspace(projectRoot, nested)).toThrow(/nest|equal/i)
  })

  it('retainWorkspaces under retainBase survives deleting the original tmp dest, then apply copies onto a fresh project', () => {
    const projectRoot = makeDirtyRepo()
    const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-ws-'))
    const retainBase = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-retain-base-'))
    cleanup.push(projectRoot, dest, retainBase)

    seedIsolatedWorkspace(projectRoot, dest)
    fs.writeFileSync(path.join(dest, 'dirty.txt'), MUTATED_BODY)
    fs.writeFileSync(path.join(dest, 'new.txt'), ADDED_BODY)

    const retained = retainWorkspaces(projectRoot, [dest], retainBase)
    expect(retained.dest.startsWith(retainBase + path.sep)).toBe(true)
    expect(retained.summary).toContain(MUTATED_BODY)
    expect(retained.summary).toContain(ADDED_BODY)

    fs.rmSync(dest, { recursive: true, force: true })

    expect(fs.readFileSync(path.join(retained.dest, 'dirty.txt'), 'utf8')).toBe(MUTATED_BODY)
    expect(fs.readFileSync(path.join(retained.dest, 'new.txt'), 'utf8')).toBe(ADDED_BODY)

    const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-fresh-'))
    cleanup.push(fresh)
    seedIsolatedWorkspace(projectRoot, fresh)
    applyWorkspace(fresh, retained.dest)

    expect(fs.readFileSync(path.join(fresh, 'dirty.txt'), 'utf8')).toBe(MUTATED_BODY)
    expect(fs.readFileSync(path.join(fresh, 'new.txt'), 'utf8')).toBe(ADDED_BODY)
    expect(fs.readFileSync(path.join(fresh, 'README.md'), 'utf8')).toBe(COMMITTED_BODY)
  })

  it('relocateRetainDest keeps UNIQUE mutation files after the tmp dest is deleted', () => {
    const projectRoot = makeDirtyRepo()
    const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-ws-'))
    const retainBase = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-retain-base-'))
    cleanup.push(projectRoot, dest, retainBase)

    seedIsolatedWorkspace(projectRoot, dest)
    fs.writeFileSync(path.join(dest, 'dirty.txt'), MUTATED_BODY)
    fs.writeFileSync(path.join(dest, 'new.txt'), ADDED_BODY)

    const retained = retainWorkspaces(projectRoot, [dest])
    const durable = relocateRetainDest(retained.dest, retainBase)
    expect(durable.startsWith(retainBase + path.sep)).toBe(true)

    fs.rmSync(retained.dest, { recursive: true, force: true })
    fs.rmSync(dest, { recursive: true, force: true })

    expect(fs.readFileSync(path.join(durable, 'dirty.txt'), 'utf8')).toBe(MUTATED_BODY)
    expect(fs.readFileSync(path.join(durable, 'new.txt'), 'utf8')).toBe(ADDED_BODY)

    const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-fresh-'))
    cleanup.push(fresh)
    seedIsolatedWorkspace(projectRoot, fresh)
    applyWorkspace(fresh, durable)

    expect(fs.readFileSync(path.join(fresh, 'dirty.txt'), 'utf8')).toBe(MUTATED_BODY)
    expect(fs.readFileSync(path.join(fresh, 'new.txt'), 'utf8')).toBe(ADDED_BODY)
  })
})
