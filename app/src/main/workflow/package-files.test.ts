import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isWorkflowPackageDir, listPackageFiles, readPackageText, writePackageText } from './package-files'

describe('package files', () => {
  let root = ''

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-package-'))
    fs.mkdirSync(path.join(root, 'steps'))
    fs.mkdirSync(path.join(root, 'assets'))
    fs.mkdirSync(path.join(root, '.git'))
    fs.mkdirSync(path.join(root, 'node_modules'))
    fs.writeFileSync(path.join(root, 'workflow.json'), '{"schema":"ultra.workflow/1"}')
    fs.writeFileSync(path.join(root, 'steps', 'a.md'), '# A\n')
    fs.writeFileSync(path.join(root, 'assets', 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    fs.writeFileSync(path.join(root, '.git', 'config'), 'x')
    fs.writeFileSync(path.join(root, 'node_modules', 'x.md'), 'x')
    fs.symlinkSync(path.join(root, 'steps', 'a.md'), path.join(root, 'link.md'))
  })

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true })
  })

  it('recognizes a package directory by its manifest', () => {
    expect(isWorkflowPackageDir(root)).toBe(true)
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-bare-'))
    expect(isWorkflowPackageDir(bare)).toBe(false)
    fs.rmSync(bare, { recursive: true, force: true })
  })

  it('lists package files and skips git, node_modules, and symlinks', () => {
    expect(listPackageFiles(root)).toEqual(['assets/logo.png', 'steps/a.md', 'workflow.json'])
  })

  it('reads a text file and refuses escapes, symlinks, and binary files', () => {
    expect(readPackageText(root, 'steps/a.md')).toEqual({ path: 'steps/a.md', text: '# A\n' })
    expect(readPackageText(root, '../outside.md')).toMatchObject({ reason: expect.any(String) })
    expect(readPackageText(root, 'link.md')).toMatchObject({ reason: expect.any(String) })
    expect(readPackageText(root, 'assets/logo.png')).toMatchObject({ reason: 'this file is not a text package file' })
  })

  it('writes atomically, respects createOnly, and refuses an escape', () => {
    expect(writePackageText(root, 'steps/new.md', '# New\n')).toEqual({ ok: true, path: 'steps/new.md' })
    expect(fs.readFileSync(path.join(root, 'steps', 'new.md'), 'utf8')).toBe('# New\n')
    expect(writePackageText(root, 'steps/new.md', '# Two\n', true)).toMatchObject({
      reason: 'file already exists',
    })
    expect(writePackageText(root, '../escape.md', 'x')).toMatchObject({ path: '../escape.md' })
  })

  it('refuses an oversized text file', () => {
    expect(writePackageText(root, 'steps/big.md', 'x'.repeat(512_001))).toMatchObject({
      reason: expect.stringContaining('larger than'),
    })
  })
})
