import { countLines, lineDiff } from './line-diff'

describe('line diff (inv.row11 diff accounting)', () => {
  it('counts added and removed rows for a replaced line', () => {
    const { rows, stats } = lineDiff('a\nb\nc', 'a\nB\nc')
    expect(stats).toEqual({ added: 1, removed: 1 })
    expect(rows.filter((r) => r.kind === 'same').map((r) => r.text)).toEqual(['a', 'c'])
  })

  it('counts appends as additions', () => {
    const { stats } = lineDiff('a\nb', 'a\nb\nc\nd')
    expect(stats).toEqual({ added: 2, removed: 0 })
  })

  it('identical texts produce no churn', () => {
    const { stats } = lineDiff('a\nb', 'a\nb')
    expect(stats).toEqual({ added: 0, removed: 0 })
  })
})

describe('line diff — P6 review r1 regressions', () => {
  it('a trailing EOF newline is not churn', () => {
    expect(lineDiff('a', 'a\n').stats).toEqual({ added: 0, removed: 0 })
    expect(lineDiff('a\n', 'a').stats).toEqual({ added: 0, removed: 0 })
    expect(lineDiff('a\nb\n', 'a\nb').stats).toEqual({ added: 0, removed: 0 })
  })

  it('full replacement accounts every line', () => {
    const { stats } = lineDiff('a\nb', 'x\ny')
    expect(stats).toEqual({ added: 2, removed: 2 })
  })
})

describe('line diff — r3 boundary cases (1999/2000/2001 lines, ±EOF newline)', () => {
  it('the ceiling guard agrees with the diff normalization', () => {
    // N newlines after content = N normalized lines (the EOF newline terminates)
    expect(countLines('x'.repeat(10) + '\n'.repeat(1998))).toBe(1998)
    expect(countLines('x'.repeat(10) + '\n'.repeat(2000))).toBe(2000) // exactly at ceiling
    expect(countLines('x'.repeat(10) + '\n'.repeat(2001))).toBe(2001) // over
  })

  it('diffs at the ceiling stay fast and correct with and without the EOF newline', () => {
    const base = Array.from({ length: 1999 }, (_, i) => `line ${i}`).join('\n')
    expect(lineDiff(base, `${base}\n`).stats).toEqual({ added: 0, removed: 0 })
    const atCeiling = Array.from({ length: 2000 }, (_, i) => `line ${i}`).join('\n')
    expect(lineDiff(atCeiling, atCeiling).stats).toEqual({ added: 0, removed: 0 })
  })
})
