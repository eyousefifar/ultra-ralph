export interface TokenMeterProps {
  used: number
  budget: number
}

/** Budget meter (forge attach frame, inv.row15): used/budget tokens with an
 *  OVER marker when the compile would exceed the node cap. */
export function TokenMeter({ used, budget }: TokenMeterProps) {
  const within = used <= budget
  const width = budget <= 0 ? 0 : Math.min(100, (used / budget) * 100)
  return (
    <div>
      <span data-testid="budget-meter" className="font-mono text-[11px] text-muted-foreground">
        {used} / {budget} tok {within ? '' : '· OVER'}
      </span>
      <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-muted">
        <div
          data-testid="budget-meter-bar"
          className={`h-full ${within ? 'bg-primary' : 'bg-status-red'}`}
          style={{ width: `${width}%` }}
        />
      </div>
    </div>
  )
}
