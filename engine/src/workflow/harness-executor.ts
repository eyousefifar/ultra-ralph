import { readFileSync } from "node:fs";
import type { AgentStepT } from "@shared/contracts/workflow";
import type { McpServerConfig } from "@shared/harness/mcp";
import {
  assemblePrompt,
  type PromptArtifact,
  type PromptCheck,
  type PromptRetry,
  type PromptSpec,
  type PromptTool,
} from "@shared/workflow/prompt";
import { resolveHarnessCommand } from "../harness/resolve";
import { runHarnessTurn } from "../harness/turn";
import type { UiHost } from "../ui-host/tool-server";
import { startUiSession, type UiSession } from "../ui-host/session";
import { resolveInside } from "./artifact-store";
import {
  StepExecutionError,
  type StepExecutionRequest,
  type StepExecutionResult,
  type StepExecutor,
  type StepInputArtifact,
} from "./executor";

export type HarnessStepExecutorOptions = {
  packageRoot: string;
  timeoutMs?: number;
  execPath?: string;
  /** Engine UI module; the `ui` tool is only attached when a host is available. */
  uiModule?: { host(): UiHost | null };
  /** Test/integration override; otherwise resolved from the agent kind and PATH. */
  command?: string;
};

function utf8Text(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null;
  const buffer = Buffer.from(bytes);
  const text = buffer.toString("utf8");
  return Buffer.from(text, "utf8").equals(buffer) ? text : null;
}

function promptArtifact(input: StepInputArtifact): PromptArtifact {
  const text = utf8Text(input.bytes);
  return {
    name: input.record.name,
    mediaType: input.record.mediaType,
    path: input.record.path,
    ...(text === null ? { bytes: input.bytes.byteLength } : { text }),
  };
}

function summarizeCheck(ref: string): PromptCheck {
  const base = ref.split("/").pop() ?? ref;
  return {
    id: base.replace(/\.(?:json|mjs|cjs|js|sh)$/, ""),
    summary: ref,
    blocking: true,
  };
}

function promptTools(step: AgentStepT): PromptTool[] {
  return (step.tools ?? []).map((id) => ({ id }));
}

function promptRetry(request: StepExecutionRequest): PromptRetry | undefined {
  if (request.feedback === undefined) return undefined;
  return {
    attempt: request.feedback.attempt,
    ...(request.feedback.checkId === undefined ? {} : { checkId: request.feedback.checkId }),
    message: request.feedback.message,
    ...(request.feedback.detail === undefined ? {} : { detail: request.feedback.detail }),
  };
}

/** Runs an agent step through the real headless harness adapters. */
export class HarnessStepExecutor implements StepExecutor {
  private readonly options: HarnessStepExecutorOptions;

  constructor(options: HarnessStepExecutorOptions) {
    this.options = options;
  }

  async execute(request: StepExecutionRequest): Promise<StepExecutionResult> {
    const step = request.step;
    if (step.type !== "agent") {
      throw new StepExecutionError("tool steps are not handled by the harness executor", "tool_failed", false);
    }
    const procedurePath = resolveInside(this.options.packageRoot, step.prompt);
    if (procedurePath === null) {
      throw new StepExecutionError(`prompt path ${step.prompt} leaves the package`, "contract_error", false);
    }
    let procedure: string;
    try {
      procedure = readFileSync(procedurePath, "utf8");
    } catch {
      throw new StepExecutionError(`prompt ${step.prompt} could not be read`, "contract_error", false);
    }

    const retry = promptRetry(request);
    const spec: PromptSpec = {
      step: {
        id: step.id,
        title: step.title,
        type: step.type,
        role: step.agent.role,
        objective: step.title,
      },
      procedure,
      inputs: request.inputs.map(promptArtifact),
      outputs: step.outputs ?? [],
      checks: (step.checks ?? []).map(summarizeCheck),
      tools: promptTools(step),
      ...(retry === undefined ? {} : { retry }),
    };
    const prompt = assemblePrompt(spec);

    const agent = step.agent.harness ?? "zcode";
    const command = this.options.command ?? resolveHarnessCommand(agent, process.env)?.command;
    if (command === undefined) {
      throw new StepExecutionError(`no headless route for ${agent}`, "missing_harness", false);
    }
    const access = step.access ?? ((step.outputs?.length ?? 0) > 0 ? "write" : "read");
    // Steps with the host UI tools can wait for a person (form/gate/Long UI).
    // Give those turns the full interactive window instead of killing the CLI
    // while the person is still answering.
    const timeoutMs = this.options.timeoutMs ?? (step.tools?.includes("ui") ? 30 * 60_000 : 180_000);

    let session: UiSession | undefined;
    try {
      let mcpServers: McpServerConfig[] | undefined;
      if (step.tools?.includes("ui")) {
        const host = this.options.uiModule?.host() ?? null;
        if (host !== null) {
          session = await startUiSession({
            host,
            ...(this.options.execPath === undefined ? {} : { execPath: this.options.execPath }),
          });
          mcpServers = [session.server];
        }
      }
      try {
        const text = await runHarnessTurn({
          agent,
          command,
          cwd: request.workDir,
          prompt,
          model: step.agent.model ?? "",
          access,
          signal: request.signal,
          env: process.env,
          timeoutMs,
          ...(mcpServers === undefined ? {} : { mcpServers }),
        });
        return { response: text, stdout: text, exitCode: 0 };
      } catch (error) {
        const message = error instanceof Error ? error.message : "harness turn failed";
        throw new StepExecutionError(message, "harness_error");
      }
    } finally {
      await session?.close().catch(() => undefined);
    }
  }
}
