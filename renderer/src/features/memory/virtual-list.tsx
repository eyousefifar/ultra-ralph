import { useEffect, useRef } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";

const ROW = 64;
const UNMEASURED = 24;

export function VirtualList<T>({
  count,
  getRow,
  renderRow,
  empty,
  scrollKey,
  testId,
  onRange,
  revealIndex,
}: {
  count: number;
  getRow: (index: number) => T | undefined;
  renderRow: (row: T, index: number) => React.ReactNode;
  empty: string;
  scrollKey: string;
  testId: string;
  onRange?: (start: number, end: number) => void;
  revealIndex?: number;
}) {
  const parentRef = useRef<HTMLDivElement>(null);
  const onRangeRef = useRef(onRange);
  onRangeRef.current = onRange;
  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => parentRef.current,
    estimateSize: () => ROW,
    overscan: 12,
  });

  useEffect(() => {
    const el = parentRef.current;
    if (el) el.scrollTop = 0;
  }, [scrollKey]);

  useEffect(() => {
    if (revealIndex === undefined || revealIndex < 0) return;
    const el = parentRef.current;
    if (!el) return;
    const top = revealIndex * ROW;
    const view = el.clientHeight;
    if (top < el.scrollTop || top > el.scrollTop + view - ROW) el.scrollTop = Math.max(0, top - view / 2);
  }, [revealIndex]);

  const items = virtualizer.getVirtualItems();
  const start = items[0]?.index ?? -1;
  const end = items.at(-1)?.index ?? -1;
  useEffect(() => {
    if (start >= 0) {
      onRangeRef.current?.(start, end);
    } else if (count > 0) {
      onRangeRef.current?.(0, Math.min(count, UNMEASURED) - 1);
    }
  }, [start, end, count, scrollKey]);

  if (count === 0) {
    return (
      <div ref={parentRef} data-testid={testId} className="vlist">
        <p className="meta px-2 py-3">{empty}</p>
      </div>
    );
  }

  const fallback = items.length === 0 ? Array.from({ length: Math.min(count, UNMEASURED) }, (_, index) => index) : [];
  return (
    <div ref={parentRef} data-testid={testId} className="vlist">
      <div
        style={{
          height: virtualizer.getTotalSize(),
          position: "relative",
          width: "100%",
        }}
      >
        {items.map((item) => {
          const row = getRow(item.index);
          return (
            <div
              key={item.key}
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                width: "100%",
                height: item.size,
                transform: `translateY(${item.start}px)`,
              }}
            >
              {row ? renderRow(row, item.index) : <div className="mem-item" />}
            </div>
          );
        })}
        {fallback.map((index) => {
          const row = getRow(index);
          if (!row) return null;
          return (
            <div
              key={index}
              style={{
                position: "absolute",
                top: index * ROW,
                left: 0,
                width: "100%",
                height: ROW,
              }}
            >
              {renderRow(row, index)}
            </div>
          );
        })}
      </div>
    </div>
  );
}
