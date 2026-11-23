import type { ProviderEndpointT } from '../shared/contracts/memory'
import { agentForCli } from '../shared/harness/cli-agent'
import { PONG_PROBE } from '../run-host/harness/turn'
import { EMPTY_PROVIDER_ERROR } from '../shared/memory/providers'
import { cliTurn } from './cli-chat'

const PROBE_MS = 5_000

export interface ProbeResultOk {
  ok: true
}
export interface ProbeResultFail {
  reason: string
}
export type ProbeResult = ProbeResultOk | ProbeResultFail

export interface ProbeResponse {
  ok: boolean
  status: number
}

export type ProbeFetch = (url: string, init: ProbeInit) => Promise<ProbeResponse>

export interface ProbeInit {
  method: 'GET' | 'POST'
  headers?: Record<string, string>
  body?: string
  signal: AbortSignal
}

let inflight: Promise<ProbeResult> | null = null

export function resetProbeGate(): void {
  inflight = null
}

/** A second connect shares the in-flight probe instead of starting another. */
export function probeShared(
  embed: ProviderEndpointT,
  llm: ProviderEndpointT,
  fetchImpl: ProbeFetch = defaultFetch,
): Promise<ProbeResult> {
  if (inflight) return inflight
  inflight = probeProviders(embed, llm, fetchImpl).finally(() => {
    inflight = null
  })
  return inflight
}

export async function probeProviders(
  embed: ProviderEndpointT,
  llm: ProviderEndpointT,
  fetchImpl: ProbeFetch = defaultFetch,
): Promise<ProbeResult> {
  if (!filled(embed) || !filled(llm)) return { reason: EMPTY_PROVIDER_ERROR }
  const embedUrl = embeddingsUrl(embed.endpoint)
  const chatUrl = modelsUrl(llm.endpoint)
  if (!embedUrl) return { reason: 'embeddings: endpoint is not a URL' }
  if (!chatUrl) return { reason: 'language model: endpoint is not a URL' }
  const [embedReason, llmReason] = await Promise.all([
    probeOne(
      'embeddings',
      embedUrl,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: embed.model.trim(), input: 'x' }),
        signal: AbortSignal.timeout(PROBE_MS),
      },
      fetchImpl,
    ),
    probeOne('language model', chatUrl, { method: 'GET', signal: AbortSignal.timeout(PROBE_MS) }, fetchImpl),
  ])
  const reasons = [embedReason, llmReason].filter((reason): reason is string => reason !== null)
  if (reasons.length > 0) return { reason: reasons.join(' ').slice(0, 400) }
  return { ok: true }
}

async function probeOne(label: string, url: string, init: ProbeInit, fetchImpl: ProbeFetch): Promise<string | null> {
  try {
    const res = await fetchImpl(url, init)
    if (!res.ok) return `${label}: HTTP ${res.status}`
    return null
  } catch (err) {
    const name = err instanceof Error ? err.name : ''
    if (name === 'TimeoutError' || name === 'AbortError') return `${label}: timed out`
    const message = err instanceof Error ? err.message : 'request failed'
    return `${label}: ${message}`.slice(0, 180)
  }
}

export function embeddingsUrl(endpoint: string): string | null {
  const url = parseEndpoint(endpoint)
  if (!url) return null
  const path = url.pathname.replace(/\/+$/, '')
  if (path.endsWith('/embeddings')) return `${url.origin}${path}`
  if (path.endsWith('/v1')) return `${url.origin}${path}/embeddings`
  return `${url.origin}/v1/embeddings`
}

export function modelsUrl(endpoint: string): string | null {
  const url = parseEndpoint(endpoint)
  if (!url) return null
  return `${url.origin}/v1/models`
}

function filled(box: ProviderEndpointT): boolean {
  return box.endpoint.trim() !== '' && box.model.trim() !== ''
}

function parseEndpoint(endpoint: string): URL | null {
  try {
    return new URL(endpoint.trim())
  } catch {
    return null
  }
}

function defaultFetch(url: string, init: ProbeInit): Promise<ProbeResponse> {
  return fetch(url, init)
}

export interface CliProbeInput {
  endpoint: string
  model: string
  prompt: string
  signal?: AbortSignal
}

export type CliProbe = (input: CliProbeInput) => Promise<string>

/**
 * HTTP language models stay on the 5s pair of probes.
 * A CLI language model probes embeddings first, then one read-only turn.
 */
export async function probeConnection(
  embed: ProviderEndpointT,
  llm: ProviderEndpointT,
  fetchImpl: ProbeFetch = defaultFetch,
  cliProbe: CliProbe = (input) => cliTurn(input),
): Promise<ProbeResult> {
  if (llm.where !== 'cli') return probeProviders(embed, llm, fetchImpl)
  if (!filled(embed)) return { reason: EMPTY_PROVIDER_ERROR }
  if (!agentForCli(llm.endpoint)) return { reason: 'language model: pick droid or grok' }
  const embedUrl = embeddingsUrl(embed.endpoint)
  if (!embedUrl) return { reason: 'embeddings: endpoint is not a URL' }
  const embedReason = await probeOne(
    'embeddings',
    embedUrl,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: embed.model.trim(), input: 'x' }),
      signal: AbortSignal.timeout(PROBE_MS),
    },
    fetchImpl,
  )
  if (embedReason) return { reason: embedReason.slice(0, 400) }
  try {
    const text = await cliProbe({ endpoint: llm.endpoint.trim(), model: llm.model, prompt: PONG_PROBE })
    if (!text.toLowerCase().includes('pong')) return { reason: 'language model: reply did not contain pong' }
    return { ok: true }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'request failed'
    return { reason: `language model: ${message}`.slice(0, 400) }
  }
}
