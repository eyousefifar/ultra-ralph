import { useLayoutEffect, useRef } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import type { LogLineT } from '@/stores/run-store'

const ROW_HEIGHT = 24
const TAIL_FOLLOW_PX = 48

export interface LogTableProps {
  lines: LogLineT[]
  followTailRef: React.MutableRefObject<boolean>
}

/** Virtualized log table (run-timeline frame): only the visible window renders. */
export function LogTable({ lines, followTailRef }: LogTableProps) {
  const parentRef = useRef<HTMLDivElement>(null)
  const virtualizer = useVirtualizer({
    count: lines.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 10,
  })
  const items = virtualizer.getVirtualItems()
  useLayoutEffect(() => {
    const el = parentRef.current
    if (el && followTailRef.current) el.scrollTop = el.scrollHeight
  }, [lines.length, followTailRef])

  return (
    <div
      ref={parentRef}
      data-testid="timeline-rows"
      className="min-h-0 flex-1 overflow-auto"
      onScroll={(e) => {
        const el = e.currentTarget
        followTailRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < TAIL_FOLLOW_PX
      }}
    >
      <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
        {items.map((virtualRow) => {
          const log = lines[virtualRow.index]
          return (
            <div
              key={log.seq}
              data-testid="timeline-row"
              data-seq={log.seq}
              data-level={log.level}
              data-attempt={log.attempt ?? 1}
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                width: '100%',
                height: virtualRow.size,
                transform: `translateY(${virtualRow.start}px)`,
              }}
              className="flex items-center gap-3 px-3 text-[12px]"
            >
              <span className="w-10 shrink-0 text-right font-mono text-muted-foreground">{log.seq}</span>
              <span
                data-testid={`log-line-${log.seq}`}
                className={
                  log.level === 'error'
                    ? 'font-medium text-status-red'
                    : log.level === 'warn'
                      ? 'text-status-orange'
                      : 'text-foreground'
                }
              >
                {log.line}
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}
