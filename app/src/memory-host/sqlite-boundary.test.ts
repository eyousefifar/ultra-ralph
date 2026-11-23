import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

function filesUnder(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...filesUnder(full))
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full)
  }
  return out
}

describe('sqlite boundary', () => {
  it('imports node:sqlite only from the memory-host driver', () => {
    const root = path.resolve('src')
    const hits = filesUnder(root).filter((file) => {
      if (file.endsWith(`${path.sep}driver.ts`)) return false
      if (file.endsWith('.test.ts') || file.endsWith('.test.tsx')) return false
      const text = readFileSync(file, 'utf8')
      return text.includes('node:sqlite') || text.includes('better-sqlite3') || text.includes('hnswlib')
    })
    expect(hits).toEqual([])
  })

  it('does not build the stress corpus in the renderer', () => {
    const root = path.resolve('src')
    const hits = filesUnder(root).filter((file) => {
      if (file.includes(`${path.sep}memory-host${path.sep}`)) return false
      if (file.endsWith('.test.ts') || file.endsWith('.test.tsx')) return false
      return readFileSync(file, 'utf8').includes('buildStressCorpus')
    })
    expect(hits).toEqual([])
  })
})
