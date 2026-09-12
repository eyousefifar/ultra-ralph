import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { seedIsolatedWorkspace } from './project-workspace'

const COMMITTED_BODY = 'COMMITTED_MARKER'
const DIRTY_BODY = 'UNCOMMITTED_ALPHA'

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

describe('seedIsolatedWorkspace', () => {
  const cleanup: string[] = []

  afterEach(() => {
    for (const dir of cleanup.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('copies committed and uncommitted files into an isolated dest; mutating dest leaves the project unchanged', () => {
    const projectRoot = makeDirtyRepo()
    const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-ws-'))
    cleanup.push(projectRoot, dest)

    seedIsolatedWorkspace(projectRoot, dest)

    expect(fs.readFileSync(path.join(dest, 'README.md'), 'utf8')).toBe(COMMITTED_BODY)
    expect(fs.readFileSync(path.join(dest, 'dirty.txt'), 'utf8')).toBe(DIRTY_BODY)

    fs.writeFileSync(path.join(dest, 'dirty.txt'), 'MUTATED')
    expect(fs.readFileSync(path.join(projectRoot, 'dirty.txt'), 'utf8')).toBe(DIRTY_BODY)

    const destReal = fs.realpathSync(dest)
    const srcReal = fs.realpathSync(projectRoot)
    expect(destReal === srcReal).toBe(false)
    expect(destReal.startsWith(srcReal + path.sep)).toBe(false)
  })
})
