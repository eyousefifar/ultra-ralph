import { runStore } from './run-store'
import { graphStore } from './graph-store'
import { configure } from 'mobx'

// The store configures mobx globally in run-store.ts — importing it here keeps the
// configuration order deterministic for tests.
void configure

describe('run store — history settlement timestamp (P8 review r7)', () => {
  it('history stamps the HOST settlement time, not renderer receipt time', () => {
    // simulate delayed ingestion: the run-finished envelope is hours old
    const hostSettlementAt = 1_725_300_000_000
    const before = runStore.history.length
    runStore.handleEvent({ runId: 'run-hist', seq: 1, at: hostSettlementAt - 5_000, type: 'run-started' })
    runStore.handleEvent({
      runId: 'run-hist',
      seq: 2,
      at: hostSettlementAt,
      type: 'run-finished',
      status: 'ok',
      totalTokens: 42,
      totalCostUsd: 0.01,
      dropped: 0,
      ackedThrough: 2,
    })
    const entry = runStore.history.at(-1)
    expect(entry?.runId).toBe('run-hist')
    expect(entry?.at).toBe(hostSettlementAt) // NOT Date.now() of this test run
    expect(runStore.history.length).toBe(before + 1)
  })
})

describe('run store — log ingestion', () => {
  it('keeps log lines in a bounded ring while general events keep flowing', () => {
    runStore.handleEvent({ runId: 'run-ingest', seq: 1, at: 1725300000000, type: 'run-started' })
    for (let i = 0; i < 600; i++) {
      runStore.handleEvent({
        runId: 'run-ingest',
        seq: i + 2,
        at: 1725300000000 + i,
        type: 'node-log',
        nodeId: 'node-a',
        level: 'info',
        line: `line-${i}`,
      })
    }
    // general event history is capped at 500 (started + 600 logs, trimmed)
    expect(runStore.events.length).toBe(500)
    // log lines keep a separate bounded ring of the last 400
    expect(runStore.logLines.length).toBe(400)
    expect(runStore.logLines.at(-1)?.line).toBe('line-599')
    expect(runStore.lastSeq).toBe(601)
  })

  it('accumulates usage deltas into totals', () => {
    runStore.handleEvent({ runId: 'run-u', seq: 1, at: 0, type: 'run-started' })
    runStore.handleEvent({ runId: 'run-u', seq: 2, at: 0, type: 'node-usage', nodeId: 'node-a', tokens: 100, costUsd: 0.1 })
    runStore.handleEvent({ runId: 'run-u', seq: 3, at: 0, type: 'node-usage', nodeId: 'node-a', tokens: 50, costUsd: 0.05 })
    expect(runStore.totals.tokens).toBe(150)
    expect(runStore.totals.costUsd).toBeCloseTo(0.15, 3)
  })

  it('tracks node status transitions', () => {
    runStore.handleEvent({ runId: 'run-s', seq: 1, at: 0, type: 'run-started' })
    runStore.handleEvent({ runId: 'run-s', seq: 2, at: 0, type: 'node-status', nodeId: 'node-x', status: 'running' })
    runStore.handleEvent({ runId: 'run-s', seq: 3, at: 0, type: 'node-status', nodeId: 'node-x', status: 'ok' })
    expect(runStore.nodeStatus['node-x']).toBe('ok')
  })

  it('parallel fan-out: three interleaved workers keep independent lifecycles (inv.row4)', () => {
    const workers = ['node-w1', 'node-w2', 'node-w3']
    runStore.handleEvent({ runId: 'run-fan', seq: 1, at: 0, type: 'run-started' })
    let seq = 1
    // round-robin the worker lifecycles: queued → running → ok, interleaved
    for (const status of ['queued', 'running', 'ok'] as const) {
      for (const w of workers) {
        seq += 1
        runStore.handleEvent({ runId: 'run-fan', seq, at: 0, type: 'node-status', nodeId: w, status })
        if (status === 'running') {
          seq += 1
          runStore.handleEvent({ runId: 'run-fan', seq, at: 0, type: 'node-log', nodeId: w, level: 'info', line: `${w} working` })
        }
      }
    }
    // every worker reached its own final state despite full interleaving
    for (const w of workers) expect(runStore.nodeStatus[w]).toBe('ok')
    // the interleaved order survives in the log ring (one log per worker, w1 → w2 → w3)
    const lines = runStore.logLines.map((l) => l.nodeId)
    expect(lines).toEqual(['node-w1', 'node-w2', 'node-w3'])
  })

  it('drops duplicate and regressing seqs instead of double-counting usage', () => {
    runStore.handleEvent({ runId: 'run-dup', seq: 1, at: 0, type: 'run-started' })
    runStore.handleEvent({ runId: 'run-dup', seq: 2, at: 0, type: 'node-usage', nodeId: 'node-a', tokens: 10, costUsd: 0.01 })
    runStore.handleEvent({ runId: 'run-dup', seq: 2, at: 0, type: 'node-usage', nodeId: 'node-a', tokens: 10, costUsd: 0.01 })
    runStore.handleEvent({ runId: 'run-dup', seq: 1, at: 0, type: 'node-usage', nodeId: 'node-a', tokens: 10, costUsd: 0.01 })
    expect(runStore.totals.tokens).toBe(10)
    expect(runStore.events.length).toBe(2) // started + first usage only
  })

  it('a forward sequence gap is dropped, not acked through', () => {
    runStore.handleEvent({ runId: 'run-gap', seq: 1, at: 0, type: 'run-started' })
    runStore.handleEvent({ runId: 'run-gap', seq: 2, at: 0, type: 'node-status', nodeId: 'node-a', status: 'running' })
    runStore.handleEvent({ runId: 'run-gap', seq: 100, at: 0, type: 'node-status', nodeId: 'node-a', status: 'ok' })
    expect(runStore.lastSeq).toBe(2)
    expect(runStore.nodeStatus['node-a']).toBe('running')
    // the stream resumes contiguously and is accepted again
    runStore.handleEvent({ runId: 'run-gap', seq: 3, at: 0, type: 'node-status', nodeId: 'node-a', status: 'ok' })
    expect(runStore.lastSeq).toBe(3)
    expect(runStore.nodeStatus['node-a']).toBe('ok')
  })

  it('a non-string host error message does not throw and still re-arms the run', () => {
    expect(() => runStore.handleEvent({ kind: 'error', message: 42 })).not.toThrow()
    expect(runStore.errorMessage).toBe('run host error')
  })

  it('persistence-error is a dedicated channel and never a run-error', () => {
    runStore.handleEvent({ runId: 'run-pe', seq: 1, at: 0, type: 'run-started' })
    expect(runStore.running).toBe(true)
    runStore.handleEvent({ kind: 'persistence-error', message: 'state save failed: ENOSPC' })
    expect(runStore.persistenceError).toBe('state save failed: ENOSPC')
    expect(runStore.errorMessage).toBe('')
    expect(runStore.running).toBe(true)
    runStore.clearPersistenceError()
  })

  it('persistence-error messages stay within 200 characters', () => {
    runStore.handleEvent({ kind: 'persistence-error', message: 'x'.repeat(250) })
    expect(runStore.persistenceError.length).toBe(200)
    runStore.clearPersistenceError()
  })

  it('ignores events after the terminal event of the same run', () => {
    runStore.handleEvent({ runId: 'run-post', seq: 1, at: 0, type: 'run-started' })
    runStore.handleEvent({
      runId: 'run-post', seq: 2, at: 0, type: 'run-finished',
      status: 'ok', totalTokens: 5, totalCostUsd: 0.01, dropped: 0, ackedThrough: 0,
    })
    const after = runStore.events.length
    runStore.handleEvent({ runId: 'run-post', seq: 3, at: 0, type: 'node-log', nodeId: 'node-a', level: 'info', line: 'late' })
    runStore.handleEvent({ runId: 'run-post', seq: 4, at: 0, type: 'node-usage', nodeId: 'node-a', tokens: 99, costUsd: 9 })
    expect(runStore.events.length).toBe(after)
    expect(runStore.totals.tokens).toBe(5)
    expect(runStore.lastSeq).toBe(2)
  })

  it('a genuinely new run adopts the surface and clears the previous one', () => {
    runStore.handleEvent({ runId: 'run-old', seq: 1, at: 0, type: 'run-started' })
    runStore.handleEvent({ runId: 'run-old', seq: 2, at: 0, type: 'node-log', nodeId: 'node-a', level: 'info', line: 'old' })
    runStore.handleEvent({ runId: 'run-old', seq: 3, at: 0, type: 'node-usage', nodeId: 'node-a', tokens: 42, costUsd: 0.4 })
    runStore.handleEvent({ runId: 'run-new', seq: 1, at: 0, type: 'run-started' })
    expect(runStore.currentRunId).toBe('run-new')
    expect(runStore.logLines).toHaveLength(0)
    expect(runStore.totals.tokens).toBe(0)
    expect(runStore.finished).toBe(false)
    expect(runStore.running).toBe(true)
    // an old run's events after adoption are ignored
    runStore.handleEvent({ runId: 'run-old', seq: 4, at: 0, type: 'node-log', nodeId: 'node-a', level: 'info', line: 'ghost' })
    expect(runStore.logLines).toHaveLength(0)
  })

  it('a same-run run-started replay and a non-1 run-started seq are ignored', () => {
    runStore.handleEvent({ runId: 'run-re', seq: 1, at: 0, type: 'run-started' })
    runStore.handleEvent({ runId: 'run-re', seq: 2, at: 0, type: 'node-log', nodeId: 'node-a', level: 'info', line: 'kept' })
    runStore.handleEvent({ runId: 'run-re', seq: 1, at: 0, type: 'run-started' }) // replay: ignored
    expect(runStore.logLines).toHaveLength(1)
    runStore.handleEvent({ runId: 'run-brand-new', seq: 7, at: 0, type: 'run-started' }) // seq ≠ 1: not a start
    expect(runStore.currentRunId).toBe('run-re')
    expect(runStore.logLines).toHaveLength(1)
  })

  it('accumulates sub-milli-dollar cost deltas at full precision', () => {
    runStore.handleEvent({ runId: 'run-cost', seq: 1, at: 0, type: 'run-started' })
    runStore.handleEvent({ runId: 'run-cost', seq: 2, at: 0, type: 'node-usage', nodeId: 'node-a', tokens: 1, costUsd: 0.0005 })
    runStore.handleEvent({ runId: 'run-cost', seq: 3, at: 0, type: 'node-usage', nodeId: 'node-a', tokens: 1, costUsd: 0.0005 })
    // per-delta rounding to 3 decimals would lose one of these; full precision keeps both
    expect(runStore.totals.costUsd).toBeCloseTo(0.001, 6)
  })
})

describe('run store — gates, attempts, replay (P5)', () => {
  it('tracks the gate verdict from gate-eval events (inv.row5)', () => {
    runStore.handleEvent({ runId: 'run-gate', seq: 1, at: 0, type: 'run-started' })
    runStore.handleEvent({ runId: 'run-gate', seq: 2, at: 0, type: 'node-status', nodeId: 'node-check', status: 'running' })
    runStore.handleEvent({ runId: 'run-gate', seq: 3, at: 0, type: 'node-result', nodeId: 'node-check', score: 6 })
    runStore.handleEvent({
      runId: 'run-gate', seq: 4, at: 0, type: 'gate-eval',
      nodeId: 'node-check', blocks: 'node-publish', score: 6, threshold: 8, passed: false, attempt: 1,
    })
    expect(runStore.gate).toMatchObject({ nodeId: 'node-check', blocks: 'node-publish', score: 6, threshold: 8, passed: false, attempt: 1 })
  })

  it('stamps the current attempt per node from the stream (inv.row6)', () => {
    runStore.handleEvent({ runId: 'run-att', seq: 1, at: 0, type: 'run-started' })
    runStore.handleEvent({ runId: 'run-att', seq: 2, at: 0, type: 'node-log', nodeId: 'node-check', level: 'info', line: 'first' })
    runStore.handleEvent({ runId: 'run-att', seq: 3, at: 0, type: 'node-log', nodeId: 'node-check', level: 'info', line: 'second', attempt: 2 })
    runStore.handleEvent({ runId: 'run-att', seq: 4, at: 0, type: 'node-log', nodeId: 'node-check', level: 'info', line: 'third', attempt: 3 })
    expect(runStore.attempts['node-check']).toBe(3)
  })

  it('attempt comparison diffs attempt 1 against attempt 2 (inv.row10)', () => {
    runStore.handleEvent({ runId: 'run-diff', seq: 1, at: 0, type: 'run-started' })
    // attempt 1: score 6, 4,000 tok
    runStore.handleEvent({ runId: 'run-diff', seq: 2, at: 0, type: 'node-status', nodeId: 'node-check', status: 'running' })
    runStore.handleEvent({ runId: 'run-diff', seq: 3, at: 0, type: 'node-usage', nodeId: 'node-check', tokens: 4000, costUsd: 0.04 })
    runStore.handleEvent({ runId: 'run-diff', seq: 4, at: 0, type: 'node-result', nodeId: 'node-check', score: 6 })
    // attempt 2: score 7, 4,200 tok
    runStore.handleEvent({ runId: 'run-diff', seq: 5, at: 0, type: 'node-status', nodeId: 'node-check', status: 'running', attempt: 2 })
    runStore.handleEvent({ runId: 'run-diff', seq: 6, at: 0, type: 'node-usage', nodeId: 'node-check', tokens: 4200, costUsd: 0.042, attempt: 2 })
    runStore.handleEvent({ runId: 'run-diff', seq: 7, at: 0, type: 'node-result', nodeId: 'node-check', score: 7, attempt: 2 })

    expect(runStore.attemptDiff('node-check')).toEqual({ scoreBefore: 6, scoreAfter: 7, tokensDelta: 200 })
    // a node with a single attempt has nothing to diff
    expect(runStore.attemptDiff('node-never-ran')).toBeNull()
  })

  it('reused statuses surface per node (inv.row9)', () => {
    runStore.handleEvent({ runId: 'run-reuse', seq: 1, at: 0, type: 'run-started' })
    runStore.handleEvent({ runId: 'run-reuse', seq: 2, at: 0, type: 'node-status', nodeId: 'node-source', status: 'reused' })
    expect(runStore.nodeStatus['node-source']).toBe('reused')
  })

  it('a gate that passes and publishes bumps the graph version (inv.row5 → v8)', () => {
    const before = graphStore.version
    runStore.handleEvent({ runId: 'run-pub', seq: 1, at: 0, type: 'run-started' })
    runStore.handleEvent({
      runId: 'run-pub', seq: 2, at: 0, type: 'gate-eval',
      nodeId: 'node-check', blocks: 'node-publish', score: 9, threshold: 8, passed: true, attempt: 3,
    })
    runStore.handleEvent({ runId: 'run-pub', seq: 3, at: 0, type: 'node-status', nodeId: 'node-publish', status: 'ok' })
    runStore.handleEvent({ runId: 'run-pub', seq: 4, at: 0, type: 'node-complete', nodeId: 'node-publish' })
    runStore.handleEvent({
      runId: 'run-pub', seq: 5, at: 0, type: 'run-finished',
      status: 'ok', totalTokens: 10, totalCostUsd: 0.01, dropped: 0, ackedThrough: 3,
    })
    expect(graphStore.version).toBe(before + 1)
  })

  it('a blocked publish leaves the version untouched', () => {
    const before = graphStore.version
    runStore.handleEvent({ runId: 'run-nopub', seq: 1, at: 0, type: 'run-started' })
    runStore.handleEvent({
      runId: 'run-nopub', seq: 2, at: 0, type: 'gate-eval',
      nodeId: 'node-check', blocks: 'node-publish', score: 7, threshold: 8, passed: false, attempt: 3,
    })
    runStore.handleEvent({ runId: 'run-nopub', seq: 3, at: 0, type: 'node-status', nodeId: 'node-publish', status: 'skipped' })
    runStore.handleEvent({
      runId: 'run-nopub', seq: 4, at: 0, type: 'run-finished',
      status: 'failed', totalTokens: 10, totalCostUsd: 0.01, dropped: 0, ackedThrough: 2,
    })
    expect(graphStore.version).toBe(before)
    expect(runStore.canPublish).toBe(false)
  })

  it('a passing gate that publishes sets canPublish true', () => {
    runStore.handleEvent({ runId: 'run-canpub', seq: 1, at: 0, type: 'run-started' })
    runStore.handleEvent({
      runId: 'run-canpub', seq: 2, at: 0, type: 'gate-eval',
      nodeId: 'node-check', blocks: 'node-publish', score: 9, threshold: 8, passed: true, attempt: 1,
    })
    runStore.handleEvent({ runId: 'run-canpub', seq: 3, at: 0, type: 'node-status', nodeId: 'node-publish', status: 'ok' })
    runStore.handleEvent({ runId: 'run-canpub', seq: 4, at: 0, type: 'node-complete', nodeId: 'node-publish' })
    runStore.handleEvent({
      runId: 'run-canpub', seq: 5, at: 0, type: 'run-finished',
      status: 'ok', totalTokens: 10, totalCostUsd: 0.01, dropped: 0, ackedThrough: 5,
    })
    expect(runStore.canPublish).toBe(true)
  })
})

describe('run store — attempt evidence survives ring trimming (P5 review)', () => {
  it('the attempt diff stays exact after >500 trailing events', () => {
    runStore.handleEvent({ runId: 'run-trim', seq: 1, at: 0, type: 'run-started' })
    // attempt 1 evidence
    runStore.handleEvent({ runId: 'run-trim', seq: 2, at: 0, type: 'node-usage', nodeId: 'node-check', tokens: 4000, costUsd: 0.04 })
    runStore.handleEvent({ runId: 'run-trim', seq: 3, at: 0, type: 'node-result', nodeId: 'node-check', score: 6 })
    // 600 log lines push the 500-event ring well past attempt 1's events
    let seq = 4
    for (let i = 0; i < 600; i++) {
      runStore.handleEvent({ runId: 'run-trim', seq: seq++, at: 0, type: 'node-log', nodeId: 'node-a', level: 'info', line: `noise ${i}` })
    }
    // attempt 2 evidence
    runStore.handleEvent({ runId: 'run-trim', seq: seq++, at: 0, type: 'node-usage', nodeId: 'node-check', tokens: 4200, costUsd: 0.042, attempt: 2 })
    runStore.handleEvent({ runId: 'run-trim', seq: seq++, at: 0, type: 'node-result', nodeId: 'node-check', score: 7, attempt: 2 })
    expect(runStore.events.length).toBeLessThan(700) // the ring has trimmed
    expect(runStore.attemptDiff('node-check')).toEqual({ scoreBefore: 6, scoreAfter: 7, tokensDelta: 200 })
  })
})

describe('run store — plural gates and snapshot evidence (P5 review r4)', () => {
  it('gate verdicts are kept per edge, not just the latest', () => {
    runStore.handleEvent({ runId: 'run-multi', seq: 1, at: 0, type: 'run-started' })
    runStore.handleEvent({
      runId: 'run-multi', seq: 2, at: 0, type: 'gate-eval',
      nodeId: 'node-check-a', blocks: 'node-mid', score: 9, threshold: 8, passed: true, attempt: 1,
    })
    runStore.handleEvent({
      runId: 'run-multi', seq: 3, at: 0, type: 'gate-eval',
      nodeId: 'node-check-b', blocks: 'node-end', score: 5, threshold: 8, passed: false, attempt: 2,
    })
    expect(Object.keys(runStore.gateVerdicts).sort()).toEqual(['node-check-a->node-mid', 'node-check-b->node-end'])
    expect(runStore.gate?.nodeId).toBe('node-check-b') // chip shows the latest
  })

  it('attempt snapshots expose per-attempt status and gate outcome', () => {
    runStore.handleEvent({ runId: 'run-snap', seq: 1, at: 0, type: 'run-started' })
    runStore.handleEvent({ runId: 'run-snap', seq: 2, at: 0, type: 'node-status', nodeId: 'node-check', status: 'ok' })
    runStore.handleEvent({ runId: 'run-snap', seq: 3, at: 0, type: 'node-result', nodeId: 'node-check', score: 6 })
    runStore.handleEvent({
      runId: 'run-snap', seq: 4, at: 0, type: 'gate-eval',
      nodeId: 'node-check', blocks: 'node-publish', score: 6, threshold: 8, passed: false, attempt: 1,
    })
    runStore.handleEvent({ runId: 'run-snap', seq: 5, at: 0, type: 'node-status', nodeId: 'node-check', status: 'ok', attempt: 2 })
    runStore.handleEvent({ runId: 'run-snap', seq: 6, at: 0, type: 'node-result', nodeId: 'node-check', score: 9, attempt: 2 })
    runStore.handleEvent({
      runId: 'run-snap', seq: 7, at: 0, type: 'gate-eval',
      nodeId: 'node-check', blocks: 'node-publish', score: 9, threshold: 8, passed: true, attempt: 2,
    })
    const snapshots = runStore.attemptSnapshots('node-check')
    expect(snapshots).toHaveLength(2)
    // a `status ok` attempt whose gate failed is represented honestly
    expect(snapshots[0]).toMatchObject({ attempt: 1, status: 'ok', score: 6, tokens: 0, gatePassed: false })
    expect(snapshots[1]).toMatchObject({ attempt: 2, status: 'ok', score: 9, gatePassed: true })
  })
})

describe('run store — retained workspace (M1)', () => {
  it('stores a retained dest artifact from the dedicated notice, not as a run-error', () => {
    runStore.handleEvent({ runId: 'run-retain', seq: 1, at: 0, type: 'run-started' })
    runStore.handleEvent({
      runId: 'run-retain',
      seq: 2,
      at: 0,
      type: 'run-finished',
      status: 'ok',
      totalTokens: 1,
      totalCostUsd: 0,
      dropped: 0,
      ackedThrough: 2,
    })
    expect(runStore.retainedWorkspace).toBeNull()
    runStore.handleEvent({
      kind: 'workspace-retained',
      runId: 'run-retain',
      summary: 'MUTATED_BETA\nADDED_FILE',
      dest: '/tmp/ultra-retain-x',
      projectRoot: '/tmp/ultra-proj-x',
    })
    expect(runStore.retainedWorkspace?.summary).toContain('MUTATED_BETA')
    expect(runStore.retainedWorkspace?.summary).toContain('ADDED_FILE')
    expect(runStore.errorMessage).toBe('')
    expect(runStore.running).toBe(false)
    expect(runStore.finished).toBe(true)
  })

  it('a new run clears the retained dest artifact', () => {
    runStore.handleEvent({ runId: 'run-keep', seq: 1, at: 0, type: 'run-started' })
    runStore.handleEvent({
      kind: 'workspace-retained',
      runId: 'run-keep',
      summary: 'MUTATED_BETA',
      dest: '/tmp/ultra-retain-y',
      projectRoot: '/tmp/ultra-proj-y',
    })
    expect(runStore.retainedWorkspace).not.toBeNull()
    runStore.handleEvent({ runId: 'run-next', seq: 1, at: 0, type: 'run-started' })
    expect(runStore.retainedWorkspace).toBeNull()
  })

  it('restoreRetained hydrates the retained workspace without a live notice', () => {
    runStore.handleEvent({ runId: 'run-hydrateclear', seq: 1, at: 0, type: 'run-started' })
    expect(runStore.retainedWorkspace).toBeNull()
    runStore.restoreRetained({ runId: 'run-hydrate', summary: 'MUTATED_BETA\nADDED_FILE' })
    expect(runStore.retainedWorkspace?.summary).toContain('MUTATED_BETA')
    expect(runStore.finished).toBe(true)
    expect(runStore.running).toBe(false)
  })
})

describe('run store — engine-certified completion (P5 review r6)', () => {
  it('a publish that never completes (driver rejected) does not bump the version', () => {
    const before = graphStore.version
    runStore.handleEvent({ runId: 'run-reject', seq: 1, at: 0, type: 'run-started' })
    runStore.handleEvent({
      runId: 'run-reject', seq: 2, at: 0, type: 'gate-eval',
      nodeId: 'node-check', blocks: 'node-publish', score: 9, threshold: 8, passed: true, attempt: 3,
    })
    // the driver emitted ok, but the invocation failed — the engine NEVER emits
    // node-complete, so the store must not treat publish as done
    runStore.handleEvent({ runId: 'run-reject', seq: 3, at: 0, type: 'node-status', nodeId: 'node-publish', status: 'ok' })
    runStore.handleEvent({
      runId: 'run-reject', seq: 4, at: 0, type: 'run-finished',
      status: 'failed', totalTokens: 10, totalCostUsd: 0.01, dropped: 0, ackedThrough: 3,
    })
    expect(graphStore.version).toBe(before)
  })
})
