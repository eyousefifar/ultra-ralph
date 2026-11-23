import { useEffect, useState } from 'react'
import { observer } from 'mobx-react-lite'
import type { FactRowT, UnitRowT } from '@shared/contracts/memory'
import { graphNote } from '@shared/memory/layout'
import { providerNote, visibleProvider, type ProviderKind } from '@shared/memory/providers'
import { countLabel } from '@shared/memory/search'
import { MemCanvas } from './mem-canvas'
import { memorySession } from './session'
import { VirtualList } from './virtual-list'

export const MemoryView = observer(function MemoryView() {
  const session = memorySession
  return (
    <div data-testid="view-memory" className="flex h-full min-h-0 flex-col">
      <header className="flex items-center gap-3 border-b border-border px-3 py-2">
        <strong className="text-[13px]">Memory</strong>
        <span data-testid="memory-status" className="text-[12px] text-muted-foreground">
          {session.statusLine()}
        </span>
        <span className="flex-1" />
        {session.connected ? (
          <button type="button" data-testid="memory-disconnect" className="text-[12px]" onClick={() => void session.disconnect()}>
            Disconnect
          </button>
        ) : null}
      </header>
      {session.connected ? <MemoryLive /> : <MemorySetup />}
    </div>
  )
})

const MemorySetup = observer(function MemorySetup() {
  const session = memorySession
  return (
    <div className="memory-setup">
      <p>
        Memory is part of this app. It needs an embedding model and a language model. Each one can be local or remote. The language model can also be a CLI. Connect both, and the facts, the memories, and the links between them are here.
      </p>
      <div className="memory-providers">
        <ProviderCard kind="embed" title="Embeddings" />
        <ProviderCard kind="llm" title="Language model" />
      </div>
      <div className="flex items-center gap-3">
        <button
          type="button"
          data-testid="memory-connect"
          className="rounded-md bg-primary px-3 py-1.5 text-[13px] text-primary-foreground disabled:opacity-45"
          disabled={session.probing}
          onClick={() => void session.connect()}
        >
          Connect
        </button>
        {session.error ? (
          <span data-testid="memory-error" className="text-[12px] text-muted-foreground">
            {session.error}
          </span>
        ) : null}
      </div>
    </div>
  )
})

const ProviderCard = observer(function ProviderCard({ kind, title }: { kind: ProviderKind; title: string }) {
  const box = kind === 'embed' ? memorySession.embed : memorySession.llm
  const visible = visibleProvider(box)
  const label = kind === 'embed' ? 'Embedding location' : 'Language model location'
  return (
    <section className="card">
      <h3>{title}</h3>
      <div className="seg" role="group" aria-label={label}>
        <button type="button" data-testid={`${kind}-local`} aria-pressed={box.where === 'local'} onClick={() => memorySession.setWhere(kind, 'local')}>
          Local
        </button>
        <button type="button" data-testid={`${kind}-remote`} aria-pressed={box.where === 'remote'} onClick={() => memorySession.setWhere(kind, 'remote')}>
          Remote
        </button>
        {kind === 'llm' ? (
          <button type="button" data-testid="llm-cli-mode" aria-pressed={box.where === 'cli'} onClick={() => memorySession.setWhere('llm', 'cli')}>
            CLI
          </button>
        ) : null}
      </div>
      {box.where === 'cli' && kind === 'llm' ? (
        <label>
          CLI
          <select
            data-testid="llm-cli"
            value={visible.endpoint === 'grok' ? 'grok' : 'droid'}
            onChange={(event) => {
              const endpoint = event.target.value
              memorySession.setField('llm', 'endpoint', endpoint)
              const model = memorySession.llm.cliModel ?? ''
              if (endpoint === 'grok' && model === 'glm-5.3-flash') memorySession.setField('llm', 'model', '')
              if (endpoint === 'droid' && model.trim() === '') memorySession.setField('llm', 'model', 'glm-5.3-flash')
            }}
          >
            <option value="droid">droid</option>
            <option value="grok">grok</option>
          </select>
        </label>
      ) : (
        <label>
          Endpoint
          <input
            data-testid={`${kind}-endpoint`}
            value={visible.endpoint}
            spellCheck={false}
            onChange={(event) => memorySession.setField(kind, 'endpoint', event.target.value)}
          />
        </label>
      )}
      <label>
        Model
        <input
          data-testid={`${kind}-model`}
          value={visible.model}
          spellCheck={false}
          onChange={(event) => memorySession.setField(kind, 'model', event.target.value)}
        />
      </label>
      <p className="meta" data-testid={`${kind}-note`}>
        {providerNote(kind, box.where)}
      </p>
    </section>
  )
})

const MemoryLive = observer(function MemoryLive() {
  const session = memorySession
  const factQ = session.factQ
  const memoryQ = session.memoryQ
  const focusId = session.focusId
  useEffect(() => {
    void session.loadFacts(0, 64)
  }, [session, factQ])
  useEffect(() => {
    void session.loadMemories(0, 64)
  }, [session, memoryQ])
  useEffect(() => {
    void session.loadNeighborhood()
  }, [session, focusId])

  const graph = session.graph
  const shown = graph?.nodes.length ?? 0
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <MemoryAsk />
      <div className="memory-live">
      <section className="mem-col">
        <header className="mem-col-head">
          <h3>Facts</h3>
          <span className="meta" data-testid="fact-count">
            {session.factsReady ? countLabel(session.factMatched, session.factTotal) : ''}
          </span>
        </header>
        <input
          data-testid="fact-search"
          placeholder="Search facts"
          spellCheck={false}
          value={factQ}
          onChange={(event) => session.setFactQuery(event.target.value)}
        />
        <VirtualList
          count={session.factsReady ? session.factMatched : 0}
          getRow={(index) => session.factRows.get(index)}
          scrollKey={factQ}
          testId="fact-scroll"
          empty={session.factsReady ? 'Nothing matches.' : ''}
          revealIndex={focusId ? session.factIndex(focusId) : -1}
          onRange={(start, end) => void session.loadFacts(start, end - start + 1)}
          renderRow={(row: FactRowT) => (
            <button
              type="button"
              data-testid={`fact-row-${row.id}`}
              className={`mem-item${row.state === 'closed' ? ' closed' : ''}${row.unitId === focusId ? ' on' : ''}`}
              onClick={() => session.focus(row.unitId)}
            >
              <strong>
                {row.subject} {row.predicate} {row.object}
              </strong>
              <span className="meta">
                {row.unitId} · {row.state}
              </span>
            </button>
          )}
        />
      </section>
      <section className="mem-col">
        <header className="mem-col-head">
          <h3>Memories</h3>
          <span className="meta" data-testid="memory-count">
            {session.memoriesReady ? countLabel(session.memoryMatched, session.memoryTotal) : ''}
          </span>
        </header>
        <input
          data-testid="memory-search"
          placeholder="Search memories"
          spellCheck={false}
          value={memoryQ}
          onChange={(event) => session.setMemoryQuery(event.target.value)}
        />
        <VirtualList
          count={session.memoriesReady ? session.memoryMatched : 0}
          getRow={(index) => session.memoryRows.get(index)}
          scrollKey={memoryQ}
          testId="memory-scroll"
          empty={session.memoriesReady ? 'Nothing matches.' : ''}
          revealIndex={focusId ? session.memoryIndex(focusId) : -1}
          onRange={(start, end) => void session.loadMemories(start, end - start + 1)}
          renderRow={(row: UnitRowT) => (
            <button
              type="button"
              data-testid={`memory-row-${row.id}`}
              className={`mem-item${row.closed ? ' closed' : ''}${row.id === focusId ? ' on' : ''}`}
              onClick={() => session.focus(row.id)}
            >
              <strong>
                {row.id} · {row.kind}
              </strong>
              <span className="meta">{row.text}</span>
            </button>
          )}
        />
      </section>
      <section className="mem-graph-col">
        <header className="mem-col-head">
          <h3>Connections</h3>
          <span className="meta" data-testid="mem-graph-note">
            {graph && focusId ? graphNote(shown, focusId, graph.clipped) : ''}
          </span>
        </header>
        <MemCanvas nodes={graph?.nodes ?? []} edges={graph?.edges ?? []} onFocus={(id) => session.focus(id)} />
      </section>
      </div>
    </div>
  )
})

const MemoryAsk = observer(function MemoryAsk() {
  const [text, setText] = useState('')
  if (memorySession.llm.where !== 'cli') return null
  return (
    <form
      className="flex items-center gap-2 border-b border-border px-3 py-2"
      onSubmit={(event) => {
        event.preventDefault()
        void memorySession.ask(text)
      }}
    >
      <input
        data-testid="memory-ask"
        className="min-w-0 flex-1"
        value={text}
        spellCheck={false}
        placeholder="Ask"
        onChange={(event) => setText(event.target.value)}
      />
      <button type="submit" data-testid="memory-ask-send" className="text-[12px]" disabled={memorySession.asking}>
        Ask
      </button>
      <span data-testid="memory-answer" className="min-w-0 flex-1 text-[12px] text-muted-foreground">
        {memorySession.answer}
      </span>
    </form>
  )
})
