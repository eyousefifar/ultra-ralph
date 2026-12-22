/** Language-model CLI ids the memory card can select. droid is the zcode binary. */
export function agentForCli(endpoint: string): "zcode" | "grok" | null {
  if (endpoint.trim() === "droid") return "zcode";
  if (endpoint.trim() === "grok") return "grok";
  return null;
}
