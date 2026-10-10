import { useEffect } from 'react'
import { observer } from 'mobx-react-lite'
import { Button } from '@/components/ui/button'
import { ptyStore, type PtySessionView } from '@/stores/pty-store'
import { getTerminalPool } from './terminal-pool'
import { TerminalView } from './terminal-view'

/**
 * Execution tab — the interactive run surface (execution-integration-plan.md
 * Phase C): one terminal per harness session, live bytes from the run-host
 * ring, keystrokes straight back into the PTY. The harness's questions are
 * answered HERE; quitting the harness (e.g. `/exit`) completes the node.
 */

const STATE_LABEL: Record<PtySessionView['state'], string> = {
  starting: 'starting',
  running: 'running',
  completed: 'ok',
  failed: 'failed',
  killed: 'killed',
}

function stateClasses(state: PtySessionView['state']): string {
  switch (state) {
    case 'running':
    case 'starting':
      return 'border-accent-ink text-accent-ink'
    case 'completed':
      return 'border-status-green text-status-green'
    case 'failed':
      return 'border-status-red text-status-red'
    default:
      return 'text-muted-foreground'
  }
}

export const ExecutionView = observer(function ExecutionView() {
  ptyStore.init()
  getTerminalPool().init()
  const sessions = ptyStore.ordered
  const displayId = ptyStore.displayId
  const active = displayId !== null ? ptyStore.sessions.get(displayId) : undefined

  // Tab hidden ≠ session dead: chunk subscription is global (the pool owns
  // it), so a re-mount simply replays — nothing to restore here.
  useEffect(() => {
    ptyStore.init()
  }, [])

  if (sessions.length === 0 || active === undefined) {
    return (
      <div
        data-testid="execution-empty"
        className="flex h-full flex-col items-center justify-center gap-1.5 px-8 text-center"
      >
        <p className="text-[11px] uppercase tracking-[0.06em] text-muted-foreground">Execution</p>
        <h3 className="text-[15px] font-semibold text-foreground">No harness running</h3>
        <p className="max-w-sm text-[13px] text-muted-foreground">
          Start a live run to watch each agent node work in its own terminal.
        </p>
      </div>
    )
  }

  return (
    <div className="flex h-full flex-col gap-2 p-3">
      <div className="flex flex-wrap items-center gap-2">
        {sessions.map((session) => (
          <button
            key={session.sessionId}
            data-testid={`session-tab-${session.sessionId}`}
            data-state={session.state}
            onClick={() => ptyStore.focus(session.sessionId)}
            className={`rounded-full border px-2 py-0.5 text-[10px] uppercase tracking-wide ${
              session.sessionId === displayId
                ? 'bg-accent-ink/10 ' + stateClasses(session.state)
                : stateClasses(session.state)
            }`}
          >
            {session.nodeId} · {session.agent} · {STATE_LABEL[session.state]}
          </button>
        ))}
      </div>

      <div className="min-h-0 flex-1">
        <TerminalView key={active.sessionId} sessionId={active.sessionId} />
      </div>

      <div className="flex items-center gap-3">
        <span data-testid="execution-hint" className="text-[11px] text-muted-foreground">
          Interactive: answer the harness right here. Quit the harness (e.g. <code>/exit</code>)
          when the node is done — the node completes and the graph continues.
        </span>
        {(active.state === 'starting' || active.state === 'running') && (
          <Button
            size="sm"
            variant="secondary"
            data-testid="execution-kill"
            onClick={() => window.ultra?.pty?.kill(active.sessionId)}
          >
            Stop harness
          </Button>
        )}
        {active.detail !== undefined && (
          <span data-testid="execution-detail" className="text-[11px] text-status-red">
            {active.detail}
          </span>
        )}
      </div>
    </div>
  )
})
