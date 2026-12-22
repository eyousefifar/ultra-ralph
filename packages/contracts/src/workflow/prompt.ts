import type { ArtifactDeclT } from "../contracts/workflow";

/** Character budget shared by inlined input artifact bodies. */
export const ARTIFACT_TEXT_BUDGET = 32_000;
/** Character budget shared by optional memory packs. */
export const MEMORY_TEXT_BUDGET = 6_000;
/** Byte budget for retry feedback (docs: bounded to 8 KB). */
export const FEEDBACK_BYTE_BUDGET = 8_000;
/** Upper bound for the procedure section; acceptance is never clipped. */
export const PROCEDURE_CHAR_LIMIT = 60_000;

export type PromptArtifact = {
  name: string;
  mediaType: string;
  path?: string;
  schema?: string;
  /** Text artifacts are inlined up to the step budget; binaries stay paths. */
  text?: string;
  bytes?: number;
};

export type PromptCheck = { id: string; summary: string; blocking?: boolean };
export type PromptTool = {
  id: string;
  description?: string;
  kind?: "host" | "package" | "mcp";
};
export type PromptMemory = { name: string; text: string };

/** Retry feedback from a previous failed attempt. Never a transcript. */
export type PromptRetry = {
  attempt: number;
  checkId?: string;
  message: string;
  detail?: string;
};

export type PromptStep = {
  id: string;
  title: string;
  type: "agent" | "tool" | "gate";
  role?: string;
  objective?: string;
};

export type PromptSpec = {
  step: PromptStep;
  procedure: string;
  inputs: readonly PromptArtifact[];
  outputs: readonly ArtifactDeclT[];
  checks?: readonly PromptCheck[];
  tools?: readonly PromptTool[];
  constraints?: readonly string[];
  memory?: readonly PromptMemory[];
  retry?: PromptRetry;
};

/** Clip by characters for prose. The marker itself is never counted as content. */
export function clipText(text: string, maxChars: number): string {
  if (maxChars <= 0) return "";
  if (text.length <= maxChars) return text;
  const marker = "\n… [truncated]";
  if (maxChars <= marker.length) return text.slice(0, maxChars);
  const room = maxChars - marker.length;
  return `${text.slice(0, room)}${marker}`;
}

function fitUtf8(text: string, maxBytes: number): string {
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (Buffer.byteLength(text.slice(0, mid), "utf8") <= maxBytes) low = mid;
    else high = mid - 1;
  }
  return text.slice(0, low);
}

/** Clip by UTF-8 bytes, used for feedback where the docs set a byte cap. */
export function clipUtf8(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  const marker = "\n… [truncated]";
  const markerBytes = Buffer.byteLength(marker, "utf8");
  if (maxBytes <= markerBytes) return fitUtf8(text, maxBytes);
  return `${fitUtf8(text, maxBytes - markerBytes)}${marker}`;
}

function outputPath(stepId: string, output: ArtifactDeclT): string {
  return output.path ?? `.ultra/artifacts/${stepId}/${output.name}`;
}

function inputsSection(spec: PromptSpec): string {
  if (spec.inputs.length === 0) return "## Inputs\n\nNo input artifacts.";
  const textCount = spec.inputs.filter((artifact) => artifact.text !== undefined).length;
  let remaining = ARTIFACT_TEXT_BUDGET;
  let textLeft = textCount;
  const blocks: string[] = [];
  for (const artifact of spec.inputs) {
    const header = [`### \`${artifact.name}\``, `- media type: ${artifact.mediaType}`];
    if (artifact.path !== undefined) header.push(`- path: \`${artifact.path}\``);
    if (artifact.schema !== undefined) header.push(`- schema: \`${artifact.schema}\``);
    let body: string;
    if (artifact.text !== undefined) {
      if (remaining <= 0 || textLeft <= 0) {
        body = "(text omitted: prompt artifact budget exhausted)";
      } else {
        const share = Math.floor(remaining / textLeft);
        body = clipText(artifact.text, share);
        remaining -= Math.min(artifact.text.length, share);
        textLeft -= 1;
      }
    } else if (artifact.bytes !== undefined) {
      body = `(binary artifact, ${artifact.bytes} bytes; read it at the path above)`;
    } else {
      body = "(artifact value is available at the path above)";
    }
    blocks.push(`${header.join("\n")}\n\n${body}`);
  }
  return `## Inputs\n\n${blocks.join("\n\n")}`;
}

function toolsSection(tools: readonly PromptTool[]): string | null {
  if (tools.length === 0) return null;
  const lines = tools.map((tool) => {
    const kind = tool.kind === undefined ? "" : ` (${tool.kind})`;
    const description = tool.description === undefined ? "" : ` — ${tool.description}`;
    return `- \`${tool.id}\`${kind}${description}`;
  });
  return `## Tools\n\n${lines.join("\n")}`;
}

function acceptanceSection(spec: PromptSpec): string {
  const outputLines =
    spec.outputs.length === 0
      ? ["- No declared outputs."]
      : spec.outputs.map((output) => {
          const schema = output.schema === undefined ? "" : `; schema \`${output.schema}\``;
          return `- \`${output.name}\` → \`${outputPath(spec.step.id, output)}\` (${output.mediaType}${schema})`;
        });
  const checks = spec.checks ?? [];
  const checkLines =
    checks.length === 0
      ? ["- No checks declared."]
      : checks.map((check) => {
          const blocking = check.blocking === false ? "advisory" : "blocking";
          return `- \`${check.id}\` (${blocking}): ${check.summary}`;
        });
  return [
    "## Acceptance",
    "",
    "Outputs (write these files):",
    ...outputLines,
    "",
    "Checks that must pass:",
    ...checkLines,
  ].join("\n");
}

function constraintsSection(constraints: readonly string[]): string | null {
  const items = constraints.map((item) => item.trim()).filter((item) => item.length > 0);
  if (items.length === 0) return null;
  return `## Constraints\n\n${items.map((item) => `- ${item}`).join("\n")}`;
}

function retrySection(retry: PromptRetry): string {
  const check = retry.checkId === undefined ? "" : `Check \`${retry.checkId}\` failed: `;
  const body = [`Attempt ${retry.attempt} did not pass.`, "", `${check}${retry.message}`];
  if (retry.detail !== undefined && retry.detail.trim().length > 0) {
    body.push("", retry.detail.trim());
  }
  return `## Retry feedback\n\n${clipUtf8(body.join("\n"), FEEDBACK_BYTE_BUDGET)}`;
}

function memorySection(memory: readonly PromptMemory[]): string | null {
  if (memory.length === 0) return null;
  let remaining = MEMORY_TEXT_BUDGET;
  const blocks: string[] = [];
  for (const pack of memory) {
    const share = Math.max(0, Math.floor(remaining / (memory.length - blocks.length)));
    const body = clipText(pack.text.trim(), share);
    remaining -= Math.min(pack.text.length, share);
    blocks.push(`### ${pack.name}\n\n${body}`);
  }
  return `## Memory\n\n${blocks.join("\n\n")}`;
}

/**
 * Assemble the deterministic step prompt in the documented order:
 * Role, Objective, Inputs, Procedure, Tools, Acceptance, Constraints,
 * Retry feedback, Memory. Acceptance paths and checks are never clipped.
 * There is no transcript parameter by design.
 */
export function assemblePrompt(spec: PromptSpec): string {
  const sections: string[] = [];
  const role = spec.step.role?.trim() || `You are the ${spec.step.title} step.`;
  const objective = spec.step.objective?.trim() || spec.step.title;
  sections.push(`## Role\n\n${role}`);
  sections.push(`## Objective\n\n${objective}`);
  sections.push(inputsSection(spec));
  const procedure = spec.procedure.trim();
  if (procedure.length > 0) {
    sections.push(`## Procedure\n\n${clipText(procedure, PROCEDURE_CHAR_LIMIT)}`);
  }
  const tools = toolsSection(spec.tools ?? []);
  if (tools !== null) sections.push(tools);
  sections.push(acceptanceSection(spec));
  const constraints = constraintsSection(spec.constraints ?? []);
  if (constraints !== null) sections.push(constraints);
  if (spec.retry !== undefined) sections.push(retrySection(spec.retry));
  const memory = memorySection(spec.memory ?? []);
  if (memory !== null) sections.push(memory);
  return `${sections.join("\n\n")}\n`;
}
