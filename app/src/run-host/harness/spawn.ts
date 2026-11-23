import { spawn, type ChildProcess } from 'node:child_process'

export class HarnessTurnError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'HarnessTurnError'
  }
}

export function publicDetail(text: string): string {
  return text.replace(/[A-Za-z0-9_+/=-]{24,}/g, '…').replace(/\s+/g, ' ').trim().slice(-240)
}

const liveGroups = new Set<number>()
let exitArmed = false

function reapGroups(): void {
  for (const pid of liveGroups) {
    try {
      process.kill(-pid, 'SIGKILL')
    } catch {
      /* already gone */
    }
  }
  liveGroups.clear()
}

/** A detached child outlives a killed host unless this process reaps the group. */
function armExitHook(): void {
  if (exitArmed) return
  exitArmed = true
  process.once('exit', reapGroups)
  const stop = (): void => {
    reapGroups()
    process.exit(143)
  }
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
}

function trackGroup(pid: number | undefined): void {
  if (pid === undefined) return
  liveGroups.add(pid)
  armExitHook()
}

function forgetGroup(pid: number | undefined): void {
  if (pid === undefined) return
  liveGroups.delete(pid)
}

/** Kill the child's process group. A leftover tool process must not keep the turn open. */
export function killGroup(child: ChildProcess): void {
  const pid = child.pid
  if (pid === undefined) return
  try {
    process.kill(-pid, 'SIGTERM')
  } catch {
    try {
      child.kill('SIGTERM')
    } catch {
      /* already gone */
    }
  }
  const timer = setTimeout(() => {
    try {
      process.kill(-pid, 'SIGKILL')
    } catch {
      /* already gone */
    }
  }, 1_000)
  timer.unref()
}

export interface Spawned {
  child: ChildProcess
  done: Promise<{ code: number | null; stdout: string; stderr: string }>
}

/** Detached so the process group can be killed. Stdout is the protocol channel. */
export function spawnOwned(
  command: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal | undefined,
  timeoutMs: number,
): Spawned {
  const child = spawn(command, args, {
    cwd,
    env,
    detached: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let stdout = ''
  let stderr = ''
  child.stdout?.setEncoding('utf8')
  child.stderr?.setEncoding('utf8')
  child.stdout?.on('data', (chunk: string) => {
    if (stdout.length < 1_000_000) stdout += chunk
  })
  child.stderr?.on('data', (chunk: string) => {
    if (stderr.length < 16_000) stderr += chunk
  })
  trackGroup(child.pid)
  child.on('exit', () => forgetGroup(child.pid))
  const done = new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    let settled = false
    const finish = (code: number | null): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve({ code, stdout, stderr })
    }
    const onAbort = (): void => {
      killGroup(child)
      finish(null)
    }
    const timer = setTimeout(() => {
      killGroup(child)
      finish(null)
    }, timeoutMs)
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) onAbort()
    child.on('error', () => finish(null))
    child.on('exit', (code) => finish(code))
  })
  return { child, done }
}
