import { useEffect, useState } from 'react'
import { observer } from 'mobx-react-lite'
import { chatStore } from '@/stores/chat-store'
import { graphStore } from '@/stores/graph-store'
import { projectStore } from '@/stores/project-store'
import { runStore } from '@/stores/run-store'
import { studioStore } from '@/stores/studio-store'
import { memorySession } from '@/features/memory/session'
import type { TabId } from '@/components/shell/tab-ids'
import type { ChatCard } from '@/stores/chat-apply'

const SUGGESTIONS = [
  'Make a workflow that researches a topic, drafts a post, checks cites, and publishes.',
  'Build a workflow: Researcher, Outline, Draft, Checker.',
  'Rewrite Checker so it rejects bare urls.',
  'Add a cite doc to Publish.',
]

const HARNESSES = ['zcode', 'codex', 'claude', 'gemini', 'grok'] as const

const PHASE_LABEL: Record<string, string> = {
  idle: 'Idle',
  review: 'Review',
  running: 'Running',
  'checker-failed': 'Checker failed',
  cancelled: 'Cancelled',
  finished: 'Finished',
}

function threadTitle(messages: { role: string; text: string }[]): string {
  const first = messages.find((message) => message.role === 'user')
  if (!first) return 'New chat'
  const text = first.text.replace(/\s+/g, ' ').trim()
  return text.length <= 42 ? text : `${text.slice(0, 41)}…`
}

export const ChatView = observer(function ChatView({ onNavigate }: { onNavigate: (tab: TabId) => void }) {
  const [filter, setFilter] = useState('')
  const [draft, setDraft] = useState('')
  const [menu, setMenu] = useState(false)
  const thread = chatStore.active
  const count = graphStore.order.length
  const agents = count === 1 ? '1 agent' : `${count} agents`
  const memory = memorySession.connected ? 'memory connected' : 'memory not connected'

  useEffect(() => {
    void chatStore.load()
  }, [projectStore.graphFile])

  const openCard = (card: ChatCard): void => {
    if (card.path) {
      void studioStore.openPath(card.path)
      onNavigate('studio')
      return
    }
    if (card.nodeId) graphStore.select([card.nodeId], [])
    onNavigate('graph')
  }

  const send = (text: string): void => {
    chatStore.send(text)
    setDraft('')
    setMenu(false)
  }

  const shown = chatStore.threads.filter((item) => threadTitle(item.messages).toLowerCase().includes(filter.trim().toLowerCase()))

  return (
    <div className="flex h-full min-h-0">
      <aside className="flex w-[232px] shrink-0 flex-col gap-2 border-r border-border p-3" aria-label="Chats">
        <p className="text-[12px] break-all text-muted-foreground">{projectStore.graphLabel}</p>
        <button type="button" className="rounded-md border border-border px-2 py-1 text-left text-[13px]" data-testid="chat-new" onClick={() => chatStore.newChat()}>
          New chat
        </button>
        <input
          data-testid="chat-filter"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          placeholder="Filter chats"
          aria-label="Filter chats"
          className="rounded-md border border-border bg-transparent px-2 py-1 text-[13px]"
        />
        <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-auto">
          {shown.map((item) => (
            <div key={item.id} className="group flex items-stretch rounded-lg">
              <button
                type="button"
                className={`min-w-0 flex-1 truncate rounded-lg px-2 py-1.5 text-left text-[13px] ${item.id === chatStore.activeId ? 'bg-accent-soft' : ''}`}
                onClick={() => chatStore.openThread(item.id)}
              >
                {threadTitle(item.messages)}
              </button>
              <button
                type="button"
                aria-label="Delete chat"
                className="px-2 text-[12px] opacity-0 group-hover:opacity-100"
                onClick={() => chatStore.deleteThread(item.id)}
              >
                ×
              </button>
            </div>
          ))}
        </div>
        <p className="text-[12px] text-muted-foreground">Deleting a chat keeps the graph.</p>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <div
          data-testid="chat-map"
          aria-label="What this agent sees"
          className="flex flex-wrap items-center justify-center gap-0 px-5 pt-3 text-[12px] text-muted-foreground"
        >
          <button type="button" className="hover:text-foreground" onClick={() => onNavigate('graph')}>
            {projectStore.graphLabel}
          </button>
          <span aria-hidden className="px-1.5">·</span>
          <button type="button" className="hover:text-foreground" onClick={() => onNavigate('graph')}>
            {agents}
          </button>
          <span aria-hidden className="px-1.5">·</span>
          <span>{memory}</span>
          <span aria-hidden className="px-1.5">·</span>
          <button type="button" className="hover:text-foreground" onClick={() => onNavigate('timeline')}>
            last run {PHASE_LABEL[runStore.phase] ?? runStore.phase}
          </button>
        </div>
        <div className={`min-h-0 flex-1 overflow-auto ${thread.messages.length === 0 ? 'flex items-center justify-center' : ''}`}>
          <div className="mx-auto w-[min(720px,calc(100%-48px))] py-6">
            {thread.messages.length === 0 && (
              <div>
                <p className="text-[11px] tracking-wide text-muted-foreground uppercase">Chat</p>
                <h2 className="mt-1 text-[22px] font-semibold">Build this graph by talking.</h2>
                <p className="mt-2 max-w-[46ch] text-[14px] text-muted-foreground">
                  This agent can read and change the open graph, the agent files, the last run, and memory.
                </p>
                <div className="mt-4 flex flex-col gap-2">
                  {SUGGESTIONS.map((sentence) => (
                    <button
                      key={sentence}
                      type="button"
                      data-testid="chat-suggestion"
                      className="w-full rounded-xl border border-border bg-card px-3 py-2.5 text-left text-[13px] leading-relaxed shadow-sm hover:border-primary"
                      onClick={() => send(sentence)}
                    >
                      {sentence}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {thread.messages.map((message, index) =>
              message.role === 'user' ? (
                <div key={index} className="my-4 flex justify-end">
                  <p className="max-w-[70%] rounded-2xl bg-secondary px-3 py-2 text-[14px]">{message.text}</p>
                </div>
              ) : (
                <div key={index} className="my-4 text-[14px]">
                  <p className="text-[11px] tracking-wide text-muted-foreground uppercase">{message.harness ?? chatStore.harness}</p>
                  {message.pending ? (
                    <p className="mt-1 text-muted-foreground">{chatStore.status}</p>
                  ) : (
                    <p className="mt-1 max-w-[62ch] leading-relaxed">{message.text}</p>
                  )}
                  {message.cards?.map((card) => (
                    <article key={card.title + card.meta} data-testid="chat-card" className="mt-3 rounded-xl border border-border p-3">
                      <button type="button" className="text-left" onClick={() => openCard(card)}>
                        <p className="font-medium">{card.title}</p>
                        <p className="text-[12px] text-muted-foreground">{card.meta}</p>
                        <p className="mt-1">{card.body}</p>
                      </button>
                      {card.front && (
                        <details className="mt-2">
                          <summary className="cursor-pointer text-[12px] text-muted-foreground">Procedure</summary>
                          <pre className="mt-2 whitespace-pre-wrap text-[12px]">{card.front}</pre>
                        </details>
                      )}
                    </article>
                  ))}
                  {message.follows && message.follows.length > 0 && (
                    <div className="mt-3 flex flex-col items-start gap-1.5">
                      {message.follows.map((follow) => (
                        <button
                          key={follow}
                          type="button"
                          data-testid="chat-follow"
                          className="rounded-full border border-border px-3 py-1 text-left text-[12px] hover:border-accent"
                          onClick={() => send(follow)}
                        >
                          {follow}
                        </button>
                      ))}
                    </div>
                  )}
                  {chatStore.canUndo(message) && (
                    <button type="button" data-testid="chat-undo" className="mt-2 text-[12px] text-muted-foreground" onClick={() => void chatStore.undo(message)}>
                      Undo
                    </button>
                  )}
                </div>
              ),
            )}
          </div>
        </div>
        <form
          className="mx-auto w-[min(720px,calc(100%-48px))] pb-4"
          onSubmit={(event) => {
            event.preventDefault()
            if (chatStore.pending) chatStore.stop()
            else send(draft)
          }}
        >
          <div className="rounded-2xl border border-border p-3">
            {chatStore.pins.length > 0 && (
              <div className="mb-2 flex flex-wrap gap-1.5">
                {chatStore.pins.map((pin) => (
                  <button key={pin.label} type="button" className="rounded-full border border-border px-2 py-0.5 text-[12px]" onClick={() => chatStore.removePin(pin.label)}>
                    {pin.label} ×
                  </button>
                ))}
              </div>
            )}
            <textarea
              data-testid="chat-input"
              value={draft}
              rows={2}
              placeholder="Describe a flow, or ask about this graph"
              className="w-full resize-none bg-transparent text-[14px] outline-none"
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault()
                  if (!chatStore.pending) send(draft)
                }
              }}
            />
            <div className="mt-2 flex items-center gap-2">
              <button type="button" className="text-[12px]" aria-expanded={menu} onClick={() => setMenu((open) => !open)}>
                Add context
              </button>
              <label className="text-[12px] text-muted-foreground">
                Harness{' '}
                <select
                  data-testid="chat-harness"
                  aria-label="Harness"
                  value={chatStore.harness}
                  onChange={(event) => chatStore.setHarness(event.target.value)}
                  className="bg-transparent"
                >
                  {HARNESSES.map((id) => (
                    <option key={id} value={id}>{id}</option>
                  ))}
                </select>
              </label>
              <button
                type="submit"
                data-testid="chat-send"
                aria-label={chatStore.pending ? 'Stop' : 'Send'}
                className="ml-auto rounded-full border border-border px-3 py-1 text-[12px]"
              >
                {chatStore.pending ? 'Stop' : 'Send'}
              </button>
            </div>
            {menu && (
              <div role="menu" className="mt-2 flex flex-col items-start gap-1">
                {graphStore.order.map((id) => {
                  const node = graphStore.node(id)
                  if (!node) return null
                  return (
                    <button
                      key={id}
                      type="button"
                      role="menuitem"
                      className="text-[13px]"
                      onClick={() => {
                        chatStore.addPin({ label: node.label, text: `Looking at ${node.label}.` })
                        setMenu(false)
                      }}
                    >
                      {node.label}
                    </button>
                  )
                })}
                <button type="button" role="menuitem" className="text-[13px]" onClick={() => { chatStore.addPin({ label: 'Last run', text: `Last run is ${runStore.phase}.` }); setMenu(false) }}>
                  Last run
                </button>
                <button type="button" role="menuitem" className="text-[13px]" onClick={() => { chatStore.addPin({ label: 'Memory', text: memory }); setMenu(false) }}>
                  Memory
                </button>
              </div>
            )}
          </div>
          <p className="mt-2 text-[12px] text-muted-foreground">Changes land on this graph. Undo puts the canvas back.</p>
        </form>
      </div>
    </div>
  )
})
