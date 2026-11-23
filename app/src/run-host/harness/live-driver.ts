import { handoffFromTranscript } from '../../shared/run-host/handoff-copy'
import type { RunDriver } from '../../shared/run-host/run-engine-types'
import { createPtyDriver, type PtyDriverOptions } from '../pty-driver'
import { resolveAgentRoute, type RouteEnv } from './resolve'
import { HarnessTurnError } from './spawn'
import { runHarnessTurn } from './turn'

const MISSING = (agent: string): string => `The route is missing for ${agent}. Nothing was written.`

/** Env CLI routes keep the paste PTY. Everything else is a protocol driver. */
export function createLiveDriver(options: PtyDriverOptions, routeEnv: RouteEnv): RunDriver {
  const pty = createPtyDriver(options)
  return {
    runNode(emit, signal, nodeId, attempt) {
      const agent = options.agentOf?.(nodeId) ?? options.agent
      const route = resolveAgentRoute(routeEnv, agent)
      if (route.kind === 'pty') return pty.runNode(emit, signal, nodeId, attempt)
      if (route.kind === 'missing') {
        const sentence = MISSING(agent).slice(0, 120)
        emit({ type: 'node-status', nodeId, status: 'failed', sentence, body: sentence })
        return Promise.resolve()
      }
      const cwd = options.workspaces(nodeId)
      const prompt = options.prompts(nodeId)
      const model = (options.models?.(nodeId) ?? '').trim()
      return runHarnessTurn({
        agent: route.agent,
        command: route.command,
        cwd,
        prompt,
        model,
        access: 'write',
        signal,
        env: options.env,
      })
        .then((text) => {
          if (signal.aborted) return
          const handoff = handoffFromTranscript(text)
          emit({ type: 'node-status', nodeId, status: 'ok', sentence: handoff.sentence, body: handoff.body })
        })
        .catch((err: unknown) => {
          if (signal.aborted) return
          const detail = (err instanceof HarnessTurnError ? err.message : `harness failed: ${String(err)}`).slice(0, 300)
          emit({ type: 'node-status', nodeId, status: 'failed', sentence: detail.slice(0, 120), body: detail })
        })
    },
  }
}
