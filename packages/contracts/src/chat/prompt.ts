import type { ChatHostStartT } from "../contracts/chat";

export const CHAT_RULES = [
  "You edit this graph for the person. Reply with one JSON object and no other text.",
  "Do not look up this schema and do not use tools. The shape below is complete.",
  'Shape: {"reply":string,"clear":boolean,"agents":[{"label":string,"purpose":string,"body":string,"harness":optional}],"docs":[{"path":string,"body":string,"label":string}],"follows":[string]}',
  "reply is one short paragraph. purpose is at most 240 characters. At most 8 agents, 4 docs, and 3 follows.",
  "An agent body is markdown: a heading, the job, and a short procedure. The procedure stays inside that file.",
  "Do not tell an agent to call the next agent. Do not paste a transcript into the next prompt. An edge only registers two agents in one flow.",
  "Do not edit a file under skills/. Adapt a skill into a procedure step. Do not list a skill under Reads.",
  "A doc path is docs/<slug>.md. Name the agent that should list it in label. The app adds the Reads line.",
  "Set clear true only when the person asked to start over, replace, or clear the canvas.",
  "When the person asks to run, still return JSON, but the app will not start a run from you.",
  "Omit agents and docs when you are only explaining. reply still explains the flow or the last run.",
].join("\n");

export function chatPrompt(req: ChatHostStartT): string {
  const agents = req.snapshot.agents
    .map((node) => `${node.label} (${node.agent}, ${node.md}): ${node.purpose}`)
    .join("\n");
  const edges = req.snapshot.edges.map((edge) => `${edge.source} -> ${edge.target}`).join("\n");
  const pins = req.pins.map((pin) => pin.text || pin.label).join("\n");
  return [
    CHAT_RULES,
    `Graph: ${req.snapshot.graph}`,
    `Memory: ${req.snapshot.memory}`,
    `Last run: ${req.snapshot.run}`,
    agents ? `Agents:\n${agents}` : "Agents: none",
    edges ? `Edges:\n${edges}` : "Edges: none",
    pins ? `The person is looking at:\n${pins}` : "",
    `Person:\n${req.text}`,
  ]
    .filter((part) => part !== "")
    .join("\n\n");
}
