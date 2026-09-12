import type { GateEvalEventT } from '@shared/contracts/run'
import { MAX_GATE_ATTEMPTS } from '@shared/contracts/run'

export interface GateEdgePresentation {
  /** CSS class applied to the check edge for e2e/visual assertions. */
  className: '' | 'gate-passed' | 'gate-retrying' | 'gate-failed'
  dashed: boolean
  /** Theme-token stroke for the edge path (inv.frontend.theme_tokens). */
  stroke: string
  label?: string
}

const PASSED_STROKE = 'var(--primary)'
const RETRY_STROKE = 'var(--status-orange)'
const FAILED_STROKE = 'var(--status-red)'

/**
 * How the check edge between the gate's checker and its blocked node renders
 * (inv.rows 5-6): solid accent when the gate passed, dashed orange while the
 * refine loop retries, dashed red once retries are exhausted — terminal only
 * when the RUN settled failed (a cancelled run is not a gate verdict).
 */
export function gateEdgePresentation(
  gate: GateEvalEventT | null,
  settledStatus: 'ok' | 'failed' | 'cancelled' | null,
): GateEdgePresentation {
  if (!gate) return { className: '', dashed: false, stroke: PASSED_STROKE }
  if (gate.passed) {
    return {
      className: 'gate-passed',
      dashed: false,
      stroke: PASSED_STROKE,
      label: `gate ${gate.score}/${gate.threshold} ✓`,
    }
  }
  if (settledStatus !== 'failed') {
    return {
      className: 'gate-retrying',
      dashed: true,
      stroke: RETRY_STROKE,
      label: `gate ${gate.score}/${gate.threshold} · retry ${gate.attempt}/${MAX_GATE_ATTEMPTS}`,
    }
  }
  return {
    className: 'gate-failed',
    dashed: true,
    stroke: FAILED_STROKE,
    label: `gate ${gate.score}/${gate.threshold} ✗`,
  }
}
