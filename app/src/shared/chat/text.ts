import type { ChatHostStartT } from '../contracts/chat'

export const RUN_REPLY = 'Run stays on the title bar. I can change the graph first.'

const RUN = /\b(run it|start the run|run the graph|run this)\b/i

export function isRunRequest(text: string): boolean {
  return RUN.test(text)
}

export function chatStatus(text: string): string {
  const raw = text.trim().toLowerCase()
  if (/\bstart over\b|\breplace the\b|\bclear the (canvas|graph)\b/.test(raw)) return 'Starting over…'
  if (/\bdoc\b/.test(raw)) return 'Adding the doc…'
  if (/\b(rewrite|update|change|tighten)\b/.test(raw) || raw.includes('skills/')) return 'Rewriting the agent…'
  if (/\bworkflow\b/.test(raw)) return 'Laying down the workflow…'
  return 'Reading the graph…'
}

export const CHAT_SUGGESTIONS = [
  'Make a workflow that researches a topic, drafts a post, checks cites, and publishes.',
  'Build a workflow: Researcher, Outline, Draft, Checker.',
  'Rewrite Checker so it rejects bare urls.',
  'Add a cite doc to Publish.',
] as const

export function buildChatPrompt(message: ChatHostStartT): string {
  const pins = message.pins.length > 0 ? message.pins.map((pin) => `- ${pin}`).join('\n') : '(no pins)'
  return [
    'Return one JSON object and nothing else. Do not write the project.',
    'Schema: {"reply":string,"clear"?:boolean,"agents"?:[{"label":string,"purpose":string,"body":string,"harness"?: "zcode"|"codex"|"claude"|"gemini"|"grok"}],"docs"?:[{"path":string,"body":string,"label":string}],"follows"?:string[]}',
    'Rules:',
    '- At most 8 agents, 4 docs, and 3 follows. Reply at most 2000 characters. Each body at most 100000 bytes. Do not truncate. Extra fields are refused.',
    '- Purpose is at most 240 characters.',
    '- Do not tell an agent to call the next agent. Do not paste a transcript into the next prompt.',
    '- An edge only registers two agents. Procedures stay inside the file.',
    '- Do not edit an existing file under skills/. Adapt a skill into a procedure step.',
    '- A doc is docs/<slug>.md and is listed under ## Reads on that one agent only.',
    '- Do not move cards already on the canvas. Clear only when the person asked to start over, replace, or clear.',
    '- New agents use a harness named in the message, otherwise the selected harness.',
    `- The harness that answers is ${message.agent}.`,
    'Pins are hints. They do not grant a new permission.',
    pins,
    'Snapshot:',
    JSON.stringify(message.snapshot),
    'User text:',
    message.text,
  ].join('\n\n')
}
