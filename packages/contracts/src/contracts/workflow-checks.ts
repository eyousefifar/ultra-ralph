import { Value } from "@sinclair/typebox/value";
import {
  type ArtifactDeclT,
  type CapabilitiesT,
  type WorkflowManifestT,
  type WorkflowStepT,
  WorkflowManifest,
} from "./workflow";

/** A semantic issue in the manifest, before any package files are inspected. */
export type WorkflowIssue = { field: string; message: string };

/** Relative package/workspace path: no absolute roots, drive letters, `.`/`..`, or backslashes. */
export function isSafeRelativePath(rel: string): boolean {
  if (rel.length === 0 || rel.length > 260) return false;
  if (rel.startsWith("/") || rel.includes("\\") || rel.includes("\0")) return false;
  if (/^[A-Za-z]:/.test(rel)) return false;
  return rel.split("/").every((part) => part !== "" && part !== "." && part !== ".." && part !== "__proto__");
}

const HOST_TOOLS = new Set(["ui", "browser", "filesystem"]);
const HOST_TOOL_PREFIX = "host:";
const NET_PREFIX = "net:";
const FS_READ_PREFIX = "fs:read:";
const FS_WRITE_PREFIX = "fs:write:";
const EXEC_PREFIX = "exec:";
const SECRET_PREFIX = "secret:";

/** A tool capability string that the package capability block does not cover. */
export function capabilityGap(capabilities: CapabilitiesT, needed: string): string | null {
  if (needed.startsWith(NET_PREFIX)) {
    const host = needed.slice(NET_PREFIX.length);
    return (capabilities.net ?? []).includes(host) ? null : `network host ${host} is not declared`;
  }
  if (needed.startsWith(FS_READ_PREFIX)) {
    const glob = needed.slice(FS_READ_PREFIX.length);
    return (capabilities.fs?.read ?? []).includes(glob) ? null : `filesystem read ${glob} is not declared`;
  }
  if (needed.startsWith(FS_WRITE_PREFIX)) {
    const glob = needed.slice(FS_WRITE_PREFIX.length);
    return (capabilities.fs?.write ?? []).includes(glob) ? null : `filesystem write ${glob} is not declared`;
  }
  if (needed.startsWith(EXEC_PREFIX)) {
    const bin = needed.slice(EXEC_PREFIX.length);
    return (capabilities.exec ?? []).includes(bin) ? null : `executable ${bin} is not declared`;
  }
  if (needed.startsWith(SECRET_PREFIX)) {
    const name = needed.slice(SECRET_PREFIX.length);
    return (capabilities.secrets ?? []).includes(name) ? null : `secret ${name} is not declared`;
  }
  return `capability ${needed} uses an unknown namespace`;
}

/** Explicit `needs`, or producers of declared inputs when `needs` is omitted. */
export function effectiveNeeds(manifest: WorkflowManifestT): Map<string, string[]> {
  const producer = new Map<string, string>();
  for (const step of manifest.steps) {
    for (const output of step.outputs ?? []) producer.set(output.name, step.id);
  }
  const needs = new Map<string, string[]>();
  for (const step of manifest.steps) {
    if (step.needs) {
      needs.set(step.id, [...new Set(step.needs)]);
      continue;
    }
    const inferred: string[] = [];
    for (const name of step.inputs ?? []) {
      const source = producer.get(name);
      if (source && source !== step.id) inferred.push(source);
    }
    needs.set(step.id, [...new Set(inferred)]);
  }
  return needs;
}

function duplicateNames(names: readonly string[]): string[] {
  const seen = new Set<string>();
  const dupes: string[] = [];
  for (const name of names) {
    if (seen.has(name)) dupes.push(name);
    seen.add(name);
  }
  return dupes;
}

function artifactIssues(decls: readonly ArtifactDeclT[], field: string, requireJsonSchema: boolean): WorkflowIssue[] {
  const issues: WorkflowIssue[] = [];
  for (const name of duplicateNames(decls.map((decl) => decl.name))) {
    issues.push({ field, message: `duplicate artifact name ${name}` });
  }
  decls.forEach((decl, i) => {
    if (decl.path !== undefined && !isSafeRelativePath(decl.path)) {
      issues.push({
        field: `${field}[${i}].path`,
        message: `artifact path ${decl.path} is not a safe relative path`,
      });
    }
    if (requireJsonSchema && decl.mediaType === "application/json" && decl.schema === undefined) {
      issues.push({
        field: `${field}[${i}].schema`,
        message: `JSON artifact ${decl.name} needs a schema`,
      });
    }
  });
  return issues;
}

/**
 * Semantic rules TypeBox cannot express. Fields are manifest-relative paths so
 * the compiler can prefix them with `workflow.json`.
 */
export function manifestIssues(manifest: WorkflowManifestT): WorkflowIssue[] {
  const issues: WorkflowIssue[] = [];
  const push = (field: string, message: string): void => {
    issues.push({ field, message });
  };

  const byId = new Map<string, WorkflowStepT>();
  const indexById = new Map<string, number>();
  manifest.steps.forEach((step, index) => {
    if (byId.has(step.id)) {
      push(`steps[${index}].id`, `duplicate step id ${step.id}`);
      return;
    }
    byId.set(step.id, step);
    indexById.set(step.id, index);
  });

  if (!byId.has(manifest.entry)) push("entry", `entry step ${manifest.entry} is not defined`);

  issues.push(...artifactIssues(manifest.inputs, "inputs", false));
  issues.push(...artifactIssues(manifest.outputs, "outputs", true));

  const inputNames = new Set(manifest.inputs.map((decl) => decl.name));
  const producers = new Map<string, string>();
  manifest.steps.forEach((step, stepIndex) => {
    (step.outputs ?? []).forEach((decl, outputIndex) => {
      const field = `steps[${stepIndex}].outputs[${outputIndex}]`;
      if (inputNames.has(decl.name)) {
        push(`${field}.name`, `artifact ${decl.name} shadows a workflow input`);
      }
      const existing = producers.get(decl.name);
      if (existing !== undefined) {
        push(`${field}.name`, `artifact ${decl.name} is already produced by ${existing}`);
      } else {
        producers.set(decl.name, step.id);
      }
    });
  });

  const needs = effectiveNeeds(manifest);

  manifest.steps.forEach((step, stepIndex) => {
    issues.push(...artifactIssues(step.outputs ?? [], `steps[${stepIndex}].outputs`, true));
    (step.needs ?? []).forEach((need, needIndex) => {
      if (!byId.has(need)) {
        push(`steps[${stepIndex}].needs[${needIndex}]`, `dependency ${need} is not defined`);
      }
    });
    for (const duplicate of duplicateNames(step.needs ?? [])) {
      push(`steps[${stepIndex}].needs`, `duplicate dependency ${duplicate}`);
    }
    for (const duplicate of duplicateNames(step.inputs ?? [])) {
      push(`steps[${stepIndex}].inputs`, `duplicate input ${duplicate}`);
    }
    if (step.when && !inputNames.has(step.when.artifact) && !(step.inputs ?? []).includes(step.when.artifact)) {
      push(`steps[${stepIndex}].when.artifact`, `artifact ${step.when.artifact} is not an input of this step`);
    }
  });

  // Ancestors follow `needs` edges (a step depends on the producers it names).
  const ancestors = new Map<string, Set<string>>();
  const visit = (id: string, stack: Set<string>): Set<string> => {
    const known = ancestors.get(id);
    if (known) return known;
    if (stack.has(id)) return new Set();
    const nextStack = new Set(stack).add(id);
    const found = new Set<string>();
    for (const need of needs.get(id) ?? []) {
      found.add(need);
      for (const ancestor of visit(need, nextStack)) found.add(ancestor);
    }
    ancestors.set(id, found);
    return found;
  };
  for (const step of manifest.steps) visit(step.id, new Set());

  manifest.steps.forEach((step, stepIndex) => {
    (step.inputs ?? []).forEach((name, inputIndex) => {
      if (inputNames.has(name)) return;
      const producer = producers.get(name);
      const upstream = producer !== undefined ? ancestors.get(step.id)?.has(producer) === true : false;
      if (!upstream) {
        const detail = producer === undefined ? "is not declared" : `from ${producer} is not upstream`;
        push(`steps[${stepIndex}].inputs[${inputIndex}]`, `artifact ${name} ${detail}`);
      }
    });
  });

  // Reachability from the entry, following dependents and gate routes.
  const reachable = new Set<string>();
  const queue = [manifest.entry];
  while (queue.length > 0) {
    const id = queue.shift() as string;
    if (reachable.has(id) || !byId.has(id)) continue;
    reachable.add(id);
    const step = byId.get(id) as WorkflowStepT;
    for (const other of manifest.steps) {
      if ((needs.get(other.id) ?? []).includes(id)) queue.push(other.id);
    }
    if (step.type === "gate") {
      for (const action of step.actions) {
        if (action.route !== undefined) queue.push(action.route);
      }
    }
  }
  manifest.steps.forEach((step, stepIndex) => {
    if (!reachable.has(step.id) && byId.has(manifest.entry)) {
      push(`steps[${stepIndex}].id`, `step ${step.id} is not reachable from entry ${manifest.entry}`);
    }
  });

  // Execution edges: dependency -> dependent, plus gate route -> target. A
  // cycle is legal only when every cycle passes through a gate with maxVisits.
  const cycleGraph = new Map<string, string[]>();
  for (const step of manifest.steps) cycleGraph.set(step.id, []);
  for (const step of manifest.steps) {
    for (const need of needs.get(step.id) ?? []) {
      cycleGraph.get(need)?.push(step.id);
    }
  }
  for (const step of manifest.steps) {
    if (step.type !== "gate") continue;
    const routes = step.actions.flatMap((action) => (action.route !== undefined ? [action.route] : []));
    cycleGraph.set(step.id, [...(cycleGraph.get(step.id) ?? []), ...routes]);
  }
  const cycleGuards = new Set(
    manifest.steps.filter((step) => step.type === "gate" && step.maxVisits !== undefined).map((step) => step.id),
  );
  const cycleNodes = manifest.steps.filter((step) => !cycleGuards.has(step.id));
  const color = new Map<string, "gray" | "black">();
  let cycleAt: string | null = null;
  const walk = (id: string): void => {
    if (cycleAt !== null) return;
    color.set(id, "gray");
    for (const next of cycleGraph.get(id) ?? []) {
      if (!byId.has(next) || cycleGuards.has(next)) continue;
      const state = color.get(next);
      if (state === "gray") {
        cycleAt = id;
        return;
      }
      if (state !== "black") walk(next);
    }
    color.set(id, "black");
  };
  for (const id of cycleNodes.map((step) => step.id)) {
    if (!color.has(id)) walk(id);
    if (cycleAt !== null) break;
  }
  if (cycleAt !== null) {
    const at = indexById.get(cycleAt) ?? 0;
    push(`steps[${at}].needs`, "cycle does not pass through a gate with maxVisits");
  }

  const toolIds = new Set((manifest.tools ?? []).map((tool) => tool.id));
  const agentToolIds = new Set((manifest.agentTools ?? []).map((tool) => tool.id));
  for (const duplicate of duplicateNames((manifest.tools ?? []).map((tool) => tool.id))) {
    push("tools", `duplicate package tool id ${duplicate}`);
  }
  for (const duplicate of duplicateNames((manifest.agentTools ?? []).map((tool) => tool.id))) {
    push("agentTools", `duplicate agent tool id ${duplicate}`);
  }

  const exec = new Set(manifest.capabilities.exec ?? []);

  manifest.steps.forEach((step, stepIndex) => {
    if (step.type === "agent") {
      (step.tools ?? []).forEach((tool, toolIndex) => {
        const host = HOST_TOOLS.has(tool) || tool.startsWith(HOST_TOOL_PREFIX);
        if (!host && !toolIds.has(tool) && !agentToolIds.has(tool)) {
          push(`steps[${stepIndex}].tools[${toolIndex}]`, `tool ${tool} is not declared`);
        }
        if (tool === "ui" && (manifest.capabilities.ui?.windows ?? 0) < 1) {
          push(`steps[${stepIndex}].tools[${toolIndex}]`, "ui tool needs capabilities.ui.windows >= 1");
        }
      });
      (step.checks ?? []).forEach((check, checkIndex) => {
        if (!check.startsWith("checks/")) {
          push(`steps[${stepIndex}].checks[${checkIndex}]`, `check ${check} must live under checks/`);
        }
      });
      return;
    }
    if (step.type === "tool") {
      if ((step.tool === undefined) === (step.run === undefined)) {
        push(`steps[${stepIndex}]`, "tool step needs exactly one of tool or run");
      }
      if (step.tool !== undefined && !toolIds.has(step.tool)) {
        push(`steps[${stepIndex}].tool`, `package tool ${step.tool} is not declared`);
      }
      if (step.run !== undefined && !exec.has(step.run)) {
        push(`steps[${stepIndex}].run`, `executable ${step.run} is not in capabilities.exec`);
      }
      (step.checks ?? []).forEach((check, checkIndex) => {
        if (!check.startsWith("checks/")) {
          push(`steps[${stepIndex}].checks[${checkIndex}]`, `check ${check} must live under checks/`);
        }
      });
      return;
    }
    for (const duplicate of duplicateNames(step.actions.map((action) => action.id))) {
      push(`steps[${stepIndex}].actions`, `duplicate gate action id ${duplicate}`);
    }
    step.actions.forEach((action, actionIndex) => {
      if (action.route !== undefined && !byId.has(action.route)) {
        push(`steps[${stepIndex}].actions[${actionIndex}].route`, `route ${action.route} is not defined`);
      }
    });
  });

  const agentTools = manifest.agentTools ?? [];
  agentTools.forEach((tool, toolIndex) => {
    if (tool.kind !== "host" && tool.schema === undefined) {
      push(`agentTools[${toolIndex}].schema`, `${tool.kind} agent tool needs an argument schema`);
    }
    if (tool.kind === "package") {
      if (tool.tool === undefined) push(`agentTools[${toolIndex}].tool`, "package agent tool needs a tool id");
      else if (!toolIds.has(tool.tool))
        push(`agentTools[${toolIndex}].tool`, `package tool ${tool.tool} is not declared`);
    }
    if (tool.kind === "mcp") {
      if (tool.command === undefined) push(`agentTools[${toolIndex}].command`, "MCP agent tool needs a command");
      else if (!exec.has(tool.command))
        push(`agentTools[${toolIndex}].command`, `executable ${tool.command} is not in capabilities.exec`);
    }
    (tool.capabilities ?? []).forEach((needed, capIndex) => {
      const gap = capabilityGap(manifest.capabilities, needed);
      if (gap !== null) push(`agentTools[${toolIndex}].capabilities[${capIndex}]`, gap);
    });
  });

  (manifest.setup?.steps ?? []).forEach((setup, setupIndex) => {
    if (!exec.has(setup.run)) {
      push(`setup.steps[${setupIndex}].run`, `setup command ${setup.run} is not in capabilities.exec`);
    }
  });

  (manifest.requires?.tools ?? []).forEach((tool, toolIndex) => {
    if (tool.check === undefined) {
      push(`requires.tools[${toolIndex}].check`, `external tool ${tool.name} needs a check command`);
    }
  });

  return issues;
}

function schemaRefusal(value: unknown): string | null {
  if (Value.Check(WorkflowManifest, value)) return null;
  const detail = [...Value.Errors(WorkflowManifest, value)]
    .slice(0, 5)
    .map((issue) => `${issue.path || "(root)"}: ${issue.message}`)
    .join("; ");
  return `workflow.json does not match ultra.workflow/1 — ${detail || "invalid"}`;
}

/** TypeBox check, then semantic rules. Null means the manifest may be compiled. */
export function workflowRefusal(value: unknown): string | null {
  const schema = schemaRefusal(value);
  if (schema !== null) return schema;
  const issues = manifestIssues(value as WorkflowManifestT);
  if (issues.length === 0) return null;
  return issues
    .slice(0, 8)
    .map((issue) => `${issue.field}: ${issue.message}`)
    .join("; ");
}
