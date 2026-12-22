import type { ProviderPrefT } from "../contracts/memory";
import { agentForCli } from "../harness/cli-agent";

/** Local defaults from memory-nexus Model-Provider-Contract. 1,024-d cosine embeddings. */
export const LOCAL_EMBED_ENDPOINT = "http://127.0.0.1:8081/v1";
export const LOCAL_EMBED_MODEL = "qwen3-embedding-0.6b-q8_0";
export const LOCAL_LLM_ENDPOINT = "http://127.0.0.1:8080/v1";
export const LOCAL_LLM_MODEL = "qwen3.8-9b-distill-q4km";
export const CLI_DROID_MODEL = "glm-5.3-flash";

export const EMPTY_PROVIDER_ERROR = "Both models need an endpoint and a model.";

export type ProviderKind = "embed" | "llm";

export function defaultEmbed(): ProviderPrefT {
  return {
    where: "local",
    endpoint: LOCAL_EMBED_ENDPOINT,
    model: LOCAL_EMBED_MODEL,
    remoteEndpoint: "",
    remoteModel: "",
  };
}

export function defaultLlm(): ProviderPrefT {
  return {
    where: "local",
    endpoint: LOCAL_LLM_ENDPOINT,
    model: LOCAL_LLM_MODEL,
    remoteEndpoint: "",
    remoteModel: "",
  };
}

export function visibleProvider(box: ProviderPrefT): {
  endpoint: string;
  model: string;
} {
  if (box.where === "remote") return { endpoint: box.remoteEndpoint, model: box.remoteModel };
  if (box.where === "cli") return { endpoint: box.cliEndpoint ?? "", model: box.cliModel ?? "" };
  return { endpoint: box.endpoint, model: box.model };
}

export function providerReady(box: ProviderPrefT): boolean {
  if (box.where === "cli") return agentForCli(box.cliEndpoint ?? "") !== null;
  const visible = visibleProvider(box);
  return visible.endpoint.trim() !== "" && visible.model.trim() !== "";
}

/** Switching modes stashes the one you leave. It does not clear that stash. */
export function switchProvider(box: ProviderPrefT, where: ProviderPrefT["where"]): ProviderPrefT {
  if (box.where === where) return box;
  if (where !== "cli") return { ...box, where };
  const hasCli = (box.cliEndpoint ?? "").trim() !== "";
  return {
    ...box,
    where,
    cliEndpoint: hasCli ? box.cliEndpoint : "droid",
    cliModel: hasCli ? (box.cliModel ?? "") : CLI_DROID_MODEL,
  };
}

export function editProvider(box: ProviderPrefT, field: "endpoint" | "model", value: string): ProviderPrefT {
  const cap = field === "model" ? 256 : box.where === "cli" ? 64 : 2048;
  const next = value.slice(0, cap);
  if (box.where === "remote") {
    return field === "endpoint" ? { ...box, remoteEndpoint: next } : { ...box, remoteModel: next };
  }
  if (box.where === "cli") {
    return field === "endpoint" ? { ...box, cliEndpoint: next } : { ...box, cliModel: next };
  }
  return field === "endpoint" ? { ...box, endpoint: next } : { ...box, model: next };
}

export function providerNote(kind: ProviderKind, where: ProviderPrefT["where"]): string {
  if (kind === "embed") {
    return where === "remote"
      ? "Remote /v1/embeddings. Keep 1,024 dimensions and cosine distance."
      : "Local. 1,024 dimensions, cosine distance.";
  }
  if (where === "cli") return "CLI. Ask sends one question. Embeddings stay on the card above.";
  return where === "remote"
    ? "Remote /v1/chat/completions. Fact write and answers use this model."
    : "Local. Fact write and answers use this model.";
}

function statusModel(box: ProviderPrefT): string {
  const visible = visibleProvider(box);
  if (box.where === "cli" && visible.model.trim() === "") return visible.endpoint.trim();
  return visible.model;
}

export function connectedStatus(embed: ProviderPrefT, llm: ProviderPrefT): string {
  return `Connected · embeddings ${embed.where} · ${statusModel(embed)} · language model ${llm.where} · ${statusModel(llm)}`;
}
