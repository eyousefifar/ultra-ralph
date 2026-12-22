import type { AgentKind } from "@/stores/graph-model";

export type HarnessId = AgentKind | "omp";

export interface HarnessOption {
  id: HarnessId;
  label: string;
  binary: string;
  blurb: string;
  /** Short badge shown in compact selectors. */
  tag: string;
}

/**
 * Every harness the engine can drive, in the order shown in pickers.
 * `binary` is the executable the engine resolves on PATH.
 */
export const HARNESS_OPTIONS: readonly HarnessOption[] = [
  { id: "grok", label: "Grok", binary: "grok", blurb: "xAI Grok · ACP session", tag: "ACP" },
  { id: "omp", label: "OMP", binary: "omp", blurb: "OMP agent · ACP / TUI", tag: "ACP" },
  { id: "zcode", label: "ZCode", binary: "droid", blurb: "Factory Droid · ZCode models", tag: "CLI" },
  { id: "codex", label: "Codex", binary: "codex", blurb: "OpenAI Codex · app-server", tag: "RPC" },
  { id: "claude", label: "Claude Code", binary: "claude", blurb: "Anthropic Claude · CLI", tag: "CLI" },
  { id: "gemini", label: "Gemini", binary: "gemini", blurb: "Google Gemini · CLI", tag: "CLI" },
] as const;

export const HARNESS_IDS = HARNESS_OPTIONS.map((option) => option.id) as HarnessId[];

export function harnessOption(id: string): HarnessOption | undefined {
  return HARNESS_OPTIONS.find((option) => option.id === id);
}

export function harnessLabel(id: string): string {
  return harnessOption(id)?.label ?? id;
}
