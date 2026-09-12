import { replayEligibleNodes } from './replay-eligibility'

describe('replay eligibility (inv.row9)', () => {
  it('excludes the blocked node and everything between it and the checker', () => {
    const order = ['node-a', 'node-b', 'node-c', 'node-d']
    const eligible = replayEligibleNodes(order, [{ nodeId: 'node-b', blocks: 'node-d' }])
    // c sits between the checker (b) and the blocked node (d): replaying from it
    // would skip the gate — the engine refuses it, so the picker must too
    expect(eligible).toEqual(['node-a', 'node-b'])
  })

  it('keeps every node when no gates exist', () => {
    expect(replayEligibleNodes(['node-a', 'node-b'], [])).toEqual(['node-a', 'node-b'])
  })

  it('offers no targets when the run has no certified checkpoints', () => {
    expect(replayEligibleNodes(['node-a', 'node-b'], [], false)).toEqual([])
  })
})
