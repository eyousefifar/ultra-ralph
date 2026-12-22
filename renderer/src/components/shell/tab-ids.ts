export const TABS = [
  { id: "chat", label: "Chat" },
  { id: "graph", label: "Graph" },
  { id: "timeline", label: "Timeline" },
  { id: "execution", label: "Execution" },
  { id: "studio", label: "Studio" },
  { id: "memory", label: "Memory" },
  { id: "runner", label: "Runner" },
] as const;

export type TabId = (typeof TABS)[number]["id"];
