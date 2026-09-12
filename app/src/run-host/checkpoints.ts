import type { GraphDefT } from '../shared/contracts/graph'

/**
 * Host-owned checkpoint manifest merge (P5 review r8): the manifest certifies
 * engine-completed nodes per fixture. A replay re-executes `fromNode` and
 * downstream — their certification comes from THIS run's completions — while the
 * reused prefix keeps its prior certification. Replacing the manifest wholesale
 * (instead of merging) would drop the reused prefix and break identical replays.
 */
export function nextCheckpointManifest(
  graph: GraphDefT,
  prior: Set<string> | undefined,
  fromNode: string | undefined,
  completed: Iterable<string>,
): Set<string> {
  const manifest = new Set<string>()
  const index = new Map(graph.nodes.map((n, i) => [n.id, i] as const))
  const fromIdx = fromNode !== undefined ? (index.get(fromNode) ?? graph.nodes.length) : -1
  // reused prefix: certification carried over from the prior run only
  graph.nodes.forEach((n, i) => {
    if (prior?.has(n.id) && (fromIdx === -1 || i < fromIdx)) manifest.add(n.id)
  })
  // executed suffix: certification from this run's engine-certified completions
  for (const id of completed) {
    const i = index.get(id) ?? -1
    if (i >= fromIdx) manifest.add(id)
  }
  return manifest
}
