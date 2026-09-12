export interface EdgeLabelProps {
  kind: string
  extra?: string
}

/** Edge label (graph-canvas frame): the five edge kinds plus optional gate copy. */
export function EdgeLabel({ kind, extra }: EdgeLabelProps) {
  return (
    <span data-testid="edge-label" className="rounded-sm bg-card px-1 text-[10px] uppercase tracking-wide text-muted-foreground">
      {kind}
      {extra ? ` · ${extra}` : ''}
    </span>
  )
}
