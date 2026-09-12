/**
 * Line diff over two texts (LCS on lines — prompt texts are small, so O(n·m) is
 * fine). Produces the row list the diff panel renders and the +/- stats the
 * proposal chip shows. Pure and unit-tested; @codemirror/merge provides the
 * visual merge view, this provides the testable accounting.
 */
export interface DiffRow {
  kind: 'same' | 'added' | 'removed'
  text: string
}

export interface DiffStats {
  added: number
  removed: number
}

/** A trailing newline is EOF termination, not an extra blank line: normalize it
 *  away so "a" → "a\n" reports no churn (P6 review). */
export const MAX_DIFF_LINES = 2000

/** Normalized line count: a single trailing EOF newline is termination, not an
 *  extra line — the same normalization lineDiff applies before diffing. */
export function countLines(text: string): number {
  const normalized = text.endsWith('\n') ? text.slice(0, -1) : text
  return normalized === '' ? 0 : normalized.split('\n').length
}

export function lineDiff(a: string, b: string): { rows: DiffRow[]; stats: DiffStats } {
  const aNorm = a.endsWith('\n') ? a.slice(0, -1) : a
  const bNorm = b.endsWith('\n') ? b.slice(0, -1) : b
  const aLines = aNorm.split('\n')
  const bLines = bNorm.split('\n')
  const rows: DiffRow[] = []

  // LCS table
  const lcs: number[][] = Array.from({ length: aLines.length + 1 }, () =>
    new Array<number>(bLines.length + 1).fill(0),
  )
  for (let i = aLines.length - 1; i >= 0; i--) {
    for (let j = bLines.length - 1; j >= 0; j--) {
      lcs[i][j] = aLines[i] === bLines[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1])
    }
  }

  let added = 0
  let removed = 0
  let i = 0
  let j = 0
  while (i < aLines.length && j < bLines.length) {
    if (aLines[i] === bLines[j]) {
      rows.push({ kind: 'same', text: aLines[i] })
      i++
      j++
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      rows.push({ kind: 'removed', text: aLines[i] })
      removed++
      i++
    } else {
      rows.push({ kind: 'added', text: bLines[j] })
      added++
      j++
    }
  }
  while (i < aLines.length) {
    rows.push({ kind: 'removed', text: aLines[i++] })
    removed++
  }
  while (j < bLines.length) {
    rows.push({ kind: 'added', text: bLines[j++] })
    added++
  }

  return { rows, stats: { added, removed } }
}
