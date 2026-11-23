/** Fixture sentences from design/ui/data.js. The app does not import that file. */

export interface HandoffText {
  sentence: string
  body: string
}

const BY_KEY: Record<string, HandoffText> = {
  source: { sentence: 'audience: platform engineers', body: 'Read the brief.\nAudience is platform engineers.' },
  outline: { sentence: 'audience, claims, cite format', body: '1. Audience\n2. Claims\n3. Cite format: link + id' },
  draft: { sentence: 'draft written for platform engineers', body: 'The draft follows the outline.\nCites are link + id.' },
  checker: { sentence: 'the draft holds', body: 'Cite format, tone, and audience hold.' },
  publish: { sentence: 'summary written, cites are link + id', body: 'Wrote the summary.\nCites: link + id.' },
}

const CHECKER_FAIL: HandoffText = {
  sentence: 'the draft does not hold',
  body: 'The draft does not hold.\nCites are bare urls. Cite format is link + id.',
}

const PUBLISH_SKIP: HandoffText = {
  sentence: 'did not run',
  body: 'Checker reported a fail. Publish did not run.',
}

export const STATUS_WORD: Record<string, string> = {
  ok: 'done',
  running: 'waiting',
  failed: 'failed',
  skipped: 'did not run',
  killed: 'stopped',
  queued: 'has not started',
}

export function handoffKey(id: string, label: string): string {
  const fromLabel = label.trim().toLowerCase()
  if (BY_KEY[fromLabel]) return fromLabel
  const slug = id.replace(/^node-/, '')
  return BY_KEY[slug] ? slug : fromLabel
}

export function handoffText(id: string, label: string, status: string, checkerFailed = false): HandoffText {
  const key = handoffKey(id, label)
  if (status === 'skipped') return key === 'publish' ? PUBLISH_SKIP : { sentence: 'did not run', body: 'This agent did not run.' }
  if (status === 'queued') return { sentence: 'has not started', body: 'Has not started.' }
  if (status === 'killed') return { sentence: 'operator stopped the run', body: 'The operator stopped the run.' }
  if (status === 'running') return { sentence: 'waiting', body: 'This harness is waiting.' }
  if (status === 'failed' && (key === 'checker' || checkerFailed)) return CHECKER_FAIL
  return BY_KEY[key] ?? { sentence: 'waiting', body: 'This harness is waiting.' }
}

/** Last non-empty line, trimmed, at most 120 characters. Body is the tail. */
export function handoffFromTranscript(raw: string): HandoffText {
  const text = raw.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\r/g, '')
  const lines = text.split('\n').map((line) => line.trim()).filter((line) => line !== '')
  const sentence = (lines.at(-1) ?? 'done').slice(0, 120)
  const body = text.trim().slice(-16_000)
  return { sentence: sentence === '' ? 'done' : sentence, body }
}
