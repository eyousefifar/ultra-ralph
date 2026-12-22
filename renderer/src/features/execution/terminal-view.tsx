import { useEffect, useRef } from "react";
import { useTheme } from "@/components/theme-provider";
import { FIT_DEBOUNCE_MS, getTerminalPool } from "./terminal-pool";

/**
 * Thin attach/detach view over a TerminalPool entry (docs/platform/terminal-ui.md
 * §2): the Terminal lives in the pool, never in React state. Effects are
 * StrictMode-safe by construction — unmount detaches and disposes, remount
 * re-attaches and the run-host ring replay refills the buffer.
 */
export function TerminalView({ sessionId }: { sessionId: string }) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const { resolved } = useTheme();

  // Theme swap: rebuild the whole options.theme object from tokens (§4).
  useEffect(() => {
    getTerminalPool().applyTheme(resolved === "midnight");
  }, [resolved]);

  useEffect(() => {
    const container = containerRef.current;
    if (container === null) return;
    const pool = getTerminalPool();
    pool.open(sessionId, container);
    let timer: number | undefined;
    const ro = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => pool.fit(sessionId), FIT_DEBOUNCE_MS);
    });
    ro.observe(container);
    return () => {
      window.clearTimeout(timer);
      ro.disconnect();
      pool.close(sessionId);
    };
  }, [sessionId]);

  return (
    <div
      ref={containerRef}
      data-testid="terminal-container"
      data-session-id={sessionId}
      className="h-full w-full overflow-hidden rounded-lg border border-border bg-code p-1"
    />
  );
}
