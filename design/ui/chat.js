/* Chat surface. Local scripted replies. No network. */
const CHAT_SUGGESTIONS = [
  'Make a workflow that researches a topic, drafts a post, checks cites, and publishes.',
  'Build a workflow: Researcher, Outline, Draft, Checker.',
  'Rewrite Checker so it rejects bare urls.',
  'Add a cite doc to Publish.',
]

const PIPELINE = [
  {
    label: 'Researcher',
    purpose: 'Read the brief and name three sources.',
    steps: ['Read the brief.', 'Name the audience in the first line.', 'List three sources as link + id.'],
  },
  {
    label: 'Draft',
    purpose: 'Write the post.',
    steps: ['Read the brief and the sources.', 'Write the post for that audience.', 'Keep every cite as a link and an id.'],
  },
  {
    label: 'Checker',
    purpose: 'Say whether the cites hold.',
    steps: ['Read the draft.', 'Check each cite is a link and an id.', 'Say whether the draft holds.'],
  },
  {
    label: 'Publish',
    purpose: 'Write the summary with cites as link + id.',
    steps: ['Read the draft.', 'Write the summary.', 'Keep every cite as a link and an id.'],
  },
]

let chats = []
let activeId = ''
let draftPins = []
let chatSeq = 1

function threadById(id) {
  return chats.find((thread) => thread.id === id) || null
}

function activeThread() {
  return threadById(activeId) || chats[0]
}

function nodeLabel(el) {
  return el.querySelector('.g-label').textContent.trim()
}

function nodePurpose(el) {
  return el.querySelector('.g-purpose').textContent.trim()
}

function byLabel(label) {
  const want = label.toLowerCase()
  return $$('.g-node').find((el) => nodeLabel(el).toLowerCase() === want) || null
}

function pinLine(pins) {
  if (!pins || !pins.length) return ''
  const names = pins.map((pin) => pin.label)
  if (names.length === 1) return `Looking at ${names[0]}.`
  const last = names[names.length - 1]
  return `Looking at ${names.slice(0, -1).join(', ')} and ${last}.`
}

function withPins(pins, blocks) {
  const line = pinLine(pins)
  if (!line) return blocks
  return [{ type: 'p', text: line }].concat(blocks)
}

function intentOf(text) {
  const raw = text.trim().toLowerCase()
  if (/\b(run it|start the run|run the graph|run this)\b/.test(raw)) return 'run'
  if (/\bstart over\b|\breplace the\b|\bclear the (canvas|graph)\b/.test(raw)) return 'start'
  if (/\badd a\b/.test(raw) && /\bdoc\b/.test(raw)) return 'doc'
  if (/skills\/pdf\.md|skills\/frontend-design\.md|pdf skill|frontend-design skill/.test(raw)) return 'skill'
  if (/\b(rewrite|update|change|tighten)\b/.test(raw)) return 'rewrite'
  if (/\bworkflow\b/.test(raw)) return 'scaffold'
  if (/checker|\bfail\b|last run/.test(raw)) return 'checker'
  if (/explain|this flow|what does/.test(raw)) return 'explain'
  return 'unknown'
}

function statusLine(intent) {
  if (intent === 'scaffold') return 'Laying down the workflow…'
  if (intent === 'start') return 'Starting over…'
  if (intent === 'rewrite' || intent === 'skill') return 'Rewriting the agent…'
  if (intent === 'doc') return 'Adding the doc…'
  if (intent === 'checker') return 'Reading the last run…'
  return 'Reading the graph…'
}

function phaseHeadline() {
  const phase = chatPhase()
  const info = ULTRA.phases[phase]
  return info && info.headline ? info.headline : phase
}

function budgetLine() {
  return ULTRA.compiled['node-checker'] || 'checker.md — skills exceed the 2,000 tok budget. Compile refused.'
}

function addEdge(source, target) {
  if (!source || !target || source === target) return false
  if (!nodeEl(source) || !nodeEl(target)) return false
  if (ULTRA.edges.some((edge) => edge.source === source && edge.target === target)) return false
  ULTRA.edges.push({ id: `edge-new-${chatTakeSeq()}`, source, target })
  return true
}

function applyExplain(pins) {
  const ids = agentsInOrder()
  if (!ids.length) {
    return {
      blocks: withPins(pins, [{ type: 'p', text: 'The canvas is empty.' }]),
      cards: [{
        title: 'Read the graph',
        meta: ULTRA.file,
        body: 'The canvas is empty.',
        jump: 'graph',
      }],
      historyStamp: null,
    }
  }
  const items = ids.map((id) => `${nodeLabel(nodeEl(id))} — ${nodePurpose(nodeEl(id))}`)
  const lead = ids.length === 1 ? 'One agent runs in this order.' : `${ids.length} agents run in this order.`
  return {
    blocks: withPins(pins, [
      { type: 'p', text: lead },
      { type: 'ol', items },
    ]),
    cards: [{
      title: 'Read the graph',
      meta: ULTRA.file,
      body: `${ids.length} agent${ids.length === 1 ? '' : 's'}`,
      jump: 'graph',
    }],
    historyStamp: null,
  }
}

function escapeReg(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function titleWord(word) {
  if (!word) return ''
  return word.charAt(0).toUpperCase() + word.slice(1)
}

function clipText(text) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim()
  if (clean.length <= 240) return clean
  return `${clean.slice(0, 239).trimEnd()}…`
}

function nameList(names) {
  if (!names.length) return ''
  if (names.length === 1) return names[0]
  if (names.length === 2) return `${names[0]} and ${names[1]}`
  return `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}`
}

function slug(label) {
  return label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'agent'
}

function libraryText(path) {
  const item = ULTRA.library.find((entry) => entry.path === path)
  return item ? item.text : ''
}

function writeLibrary(path, text) {
  const item = ULTRA.library.find((entry) => entry.path === path)
  if (item) {
    item.text = text
    item.tokens = markdownTokens(text)
  } else {
    addLibraryFile(path, text)
    const created = ULTRA.library.find((entry) => entry.path === path)
    if (created) {
      created.text = text
      created.tokens = markdownTokens(text)
    }
  }
  if (!$('#files-panel').hidden) renderFilesPanel()
}

function agentMarkdown(label, purpose, steps) {
  const lines = [`# ${label}`, '', purpose, '', '## Procedure', '']
  steps.forEach((step, index) => lines.push(`${index + 1}. ${step}`))
  lines.push('')
  return lines.join('\n')
}

function fileForNode(el) {
  const saved = libraryText(el.dataset.md)
  if (saved) return saved
  return agentMarkdown(nodeLabel(el), nodePurpose(el), [
    'Read the inputs for this agent.',
    nodePurpose(el),
    "Write the result in this file's terms.",
  ])
}

function appendRead(text, path) {
  if (readPaths(text).includes(path)) return text.endsWith('\n') ? text : `${text}\n`
  if (/^## Reads\s*$/m.test(text)) {
    const start = text.search(/^## Reads\s*$/m)
    const lines = text.slice(start).split('\n')
    let insertAt = lines.length
    for (let i = 1; i < lines.length; i += 1) {
      if (/^## /.test(lines[i]) && i > 0) {
        insertAt = i
        break
      }
    }
    while (insertAt > 1 && lines[insertAt - 1] === '') insertAt -= 1
    lines.splice(insertAt, 0, `- ${path}`)
    return text.slice(0, start) + lines.join('\n')
  }
  return `${text.replace(/\s*$/, '')}\n\n## Reads\n- ${path}\n`
}

function freeMd(label) {
  const base = slug(label)
  const used = new Set($$('.g-node').map((el) => el.dataset.md))
  let path = `${base}.md`
  let n = 2
  while (used.has(path)) {
    path = `${base}-${n}.md`
    n += 1
  }
  return path
}

function nextRowY() {
  let max = 0
  $$('.g-node').forEach((el) => { max = Math.max(max, Number(el.dataset.y) || 0) })
  return max + 150
}

function namedHarness(text) {
  const match = text.toLowerCase().match(/\b(zcode|codex|claude|gemini|grok)\b/)
  return match ? match[1] : 'grok'
}

function skillPath(raw) {
  if (/skills\/frontend-design\.md|frontend-design skill/.test(raw)) return 'skills/frontend-design.md'
  if (/skills\/pdf\.md|pdf skill/.test(raw)) return 'skills/pdf.md'
  return ''
}

function parseNames(text) {
  let rest = ''
  const colon = text.indexOf(':')
  if (colon >= 0) rest = text.slice(colon + 1)
  else if (/\bwith\b/i.test(text)) rest = text.replace(/^.*?\bwith\b\s+/i, '')
  else if (/\bthen\b/i.test(text)) rest = text
  else return []
  return rest
    .split(/\s*(?:,|->|→|\bthen\b)\s*/i)
    .map((part) => part.replace(/[.?!]+$/g, '').trim())
    .map((part) => part.split(/\s+/).filter(Boolean).slice(0, 3).join(' '))
    .filter((part) => part && !/^(a|an|the|and|or|so|that|with|workflow)$/i.test(part))
    .filter((part) => /^[A-Za-z]/.test(part))
    .map((part) => part.split(/\s+/).map(titleWord).join(' '))
}

function isContentPipeline(raw) {
  return /researches a topic/.test(raw) && /draft/.test(raw) && /publish/.test(raw)
}

function specsFor(text) {
  if (isContentPipeline(text.toLowerCase())) return PIPELINE.map((item) => ({ ...item, steps: item.steps.slice() }))
  return parseNames(text).map((label) => ({
    label,
    purpose: clipText(`Do the ${label} step.`),
    steps: [
      `Read the inputs for ${label}.`,
      `Do the ${label} step.`,
      "Write the result in this file's terms.",
    ],
  }))
}

function clearCanvas() {
  $$('.g-node').forEach((el) => el.remove())
  ULTRA.nodes = {}
  ULTRA.edges = []
  ULTRA.order = []
  ULTRA.attach = {}
  ULTRA.compiled = {}
}

function placeAgent(spec) {
  const harness = spec.harness
  const model = (ULTRA.models[harness] || ULTRA.models.grok)[0]
  const id = `node-new-${chatTakeSeq()}`
  const el = $('#tpl-node').content.firstElementChild.cloneNode(true)
  el.dataset.id = id
  el.dataset.agent = harness
  el.dataset.md = spec.md
  el.dataset.x = String(spec.x)
  el.dataset.y = String(spec.y)
  el.querySelector('.g-label').textContent = spec.label
  el.querySelector('.g-agent').textContent = harness
  el.querySelector('.g-purpose').textContent = spec.purpose
  el.querySelector('.g-file').textContent = spec.md
  $('#world').append(el)
  ULTRA.nodes[id] = { model, md: spec.md, purpose: spec.purpose }
  ULTRA.attach[id] = { used: 400, budget: 2000, skills: [] }
  ULTRA.compiled[id] = `${spec.md} — ${spec.purpose}`
  ULTRA.order.push(id)
  writeLibrary(spec.md, spec.text)
  return id
}

function quietReply(pins, text) {
  return { blocks: withPins(pins, [{ type: 'p', text }]), cards: [], historyStamp: null, follows: [] }
}

function applyScaffold(text, pins, clearFirst) {
  const specsAll = specsFor(text)
  if (!specsAll.length && !clearFirst) return quietReply(pins, 'Name the agents, such as Researcher, Draft, Checker.')
  const before = $$('.g-node').length
  const token = chatMarkEdit()
  if (clearFirst) clearCanvas()
  const y = $$('.g-node').length ? nextRowY() : 80
  const harness = namedHarness(text)
  const specs = specsAll.slice(0, 8)
  const omitted = specsAll.slice(8).map((item) => item.label)
  const made = []
  let prev = null
  specs.forEach((spec, index) => {
    const md = freeMd(spec.label)
    const purpose = clipText(spec.purpose)
    const body = agentMarkdown(spec.label, purpose, spec.steps)
    const id = placeAgent({
      label: spec.label,
      purpose,
      harness,
      md,
      text: body,
      x: 12 + index * 200,
      y,
    })
    if (prev) addEdge(prev, id)
    prev = id
    made.push({ id, label: spec.label, md, purpose, harness, body })
  })
  if (made.length) {
    setEmpty(false)
    placeNodes()
    applyStatuses()
    updateCount()
    select(made[0].id, null)
  } else {
    setEmpty(true)
    updateCount()
    select(null, null)
  }
  const names = nameList(made.map((item) => item.label))
  let prose
  if (clearFirst && made.length) prose = `Started over with ${names}.`
  else if (clearFirst) prose = 'The canvas is clear. Name the agents to lay down.'
  else if (before > 0) prose = `The canvas already has ${before === 1 ? '1 agent' : `${before} agents`}. I added ${names} beside them.`
  else prose = `Laid down ${names}.`
  if (omitted.length) prose += ` Left out ${nameList(omitted)}.`
  const cards = made.map((item) => ({
    title: `Created ${item.label}`,
    meta: `${item.harness} · ${item.md}`,
    body: item.purpose,
    jump: 'graph',
    nodeId: item.id,
    front: item.body,
  }))
  if (made.length > 1) {
    cards.push({
      title: 'Registered in order',
      meta: ULTRA.file,
      body: made.map((item) => item.label).join(' → '),
      jump: 'graph',
    })
  }
  const follows = made.length ? [
    `Rewrite ${made[0].label} so the procedure names the audience.`,
    `Add a cite doc to ${made[made.length - 1].label}.`,
    'Explain this flow in the order the agents run.',
  ] : []
  return { blocks: withPins(pins, [{ type: 'p', text: prose }]), cards, historyStamp: token, follows }
}

function namedLabel(text, pins) {
  const pin = (pins || []).find((item) => item.kind === 'agent')
  if (pin) return pin.label
  const labels = $$('.g-node').map(nodeLabel).sort((a, b) => b.length - a.length)
  const found = labels.find((label) => new RegExp(`\\b${escapeReg(label)}\\b`, 'i').test(text))
  if (found) return found
  const loose = text.match(/\b(?:rewrite|update|change|tighten|to)\s+([A-Za-z][A-Za-z0-9]*)\b/i)
  if (!loose || /^(the|a|an|this|that|it|procedure|instructions|file|doc)$/i.test(loose[1])) return ''
  return titleWord(loose[1])
}

function findAgent(label) {
  if (!label) return null
  return byLabel(label) || $$('.g-node').find((el) => el.dataset.md === `${slug(label)}.md`) || null
}

function soClause(text) {
  const match = text.match(/\bso\s+(.+)$/i)
  if (!match) return ''
  const clause = match[1].replace(/[.?!]+$/g, '').trim()
  if (!clause) return ''
  return clause.charAt(0).toUpperCase() + clause.slice(1)
}

function rewritePlan(label, text) {
  const raw = text.toLowerCase()
  const skill = skillPath(raw)
  if (/bare urls?/.test(raw)) {
    const steps = ['Read the draft.', 'Reject bare urls.', 'Require every cite to be a link and an id.']
    if (skill) steps.push(`Follow ${skill}. The skill file stays unchanged.`)
    return { purpose: 'Reject a draft that cites bare urls.', steps, skill }
  }
  const purpose = clipText(soClause(text) || `Do the ${label} step.`)
  const steps = [`Read the inputs for ${label}.`, purpose, "Write the result in this file's terms."]
  if (skill) steps.push(`Follow ${skill}. The skill file stays unchanged.`)
  return { purpose, steps, skill }
}

function applyRewrite(text, pins) {
  const label = namedLabel(text, pins)
  if (!label) return quietReply(pins, 'Which agent should I rewrite?')
  const el = findAgent(label)
  if (!el) return quietReply(pins, `${label} is not on this graph.`)
  const plan = rewritePlan(nodeLabel(el), text)
  const token = chatMarkEdit()
  const md = el.dataset.md
  const body = agentMarkdown(nodeLabel(el), plan.purpose, plan.steps)
  writeLibrary(md, body)
  el.querySelector('.g-purpose').textContent = plan.purpose
  if (ULTRA.nodes[el.dataset.id]) ULTRA.nodes[el.dataset.id].purpose = plan.purpose
  if (ULTRA.compiled[el.dataset.id]) ULTRA.compiled[el.dataset.id] = `${md} — ${plan.purpose}`
  select(el.dataset.id, null)
  const note = plan.skill ? ` Left ${plan.skill} unchanged.` : ''
  return {
    blocks: withPins(pins, [{ type: 'p', text: `Updated ${nodeLabel(el)}.${note}` }]),
    cards: [{
      title: `Updated ${nodeLabel(el)}`,
      meta: `${el.dataset.agent} · ${md}`,
      body: plan.purpose,
      jump: 'graph',
      nodeId: el.dataset.id,
      front: body,
    }],
    historyStamp: token,
    follows: [],
  }
}

function applyAddDoc(text, pins) {
  const label = namedLabel(text, pins)
  if (!label) return quietReply(pins, 'Which agent should get the doc?')
  const el = findAgent(label)
  if (!el) return quietReply(pins, `${label} is not on this graph.`)
  const cite = /\bcite\b/i.test(text)
  const path = cite ? 'docs/cite.md' : 'docs/notes.md'
  const title = cite ? 'Cite format' : 'Notes'
  const note = cite ? 'Every cite is a link and an id. No free text.' : 'Notes for this agent.'
  const doc = `# ${title}\n\n${note}\n`
  const token = chatMarkEdit()
  writeLibrary(path, doc)
  const next = appendRead(fileForNode(el), path)
  writeLibrary(el.dataset.md, next)
  select(el.dataset.id, null)
  return {
    blocks: withPins(pins, [{ type: 'p', text: `Added ${path} and listed it on ${nodeLabel(el)}.` }]),
    cards: [
      { title: `Added ${path}`, meta: path, body: note, jump: 'file', path },
      {
        title: `Updated ${nodeLabel(el)}`,
        meta: el.dataset.md,
        body: `Listed ${path} under Reads.`,
        jump: 'graph',
        nodeId: el.dataset.id,
        front: next,
      },
    ],
    historyStamp: token,
    follows: [],
  }
}

function applyChecker(pins) {
  const phase = chatPhase()
  const budget = budgetLine()
  let blocks
  let body
  if (phase === 'checker-failed') {
    blocks = [
      { type: 'p', text: `Checker failed. ${budget}` },
      { type: 'p', text: 'The draft does not hold. Cites are bare urls. Cite format is link + id.' },
    ]
    body = budget
  } else if (phase === 'finished') {
    blocks = [
      { type: 'p', text: 'This run finished. Checker completed.' },
      { type: 'p', text: `The failed fixture is separate. ${budget}` },
    ]
    body = 'Checker completed.'
  } else if (phase === 'running') {
    blocks = [
      { type: 'p', text: 'The run is in progress. Checker has not finished.' },
      { type: 'p', text: budget },
    ]
    body = 'Checker has not finished.'
  } else if (phase === 'cancelled') {
    blocks = [
      { type: 'p', text: 'The run was cancelled. Checker had not finished.' },
      { type: 'p', text: budget },
    ]
    body = 'Checker had not finished.'
  } else {
    blocks = [
      { type: 'p', text: 'There is no finished run yet.' },
      { type: 'p', text: budget },
    ]
    body = 'No finished run yet.'
  }
  return {
    blocks: withPins(pins, blocks),
    cards: [{
      title: 'Read the last run',
      meta: phaseHeadline(),
      body,
      jump: 'timeline',
    }],
    historyStamp: null,
  }
}

function applyRun(pins) {
  return {
    blocks: withPins(pins, [{ type: 'p', text: 'Run stays on the title bar. I can change the graph first.' }]),
    cards: [],
    historyStamp: null,
  }
}

function applyUnknown(pins) {
  const count = $$('.g-node').length
  const agents = count === 1 ? '1 agent' : `${count} agents`
  const memory = ULTRA.memory.connected ? 'Memory is connected.' : 'Memory is not connected.'
  const text = `This graph has ${agents}. ${memory} The last run is ${phaseHeadline()}. I can lay down a workflow, rewrite one agent, add a doc, or explain the flow.`
  return {
    blocks: withPins(pins, [{ type: 'p', text }]),
    cards: [],
    historyStamp: null,
    follows: [],
  }
}

function makePlan(text, pins) {
  const intent = intentOf(text)
  return {
    statusLine: statusLine(intent),
    apply() {
      if (intent === 'run') return applyRun(pins)
      if (intent === 'start') return applyScaffold(text, pins, true)
      if (intent === 'doc') return applyAddDoc(text, pins)
      if (intent === 'skill' || intent === 'rewrite') return applyRewrite(text, pins)
      if (intent === 'scaffold') return applyScaffold(text, pins, false)
      if (intent === 'checker') return applyChecker(pins)
      if (intent === 'explain') return applyExplain(pins)
      return applyUnknown(pins)
    },
  }
}

function threadTitle(thread) {
  const first = thread.messages.find((message) => message.role === 'user')
  if (!first) return 'New chat'
  const text = first.text.replace(/\s+/g, ' ').trim()
  if (text.length <= 42) return text
  return `${text.slice(0, 41)}…`
}

function threadNote(thread) {
  if (!thread.messages.length) return 'Empty'
  if (thread.messages.some((message) => message.historyStamp != null)) return 'Edited the graph'
  return 'Read only'
}

function seedChats() {
  const text = 'Explain this flow in the order the agents run.'
  const result = makePlan(text, []).apply()
  chats = [
    { id: 'c-new', when: 'today', messages: [], pending: false },
    {
      id: 'c-explain',
      when: 'earlier',
      pending: false,
      messages: [
        { role: 'user', text, pins: [] },
        {
          role: 'assistant',
          harness: 'grok',
          pending: false,
          blocks: result.blocks,
          cards: result.cards,
          historyStamp: result.historyStamp,
        },
      ],
    },
  ]
  activeId = 'c-new'
}

function chatRefresh() {
  if (!$('#view-chat')) return
  $('#chat-file').textContent = ULTRA.file
  renderMap()
  renderThreads()
  renderTranscript()
  renderPins()
  syncSend()
}

function chatOnShow(surface) {
  if (surface !== 'chat') return
  chatRefresh()
  const input = $('#chat-input')
  if (input) input.focus()
}

function renderMap() {
  const count = $$('.g-node').length
  const agents = `${count} agent${count === 1 ? '' : 's'}`
  const memory = ULTRA.memory.connected ? 'memory connected' : 'memory not connected'
  const map = $('#chat-map')
  map.replaceChildren(
    mapButton(ULTRA.file, 'graph'),
    mapDot(),
    mapButton(agents, 'graph'),
    mapDot(),
    mapButton(memory, 'memory'),
    mapDot(),
    mapButton(`last run ${phaseHeadline()}`, 'timeline'),
  )
}

function mapButton(text, surface) {
  const button = document.createElement('button')
  button.type = 'button'
  button.textContent = text
  button.addEventListener('click', () => go(surface))
  return button
}

function mapDot() {
  const span = document.createElement('span')
  span.className = 'chat-dot'
  span.setAttribute('aria-hidden', 'true')
  span.textContent = '·'
  return span
}

function renderThreads() {
  const host = $('#chat-threads')
  const needle = $('#chat-filter').value.trim().toLowerCase()
  host.replaceChildren()
  ;[
    ['Today', chats.filter((thread) => thread.when === 'today')],
    ['Earlier', chats.filter((thread) => thread.when === 'earlier')],
  ].forEach(([label, items]) => {
    const visible = items.filter((thread) => threadTitle(thread).toLowerCase().includes(needle))
    if (!visible.length) return
    const heading = document.createElement('p')
    heading.className = 'chat-group'
    heading.textContent = label
    host.append(heading)
    visible.forEach((thread) => host.append(threadRow(thread)))
  })
}

function threadRow(thread) {
  const row = document.createElement('div')
  row.className = `chat-thread${thread.id === activeId ? ' is-active' : ''}`
  const open = document.createElement('button')
  open.type = 'button'
  open.className = 'chat-thread-open'
  open.setAttribute('aria-pressed', String(thread.id === activeId))
  const title = document.createElement('span')
  title.className = 'chat-thread-title'
  title.textContent = threadTitle(thread)
  const note = document.createElement('span')
  note.className = 'meta'
  note.textContent = threadNote(thread)
  open.append(title, note)
  open.addEventListener('click', () => {
    activeId = thread.id
    chatRefresh()
  })
  const remove = document.createElement('button')
  remove.type = 'button'
  remove.className = 'chat-thread-x'
  remove.setAttribute('aria-label', `Delete ${threadTitle(thread)}`)
  remove.textContent = '×'
  remove.addEventListener('click', () => deleteThread(thread.id))
  row.append(open, remove)
  return row
}

function renderTranscript() {
  const thread = activeThread()
  const scroll = $('#chat-scroll')
  const column = $('#chat-column')
  const stick = thread.messages.some((message) => message.fresh)
  column.replaceChildren()
  if (!thread.messages.length) {
    scroll.classList.add('is-empty')
    column.append(emptyState())
    return
  }
  scroll.classList.remove('is-empty')
  thread.messages.forEach((message) => {
    column.append(message.role === 'user' ? renderUser(message) : renderAssistant(message))
  })
  if (stick) scroll.scrollTop = scroll.scrollHeight
}

function emptyState() {
  const wrap = document.createElement('div')
  wrap.className = 'chat-empty'
  const kicker = document.createElement('p')
  kicker.className = 'kicker'
  kicker.textContent = 'Chat'
  const title = document.createElement('h2')
  title.textContent = 'Build this graph by talking.'
  const copy = document.createElement('p')
  copy.textContent = 'This agent can read and change the open graph, the agent files, the last run, and memory.'
  const list = document.createElement('div')
  list.className = 'chat-suggest'
  CHAT_SUGGESTIONS.forEach((text) => {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = text
    button.addEventListener('click', () => send(text))
    list.append(button)
  })
  wrap.append(kicker, title, copy, list)
  return wrap
}

function renderUser(message) {
  const article = document.createElement('article')
  article.className = `chat-turn chat-user${message.fresh ? ' is-new' : ''}`
  message.fresh = false
  if (message.pins && message.pins.length) {
    const row = document.createElement('div')
    row.className = 'chat-user-pins'
    message.pins.forEach((pin) => {
      const chip = document.createElement('span')
      chip.className = 'chat-pin'
      chip.textContent = pin.label
      row.append(chip)
    })
    article.append(row)
  }
  const bubble = document.createElement('div')
  bubble.className = 'chat-bubble'
  bubble.textContent = message.text
  article.append(bubble)
  return article
}

function renderAssistant(message) {
  const article = document.createElement('article')
  article.className = `chat-turn chat-assistant${message.fresh ? ' is-new' : ''}`
  message.fresh = false
  const who = document.createElement('p')
  who.className = 'chat-who'
  who.textContent = message.harness || 'grok'
  article.append(who)
  if (message.pending) {
    const status = document.createElement('p')
    status.className = 'chat-status'
    status.textContent = message.status || 'Reading the graph…'
    article.append(status)
    return article
  }
  ;(message.blocks || []).forEach((block) => {
    if (block.type === 'ol') {
      const list = document.createElement('ol')
      block.items.forEach((item) => {
        const li = document.createElement('li')
        li.textContent = item
        list.append(li)
      })
      article.append(list)
      return
    }
    const paragraph = document.createElement('p')
    paragraph.textContent = block.text
    article.append(paragraph)
  })
  if (message.cards && message.cards.length) {
    const stack = document.createElement('div')
    stack.className = 'chat-cards'
    message.cards.forEach((card) => stack.append(renderCard(card)))
    article.append(stack)
  }
  if (message.follows && message.follows.length) {
    const row = document.createElement('div')
    row.className = 'chat-follows'
    message.follows.forEach((text) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = text
      button.addEventListener('click', () => send(text))
      row.append(button)
    })
    article.append(row)
  }
  if (message.historyStamp != null && chatCanUndo(message.historyStamp)) {
    const undoBtn = document.createElement('button')
    undoBtn.type = 'button'
    undoBtn.className = 'link chat-undo'
    undoBtn.textContent = 'Undo'
    undoBtn.addEventListener('click', () => {
      chatUndoIfLatest(message.historyStamp)
      chatRefresh()
    })
    article.append(undoBtn)
  }
  return article
}

function renderCard(card) {
  const article = document.createElement('article')
  article.className = 'chat-work'
  const head = document.createElement('header')
  const title = document.createElement('strong')
  title.textContent = card.title
  const jumpBtn = document.createElement('button')
  jumpBtn.type = 'button'
  jumpBtn.className = 'link'
  jumpBtn.textContent = card.jump === 'timeline' ? 'Timeline' : card.jump === 'memory' ? 'Memory' : card.jump === 'file' ? 'Open' : 'On graph'
  jumpBtn.addEventListener('click', () => jumpCard(card))
  head.append(title, jumpBtn)
  article.append(head)
  if (card.front) {
    const details = document.createElement('details')
    const summary = document.createElement('summary')
    summary.textContent = card.meta
    const pre = document.createElement('pre')
    pre.className = 'chat-front'
    pre.textContent = card.front
    details.append(summary, pre)
    article.append(details)
  } else if (card.meta) {
    const meta = document.createElement('p')
    meta.className = 'meta'
    meta.textContent = card.meta
    article.append(meta)
  }
  if (card.body) {
    const body = document.createElement('p')
    body.textContent = card.body
    article.append(body)
  }
  return article
}

function jumpCard(card) {
  if (card.jump === 'file' && card.path) {
    openFileWindow(card.path, 'Written by Chat.')
    return
  }
  if (card.jump === 'timeline') {
    go('timeline')
    return
  }
  if (card.jump === 'memory') {
    go('memory')
    return
  }
  if (card.nodeId && nodeEl(card.nodeId)) select(card.nodeId, null)
  go('graph')
}

function renderPins() {
  const host = $('#chat-pins')
  host.replaceChildren()
  draftPins.forEach((pin, index) => {
    const chip = document.createElement('span')
    chip.className = 'chat-pin'
    const label = document.createElement('span')
    label.textContent = pin.label
    const remove = document.createElement('button')
    remove.type = 'button'
    remove.setAttribute('aria-label', `Remove ${pin.label}`)
    remove.textContent = '×'
    remove.addEventListener('click', () => {
      draftPins.splice(index, 1)
      renderPins()
    })
    chip.append(label, remove)
    host.append(chip)
  })
}

function syncSend() {
  const pending = Boolean(activeThread() && activeThread().pending)
  const button = $('#chat-send')
  button.dataset.mode = pending ? 'stop' : 'send'
  button.type = pending ? 'button' : 'submit'
  button.setAttribute('aria-label', pending ? 'Stop' : 'Send')
}

function growInput() {
  const input = $('#chat-input')
  input.style.height = 'auto'
  const next = Math.min(input.scrollHeight, 176)
  input.style.height = `${Math.max(next, 48)}px`
}

function closeMenu() {
  $('#chat-menu').hidden = true
  $('#chat-context').setAttribute('aria-expanded', 'false')
}

function toggleMenu() {
  const menu = $('#chat-menu')
  if (!menu.hidden) {
    closeMenu()
    return
  }
  menu.replaceChildren()
  $$('.g-node').forEach((el) => {
    menu.append(menuButton(nodeLabel(el), { kind: 'agent', id: el.dataset.id, label: nodeLabel(el) }))
  })
  menu.append(menuButton('Last run', { kind: 'run', id: 'run', label: 'Last run' }))
  menu.append(menuButton('Memory', { kind: 'memory', id: 'memory', label: 'Memory' }))
  menu.hidden = false
  $('#chat-context').setAttribute('aria-expanded', 'true')
}

function menuButton(label, pin) {
  const button = document.createElement('button')
  button.type = 'button'
  button.setAttribute('role', 'menuitem')
  button.textContent = label
  button.addEventListener('click', () => {
    if (!draftPins.some((item) => item.kind === pin.kind && item.id === pin.id)) draftPins.push(pin)
    closeMenu()
    renderPins()
    $('#chat-input').focus()
  })
  return button
}

function send(raw) {
  const text = String(raw || '').trim()
  if (!text) return
  const thread = activeThread()
  if (!thread || thread.pending) return
  const pins = draftPins.slice()
  draftPins = []
  const harness = $('#chat-harness').value || 'grok'
  thread.messages.push({ role: 'user', text, pins, fresh: true })
  const plan = makePlan(text, pins)
  const assistant = {
    role: 'assistant',
    pending: true,
    status: plan.statusLine,
    harness,
    fresh: true,
    blocks: [],
    cards: [],
    historyStamp: null,
  }
  thread.messages.push(assistant)
  thread.pending = true
  $('#chat-input').value = ''
  growInput()
  closeMenu()
  chatRefresh()
  thread.timer = setTimeout(() => {
    thread.timer = null
    if (!thread.pending) return
    thread.pending = false
    const result = plan.apply()
    assistant.pending = false
    assistant.fresh = true
    assistant.blocks = result.blocks
    assistant.cards = result.cards
    assistant.historyStamp = result.historyStamp
    assistant.follows = result.follows || []
    chatRefresh()
  }, 400)
}

function stopActive() {
  const thread = activeThread()
  if (!thread || !thread.pending) return
  clearTimeout(thread.timer)
  thread.timer = null
  thread.pending = false
  const assistant = thread.messages[thread.messages.length - 1]
  if (assistant && assistant.role === 'assistant') {
    assistant.pending = false
    assistant.stopped = true
    assistant.blocks = [{ type: 'p', text: 'Stopped.' }]
    assistant.cards = []
    assistant.historyStamp = null
    assistant.follows = []
    assistant.fresh = true
  }
  chatRefresh()
}

function createChat() {
  const current = activeThread()
  if (current && !current.messages.length && !current.pending) {
    $('#chat-input').focus()
    return
  }
  const thread = { id: `c-${chatSeq}`, when: 'today', messages: [], pending: false }
  chatSeq += 1
  chats.unshift(thread)
  activeId = thread.id
  draftPins = []
  chatRefresh()
  $('#chat-input').focus()
}

function deleteThread(id) {
  const thread = threadById(id)
  if (thread && thread.timer) clearTimeout(thread.timer)
  chats = chats.filter((item) => item.id !== id)
  if (!chats.length) {
    chats = [{ id: `c-${chatSeq}`, when: 'today', messages: [], pending: false }]
    chatSeq += 1
  }
  if (!threadById(activeId)) activeId = chats[0].id
  chatRefresh()
}

function bindChat() {
  $('#chat-form').addEventListener('submit', (event) => {
    event.preventDefault()
    if ($('#chat-send').dataset.mode === 'stop') return
    send($('#chat-input').value)
  })
  $('#chat-send').addEventListener('click', () => {
    if ($('#chat-send').dataset.mode === 'stop') stopActive()
  })
  $('#chat-input').addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      send($('#chat-input').value)
    }
  })
  $('#chat-input').addEventListener('input', growInput)
  $('#chat-new').addEventListener('click', createChat)
  $('#chat-filter').addEventListener('input', renderThreads)
  $('#chat-context').addEventListener('click', (event) => {
    event.stopPropagation()
    toggleMenu()
  })
  document.addEventListener('click', (event) => {
    if ($('#chat-menu').hidden) return
    if (event.target.closest('#chat-menu') || event.target.closest('#chat-context')) return
    closeMenu()
  })
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || $('#chat-menu').hidden) return
    closeMenu()
    event.stopPropagation()
  }, true)
}

seedChats()
bindChat()
growInput()
chatRefresh()
