/* Click-through for the HTML prototype. No engine, no network. */
const SVG_NS = 'http://www.w3.org/2000/svg'
const NODE_W = 176
const NODE_H = 112

const state = {
  surface: 'graph',
  phase: 'finished',
  empty: false,
  node: null,
  edge: null,
  nodes: new Set(),
  edges: new Set(),
  zoom: 1,
  session: null,
  echo: {},
  replayFrom: null,
  transport: 'mock',
  live: null,
  timelineFocus: null,
  version: 7,
  memoryUnit: null,
  factQuery: '',
  memoryQuery: '',
  memZoom: 1,
  memPanX: 0,
  memPanY: 0,
}

let phaseBeforeReview = 'idle'
let seq = 1
let drag = null
let link = null
let marquee = null
let clip = null
let applying = false
const history = []
const future = []

const $ = (sel) => document.querySelector(sel)
const $$ = (sel) => Array.from(document.querySelectorAll(sel))

function nodeEl(id) {
  return document.querySelector(`.g-node[data-id="${CSS.escape(id)}"]`)
}

function names() {
  const map = {}
  $$('.g-node').forEach((el) => {
    map[el.dataset.id] = el.querySelector('.g-label').textContent
  })
  return map
}

function placeNodes() {
  $$('.g-node').forEach((el) => {
    el.style.left = `${el.dataset.x}px`
    el.style.top = `${el.dataset.y}px`
  })
}

function growWorld() {
  let maxX = 1160
  let maxY = 460
  $$('.g-node').forEach((el) => {
    maxX = Math.max(maxX, Number(el.dataset.x) + NODE_W + 48)
    maxY = Math.max(maxY, Number(el.dataset.y) + NODE_H + 48)
  })
  const world = $('#world')
  world.style.width = `${maxX}px`
  world.style.height = `${maxY}px`
  const sizer = $('#world-sizer')
  sizer.style.width = `${maxX * state.zoom}px`
  sizer.style.height = `${maxY * state.zoom}px`
  const svg = $('#edges')
  svg.setAttribute('width', String(maxX))
  svg.setAttribute('height', String(maxY))
  svg.setAttribute('viewBox', `0 0 ${maxX} ${maxY}`)
  svg.style.width = `${maxX}px`
  svg.style.height = `${maxY}px`
  return { maxX, maxY }
}

function anchors(source, target, offset) {
  const sx = Number(source.dataset.x)
  const sy = Number(source.dataset.y)
  const tx = Number(target.dataset.x)
  const ty = Number(target.dataset.y)
  const sw = source.offsetWidth || NODE_W
  const sh = source.offsetHeight || NODE_H
  const tw = target.offsetWidth || NODE_W
  const th = target.offsetHeight || NODE_H
  if (Math.abs(tx - sx) >= sw * 0.4) {
    if (tx >= sx) return [sx + sw, sy + sh / 2 + offset, tx, ty + th / 2 + offset, false]
    return [sx, sy + sh / 2 + offset, tx + tw, ty + th / 2 + offset, false]
  }
  if (ty >= sy) return [sx + sw / 2, sy + sh, tx + tw / 2, ty, true]
  return [sx + sw / 2, sy, tx + tw / 2, ty + th, true]
}

function curve(x1, y1, x2, y2) {
  const dx = x2 - x1
  const dy = y2 - y1
  const vertical = Math.abs(dy) > Math.abs(dx)
  const span = Math.abs(vertical ? dy : dx)
  const c = Math.max(12, span / 2)
  const dir = vertical ? (dy >= 0 ? 1 : -1) : (dx >= 0 ? 1 : -1)
  // A long run at card height would hide behind the agents in between, so it bows above them.
  const bow = !vertical && span > NODE_W + 40 ? -Math.max(96, span / 5) : 0
  if (vertical) return `M ${x1} ${y1} C ${x1} ${y1 + dir * c}, ${x2} ${y2 - dir * c}, ${x2} ${y2}`
  return `M ${x1} ${y1} C ${x1 + dir * c} ${y1 + bow}, ${x2 - dir * c} ${y2 + bow}, ${x2} ${y2}`
}

function worldPoint(event) {
  const rect = $('#world').getBoundingClientRect()
  return {
    x: (event.clientX - rect.left) / state.zoom,
    y: (event.clientY - rect.top) / state.zoom,
  }
}

function sideToward(node, x, y) {
  const sx = Number(node.dataset.x)
  const sy = Number(node.dataset.y)
  const sw = node.offsetWidth || NODE_W
  const sh = node.offsetHeight || NODE_H
  const cx = sx + sw / 2
  const cy = sy + sh / 2
  if (Math.abs(x - cx) >= Math.abs(y - cy)) return x >= cx ? [sx + sw, cy] : [sx, cy]
  return y >= cy ? [cx, sy + sh] : [cx, sy]
}

function drawEdges() {
  const { maxX, maxY } = growWorld()
  const svg = $('#edges')
  svg.replaceChildren()
  const defs = document.createElementNS(SVG_NS, 'defs')
  const marker = document.createElementNS(SVG_NS, 'marker')
  marker.setAttribute('id', 'arrow')
  marker.setAttribute('viewBox', '0 0 10 10')
  marker.setAttribute('refX', '9')
  marker.setAttribute('refY', '5')
  marker.setAttribute('markerWidth', '7')
  marker.setAttribute('markerHeight', '7')
  marker.setAttribute('orient', 'auto')
  const head = document.createElementNS(SVG_NS, 'path')
  head.setAttribute('d', 'M 0 0 L 10 5 L 0 10 z')
  head.setAttribute('fill', 'context-stroke')
  marker.append(head)
  defs.append(marker)
  svg.append(defs)
  const seen = {}
  ULTRA.edges.forEach((edge) => {
    const source = nodeEl(edge.source)
    const target = nodeEl(edge.target)
    if (!source || !target) return
    const key = `${edge.source}>${edge.target}`
    const index = seen[key] || 0
    seen[key] = index + 1
    const [x1, y1, x2, y2] = anchors(source, target, index * 28)
    const d = curve(x1, y1, x2, y2)
    const hit = document.createElementNS(SVG_NS, 'path')
    hit.setAttribute('d', d)
    hit.setAttribute('class', 'edge-hit')
    hit.dataset.edge = edge.id
    const line = document.createElementNS(SVG_NS, 'path')
    line.setAttribute('d', d)
    line.setAttribute('class', state.edges.has(edge.id) ? 'edge-line selected' : 'edge-line')
    line.setAttribute('marker-end', 'url(#arrow)')
    svg.append(hit, line)
  })
  paintLink()
  drawMinimap(maxX, maxY)
}

function paintLink() {
  document.querySelector('#link-preview')?.remove()
  if (!link) return
  const source = nodeEl(link.id)
  if (!source) return
  const [x1, y1] = sideToward(source, link.x, link.y)
  let x2 = link.x
  let y2 = link.y
  if (link.target) {
    const target = nodeEl(link.target)
    ;[x2, y2] = sideToward(target, x1, y1)
  }
  const line = document.createElementNS(SVG_NS, 'path')
  line.id = 'link-preview'
  line.setAttribute('d', curve(x1, y1, x2, y2))
  line.setAttribute('class', 'edge-line preview')
  line.setAttribute('marker-end', 'url(#arrow)')
  $('#edges').append(line)
}

function graphSnapshot() {
  return {
    seq,
    dom: $$('.g-node').map((el) => ({
      id: el.dataset.id,
      agent: el.dataset.agent || '',
      md: el.dataset.md || '',
      x: el.dataset.x,
      y: el.dataset.y,
      label: el.querySelector('.g-label').textContent,
      purpose: el.querySelector('.g-purpose').textContent,
      file: el.querySelector('.g-file').textContent,
    })),
    nodes: structuredClone(ULTRA.nodes),
    edges: structuredClone(ULTRA.edges),
    order: ULTRA.order.slice(),
    attach: structuredClone(ULTRA.attach),
    compiled: structuredClone(ULTRA.compiled),
    library: structuredClone(ULTRA.library),
    selection: { nodes: [...state.nodes], edges: [...state.edges] },
  }
}

function pushHistory() {
  if (applying) return
  history.push(graphSnapshot())
  if (history.length > 80) history.shift()
  future.length = 0
}

function restore(snap) {
  applying = true
  cancelLink()
  $$('.g-node').forEach((el) => el.remove())
  snap.dom.forEach((item) => {
    const el = $('#tpl-node').content.firstElementChild.cloneNode(true)
    el.dataset.id = item.id
    el.dataset.agent = item.agent
    el.dataset.md = item.md
    el.dataset.x = item.x
    el.dataset.y = item.y
    el.querySelector('.g-label').textContent = item.label
    el.querySelector('.g-agent').textContent = item.agent
    el.querySelector('.g-purpose').textContent = item.purpose
    el.querySelector('.g-file').textContent = item.file
    $('#world').append(el)
  })
  ULTRA.nodes = structuredClone(snap.nodes)
  ULTRA.edges = structuredClone(snap.edges)
  ULTRA.order = snap.order.slice()
  ULTRA.attach = structuredClone(snap.attach)
  ULTRA.compiled = structuredClone(snap.compiled)
  if (snap.library) {
    ULTRA.library = structuredClone(snap.library)
    if (!$('#files-panel').hidden) renderFilesPanel()
    if (!$('#file-window').hidden) {
      const path = $('#window-path').textContent
      const item = ULTRA.library.find((entry) => entry.path === path)
      $('#window-text').textContent = item ? item.text : '(this file is not in the project)'
    }
  }
  seq = snap.seq
  placeNodes()
  applyStatuses()
  updateCount()
  setEmpty(snap.dom.length === 0)
  selectSets(new Set(snap.selection.nodes), new Set(snap.selection.edges))
  applying = false
}

function undo() {
  if (!history.length || applying) return
  future.push(graphSnapshot())
  restore(history.pop())
}

function redo() {
  if (!future.length || applying) return
  history.push(graphSnapshot())
  restore(future.pop())
}

function hasSelection() {
  return state.nodes.size > 0 || state.edges.size > 0
}

function removeSelection() {
  if (!hasSelection()) return
  pushHistory()
  const dropNodes = new Set(state.nodes)
  const dropEdges = new Set(state.edges)
  dropNodes.forEach((id) => {
    nodeEl(id)?.remove()
    delete ULTRA.nodes[id]
    delete ULTRA.attach[id]
    delete ULTRA.compiled[id]
    ULTRA.order = ULTRA.order.filter((item) => item !== id)
  })
  ULTRA.edges = ULTRA.edges.filter((edge) => !dropEdges.has(edge.id) && !dropNodes.has(edge.source) && !dropNodes.has(edge.target))
  updateCount()
  if ($$('.g-node').length === 0) setEmpty(true)
  select(null, null)
}

function connectAgents(source, target) {
  if (!source || !target || source === target) return
  const existing = ULTRA.edges.find((edge) => edge.source === source && edge.target === target)
  if (existing) {
    select(null, existing.id)
    return
  }
  pushHistory()
  const edge = { id: `edge-new-${seq}`, source, target }
  seq += 1
  ULTRA.edges.push(edge)
  select(null, edge.id)
}

function beginLink(node, event) {
  const point = worldPoint(event)
  link = { id: node.dataset.id, x: point.x, y: point.y, target: null }
  document.body.classList.add('is-linking')
  select(node.dataset.id, null)
  paintLink()
}

function moveLink(event) {
  if (!link) return
  const point = worldPoint(event)
  link.x = point.x
  link.y = point.y
  const under = document.elementFromPoint(event.clientX, event.clientY)?.closest('.g-node')
  link.target = under && under.dataset.id !== link.id ? under.dataset.id : null
  $$('.g-node').forEach((el) => el.classList.toggle('link-target', el.dataset.id === link.target))
  paintLink()
}

function cancelLink() {
  if (!link) return
  link = null
  document.body.classList.remove('is-linking')
  $$('.g-node').forEach((el) => el.classList.remove('link-target'))
  document.querySelector('#link-preview')?.remove()
}

function endLink() {
  if (!link) return
  const source = link.id
  const target = link.target
  cancelLink()
  connectAgents(source, target)
}

function captureSelection() {
  const ids = [...state.nodes]
  if (!ids.length) return null
  const idSet = new Set(ids)
  return {
    nodes: ids.map((id) => {
      const el = nodeEl(id)
      return {
        agent: el.dataset.agent || 'zcode',
        md: el.dataset.md || '',
        x: Number(el.dataset.x),
        y: Number(el.dataset.y),
        label: el.querySelector('.g-label').textContent,
        purpose: el.querySelector('.g-purpose').textContent,
        file: el.querySelector('.g-file').textContent,
        meta: structuredClone(ULTRA.nodes[id] || {}),
        attach: ULTRA.attach[id] ? structuredClone(ULTRA.attach[id]) : null,
        compiled: ULTRA.compiled[id] || '',
      }
    }),
    edges: ULTRA.edges
      .filter((edge) => idSet.has(edge.source) && idSet.has(edge.target))
      .map((edge) => ({ source: ids.indexOf(edge.source), target: ids.indexOf(edge.target) })),
  }
}

function pasteBundle(bundle) {
  if (!bundle?.nodes.length) return
  pushHistory()
  setEmpty(false)
  const map = []
  bundle.nodes.forEach((item) => {
    const id = `node-new-${seq}`
    seq += 1
    map.push(id)
    const el = $('#tpl-node').content.firstElementChild.cloneNode(true)
    el.dataset.id = id
    el.dataset.agent = item.agent
    el.dataset.md = item.md
    el.dataset.x = String(item.x + 32)
    el.dataset.y = String(item.y + 32)
    el.querySelector('.g-label').textContent = item.label
    el.querySelector('.g-agent').textContent = item.agent
    el.querySelector('.g-purpose').textContent = item.purpose
    el.querySelector('.g-file').textContent = item.file
    $('#world').append(el)
    ULTRA.nodes[id] = structuredClone(item.meta)
    ULTRA.nodes[id].md = item.md
    ULTRA.nodes[id].purpose = item.purpose
    if (item.attach) ULTRA.attach[id] = structuredClone(item.attach)
    if (item.compiled) ULTRA.compiled[id] = item.compiled
    ULTRA.order.push(id)
    item.x += 32
    item.y += 32
  })
  const edgeIds = []
  bundle.edges.forEach((edge) => {
    const id = `edge-new-${seq}`
    seq += 1
    ULTRA.edges.push({ id, source: map[edge.source], target: map[edge.target] })
    edgeIds.push(id)
  })
  placeNodes()
  applyStatuses()
  updateCount()
  selectSets(new Set(map), new Set(edgeIds))
}

function marqueeRect() {
  const x = Math.min(marquee.x, marquee.px)
  const y = Math.min(marquee.y, marquee.py)
  return { x, y, w: Math.abs(marquee.px - marquee.x), h: Math.abs(marquee.py - marquee.y) }
}

function paintMarquee() {
  const box = $('#marquee')
  const rect = marqueeRect()
  box.hidden = false
  box.style.left = `${rect.x}px`
  box.style.top = `${rect.y}px`
  box.style.width = `${rect.w}px`
  box.style.height = `${rect.h}px`
}

function beginMarquee(event) {
  const point = worldPoint(event)
  marquee = { x: point.x, y: point.y, px: point.x, py: point.y }
  paintMarquee()
  if (event.isTrusted) {
    try { $('#world').setPointerCapture(event.pointerId) } catch { /* pointer already released */ }
  }
}

function finishMarquee() {
  const rect = marqueeRect()
  marquee = null
  $('#marquee').hidden = true
  const nodes = new Set()
  $$('.g-node').forEach((el) => {
    const x = Number(el.dataset.x)
    const y = Number(el.dataset.y)
    const w = el.offsetWidth || NODE_W
    const h = el.offsetHeight || NODE_H
    const hit = x < rect.x + rect.w && x + w > rect.x && y < rect.y + rect.h && y + h > rect.y
    if (hit) nodes.add(el.dataset.id)
  })
  const edges = new Set(ULTRA.edges.filter((edge) => nodes.has(edge.source) && nodes.has(edge.target)).map((edge) => edge.id))
  selectSets(nodes, edges)
}

function isTyping(node) {
  if (!node || node === window || node === document || node === document.body) return false
  const tag = node.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || node.isContentEditable
}

function keyBlocked(event) {
  const filesOpen = !$('#files-panel').hidden || !$('#file-window').hidden
  return isTyping(event.target) || isTyping(document.activeElement) || state.phase === 'review' || !$('#palette').hidden || filesOpen
}

function drawMinimap(maxX, maxY) {
  const svg = $('#minimap')
  svg.replaceChildren()
  if (state.empty) return
  const sx = 140 / maxX
  const sy = 72 / maxY
  $$('.g-node').forEach((el) => {
    const rect = document.createElementNS(SVG_NS, 'rect')
    rect.setAttribute('x', String(Number(el.dataset.x) * sx))
    rect.setAttribute('y', String(Number(el.dataset.y) * sy))
    rect.setAttribute('width', String(NODE_W * sx))
    rect.setAttribute('height', String(NODE_H * sy))
    rect.setAttribute('rx', '1.5')
    rect.setAttribute('fill', state.nodes.has(el.dataset.id) ? 'var(--accent)' : 'var(--muted)')
    svg.append(rect)
  })
}

function updateCount() {
  const count = $$('.g-node').length
  $('#graph-count').textContent = `${count} agent${count === 1 ? '' : 's'}`
}

function fillModels(agent, current) {
  const select = $('#insp-model')
  select.replaceChildren()
  const harness = document.createElement('option')
  harness.value = ''
  harness.textContent = '(harness default)'
  select.append(harness)
  ;(ULTRA.models[agent] || []).forEach((id) => {
    const option = document.createElement('option')
    option.value = id
    option.textContent = id
    select.append(option)
  })
  select.value = current || ''
}

function fillNode(id) {
  const el = nodeEl(id)
  const meta = ULTRA.nodes[id] || {}
  const agent = el.dataset.agent || 'zcode'
  $('#insp-title').textContent = el.querySelector('.g-label').textContent
  $('#insp-kind').textContent = agent
  $('#insp-agent').value = agent
  fillModels(agent, meta.model)
  $('#insp-md').textContent = el.dataset.md || meta.md || ''
  $('#insp-purpose').textContent = el.querySelector('.g-purpose')?.textContent || meta.purpose || ''
  const roster = $('#insp-roster')
  roster.replaceChildren()
  $$('.g-node').forEach((other) => {
    if (other.dataset.id === id) return
    const chip = document.createElement('span')
    chip.className = 'chip'
    const file = other.dataset.md ? ` · ${other.dataset.md}` : ''
    chip.textContent = `${other.querySelector('.g-label').textContent}${file}`
    roster.append(chip)
  })
  const wire = $('#insp-wire-target')
  wire.replaceChildren()
  $$('.g-node').forEach((other) => {
    if (other.dataset.id === id) return
    const option = document.createElement('option')
    option.value = other.dataset.id
    option.textContent = other.querySelector('.g-label').textContent
    wire.append(option)
  })
}

function fillEdge(id) {
  const edge = ULTRA.edges.find((item) => item.id === id)
  if (!edge) return
  const label = names()
  $('#edge-title').textContent = 'In the flow'
  $('#edge-ends').textContent = `${label[edge.source] || edge.source} → ${label[edge.target] || edge.target}`
}

function selectSets(nodes, edges) {
  state.nodes = new Set(nodes)
  state.edges = new Set(edges)
  const nodeList = [...state.nodes]
  const edgeList = [...state.edges]
  const onlyNode = nodeList.length === 1 && edgeList.length === 0
  const onlyEdge = edgeList.length === 1 && nodeList.length === 0
  state.node = onlyNode ? nodeList[0] : null
  state.edge = onlyEdge ? edgeList[0] : null
  $$('.g-node').forEach((el) => el.classList.toggle('selected', state.nodes.has(el.dataset.id)))
  const count = nodeList.length + edgeList.length
  $('#inspector-empty').hidden = count > 0
  $('#inspector-node').hidden = !onlyNode
  $('#inspector-edge').hidden = !onlyEdge
  $('#inspector-multi').hidden = count < 2
  if (count >= 2) {
    const agents = `${nodeList.length} agent${nodeList.length === 1 ? '' : 's'}`
    const connections = `${edgeList.length} connection${edgeList.length === 1 ? '' : 's'}`
    $('#multi-count').textContent = `${agents} · ${connections}`
  }
  if (onlyNode) fillNode(state.node)
  if (onlyEdge) fillEdge(state.edge)
  drawEdges()
}

function select(nodeId, edgeId) {
  selectSets(new Set(nodeId ? [nodeId] : []), new Set(edgeId ? [edgeId] : []))
}

function setEmpty(on) {
  state.empty = on
  $('#world').hidden = on
  $('#graph-empty').hidden = !on
  $('#proto-empty').setAttribute('aria-pressed', String(on))
  drawMinimap(1160, 460)
}

function agentsInOrder() {
  const seen = new Set()
  const ids = []
  ULTRA.order.forEach((id) => {
    if (nodeEl(id)) {
      ids.push(id)
      seen.add(id)
    }
  })
  $$('.g-node').forEach((el) => {
    if (!seen.has(el.dataset.id)) ids.push(el.dataset.id)
  })
  return ids
}

function statusWord(status) {
  return {
    ok: 'done',
    running: 'waiting',
    failed: 'failed',
    skipped: 'did not run',
    killed: 'stopped',
    queued: 'has not started',
  }[status] || status
}

function handoffText(id, status, custom) {
  if (custom && custom[id]) return custom[id]
  if (status === 'skipped') return { sentence: 'did not run', body: 'This agent did not run.' }
  if (status === 'queued') return { sentence: 'has not started', body: 'Has not started.' }
  if (status === 'killed') return { sentence: 'operator stopped the run', body: 'The operator stopped the run.' }
  if (status === 'running') return { sentence: 'waiting', body: 'This harness is waiting.' }
  return ULTRA.handoff[id] || { sentence: 'waiting', body: 'This harness is waiting.' }
}

function fixtureRows(phase) {
  const info = ULTRA.phases[phase]
  if (!info || phase === 'idle' || phase === 'review') return []
  return agentsInOrder().map((id) => {
    const status = info.nodes[id] || 'queued'
    const text = handoffText(id, status, info.left)
    return { id, status, sentence: text.sentence, body: text.body }
  })
}

function withReplay(rows) {
  if (!state.replayFrom) return rows
  const index = rows.findIndex((row) => row.id === state.replayFrom)
  if (index < 0) return rows
  return rows.map((row, i) => {
    if (i < index) {
      if (row.status === 'queued' || row.status === 'running') {
        const text = handoffText(row.id, 'ok')
        return { id: row.id, status: 'ok', sentence: text.sentence, body: text.body }
      }
      return row
    }
    if (i === index) {
      return {
        id: row.id,
        status: 'running',
        sentence: 'waiting',
        body: 'Replay is waiting on this agent. Later agents have not started.',
      }
    }
    return { id: row.id, status: 'queued', sentence: 'has not started', body: 'Has not started.' }
  })
}

function liveRows() {
  const live = state.live
  if (!live) return []
  return live.order.filter((id) => nodeEl(id)).map((id) => {
    const index = live.order.indexOf(id)
    if (live.killed === id) {
      const text = handoffText(id, 'killed')
      return { id, status: 'killed', sentence: text.sentence, body: text.body }
    }
    if (live.done[id]) {
      const text = handoffText(id, 'ok')
      return { id, status: 'ok', sentence: text.sentence, body: text.body }
    }
    if (live.at === index) {
      return {
        id,
        status: 'running',
        sentence: 'waiting',
        body: 'This harness is waiting. Quit it with /exit to complete the agent.',
      }
    }
    return { id, status: 'queued', sentence: 'has not started', body: 'Has not started.' }
  })
}

function runRows() {
  if (state.transport === 'live' && state.live) return liveRows()
  return withReplay(fixtureRows(state.phase))
}

function transcriptLines(row) {
  const base = (ULTRA.transcripts[row.id] || [`$ ${agentFile(row.id)}`]).slice()
  const echoed = (state.echo[row.id] || []).map((line) => `› ${line}`)
  if (row.status === 'running') return base.slice(0, 1).concat(echoed, ['▌ waiting — answer the harness here'])
  if (row.status === 'killed') return base.slice(0, 1).concat(echoed, ['operator stopped the run'])
  if (row.status === 'ok' || row.status === 'failed') return base.concat(echoed, [row.sentence])
  return base.concat(echoed)
}

function agentFile(id) {
  const el = nodeEl(id)
  return el ? el.dataset.md || id : id
}

function applyStatuses() {
  const rows = runRows()
  const map = {}
  rows.forEach((row) => { map[row.id] = row.status })
  $$('.g-node').forEach((el) => {
    el.querySelector('.pip').dataset.status = map[el.dataset.id] || 'idle'
  })
  renderTimeline(rows)
  renderExecution(rows)
}

function renderTimeline(rows = runRows()) {
  const info = ULTRA.phases[state.phase] || { headline: '' }
  const label = names()
  $('#tl-headline').textContent = info.headline
  const chips = $('#tl-chips')
  chips.replaceChildren()
  rows.forEach((row) => {
    const chip = document.createElement('span')
    chip.className = 'chip'
    chip.dataset.status = row.status
    chip.textContent = `${label[row.id] || row.id} · ${statusWord(row.status)}`
    chips.append(chip)
  })
  $('#tl-empty').hidden = rows.length > 0
  $('#tl-empty').textContent = state.phase === 'review'
    ? 'Waiting for review.'
    : 'No run yet. Press Run to review the agents, then confirm.'
  $('#handoff').hidden = rows.length === 0
  $('#tl-count').textContent = `${rows.length} agent${rows.length === 1 ? '' : 's'}`
  if (rows.length && !rows.some((row) => row.id === state.timelineFocus)) {
    const picked = rows.find((row) => row.status === 'running')
      || rows.find((row) => row.status === 'failed')
      || rows.find((row) => row.status === 'skipped')
      || rows[0]
    state.timelineFocus = picked.id
  }
  const list = $('#tl-list')
  list.replaceChildren()
  rows.forEach((row) => {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'handoff-row'
    button.dataset.id = row.id
    button.classList.toggle('on', row.id === state.timelineFocus)
    const name = document.createElement('strong')
    name.textContent = label[row.id] || row.id
    const sentence = document.createElement('span')
    sentence.className = 'sentence'
    sentence.textContent = row.sentence
    const file = document.createElement('span')
    file.className = 'file'
    const el = nodeEl(row.id)
    file.textContent = `${agentFile(row.id)} · ${el ? el.dataset.agent : ''}`
    button.append(name, sentence, file)
    list.append(button)
  })
  const focus = rows.find((row) => row.id === state.timelineFocus)
  if (focus) {
    const el = nodeEl(focus.id)
    $('#tl-detail-title').textContent = label[focus.id] || focus.id
    $('#tl-detail-meta').textContent = `${agentFile(focus.id)} · ${el ? el.dataset.agent : ''} · ${statusWord(focus.status)}`
    $('#tl-detail-sentence').textContent = focus.sentence
    $('#tl-detail-body').textContent = focus.body
  }
  const select = $('#replay-from')
  const current = state.replayFrom || select.value
  select.replaceChildren()
  agentsInOrder().forEach((id) => {
    const option = document.createElement('option')
    option.value = id
    option.textContent = label[id] || id
    select.append(option)
  })
  if (current && Array.from(select.options).some((option) => option.value === current)) select.value = current
  const live = state.transport === 'live'
  const canReplay = !live && state.phase !== 'idle' && state.phase !== 'review'
  select.disabled = !canReplay
  $('#replay-go').disabled = !canReplay
  if (live) $('#replay-note').textContent = 'A live run has no checkpoint to restart from.'
  else if (state.replayFrom) {
    const name = label[state.replayFrom] || state.replayFrom
    $('#replay-note').textContent = `Replaying from ${name}. Agents after ${name} have not started.`
  } else $('#replay-note').textContent = 'Mock fixture only. A live run has no checkpoint to restart from.'
}

function renderExecution(rows = runRows()) {
  const sessions = rows.filter((row) => row.status !== 'queued' && row.status !== 'skipped')
  $('#exec-empty').hidden = sessions.length > 0
  $('#exec-live').hidden = sessions.length === 0
  $('#rail-execution').classList.toggle('has-live', rows.some((row) => row.status === 'running'))
  const tabs = $('#session-tabs')
  tabs.replaceChildren()
  if (!sessions.length) return
  if (!sessions.some((session) => session.id === state.session)) {
    const waiting = sessions.find((session) => session.status === 'running')
    state.session = (waiting || sessions[0]).id
  }
  const label = names()
  sessions.forEach((session) => {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'btn'
    button.setAttribute('aria-pressed', String(session.id === state.session))
    const el = nodeEl(session.id)
    button.textContent = `${label[session.id] || session.id} · ${el ? el.dataset.agent : ''} · ${statusWord(session.status)}`
    button.addEventListener('click', () => {
      state.session = session.id
      renderExecution(rows)
    })
    tabs.append(button)
  })
  const current = sessions.find((session) => session.id === state.session)
  const waiting = current && current.status === 'running'
  $('#term-form').hidden = !waiting
  $('#term-note').textContent = waiting
    ? (state.transport === 'live'
      ? 'Quit with /exit to complete this agent.'
      : 'This mock is playing the fixture. /exit completes a live harness.')
    : 'This transcript is kept. The agent is not waiting.'
  $('#term').textContent = current ? transcriptLines(current).join('\n') : ''
}

function renderReview() {
  const title = `Run review — ${ULTRA.file} · v${ULTRA.graphVersion}`
  $('#review-title').textContent = title
  const host = $('#review-agents')
  host.replaceChildren()
  agentsInOrder().forEach((id) => {
    const el = nodeEl(id)
    const line = document.createElement('p')
    line.className = 'mono'
    line.textContent = `${el.querySelector('.g-label').textContent} · ${el.dataset.md} · ${el.dataset.agent}`
    const purpose = document.createElement('p')
    purpose.className = 'meta'
    purpose.textContent = el.querySelector('.g-purpose').textContent
    host.append(line, purpose)
  })
  if (!host.childElementCount) {
    const empty = document.createElement('p')
    empty.className = 'meta'
    empty.textContent = 'The canvas has no agents.'
    host.append(empty)
  }
  syncReview()
}

function setPhase(phase, options = {}) {
  const enteredReview = phase === 'review' && state.phase !== 'review'
  state.phase = phase
  state.replayFrom = null
  if (!options.keepTransport) {
    state.transport = 'mock'
    state.live = null
    state.echo = {}
    state.timelineFocus = null
  }
  $$('.proto [data-phase]').forEach((button) => {
    button.setAttribute('aria-pressed', String(button.dataset.phase === phase))
  })
  const run = $('#run-btn')
  run.classList.toggle('stop', phase === 'running')
  run.textContent = phase === 'running' ? 'Stop' : phase === 'review' ? 'Review' : 'Run'
  $('#review').hidden = phase !== 'review'
  if (enteredReview) $('#review-approve').checked = false
  applyStatuses()
  if (state.phase === 'review') renderReview()
  if (state.edge) fillEdge(state.edge)
  if (typeof chatRefresh === 'function') chatRefresh()
}

function syncReview() {
  const live = $('#transport-live').getAttribute('aria-pressed') === 'true'
  $('#review-mode').textContent = live ? 'Live' : 'Mock'
  $('#review-mode-copy').textContent = live
    ? 'This opens the harness terminals. The run does not finish on its own.'
    : 'This plays the fixture.'
  const count = agentsInOrder().length
  const approved = $('#review-approve').checked
  const confirm = $('#review-confirm')
  const hint = $('#review-hint')
  confirm.textContent = count === 1 ? 'Run 1 agent' : `Run ${count} agents`
  if (!count) {
    confirm.disabled = true
    hint.textContent = 'Add an agent before running.'
  } else if (!approved) {
    confirm.disabled = true
    hint.textContent = 'approve the reviewed run to enable Run'
  } else {
    confirm.disabled = false
    hint.textContent = ''
  }
}

function openReview() {
  if (state.phase !== 'review') phaseBeforeReview = state.phase
  go('graph')
  setPhase('review')
}

function cancelReview() {
  if (state.phase !== 'review') return
  setPhase(phaseBeforeReview === 'review' ? 'idle' : phaseBeforeReview)
}

function go(surface) {
  state.surface = surface
  $$('.rail [data-surface]').forEach((button) => {
    if (button.dataset.surface === surface) button.setAttribute('aria-current', 'true')
    else button.removeAttribute('aria-current')
  })
  $$('[data-surface-panel]').forEach((panel) => {
    panel.hidden = panel.dataset.surfacePanel !== surface
  })
  closePalette()
  if (typeof chatOnShow === 'function') chatOnShow(surface)
}

function applyTheme(choice) {
  document.documentElement.dataset.themeChoice = choice
  const prefersDark = matchMedia('(prefers-color-scheme: dark)').matches
  document.documentElement.dataset.theme = choice === 'dark' || (choice === 'auto' && prefersDark) ? 'dark' : 'light'
  $$('[data-theme-choice]').forEach((button) => {
    button.setAttribute('aria-pressed', String(button.dataset.themeChoice === choice))
  })
}

function openPalette() {
  $('#palette').hidden = false
  $('#palette-input').value = ''
  filterPalette('')
  $('#palette-input').focus()
}

function closePalette() {
  $('#palette').hidden = true
}

function filterPalette(query) {
  const needle = query.trim().toLowerCase()
  $$('#palette-list li').forEach((item) => {
    item.hidden = needle !== '' && !item.textContent.toLowerCase().includes(needle)
  })
}

function markdownTokens(text) {
  return Math.max(1, Math.round(text.length / 4))
}

function readPaths(text) {
  const start = text.search(/^## Reads\s*$/m)
  if (start < 0) return []
  const paths = []
  for (const line of text.slice(start).split('\n').slice(1)) {
    if (/^## /.test(line)) break
    const found = line.match(/^-\s+(\S+)/)
    if (found) paths.push(found[1])
  }
  return paths
}

function linkedFiles() {
  return (ULTRA.studio.reads || []).map((path) => {
    const item = ULTRA.library.find((entry) => entry.path === path)
    return item || { path, tokens: 0, text: '(this file is not in the project)' }
  })
}

function agentDocument() {
  const prose = $('#editor').value.replace(/\s*$/, '')
  const reads = ULTRA.studio.reads || []
  if (!reads.length) return `${prose}\n`
  return `${prose}\n\n## Reads\n${reads.map((path) => `- ${path}`).join('\n')}\n`
}

function loadAgent(text) {
  ULTRA.studio.reads = readPaths(text)
  const start = text.search(/^## Reads\s*$/m)
  const prose = (start < 0 ? text : text.slice(0, start)).replace(/\s*$/, '')
  $('#editor').value = prose.length ? `${prose}\n` : ''
  renderLinks()
}

function renderMeter() {
  const total = markdownTokens(agentDocument()) + linkedFiles().reduce((sum, item) => sum + item.tokens, 0)
  $('#meter-label').textContent = `${total.toLocaleString('en-US')} tok`
}

function memoryNames() {
  return (ULTRA.studio.memory || []).map((item) => item.name).join(', ')
}

function renderHarnessSees() {
  const target = ULTRA.studio.editing || 'agent.md'
  const files = (ULTRA.studio.reads || []).join(', ') || 'no files yet'
  $('#harness-sees').textContent = `Editing ${target}. Knows agent.md, ${files}, and memory (${memoryNames()}).`
  $('#harness-memory').textContent = `Memory in view: ${memoryNames()}`
  $('#harness-line').placeholder = `Edit ${target}…`
  $('#edit-agent').hidden = target === 'agent.md'
}

function renderLinks() {
  const row = $('#agent-links')
  row.replaceChildren()
  const reads = ULTRA.studio.reads || []
  if (!reads.length) {
    const note = document.createElement('span')
    note.className = 'meta'
    note.textContent = 'No files on this agent yet. Open Files to add one.'
    row.append(note)
    return
  }
  reads.forEach((path) => {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'file-link'
    button.textContent = path
    button.addEventListener('click', () => openFileWindow(path))
    row.append(button)
  })
}

function fileByPath(path) {
  return ULTRA.library.find((item) => item.path === path) || null
}

function renderFilesPanel() {
  const list = $('#files-list')
  list.replaceChildren()
  if (!ULTRA.studio.panel || !fileByPath(ULTRA.studio.panel)) {
    ULTRA.studio.panel = ULTRA.library[0]?.path || ''
  }
  ULTRA.library.forEach((item) => {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'file'
    button.textContent = item.path
    button.setAttribute('aria-pressed', String(item.path === ULTRA.studio.panel))
    button.addEventListener('click', () => {
      ULTRA.studio.panel = item.path
      renderFilesPanel()
    })
    list.append(button)
  })
  const item = fileByPath(ULTRA.studio.panel)
  $('#files-title').textContent = item ? item.path : 'Files'
  $('#files-text').textContent = item ? item.text : ''
  const onAgent = item && (ULTRA.studio.reads || []).includes(item.path)
  const add = $('#files-add')
  add.disabled = !item || onAgent || $('#editor').readOnly
  add.textContent = onAgent ? 'On this agent' : 'Add to agent'
}

function openFilesPanel() {
  renderFilesPanel()
  $('#files-panel').hidden = false
}

function closeFilesPanel() {
  $('#files-panel').hidden = true
}

function openFileWindow(path, note) {
  const item = fileByPath(path)
  $('#window-path').textContent = path
  $('#window-text').textContent = item ? item.text : '(this file is not in the project)'
  $('#window-edit').hidden = false
  $('#window-edit').dataset.path = path
  $('#window-note').textContent = note || 'This link is in agent.md.'
  $('#file-window').hidden = false
}

function openFinalForm() {
  const parts = [$('#editor').value.trim()]
  linkedFiles().forEach((item) => {
    parts.push(`---\n${item.path}\n\n${item.text.trim()}`)
  })
  $('#window-path').textContent = 'Final form'
  $('#window-text').textContent = parts.join('\n\n')
  $('#window-edit').hidden = true
  $('#window-note').textContent = 'agent.md, then each file it links.'
  $('#file-window').hidden = false
  ULTRA.studio.bundle = $('#window-text').textContent
}

function closeFileWindow() {
  $('#file-window').hidden = true
}

function addToAgent(path) {
  if ($('#editor').readOnly || !path) return
  if (!(ULTRA.studio.reads || []).includes(path)) ULTRA.studio.reads.push(path)
  const meta = ULTRA.studio.versions[state.version]
  if (meta && meta.label === 'draft') meta.text = agentDocument()
  renderLinks()
  renderMeter()
  renderHarnessSees()
  renderFilesPanel()
}

function editWithHarness(path) {
  ULTRA.studio.editing = path
  closeFilesPanel()
  closeFileWindow()
  renderHarnessSees()
  $('#harness-line').focus()
}

function renderHarnessLog() {
  const log = $('#harness-log')
  log.replaceChildren()
  ULTRA.studio.messages.forEach((message) => {
    const block = document.createElement('article')
    block.className = 'harness-msg'
    const who = document.createElement('div')
    who.className = 'who'
    who.textContent = message.role === 'operator' ? 'You' : message.harness
    const body = document.createElement('p')
    body.textContent = message.text
    block.append(who, body)
    log.append(block)
  })
  log.scrollTop = log.scrollHeight
}

function filePathFromName(raw) {
  const name = raw.trim()
  if (!name) return ''
  if (name.includes('/')) return name.endsWith('.md') ? name : `${name}.md`
  const base = name.replace(/\.md$/, '')
  return `skills/${base}.md`
}

function addLibraryFile(path, text) {
  if (!ULTRA.library.some((item) => item.path === path)) {
    ULTRA.library.unshift({
      path,
      tokens: Math.max(80, Math.round(text.length / 4)),
      source: 'added here',
      text,
    })
  }
  ULTRA.studio.panel = path
}

function applyHarnessEdit(instruction) {
  const harness = $('#studio-harness').value
  ULTRA.studio.harness = harness
  ULTRA.studio.messages.push({ role: 'operator', text: instruction })
  const editor = $('#editor')
  const meta = ULTRA.studio.versions[state.version]
  if (editor.readOnly) {
    ULTRA.studio.messages.push({
      role: 'harness',
      harness,
      text: `v${state.version} is ${meta.label}. The draft is the file I can write.`,
    })
    renderHarnessLog()
    return
  }
  const target = ULTRA.studio.editing || 'agent.md'
  const memory = memoryNames()
  const others = (ULTRA.studio.reads || []).filter((path) => path !== target)
  const known = [`agent.md`, ...others, `memory (${memory})`].join(', ')
  let note = `Edited ${target}. Used ${known}.`
  if (target === 'agent.md') {
    const before = editor.value
    let next = before
    if (before.includes('retry the render.')) next = before.replace('retry the render.', 'retry the render once.')
    else if (before.includes('retry the render once.')) next = before.replace('retry the render once.', `retry the render once — ${instruction}`)
    else next = `${before.replace(/\s*$/, '')}\n\n${instruction}\n`
    editor.value = next
  } else {
    const item = fileByPath(target)
    if (item) {
      item.text = `${item.text.replace(/\s*$/, '')}\n\nFor this agent: ${instruction}\n`
      item.tokens = markdownTokens(item.text)
      if (!$('#file-window').hidden && $('#window-path').textContent === target) $('#window-text').textContent = item.text
    }
  }
  if (meta && meta.label === 'draft') meta.text = agentDocument()
  const lines = agentDocument().split('\n').length
  $('#editor-stat').textContent = `agent.md · v${state.version} · ${lines} lines · ${meta?.label || 'draft'}`
  ULTRA.studio.messages.push({ role: 'harness', harness, text: note })
  renderHarnessLog()
  renderLinks()
  renderMeter()
  if (!$('#files-panel').hidden) renderFilesPanel()
}

function showVersion(version) {
  const current = ULTRA.studio.versions[state.version]
  if (current && current.label === 'draft') current.text = agentDocument()
  state.version = version
  const meta = ULTRA.studio.versions[version]
  const editor = $('#editor')
  loadAgent(meta.text)
  editor.readOnly = meta.label !== 'draft'
  const lines = meta.text.split('\n').length
  $('#editor-stat').textContent = `agent.md · v${version} · ${lines} lines · ${meta.label}`
  const pill = $('#version-pill')
  pill.textContent = `v${version} · ${meta.label}`
  pill.className = `pill ${meta.label === 'draft' ? 'yellow' : meta.label === 'frozen' ? 'green' : ''}`
  $$('[data-version]').forEach((button) => {
    button.setAttribute('aria-pressed', String(Number(button.dataset.version) === version))
  })
  $('#publish-btn').disabled = meta.label !== 'draft'
  const next = Math.max(...Object.keys(ULTRA.studio.versions).map(Number)) + 1
  $('#publish-btn').textContent = `Publish → v${next}`
  renderMeter()
  renderHarnessSees()
}

function addNode() {
  pushHistory()
  setEmpty(false)
  const el = $('#tpl-node').content.firstElementChild.cloneNode(true)
  const id = `node-new-${seq}`
  const md = `agent-${seq}.md`
  const count = $$('.g-node').length
  el.dataset.id = id
  el.dataset.agent = 'zcode'
  el.dataset.md = md
  el.dataset.x = String(12 + (count % 5) * 200)
  el.dataset.y = String(240 + Math.floor(count / 5) * 150)
  el.querySelector('.g-label').textContent = `Agent ${seq}`
  el.querySelector('.g-agent').textContent = 'zcode'
  el.querySelector('.g-purpose').textContent = 'New agent.'
  el.querySelector('.g-file').textContent = md
  $('#world').append(el)
  ULTRA.nodes[id] = {
    model: ULTRA.models.zcode[0],
    md,
    purpose: 'New agent.',
  }
  ULTRA.attach[id] = { used: 400, budget: 2000, skills: [] }
  ULTRA.compiled[id] = `${md} — new agent. Write it in Studio, then compile it with its docs and skills.`
  ULTRA.order.push(id)
  seq += 1
  placeNodes()
  applyStatuses()
  updateCount()
  select(id, null)
}

function bind() {
  $$('.rail [data-surface]').forEach((button) => {
    button.addEventListener('click', () => go(button.dataset.surface))
  })

  $$('[data-theme-choice]').forEach((button) => {
    button.addEventListener('click', () => applyTheme(button.dataset.themeChoice))
  })
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (document.documentElement.dataset.themeChoice === 'auto') applyTheme('auto')
  })

  const projectBtn = $('#project-btn')
  const projectMenu = $('#project-menu')
  projectBtn.addEventListener('click', (event) => {
    event.stopPropagation()
    projectMenu.hidden = !projectMenu.hidden
    projectBtn.setAttribute('aria-expanded', String(!projectMenu.hidden))
  })
  projectMenu.querySelectorAll('[data-project]').forEach((button) => {
    button.addEventListener('click', () => {
      projectBtn.textContent = button.dataset.project
      projectMenu.hidden = true
      projectBtn.setAttribute('aria-expanded', 'false')
    })
  })
  document.addEventListener('click', (event) => {
    if (!projectMenu.hidden && !projectMenu.contains(event.target) && event.target !== projectBtn) {
      projectMenu.hidden = true
      projectBtn.setAttribute('aria-expanded', 'false')
    }
  })

  $('#run-btn').addEventListener('click', () => {
    if (state.phase === 'running') {
      if (state.transport === 'live' && state.live && state.live.at != null) {
        state.live.killed = state.live.order[state.live.at]
        state.timelineFocus = state.live.killed
        state.live.at = null
        setPhase('cancelled', { keepTransport: true })
      } else setPhase('cancelled')
      return
    }
    if (state.phase === 'review') {
      go('graph')
      return
    }
    openReview()
  })
  $('#review-cancel').addEventListener('click', cancelReview)
  $('[data-close-review]').addEventListener('click', cancelReview)
  $('#review-confirm').addEventListener('click', () => {
    if ($('#review-confirm').disabled) return
    const live = $('#transport-live').getAttribute('aria-pressed') === 'true'
    const order = agentsInOrder()
    if (live) {
      state.transport = 'live'
      state.live = { order, at: 0, done: {}, lines: {}, killed: null }
      state.echo = {}
      state.session = order[0] || null
      state.timelineFocus = null
      setPhase('running', { keepTransport: true })
      go('execution')
    } else {
      setPhase('running')
      go('timeline')
    }
  })
  $('#review-approve').addEventListener('change', syncReview)
  $('#transport-mock').addEventListener('click', () => {
    $('#transport-mock').setAttribute('aria-pressed', 'true')
    $('#transport-live').setAttribute('aria-pressed', 'false')
    syncReview()
  })
  $('#transport-live').addEventListener('click', () => {
    $('#transport-live').setAttribute('aria-pressed', 'true')
    $('#transport-mock').setAttribute('aria-pressed', 'false')
    syncReview()
  })

  $('#palette-btn').addEventListener('click', openPalette)
  $('[data-close-palette]').addEventListener('click', closePalette)
  $('#palette-input').addEventListener('input', (event) => filterPalette(event.target.value))
  $('#palette-input').addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return
    const button = document.querySelector('#palette-list li:not([hidden]) button')
    button?.click()
  })
  $$('#palette-list [data-go]').forEach((button) => {
    button.addEventListener('click', () => {
      if (button.dataset.go === 'review') openReview()
      else go(button.dataset.go)
      closePalette()
    })
  })
  window.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault()
      if ($('#palette').hidden) openPalette()
      else closePalette()
    }
    const key = event.key.toLowerCase()
    const mod = event.metaKey || event.ctrlKey
    if (mod && key === 'z') {
      if (keyBlocked(event)) return
      event.preventDefault()
      if (event.shiftKey) redo()
      else undo()
      return
    }
    if (mod && key === 'y') {
      if (keyBlocked(event)) return
      event.preventDefault()
      redo()
      return
    }
    if (mod && key === 'a') {
      if (keyBlocked(event)) return
      event.preventDefault()
      selectSets(new Set($$('.g-node').map((el) => el.dataset.id)), new Set(ULTRA.edges.map((edge) => edge.id)))
      return
    }
    if (mod && key === 'c') {
      if (keyBlocked(event)) return
      const bundle = captureSelection()
      if (!bundle) return
      event.preventDefault()
      clip = bundle
      return
    }
    if (mod && key === 'x') {
      if (keyBlocked(event)) return
      const bundle = captureSelection()
      if (!bundle) return
      event.preventDefault()
      clip = bundle
      removeSelection()
      return
    }
    if (mod && key === 'v') {
      if (keyBlocked(event)) return
      if (!clip) return
      event.preventDefault()
      pasteBundle(clip)
      return
    }
    if (mod && key === 'd') {
      if (keyBlocked(event)) return
      const bundle = captureSelection()
      if (!bundle) return
      event.preventDefault()
      pasteBundle(bundle)
      return
    }
    if (event.key === 'Delete' || event.key === 'Backspace') {
      if (keyBlocked(event) || !hasSelection()) return
      event.preventDefault()
      removeSelection()
    }
    if (event.key === 'Escape') {
      if (link) cancelLink()
      else if (marquee) {
        marquee = null
        $('#marquee').hidden = true
      } else if (!$('#file-window').hidden) closeFileWindow()
      else if (!$('#files-panel').hidden) closeFilesPanel()
      else if (!$('#palette').hidden) closePalette()
      else if (state.phase === 'review') cancelReview()
      else if (!$('#project-menu').hidden) {
        $('#project-menu').hidden = true
        $('#project-btn').setAttribute('aria-expanded', 'false')
      } else if (hasSelection()) select(null, null)
    }
  })

  const world = $('#world')
  world.addEventListener('pointerdown', (event) => {
    if (event.target.closest('.edge-hit')) return
    const connect = event.target.closest('.g-connect')
    if (connect) {
      event.preventDefault()
      const node = connect.closest('.g-node')
      beginLink(node, event)
      if (event.isTrusted) {
        try { connect.setPointerCapture(event.pointerId) } catch { /* pointer already released */ }
      }
      return
    }
    const node = event.target.closest('.g-node')
    if (!node) {
      if (event.shiftKey) beginMarquee(event)
      else select(null, null)
      return
    }
    const id = node.dataset.id
    const multi = event.metaKey || event.ctrlKey || event.shiftKey
    if (multi) {
      const nodes = new Set(state.nodes)
      const edges = new Set(state.edges)
      if (nodes.has(id)) nodes.delete(id)
      else nodes.add(id)
      selectSets(nodes, edges)
      if (!nodes.has(id)) return
    } else if (!state.nodes.has(id) || state.edges.size > 0) {
      select(id, null)
    }
    const ids = [...state.nodes]
    drag = {
      pressed: id,
      multi,
      ids,
      origin: Object.fromEntries(ids.map((item) => {
        const el = nodeEl(item)
        return [item, { x: Number(el.dataset.x), y: Number(el.dataset.y) }]
      })),
      px: event.clientX,
      py: event.clientY,
      moved: false,
      snap: graphSnapshot(),
    }
    if (event.isTrusted) {
      try { node.setPointerCapture(event.pointerId) } catch { /* pointer already released */ }
    }
  })
  world.addEventListener('pointermove', (event) => {
    if (link) {
      moveLink(event)
      return
    }
    if (marquee) {
      const point = worldPoint(event)
      marquee.px = point.x
      marquee.py = point.y
      paintMarquee()
      return
    }
    if (!drag) return
    const dx = (event.clientX - drag.px) / state.zoom
    const dy = (event.clientY - drag.py) / state.zoom
    if (Math.abs(dx) + Math.abs(dy) > 2) drag.moved = true
    drag.ids.forEach((item) => {
      const el = nodeEl(item)
      if (!el || !drag.origin[item]) return
      el.dataset.x = String(Math.round(drag.origin[item].x + dx))
      el.dataset.y = String(Math.round(drag.origin[item].y + dy))
    })
    placeNodes()
    drawEdges()
  })
  world.addEventListener('pointerup', (event) => {
    if (link) {
      moveLink(event)
      endLink()
      return
    }
    if (marquee) {
      finishMarquee()
      return
    }
    if (drag) {
      if (drag.moved) {
        history.push(drag.snap)
        if (history.length > 80) history.shift()
        future.length = 0
      } else if (!drag.multi && drag.ids.length > 1) {
        select(drag.pressed, null)
      }
    }
    drag = null
  })
  world.addEventListener('pointercancel', () => {
    if (link) cancelLink()
    if (marquee) {
      marquee = null
      $('#marquee').hidden = true
    }
    drag = null
  })
  $('#edges').addEventListener('click', (event) => {
    const hit = event.target.closest('.edge-hit')
    if (!hit) return
    event.stopPropagation()
    const id = hit.dataset.edge
    if (event.metaKey || event.ctrlKey || event.shiftKey) {
      const nodes = new Set(state.nodes)
      const edges = new Set(state.edges)
      if (edges.has(id)) edges.delete(id)
      else edges.add(id)
      selectSets(nodes, edges)
      return
    }
    select(null, id)
  })

  $('#zoom-in').addEventListener('click', () => setZoom(state.zoom + 0.1))
  $('#zoom-out').addEventListener('click', () => setZoom(state.zoom - 0.1))
  $('#zoom-fit').addEventListener('click', () => setZoom(1))

  $('#add-agent').addEventListener('click', () => addNode())

  $('#insp-agent').addEventListener('change', (event) => {
    if (!state.node) return
    pushHistory()
    const el = nodeEl(state.node)
    el.dataset.agent = event.target.value
    el.querySelector('.g-agent').textContent = event.target.value
    const model = (ULTRA.models[event.target.value] || [])[0] || ''
    if (!ULTRA.nodes[state.node]) ULTRA.nodes[state.node] = { model, md: el.dataset.md || '', purpose: '' }
    ULTRA.nodes[state.node].model = model
    fillModels(event.target.value, model)
    $('#insp-kind').textContent = event.target.value
  })
  $('#insp-model').addEventListener('change', (event) => {
    if (!state.node || !ULTRA.nodes[state.node]) return
    pushHistory()
    ULTRA.nodes[state.node].model = event.target.value
  })
  $('#insp-wire-add').addEventListener('click', () => {
    connectAgents(state.node, $('#insp-wire-target').value)
  })
  $('#edge-remove').addEventListener('click', () => removeSelection())

  $('#tl-list').addEventListener('click', (event) => {
    const button = event.target.closest('.handoff-row')
    if (!button) return
    state.timelineFocus = button.dataset.id
    renderTimeline(runRows())
  })

  $('#replay-go').addEventListener('click', () => {
    if ($('#replay-go').disabled) return
    state.replayFrom = $('#replay-from').value
    state.timelineFocus = state.replayFrom
    state.session = state.replayFrom
    applyStatuses()
  })

  $('#term-form').addEventListener('submit', (event) => {
    event.preventDefault()
    const input = $('#term-line')
    const text = input.value.trim()
    if (!text || !state.session) return
    const row = runRows().find((item) => item.id === state.session)
    if (!row || row.status !== 'running') return
    input.value = ''
    if (text === '/exit' && state.transport === 'live' && state.live) {
      const live = state.live
      const id = live.order[live.at]
      live.done[id] = true
      live.at += 1
      if (live.at >= live.order.length) {
        live.at = null
        setPhase('finished', { keepTransport: true })
      } else {
        state.session = live.order[live.at]
        state.timelineFocus = state.session
        applyStatuses()
      }
      return
    }
    state.echo[state.session] = state.echo[state.session] || []
    state.echo[state.session].push(text)
    renderExecution(runRows())
  })

  $('#editor').addEventListener('input', () => {
    const meta = ULTRA.studio.versions[state.version]
    if (meta && meta.label === 'draft') meta.text = agentDocument()
    renderMeter()
  })
  $('#files-open').addEventListener('click', openFilesPanel)
  $$('[data-close-files]').forEach((item) => item.addEventListener('click', closeFilesPanel))
  $$('[data-close-window]').forEach((item) => item.addEventListener('click', closeFileWindow))
  $('#files-add').addEventListener('click', () => addToAgent(ULTRA.studio.panel))
  $('#files-edit').addEventListener('click', () => editWithHarness(ULTRA.studio.panel))
  $('#window-edit').addEventListener('click', () => editWithHarness($('#window-edit').dataset.path))
  $('#edit-agent').addEventListener('click', () => editWithHarness('agent.md'))
  $('#add-skill-form').addEventListener('submit', (event) => {
    event.preventDefault()
    const path = filePathFromName(String(new FormData(event.target).get('name') || ''))
    if (!path) return
    const base = path.split('/').pop().replace(/\.md$/, '')
    addLibraryFile(path, `# ${base}\n\nFile added in Studio.\n`)
    event.target.reset()
    renderFilesPanel()
  })
  $('#compile-btn').addEventListener('click', openFinalForm)
  $('#studio-harness').addEventListener('change', (event) => {
    ULTRA.studio.harness = event.target.value
  })
  $('#harness-form').addEventListener('submit', (event) => {
    event.preventDefault()
    const input = $('#harness-line')
    const text = input.value.trim()
    if (!text) return
    input.value = ''
    applyHarnessEdit(text)
  })
  $$('[data-version]').forEach((button) => {
    button.addEventListener('click', () => showVersion(Number(button.dataset.version)))
  })
  $('#publish-btn').addEventListener('click', () => {
    const meta = ULTRA.studio.versions[state.version]
    if (!meta || meta.label !== 'draft') return
    meta.text = agentDocument()
    meta.label = 'frozen'
    const next = Math.max(...Object.keys(ULTRA.studio.versions).map(Number)) + 1
    ULTRA.studio.versions[next] = { label: 'draft', text: `${meta.text.replace(/\s*$/, '')}\n` }
    const list = $('#version-list')
    const current = list.querySelector(`[data-version="${state.version}"]`)
    current.innerHTML = `<i class="dot frozen"></i> v${state.version} · frozen`
    const item = document.createElement('li')
    const button = document.createElement('button')
    button.type = 'button'
    button.dataset.version = String(next)
    button.innerHTML = `<i class="dot draft"></i> v${next} · draft`
    button.addEventListener('click', () => showVersion(next))
    item.append(button)
    list.append(item)
    showVersion(next)
  })
  $('#history-btn').addEventListener('click', () => {
    $('#versions').scrollIntoView({ block: 'nearest' })
  })

  bindMemory()

  $$('.proto [data-phase]').forEach((button) => {
    button.addEventListener('click', () => {
      if (button.dataset.phase === 'review') {
        if (state.phase !== 'review') phaseBeforeReview = state.phase
        go('graph')
      }
      setPhase(button.dataset.phase)
    })
  })
  $('#proto-empty').addEventListener('click', () => setEmpty(!state.empty))
}

const LOCAL_MODELS = {
  embed: { endpoint: 'http://127.0.0.1:8081/v1', model: 'qwen3-embedding-0.6b-q8_0' },
  llm: { endpoint: 'http://127.0.0.1:8080/v1', model: 'qwen3.8-9b-distill-q4km' },
}

function providerFields(kind) {
  return kind === 'embed'
    ? { endpoint: $('#embed-endpoint'), model: $('#embed-model'), note: $('#embed-note') }
    : { endpoint: $('#llm-endpoint'), model: $('#llm-model'), note: $('#llm-note') }
}

function readProvider(kind) {
  const fields = providerFields(kind)
  const box = ULTRA.memory[kind]
  if (box.where === 'remote') {
    box.remoteEndpoint = fields.endpoint.value.trim()
    box.remoteModel = fields.model.value.trim()
  } else {
    box.endpoint = fields.endpoint.value.trim()
    box.model = fields.model.value.trim()
  }
}

function applyProvider(kind) {
  const box = ULTRA.memory[kind]
  const fields = providerFields(kind)
  const remote = box.where === 'remote'
  fields.endpoint.value = remote ? box.remoteEndpoint : (box.endpoint || LOCAL_MODELS[kind].endpoint)
  fields.model.value = remote ? box.remoteModel : (box.model || LOCAL_MODELS[kind].model)
  $$(`[data-${kind}]`).forEach((button) => {
    button.setAttribute('aria-pressed', String(button.dataset[kind] === box.where))
  })
  fields.note.textContent = remote
    ? (kind === 'embed'
      ? 'Remote /v1/embeddings. Keep 1,024 dimensions and cosine distance.'
      : 'Remote /v1/chat/completions. Fact write and answers use this model.')
    : (kind === 'embed'
      ? 'Local. 1,024 dimensions, cosine distance.'
      : 'Local. Fact write and answers use this model.')
}

function memoryStatus() {
  if (!ULTRA.memory.connected) return 'Not connected'
  const embed = ULTRA.memory.embed
  const llm = ULTRA.memory.llm
  const embedModel = embed.where === 'remote' ? embed.remoteModel : embed.model
  const llmModel = llm.where === 'remote' ? llm.remoteModel : llm.model
  return `Connected · embeddings ${embed.where} · ${embedModel} · language model ${llm.where} · ${llmModel}`
}

const MEM_ROW = 64
const MEM_W = 168
const MEM_H = 78
const MEM_NODE_CAP = 36
const MEM_DEPTH = 2

function buildMemoryCorpus() {
  if (ULTRA.memory.indexed) return
  const subjects = ['tone', 'audience', 'cite format', 'deadline', 'owner', 'channel', 'length', 'voice', 'claim', 'source']
  const predicates = ['is', 'was', 'includes', 'limits', 'names']
  const objects = ['concise', 'platform engineers', 'link + id', 'friday', 'the editor', 'the brief', '120 words', 'plain', 'four claims', 'ADR-0008']
  const hubs = []
  for (let i = 0; i < 40; i += 1) {
    const id = `u-h${i}`
    hubs.push(id)
    ULTRA.memory.units.push({ id, kind: 'source', text: `Source cluster ${i}.` })
  }
  for (let i = 0; i < 4000; i += 1) {
    const id = `u-f${i}`
    const subject = subjects[i % subjects.length]
    const predicate = predicates[Math.floor(i / subjects.length) % predicates.length]
    const object = objects[(i * 3) % objects.length]
    const closed = i % 23 === 0
    ULTRA.memory.units.push({ id, kind: 'fact', text: `${subject} ${predicate} ${object}.`, closed })
    ULTRA.memory.facts.push({
      id: `fr-${i}`,
      subject,
      predicate,
      object,
      unit: id,
      state: closed ? 'closed' : 'approved',
    })
    ULTRA.memory.edges.push({ id: `me-g${i}`, source: id, target: hubs[i % hubs.length], type: 'DERIVED_FROM' })
    if (i % 17 === 0 && i > 0) {
      ULTRA.memory.edges.push({ id: `me-s${i}`, source: id, target: `u-f${i - 1}`, type: 'SUPERSEDES' })
    }
    if (subject === 'cite format' && i < 80) {
      ULTRA.memory.edges.push({ id: `me-adr${i}`, source: id, target: 'u-2201', type: 'DERIVED_FROM' })
    }
    if (subject === 'tone' && i < 80) {
      ULTRA.memory.edges.push({ id: `me-brief${i}`, source: id, target: 'u-3001', type: 'DERIVED_FROM' })
    }
  }
  const adj = new Map()
  const tie = (id, other, edge) => {
    if (!adj.has(id)) adj.set(id, [])
    adj.get(id).push({ other, edge })
  }
  ULTRA.memory.edges.forEach((edge) => {
    tie(edge.source, edge.target, edge)
    tie(edge.target, edge.source, edge)
  })
  ULTRA.memory.byId = Object.fromEntries(ULTRA.memory.units.map((unit) => [unit.id, unit]))
  ULTRA.memory.factByUnit = Object.fromEntries(ULTRA.memory.facts.map((fact) => [fact.unit, fact]))
  ULTRA.memory.adj = adj
  ULTRA.memory.indexed = true
}

function memoryMatches(query, parts) {
  const needle = query.trim().toLowerCase()
  if (!needle) return true
  return parts.some((part) => String(part).toLowerCase().includes(needle))
}

function visibleFacts() {
  const query = state.factQuery
  if (!query.trim()) return ULTRA.memory.facts
  return ULTRA.memory.facts.filter((fact) => memoryMatches(query, [fact.subject, fact.predicate, fact.object, fact.unit, fact.state]))
}

function visibleUnits() {
  const query = state.memoryQuery
  if (!query.trim()) return ULTRA.memory.units
  return ULTRA.memory.units.filter((unit) => memoryMatches(query, [unit.id, unit.kind, unit.text]))
}

function paintVirtual(scroll, spacer, windowEl, items, renderItem) {
  const total = items.length
  spacer.style.height = `${total * MEM_ROW}px`
  const view = scroll.clientHeight || 480
  const start = Math.max(0, Math.floor(scroll.scrollTop / MEM_ROW) - 6)
  const end = Math.min(total, start + Math.ceil(view / MEM_ROW) + 12)
  windowEl.style.top = `${start * MEM_ROW}px`
  windowEl.replaceChildren()
  if (!total) {
    const empty = document.createElement('p')
    empty.className = 'meta'
    empty.textContent = 'Nothing matches.'
    windowEl.append(empty)
    return
  }
  for (let index = start; index < end; index += 1) renderItem(items[index], windowEl)
}

function renderFactRow(fact, windowEl) {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = `mem-item${fact.state === 'closed' ? ' closed' : ''}${fact.unit === state.memoryUnit ? ' on' : ''}`
  button.dataset.unit = fact.unit
  const title = document.createElement('strong')
  title.textContent = `${fact.subject} ${fact.predicate} ${fact.object}`
  const meta = document.createElement('span')
  meta.className = 'meta'
  meta.textContent = `${fact.unit} · ${fact.state}`
  button.append(title, meta)
  button.addEventListener('click', () => selectMemory(fact.unit))
  windowEl.append(button)
}

function renderUnitRow(unit, windowEl) {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = `mem-item${unit.closed ? ' closed' : ''}${unit.id === state.memoryUnit ? ' on' : ''}`
  button.dataset.unit = unit.id
  const title = document.createElement('strong')
  title.textContent = `${unit.id} · ${unit.kind}`
  const meta = document.createElement('span')
  meta.className = 'meta'
  meta.textContent = unit.text
  button.append(title, meta)
  button.addEventListener('click', () => selectMemory(unit.id))
  windowEl.append(button)
}

function renderMemoryLists() {
  const facts = visibleFacts()
  const units = visibleUnits()
  const factLabel = facts.length === ULTRA.memory.facts.length
    ? ULTRA.memory.facts.length.toLocaleString('en-US')
    : `${facts.length.toLocaleString('en-US')} of ${ULTRA.memory.facts.length.toLocaleString('en-US')}`
  const unitLabel = units.length === ULTRA.memory.units.length
    ? ULTRA.memory.units.length.toLocaleString('en-US')
    : `${units.length.toLocaleString('en-US')} of ${ULTRA.memory.units.length.toLocaleString('en-US')}`
  $('#fact-count').textContent = factLabel
  $('#memory-count').textContent = unitLabel
  paintVirtual($('#fact-scroll'), $('#fact-spacer'), $('#fact-window'), facts, renderFactRow)
  paintVirtual($('#memory-scroll'), $('#memory-spacer'), $('#memory-window'), units, renderUnitRow)
}

function revealMemoryRow(scroll, items, match) {
  const index = items.findIndex(match)
  if (index < 0) return
  const top = index * MEM_ROW
  const view = scroll.clientHeight || 0
  if (top < scroll.scrollTop || top > scroll.scrollTop + view - MEM_ROW) {
    scroll.scrollTop = Math.max(0, top - view / 2)
  }
}

function memoryNeighborhood(focusId) {
  const adj = ULTRA.memory.adj
  const seen = new Set([focusId])
  const layers = [[focusId]]
  let frontier = [focusId]
  let clipped = false
  for (let depth = 0; depth < MEM_DEPTH; depth += 1) {
    const next = []
    for (const id of frontier) {
      for (const link of adj.get(id) || []) {
        if (seen.has(link.other)) continue
        if (seen.size >= MEM_NODE_CAP) {
          clipped = true
          break
        }
        seen.add(link.other)
        next.push(link.other)
      }
      if (clipped) break
    }
    if (next.length) layers.push(next)
    frontier = next
    if (!frontier.length || clipped) break
  }
  const edges = []
  const used = new Set()
  seen.forEach((id) => {
    for (const link of adj.get(id) || []) {
      if (!seen.has(link.other) || used.has(link.edge.id)) continue
      used.add(link.edge.id)
      edges.push(link.edge)
    }
  })
  return { layers, edges, clipped }
}

function layoutMemory(layers) {
  const positions = {}
  const perCol = 8
  let col = 0
  layers.forEach((ids) => {
    ids.forEach((id, index) => {
      const down = index % perCol
      const across = Math.floor(index / perCol)
      positions[id] = {
        x: 36 + (col + across) * (MEM_W + 88),
        y: 28 + down * (MEM_H + 36),
      }
    })
    col += Math.max(1, Math.ceil(ids.length / perCol))
  })
  return positions
}

function clampMemZoom(value) {
  return Math.min(2.5, Math.max(0.2, value))
}

function applyMemView() {
  $('#mem-world').style.transform = `translate(${state.memPanX}px, ${state.memPanY}px) scale(${state.memZoom})`
}

function setMemZoom(value, anchor) {
  const prev = state.memZoom || 1
  const next = clampMemZoom(value)
  if (anchor && prev) {
    const wx = (anchor.sx - state.memPanX) / prev
    const wy = (anchor.sy - state.memPanY) / prev
    state.memPanX = anchor.sx - wx * next
    state.memPanY = anchor.sy - wy * next
  }
  state.memZoom = next
  applyMemView()
}

function fitMemoryGraph() {
  const canvas = $('#mem-canvas')
  const width = parseFloat($('#mem-world').style.width) || 1
  const height = parseFloat($('#mem-world').style.height) || 1
  if (!canvas.clientWidth || !canvas.clientHeight) return
  state.memZoom = clampMemZoom(Math.min(canvas.clientWidth / width, canvas.clientHeight / height) * 0.92)
  state.memPanX = (canvas.clientWidth - width * state.memZoom) / 2
  state.memPanY = (canvas.clientHeight - height * state.memZoom) / 2
  applyMemView()
}

function zoomMemoryStep(dir) {
  const canvas = $('#mem-canvas')
  setMemZoom(state.memZoom * (dir > 0 ? 1.15 : 1 / 1.15), {
    sx: canvas.clientWidth / 2,
    sy: canvas.clientHeight / 2,
  })
}

function renderMemoryGraph() {
  const focus = state.memoryUnit && ULTRA.memory.byId[state.memoryUnit]
    ? state.memoryUnit
    : ULTRA.memory.facts[0].unit
  state.memoryUnit = focus
  const { layers, edges, clipped } = memoryNeighborhood(focus)
  const positions = layoutMemory(layers)
  const host = $('#mem-nodes')
  host.replaceChildren()
  let maxX = 640
  let maxY = 420
  Object.entries(positions).forEach(([id, pos]) => {
    const unit = ULTRA.memory.byId[id]
    maxX = Math.max(maxX, pos.x + MEM_W + 48)
    maxY = Math.max(maxY, pos.y + MEM_H + 48)
    const button = document.createElement('button')
    button.type = 'button'
    button.className = `m-node${unit.closed ? ' closed' : ''}${id === focus ? ' on' : ''}`
    button.dataset.id = id
    button.dataset.x = String(pos.x)
    button.dataset.y = String(pos.y)
    button.style.left = `${pos.x}px`
    button.style.top = `${pos.y}px`
    const title = document.createElement('strong')
    title.textContent = id
    const meta = document.createElement('span')
    meta.className = 'meta'
    const fact = ULTRA.memory.factByUnit[id]
    meta.textContent = fact ? `${fact.subject} ${fact.predicate} ${fact.object}` : unit.text
    button.append(title, meta)
    host.append(button)
  })
  const world = $('#mem-world')
  world.style.width = `${maxX}px`
  world.style.height = `${maxY}px`
  const svg = $('#mem-edges')
  svg.setAttribute('width', String(maxX))
  svg.setAttribute('height', String(maxY))
  svg.setAttribute('viewBox', `0 0 ${maxX} ${maxY}`)
  svg.style.width = `${maxX}px`
  svg.style.height = `${maxY}px`
  svg.replaceChildren()
  const defs = document.createElementNS(SVG_NS, 'defs')
  const marker = document.createElementNS(SVG_NS, 'marker')
  marker.setAttribute('id', 'mem-arrow')
  marker.setAttribute('viewBox', '0 0 10 10')
  marker.setAttribute('refX', '9')
  marker.setAttribute('refY', '5')
  marker.setAttribute('markerWidth', '7')
  marker.setAttribute('markerHeight', '7')
  marker.setAttribute('orient', 'auto')
  const head = document.createElementNS(SVG_NS, 'path')
  head.setAttribute('d', 'M 0 0 L 10 5 L 0 10 z')
  head.setAttribute('fill', 'context-stroke')
  marker.append(head)
  defs.append(marker)
  svg.append(defs)
  edges.forEach((edge) => {
    const source = positions[edge.source]
    const target = positions[edge.target]
    if (!source || !target) return
    const vertical = Math.abs(target.y - source.y) > Math.abs(target.x - source.x)
    let x1
    let y1
    let x2
    let y2
    if (!vertical && target.x >= source.x) {
      x1 = source.x + MEM_W
      y1 = source.y + MEM_H / 2
      x2 = target.x
      y2 = target.y + MEM_H / 2
    } else if (!vertical) {
      x1 = source.x
      y1 = source.y + MEM_H / 2
      x2 = target.x + MEM_W
      y2 = target.y + MEM_H / 2
    } else if (target.y >= source.y) {
      x1 = source.x + MEM_W / 2
      y1 = source.y + MEM_H
      x2 = target.x + MEM_W / 2
      y2 = target.y
    } else {
      x1 = source.x + MEM_W / 2
      y1 = source.y
      x2 = target.x + MEM_W / 2
      y2 = target.y + MEM_H
    }
    const line = document.createElementNS(SVG_NS, 'path')
    const dx = x2 - x1
    const dy = y2 - y1
    const pull = Math.max(24, Math.abs(vertical ? dy : dx) / 2)
    const dir = vertical ? (dy >= 0 ? 1 : -1) : (dx >= 0 ? 1 : -1)
    const d = vertical
      ? `M ${x1} ${y1} C ${x1} ${y1 + dir * pull}, ${x2} ${y2 - dir * pull}, ${x2} ${y2}`
      : `M ${x1} ${y1} C ${x1 + dir * pull} ${y1}, ${x2 - dir * pull} ${y2}, ${x2} ${y2}`
    line.setAttribute('d', d)
    line.setAttribute('class', edge.type === 'SUPERSEDES' ? 'edge-line supersedes' : 'edge-line')
    svg.append(line)
  })
  const shown = Object.keys(positions).length
  const note = clipped
    ? `${shown} memories around ${focus}. Depth ${MEM_DEPTH}. The rest stay in the lists.`
    : `${shown} memories around ${focus}.`
  $('#mem-graph-note').textContent = note
  applyMemView()
}

function selectMemory(id) {
  if (!ULTRA.memory.byId[id]) return
  state.memoryUnit = id
  renderMemoryGraph()
  fitMemoryGraph()
  renderMemoryLists()
  revealMemoryRow($('#fact-scroll'), visibleFacts(), (fact) => fact.unit === id)
  revealMemoryRow($('#memory-scroll'), visibleUnits(), (unit) => unit.id === id)
  renderMemoryLists()
}

function renderMemory() {
  const live = ULTRA.memory.connected
  $('#memory-setup').hidden = live
  $('#memory-live').hidden = !live
  $('#memory-disconnect').hidden = !live
  $('#memory-status').textContent = memoryStatus()
  applyProvider('embed')
  applyProvider('llm')
  if (live) {
    if (!state.memoryUnit) state.memoryUnit = 'u-4877'
    renderMemoryGraph()
    renderMemoryLists()
    requestAnimationFrame(() => {
      if (!ULTRA.memory.connected) return
      renderMemoryLists()
      fitMemoryGraph()
    })
  }
}

function connectMemory() {
  readProvider('embed')
  readProvider('llm')
  const embed = ULTRA.memory.embed
  const llm = ULTRA.memory.llm
  const embedReady = (embed.where === 'remote' ? embed.remoteEndpoint && embed.remoteModel : embed.endpoint && embed.model)
  const llmReady = (llm.where === 'remote' ? llm.remoteEndpoint && llm.remoteModel : llm.endpoint && llm.model)
  $('#memory-error').hidden = Boolean(embedReady && llmReady)
  if (!embedReady || !llmReady) return
  ULTRA.memory.connected = true
  renderMemory()
  if (typeof chatRefresh === 'function') chatRefresh()
}

function bindMemoryPointer() {
  const canvas = $('#mem-canvas')
  let pan = null
  canvas.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || event.target.closest('.zoom')) return
    const node = event.target.closest('.m-node')
    pan = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      panX: state.memPanX,
      panY: state.memPanY,
      node: node ? node.dataset.id : null,
      moved: false,
    }
    if (event.isTrusted) {
      try { canvas.setPointerCapture(event.pointerId) } catch { /* pointer already released */ }
    }
  })
  canvas.addEventListener('pointermove', (event) => {
    if (!pan || pan.id !== event.pointerId) return
    const dx = event.clientX - pan.x
    const dy = event.clientY - pan.y
    if (!pan.moved && Math.hypot(dx, dy) < 4) return
    pan.moved = true
    canvas.classList.add('is-panning')
    state.memPanX = pan.panX + dx
    state.memPanY = pan.panY + dy
    applyMemView()
  })
  const endPan = (event) => {
    if (!pan || event.pointerId !== pan.id) return
    const pick = pan.moved ? null : pan.node
    pan = null
    canvas.classList.remove('is-panning')
    if (pick) selectMemory(pick)
  }
  canvas.addEventListener('pointerup', endPan)
  canvas.addEventListener('pointercancel', () => {
    pan = null
    canvas.classList.remove('is-panning')
  })
  canvas.addEventListener('wheel', (event) => {
    event.preventDefault()
    const rect = canvas.getBoundingClientRect()
    const strength = event.deltaMode === 1 ? 0.04 : 0.0016
    setMemZoom(state.memZoom * Math.exp(-event.deltaY * strength), {
      sx: event.clientX - rect.left,
      sy: event.clientY - rect.top,
    })
  }, { passive: false })
}

function bindMemory() {
  buildMemoryCorpus()
  const kinds = ['embed', 'llm']
  kinds.forEach((kind) => {
    $$(`[data-${kind}]`).forEach((button) => {
      button.addEventListener('click', () => {
        readProvider(kind)
        ULTRA.memory[kind].where = button.dataset[kind]
        applyProvider(kind)
      })
    })
  })
  $('#fact-search').addEventListener('input', () => {
    state.factQuery = $('#fact-search').value
    $('#fact-scroll').scrollTop = 0
    renderMemoryLists()
  })
  $('#memory-search').addEventListener('input', () => {
    state.memoryQuery = $('#memory-search').value
    $('#memory-scroll').scrollTop = 0
    renderMemoryLists()
  })
  $('#fact-scroll').addEventListener('scroll', renderMemoryLists)
  $('#memory-scroll').addEventListener('scroll', renderMemoryLists)
  $('#mem-zoom-in').addEventListener('click', () => zoomMemoryStep(1))
  $('#mem-zoom-out').addEventListener('click', () => zoomMemoryStep(-1))
  $('#mem-zoom-fit').addEventListener('click', fitMemoryGraph)
  bindMemoryPointer()
  $('#memory-connect').addEventListener('click', connectMemory)
  $('#memory-disconnect').addEventListener('click', () => {
    ULTRA.memory.connected = false
    renderMemory()
    if (typeof chatRefresh === 'function') chatRefresh()
  })
  renderMemory()
}

function setZoom(value) {
  state.zoom = Math.min(1.6, Math.max(0.6, Math.round(value * 10) / 10))
  const world = $('#world')
  world.style.transform = `scale(${state.zoom})`
  const width = parseFloat(world.style.width) || 1160
  const height = parseFloat(world.style.height) || 460
  $('#world-sizer').style.width = `${width * state.zoom}px`
  $('#world-sizer').style.height = `${height * state.zoom}px`
}

let chatEditSeq = 0

function chatPhase() {
  return state.phase
}

function chatTakeSeq() {
  const n = seq
  seq += 1
  return n
}

function chatMarkEdit() {
  pushHistory()
  const token = chatEditSeq + 1
  chatEditSeq = token
  if (history.length) history[history.length - 1].chatToken = token
  return token
}

function chatCanUndo(token) {
  if (token == null || !history.length) return false
  return history[history.length - 1].chatToken === token
}

function chatUndoIfLatest(token) {
  if (!chatCanUndo(token)) return false
  undo()
  return true
}

function init() {
  bind()
  placeNodes()
  drawEdges()
  applyTheme('auto')
  updateCount()
  setPhase('finished')
  $('#studio-harness').value = ULTRA.studio.harness
  showVersion(7)
  renderHarnessLog()
  go('graph')
}

init()
