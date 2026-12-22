import { spawn } from "node:child_process";
import fs from "node:fs";
import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { ArtifactName } from "@shared/contracts/workflow";
import { type ArtifactRecordT, type CheckResultT, type CheckStatusT, CheckType } from "@shared/contracts/workflow-run";
import { clipUtf8 } from "@shared/workflow/prompt";
import { forgetProcessGroup, trackProcessGroup } from "../harness/spawn";
import { diffForCheck } from "../features/diff";
import { compareImages } from "../features/image";
import { renderMarkdownHtml } from "../features/markdown";
import { hasSymlinkComponent, resolveInside } from "./artifact-store";
import { validateJsonSchema } from "./schema-check";

const Duration = Type.String({
  minLength: 1,
  maxLength: 32,
  pattern: "^\\d{1,6}(?:ms|s|m|h)$",
});

export const CheckFile = Type.Object(
  {
    id: Type.String({ minLength: 1, maxLength: 120 }),
    type: CheckType,
    blocking: Type.Optional(Type.Boolean()),
    // command
    run: Type.Optional(Type.String({ minLength: 1, maxLength: 240 })),
    args: Type.Optional(Type.Array(Type.String({ maxLength: 400 }), { maxItems: 60 })),
    timeout: Type.Optional(Duration),
    /** Optional expected stdout for command checks (diffed with Bun.diff). */
    expected: Type.Optional(Type.String({ maxLength: 200_000 })),
    // artifact checks
    artifact: Type.Optional(ArtifactName),
    schema: Type.Optional(
      Type.String({
        minLength: 1,
        maxLength: 240,
        pattern: "^schemas/[A-Za-z0-9._/-]+\\.json$",
      }),
    ),
    path: Type.Optional(Type.String({ minLength: 1, maxLength: 240 })),
    pattern: Type.Optional(Type.String({ minLength: 1, maxLength: 500 })),
    flags: Type.Optional(Type.String({ minLength: 1, maxLength: 8 })),
    mode: Type.Optional(Type.Union([Type.Literal("present"), Type.Literal("absent")])),
    /** Render markdown artifacts to HTML before matching the regex. */
    render: Type.Optional(Type.Union([Type.Literal("raw"), Type.Literal("markdown")])),
    // visual / judge declarations
    baseline: Type.Optional(Type.String({ minLength: 1, maxLength: 240 })),
    tolerance: Type.Optional(Type.Number({ minimum: 0, maximum: 1 })),
    rubric: Type.Optional(Type.String({ minLength: 1, maxLength: 240 })),
    model: Type.Optional(Type.String({ maxLength: 128 })),
  },
  { additionalProperties: false },
);
export type CheckFileT = Static<typeof CheckFile>;

export type CheckFiles = Readonly<Record<string, string | Uint8Array>>;

export type CheckArtifact = { record: ArtifactRecordT; bytes: Uint8Array };

export type CheckContext = {
  stepId: string;
  attempt: number;
  /** Absolute attempt workspace. `file-exists` paths are resolved here. */
  workDir: string;
  artifacts: readonly CheckArtifact[];
  signal?: AbortSignal;
};

export type CommandRequest = {
  run: string;
  args: string[];
  cwd: string;
  timeoutMs: number;
  signal?: AbortSignal;
};

export type CommandResult = {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
};

export type CommandRunner = (request: CommandRequest) => Promise<CommandResult>;

export type CheckRunnerOptions = {
  files?: CheckFiles;
  read?: (rel: string) => string | null;
  commandRunner?: CommandRunner;
  /** Environment for host command checks (defaults to process.env for trusted callers). */
  env?: NodeJS.ProcessEnv;
  /** Set false in the untrusted VM tier: command checks must never run on the host. */
  allowCommands?: boolean;
  /** Binaries a host command check may execute (manifest capabilities.exec). */
  allowedExec?: readonly string[];
  clock?: () => number;
  maxOutputBytes?: number;
};

export type CheckRunner = {
  run(refs: readonly string[], context: CheckContext): Promise<CheckResultT[]>;
};

export function checkPasses(result: CheckResultT): boolean {
  if (result.status === "pass" || result.status === "skipped") return true;
  return result.status === "unsupported" && !result.blocking;
}

function parseDuration(text: string, fallbackMs: number): number {
  const match = /^(\d{1,6})(ms|s|m|h)$/.exec(text);
  if (!match) return fallbackMs;
  const amount = Number(match[1]);
  const unit = match[2];
  const factor = unit === "ms" ? 1 : unit === "s" ? 1_000 : unit === "m" ? 60_000 : 3_600_000;
  return Math.min(amount * factor, 600_000);
}

function limitText(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  return `${Buffer.from(text, "utf8").subarray(0, maxBytes).toString("utf8")}\n… [truncated]`;
}

function defaultCommandRunner(maxOutputBytes: number, env: NodeJS.ProcessEnv): CommandRunner {
  return (request) =>
    new Promise((resolve) => {
      let stdout = "";
      let stderr = "";
      let settled = false;
      let timedOut = false;
      const child = spawn(request.run, request.args, {
        cwd: request.cwd,
        env,
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32",
      });
      trackProcessGroup(child.pid);
      const killTree = (): void => {
        try {
          if (process.platform !== "win32" && child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
          else child.kill("SIGKILL");
        } catch {
          try {
            child.kill("SIGKILL");
          } catch {
            /* dead */
          }
        }
      };
      child.stdout?.setEncoding("utf8");
      child.stderr?.setEncoding("utf8");
      child.stdout?.on("data", (chunk: string) => {
        if (stdout.length < maxOutputBytes) stdout += chunk;
      });
      child.stderr?.on("data", (chunk: string) => {
        if (stderr.length < maxOutputBytes) stderr += chunk;
      });
      const finish = (code: number | null): void => {
        if (settled) return;
        settled = true;
        forgetProcessGroup(child.pid);
        clearTimeout(timer);
        request.signal?.removeEventListener("abort", abort);
        resolve({ code, stdout, stderr, timedOut });
      };
      const abort = (): void => {
        timedOut = true;
        killTree();
        finish(null);
      };
      const timer = setTimeout(() => {
        timedOut = true;
        killTree();
        finish(null);
      }, request.timeoutMs);
      request.signal?.addEventListener("abort", abort, { once: true });
      if (request.signal?.aborted) abort();
      child.on("error", (error) => {
        stderr += error.message;
        finish(null);
      });
      // 'close' fires after stdout/stderr are flushed; 'exit' can beat the last chunk.
      child.on("close", (code) => {
        // Reap any background descendants the direct child left in its group.
        killTree();
        finish(code);
      });
    });
}

function parseCheck(text: string): { ok: true; check: CheckFileT } | { ok: false; message: string } {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    const detail = error instanceof Error ? error.message : "invalid JSON";
    return { ok: false, message: `check file is not valid JSON: ${detail}` };
  }
  if (!Value.Check(CheckFile, value)) {
    const issue = [...Value.Errors(CheckFile, value)][0];
    return {
      ok: false,
      message: issue === undefined ? "check file is invalid" : `${issue.path}: ${issue.message}`,
    };
  }
  return { ok: true, check: value };
}

function baseResult(
  check: CheckFileT,
  status: CheckStatusT,
  durationMs: number,
  message: string,
  detailText?: string,
): CheckResultT {
  return {
    id: check.id,
    type: check.type,
    status,
    blocking: check.blocking ?? true,
    durationMs,
    message: message.length <= 1_000 ? message : `${message.slice(0, 999)}…`,
    ...(detailText === undefined ? {} : { detail: clipUtf8(detailText, 8_000) }),
    ...(check.artifact === undefined ? {} : { artifact: check.artifact }),
  };
}

function refId(ref: string): string {
  return ref.length <= 120 ? ref : ref.slice(-120);
}

function findArtifact(context: CheckContext, name: string | undefined): CheckArtifact | null {
  if (name === undefined) return null;
  return context.artifacts.find((artifact) => artifact.record.name === name) ?? null;
}

async function runOne(
  check: CheckFileT,
  context: CheckContext,
  options: Required<Pick<CheckRunnerOptions, "commandRunner" | "clock" | "maxOutputBytes" | "allowCommands">> & {
    read: (rel: string) => string | null;
    readBytes: (rel: string) => Uint8Array | null;
    allowedExec?: readonly string[];
  },
): Promise<CheckResultT> {
  const started = options.clock();
  const elapsed = (): number => Math.max(0, Math.min(3_600_000, options.clock() - started));
  const fail = (message: string, detail?: string): CheckResultT =>
    baseResult(check, "fail", elapsed(), message, detail);
  const error = (message: string, detail?: string): CheckResultT =>
    baseResult(check, "error", elapsed(), message, detail);
  const pass = (message: string, detail?: string): CheckResultT =>
    baseResult(check, "pass", elapsed(), message, detail);

  if (check.type === "command") {
    if (check.run === undefined) return error("command check needs a run executable");
    if (!options.allowCommands) {
      return error(`command check ${check.run} is disabled in the untrusted VM sandbox tier`);
    }
    if (options.allowedExec !== undefined) {
      // Match the exact declared executable. Accepting a basename would let a
      // path like `./evil/node` satisfy an allowlist entry of `node`.
      const declared = options.allowedExec.includes(check.run);
      const bare = check.run.trim() !== "" && !/[\\/]/.test(check.run) && options.allowedExec.includes(check.run);
      if (!declared || !bare) {
        return error(`command check ${check.run} is not declared in capabilities.exec`);
      }
    }
    if (context.signal?.aborted) return error("command check was cancelled");
    const result = await options.commandRunner({
      run: check.run,
      args: check.args ?? [],
      cwd: context.workDir,
      timeoutMs: parseDuration(check.timeout ?? "60s", 60_000),
      signal: context.signal,
    });
    const output = limitText(`${result.stdout}${result.stderr}`, options.maxOutputBytes).trim();
    if (result.timedOut) return error(`command ${check.run} timed out`, output);
    if (result.code !== 0) return fail(`command ${check.run} exited ${result.code ?? "without a code"}`, output);
    if (check.expected !== undefined) {
      const expected = check.expected.trim();
      const actual = result.stdout.trim();
      if (actual !== expected) {
        const compared = diffForCheck(`${expected}\n`, `${actual}\n`);
        if (!compared.ok) {
          return fail(`command ${check.run} output did not match expected output`, compared.message);
        }
        return fail(`command ${check.run} output did not match expected output`, compared.diff || output);
      }
    }
    return pass(`command ${check.run} exited 0`, output);
  }

  if (check.type === "json-schema") {
    const artifact = findArtifact(context, check.artifact);
    if (artifact === null) return fail(`artifact ${check.artifact ?? "(missing)"} was not observed`);
    if (check.schema === undefined) return error("json-schema check needs a schema path");
    const schemaText = options.read(check.schema);
    if (schemaText === null) return error(`schema ${check.schema} could not be read`);
    let schema: unknown;
    try {
      schema = JSON.parse(schemaText);
    } catch (parseError) {
      const detail = parseError instanceof Error ? parseError.message : "invalid JSON";
      return error(`schema ${check.schema} is not valid JSON`, detail);
    }
    let value: unknown;
    try {
      value = JSON.parse(Buffer.from(artifact.bytes).toString("utf8"));
    } catch (parseError) {
      const detail = parseError instanceof Error ? parseError.message : "invalid JSON";
      return fail(`artifact ${artifact.record.name} is not valid JSON`, detail);
    }
    const validation = validateJsonSchema(schema, value);
    if (validation.ok) return pass(`artifact ${artifact.record.name} matches ${check.schema}`);
    return fail(`artifact ${artifact.record.name} does not match ${check.schema}`, validation.errors.join("\n"));
  }

  if (check.type === "file-exists") {
    if (check.path === undefined) return error("file-exists check needs a path");
    const full = resolveInside(context.workDir, check.path);
    if (full === null || hasSymlinkComponent(context.workDir, check.path)) {
      return fail(`path ${check.path} leaves the attempt workspace`);
    }
    try {
      const stat = fs.lstatSync(full);
      if (stat.isSymbolicLink() || !stat.isFile()) return fail(`path ${check.path} is not a regular file`);
      if (stat.size === 0) return fail(`path ${check.path} is empty`);
      return pass(`path ${check.path} exists`, `${stat.size} bytes`);
    } catch {
      return fail(`path ${check.path} does not exist`);
    }
  }

  if (check.type === "regex") {
    const artifact = findArtifact(context, check.artifact);
    if (artifact === null) return fail(`artifact ${check.artifact ?? "(missing)"} was not observed`);
    if (check.pattern === undefined) return error("regex check needs a pattern");
    let pattern: RegExp;
    try {
      pattern = new RegExp(check.pattern, check.flags ?? "");
    } catch (patternError) {
      const detail = patternError instanceof Error ? patternError.message : "invalid pattern";
      return error(`regex ${check.pattern} is invalid`, detail);
    }
    const rawText = Buffer.from(artifact.bytes).toString("utf8");
    let text = rawText;
    if (check.render === "markdown") {
      try {
        text = renderMarkdownHtml(rawText, {
          maxBytes: 2_000_000,
          maxOutputBytes: 8_000_000,
        });
      } catch (renderError) {
        const detail = renderError instanceof Error ? renderError.message : "markdown could not be rendered";
        return error(`markdown artifact ${artifact.record.name} could not be rendered`, detail);
      }
    }
    const found = pattern.test(text);
    const mode = check.mode ?? "present";
    if (mode === "present") {
      return found
        ? pass(`pattern is present in ${artifact.record.name}`)
        : fail(`pattern ${check.pattern} is absent from ${artifact.record.name}`);
    }
    return found
      ? fail(`pattern ${check.pattern} is present in ${artifact.record.name}`)
      : pass(`pattern is absent from ${artifact.record.name}`);
  }

  if (check.type === "visual-diff") {
    if (check.artifact === undefined) return error("visual-diff check needs an artifact");
    if (check.baseline === undefined) return error("visual-diff check needs a baseline");
    const baseline = options.readBytes(check.baseline);
    // A declared baseline that is not shipped with the package is still an
    // explicitly unsupported visual check rather than a silent pass.
    if (baseline === null) {
      return baseResult(
        check,
        "unsupported",
        elapsed(),
        `${check.type} checks are not supported by this runtime slice`,
      );
    }
    const artifact = findArtifact(context, check.artifact);
    if (artifact === null) return fail(`artifact ${check.artifact} was not observed`);
    try {
      const compared = await compareImages(baseline, artifact.bytes);
      if (compared.equal) {
        return pass(
          `artifact ${artifact.record.name} matches ${check.baseline}`,
          `${compared.left.width}x${compared.left.height} ${compared.left.format}`,
        );
      }
      return fail(
        `artifact ${artifact.record.name} differs from ${check.baseline}`,
        `${compared.reason}; ${compared.left.width}x${compared.left.height} ${compared.left.format} vs ${compared.right.width}x${compared.right.height} ${compared.right.format}`,
      );
    } catch (decodeError) {
      const detail = decodeError instanceof Error ? decodeError.message : "image could not be decoded";
      return error("visual-diff image could not be decoded", detail);
    }
  }

  return baseResult(check, "unsupported", elapsed(), `${check.type} checks are not supported by this runtime slice`);
}

export function createCheckRunner(options: CheckRunnerOptions = {}): CheckRunner {
  const read = (rel: string): string | null => {
    if (options.read !== undefined) return options.read(rel);
    const value = options.files?.[rel];
    if (value === undefined) return null;
    return typeof value === "string" ? value : Buffer.from(value).toString("utf8");
  };
  const readBytes = (rel: string): Uint8Array | null => {
    const value = options.files?.[rel];
    if (value !== undefined) return typeof value === "string" ? Buffer.from(value, "utf8") : value;
    if (options.read !== undefined) {
      const text = options.read(rel);
      return text === null ? null : Buffer.from(text, "utf8");
    }
    return null;
  };
  const resolved = {
    commandRunner:
      options.commandRunner ?? defaultCommandRunner(options.maxOutputBytes ?? 16_000, options.env ?? process.env),
    clock: options.clock ?? Date.now,
    maxOutputBytes: options.maxOutputBytes ?? 8_000,
    allowCommands: options.allowCommands !== false,
    ...(options.allowedExec === undefined ? {} : { allowedExec: options.allowedExec }),
    read,
    readBytes,
  };
  return {
    async run(refs, context) {
      const results: CheckResultT[] = [];
      for (const ref of refs) {
        const text = read(ref);
        if (text === null) {
          results.push({
            id: refId(ref),
            type: "file-exists",
            status: "error",
            blocking: true,
            durationMs: 0,
            message: `check file ${ref} could not be read`,
          });
          continue;
        }
        const parsed = parseCheck(text);
        if (!parsed.ok) {
          results.push({
            id: refId(ref),
            type: "file-exists",
            status: "error",
            blocking: true,
            durationMs: 0,
            message: parsed.message,
          });
          continue;
        }
        results.push(await runOne(parsed.check, context, resolved));
      }
      return results;
    },
  };
}

/** Convenience: build a runner from options and run the refs once. */
export async function runCheckFiles(
  refs: readonly string[],
  context: CheckContext,
  options: CheckRunnerOptions = {},
): Promise<CheckResultT[]> {
  return createCheckRunner(options).run(refs, context);
}
