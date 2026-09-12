import type { GateEvalEventT } from '@shared/contracts/run'

/**
 * Replay targets the engine will accept (inv.row9): a node positioned after a
 * gate's checker but at-or-before its blocked node would re-execute without a
 * fresh gate evaluation — exactly what the engine refuses. `order` is the run's
 * node arrival order (the engine emits reused statuses in graph order).
 */
export function replayEligibleNodes(
  order: string[],
  verdicts: Array<Pick<GateEvalEventT, 'nodeId' | 'blocks'>>,
  /** False when the host retained no certified checkpoints (live runs today). */
  certified = true,
): string[] {
  if (!certified) return []
  const index = new Map(order.map((id, i) => [id, i] as const))
  return order.filter((id) => {
    const fi = index.get(id) ?? -1
    return !verdicts.some((g) => {
      const ai = index.get(g.nodeId) ?? -1
      const bi = index.get(g.blocks) ?? -1
      return fi > ai && fi <= bi
    })
  })
}
