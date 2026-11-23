import { Value } from '@sinclair/typebox/value'
import { FactWindow, MemoryHostRequest, Neighborhood, UnitWindow, type MemoryHostRequestT } from '../shared/contracts/memory'
import { askCli, cliBinding, type CliChat } from './cli-chat'
import { openDatabase } from './driver'
import { probeConnection } from './probe'
import { openMemoryStore } from './store'

// Forked like run-host, with its own crash fence in main. SQLite and provider
// HTTP stay here so a PTY crash does not restart this process.
const file = process.env.ULTRA_MEMORY_DB
if (!file) {
  console.error('[memory-host] ULTRA_MEMORY_DB is not set')
  process.exit(1)
}

const db = openDatabase(file)
const store = openMemoryStore(db)
const port = process.parentPort
if (!port) {
  console.error('[memory-host] parentPort missing')
  process.exit(1)
}

let connectInflight: Promise<{ ok: true } | { reason: string }> | null = null
let cliChat: CliChat | null = null
let chatEpoch = 0

port.on('message', (event: { data: unknown }) => {
  const msg: unknown = event.data
  if (isShutdown(msg)) {
    try {
      db.close()
    } catch {
      /* the process is exiting */
    }
    port.postMessage({ kind: 'memory-shutdown-ack' })
    return
  }
  if (!Value.Check(MemoryHostRequest, msg)) return
  void handle(msg)
})

function isShutdown(msg: unknown): boolean {
  return typeof msg === 'object' && msg !== null && 'kind' in msg && (msg as { kind?: unknown }).kind === 'shutdown'
}

async function handle(msg: MemoryHostRequestT): Promise<void> {
  const body = await replyBody(msg)
  port?.postMessage({ kind: 'memory-reply', reqId: msg.reqId, body })
}

async function replyBody(msg: MemoryHostRequestT): Promise<unknown> {
  if (msg.kind === 'connect') return connect(msg)
  if (msg.kind === 'disconnect') {
    chatEpoch += 1
    cliChat = null
    return { ok: true as const }
  }
  if (msg.kind === 'ask') return askCli(cliChat, msg.text)
  if (msg.kind === 'facts') {
    const page = store.facts(msg.q, msg.offset, msg.limit)
    return Value.Check(FactWindow, page) ? page : { reason: 'memory host sent a bad payload' }
  }
  if (msg.kind === 'memories') {
    const page = store.memories(msg.q, msg.offset, msg.limit)
    return Value.Check(UnitWindow, page) ? page : { reason: 'memory host sent a bad payload' }
  }
  const graph = store.neighborhood(msg.focusId)
  return Value.Check(Neighborhood, graph) ? graph : { reason: 'neighborhood exceeded the cap' }
}

function connect(msg: Extract<MemoryHostRequestT, { kind: 'connect' }>): Promise<{ ok: true } | { reason: string }> {
  if (connectInflight) return connectInflight
  const epoch = chatEpoch
  connectInflight = probeConnection(msg.embed, msg.llm)
    .then((result) => {
      if (epoch !== chatEpoch) return result
      cliChat = 'ok' in result && msg.llm.where === 'cli' ? cliBinding(msg.llm.endpoint, msg.llm.model) : null
      return result
    })
    .finally(() => {
      connectInflight = null
    })
  return connectInflight
}
