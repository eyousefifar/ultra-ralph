// Ratchet (Orca pattern): metrics that may only shrink. Failing this script fails
// `npm run verify`. ratchets.json is edited by hand, only downward; use --report
// to print current counts when a baseline must be re-cut after a shrink.
import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

const ROOT = process.cwd()
const SCAN_DIRS = ['src', 'e2e', 'scripts']
const ROOT_FILES = ['electron.vite.config.ts', 'playwright.config.ts', 'vitest.config.ts']
const BASELINE_PATH = join(ROOT, 'ratchets.json')
const DEFAULT_MAX_LINES = 400
// Vendored shadcn primitives are third-party code: exempt from the default cap,
// though an explicit baseline entry (if ever added) is still honored.
const LENGTH_EXEMPT = (rel: string) => rel.includes(`${sep}components${sep}ui${sep}`)

interface Baseline {
  fileLines: Record<string, number>
  tsExpectError: number
}

function collectFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...collectFiles(full))
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full)
  }
  return out
}

function countLines(text: string): number {
  return text.split('\n').length
}

function countTsExpectError(text: string): number {
  return text.split('@ts-expect-error').length - 1
}

const files = [
  ...SCAN_DIRS
    .map((dir) => join(ROOT, dir))
    .filter((dir) => existsSync(dir))
    .flatMap(collectFiles),
  ...ROOT_FILES.map((file) => join(ROOT, file)).filter((file) => existsSync(file)),
]

const fileLines: Record<string, number> = {}
let tsExpectError = 0
for (const file of files) {
  const rel = relative(ROOT, file)
  const text = readFileSync(file, 'utf8')
  fileLines[rel] = countLines(text)
  // This script must mention the marker to count it — don't count itself.
  if (rel !== 'scripts/ratchet.ts') tsExpectError += countTsExpectError(text)
}

if (process.argv.includes('--report')) {
  console.log(JSON.stringify({ fileLines, tsExpectError }, null, 2))
  process.exit(0)
}

if (!existsSync(BASELINE_PATH)) {
  console.error('ratchets.json missing — create it from `node scripts/ratchet.ts --report`.')
  process.exit(1)
}

const baseline = JSON.parse(readFileSync(BASELINE_PATH, 'utf8')) as Baseline
const failures: string[] = []

for (const [rel, lines] of Object.entries(fileLines)) {
  const allowed = baseline.fileLines[rel]
  if (allowed !== undefined) {
    // Baseline entries are enforced at any size: a file that shrunk below the cap
    // keeps its (lower) ceiling and may not grow back (review 2026-09-01).
    if (lines > allowed) failures.push(`${rel} grew to ${lines} lines; ratchet allows ${allowed}.`)
    continue
  }
  if (lines > DEFAULT_MAX_LINES && !LENGTH_EXEMPT(rel)) {
    failures.push(`${rel} is ${lines} lines (> ${DEFAULT_MAX_LINES}) and has no ratchet entry — split the file or add a baseline entry after review.`)
  }
}

for (const rel of Object.keys(baseline.fileLines)) {
  if (!(rel in fileLines)) {
    failures.push(`ratchets.json still lists ${rel}, which no longer exists — shrink the baseline.`)
  } else if (fileLines[rel]! < baseline.fileLines[rel]!) {
    failures.push(`${rel} shrank to ${fileLines[rel]} lines — lower its ratchet entry (only shrinks allowed).`)
  }
}

if (tsExpectError > baseline.tsExpectError) {
  failures.push(`@ts-expect-error count rose to ${tsExpectError}; ratchet allows ${baseline.tsExpectError}.`)
} else if (tsExpectError < baseline.tsExpectError) {
  failures.push(`@ts-expect-error count fell to ${tsExpectError} — lower the ratchet entry (only shrinks allowed).`)
}

if (failures.length > 0) {
  console.error('ratchet failures:')
  for (const failure of failures) console.error(`  - ${failure}`)
  process.exit(1)
}

const over = files.filter((file) => !LENGTH_EXEMPT(relative(ROOT, file)) && statSync(file).size === 0).length
if (over > 0) console.warn(`warning: ${over} empty source file(s)`)
console.log(`ratchet ok: ${files.length} files, ${tsExpectError} ts-expect-error`)
