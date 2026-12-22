/**
 * Bun-native text diff helpers built on `Bun.diff`.
 *
 * All entry points cap input sizes (default 1 MiB per input) and diff output
 * sizes (default 256 KiB) so expected-output checks cannot be blown up by
 * large transcripts or generated files. Pure and deterministic: no I/O,
 * network, dynamic imports, or eval.
 */

export const DIFF_DEFAULT_MAX_INPUT_BYTES = 1024 * 1024;
export const DIFF_DEFAULT_MAX_OUTPUT_BYTES = 256 * 1024;
export const DIFF_TRUNCATION_MARKER = "\n... [diff truncated]\n";

export type DiffErrorCode =
  | "invalid_input"
  | "invalid_options"
  | "input_too_large"
  | "output_too_large"
  | "diff_too_large"
  | "invalid_patch"
  | "patch_does_not_apply";

export class DiffError extends Error {
  readonly code: DiffErrorCode;

  constructor(code: DiffErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "DiffError";
    this.code = code;
  }
}

export interface DiffLimits {
  /** Maximum UTF-8 bytes for each input text. Default 1 MiB. */
  maxInputBytes?: number;
  /** Maximum UTF-8 bytes of patch output. Default 256 KiB. */
  maxOutputBytes?: number;
}

export interface DiffOptions extends DiffLimits {
  oldFileName?: string;
  newFileName?: string;
  /** Unchanged context lines around each hunk. Default 3; `Infinity` for whole file. */
  context?: number;
  ignoreCase?: boolean;
  ignoreWhitespace?: boolean;
  stripTrailingCr?: boolean;
  /** Skip diffs with more additions+removals; `undefined`/`Infinity` means no explicit limit. */
  maxEditLength?: number;
}

export interface EqualityOptions extends DiffLimits {
  ignoreCase?: boolean;
  ignoreWhitespace?: boolean;
  stripTrailingCr?: boolean;
}

export type DiffCheckResult =
  | {
      ok: true;
      equal: boolean;
      diff: string;
      additions: number;
      removals: number;
      truncated: boolean;
    }
  | {
      ok: false;
      code: DiffErrorCode;
      message: string;
    };

export type UnifiedPatchFile = ReturnType<typeof Bun.diff.parsePatch>[number];
export interface UnifiedPatchHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: string[];
}

interface ResolvedLimits {
  maxInputBytes: number;
  maxOutputBytes: number;
}

function positiveInt(value: number | undefined, fallback: number, name: string): number {
  const resolved = value ?? fallback;
  if (!Number.isSafeInteger(resolved) || resolved < 1) {
    throw new DiffError("invalid_options", `${name} must be a positive safe integer`);
  }
  return resolved;
}

function resolveLimits(limits: DiffLimits = {}): ResolvedLimits {
  return {
    maxInputBytes: positiveInt(limits.maxInputBytes, DIFF_DEFAULT_MAX_INPUT_BYTES, "maxInputBytes"),
    maxOutputBytes: positiveInt(limits.maxOutputBytes, DIFF_DEFAULT_MAX_OUTPUT_BYTES, "maxOutputBytes"),
  };
}

function byteLength(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

function assertText(value: unknown, name: string, limits: ResolvedLimits): string {
  if (typeof value !== "string") {
    throw new DiffError("invalid_input", `${name} must be a string`);
  }
  const bytes = byteLength(value);
  if (bytes > limits.maxInputBytes) {
    throw new DiffError(
      "input_too_large",
      `${name} is ${bytes} bytes, above the ${limits.maxInputBytes} byte diff input cap`,
    );
  }
  return value;
}

function validateNonNegative(value: number | undefined, name: string, integer: boolean): void {
  if (value === undefined) return;
  if (value === Infinity) return;
  if (typeof value !== "number" || Number.isNaN(value) || value < 0) {
    throw new DiffError("invalid_options", `${name} must be a non-negative number`);
  }
  if (integer && !Number.isSafeInteger(value)) {
    throw new DiffError("invalid_options", `${name} must be an integer`);
  }
}

function byteSliceUtf8(text: string, maxBytes: number): string {
  if (maxBytes <= 0 || text.length === 0) return "";
  if (byteLength(text) <= maxBytes) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    let end = mid;
    if (end > 0) {
      const code = text.charCodeAt(end - 1);
      if (code >= 0xd800 && code <= 0xdbff) end -= 1;
    }
    if (byteLength(text.slice(0, end)) <= maxBytes) lo = mid;
    else hi = mid - 1;
  }
  let end = lo;
  if (end > 0) {
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  }
  return text.slice(0, end);
}

function truncateUtf8(text: string, maxBytes: number): { text: string; truncated: boolean } {
  if (byteLength(text) <= maxBytes) return { text, truncated: false };
  const markerBytes = byteLength(DIFF_TRUNCATION_MARKER);
  if (maxBytes <= markerBytes) {
    return {
      text: byteSliceUtf8(DIFF_TRUNCATION_MARKER, maxBytes),
      truncated: true,
    };
  }
  const prefix = byteSliceUtf8(text, maxBytes - markerBytes);
  return { text: prefix + DIFF_TRUNCATION_MARKER, truncated: true };
}

function patchStats(patch: string): { additions: number; removals: number } {
  let additions = 0;
  let removals = 0;
  let inHunks = false;
  for (const line of patch.split("\n")) {
    if (line.startsWith("@@")) {
      inHunks = true;
      continue;
    }
    if (!inHunks) continue;
    if (line.startsWith("+")) additions += 1;
    else if (line.startsWith("-")) removals += 1;
  }
  return { additions, removals };
}

function buildPatchOptions(options: DiffOptions): Bun.diff.PatchOptions {
  validateNonNegative(options.context, "context", true);
  validateNonNegative(options.maxEditLength, "maxEditLength", false);
  const patchOptions: Bun.diff.PatchOptions = {};
  const oldName = options.oldFileName ?? (options.newFileName === undefined ? "expected" : undefined);
  const newName = options.newFileName ?? (options.oldFileName === undefined ? "actual" : undefined);
  if (oldName !== undefined) patchOptions.oldFileName = oldName;
  if (newName !== undefined) patchOptions.newFileName = newName;
  if (options.context !== undefined) patchOptions.context = options.context;
  if (options.ignoreCase !== undefined) patchOptions.ignoreCase = options.ignoreCase;
  if (options.ignoreWhitespace !== undefined) patchOptions.ignoreWhitespace = options.ignoreWhitespace;
  if (options.stripTrailingCr !== undefined) patchOptions.stripTrailingCr = options.stripTrailingCr;
  if (options.maxEditLength !== undefined) patchOptions.maxEditLength = options.maxEditLength;
  return patchOptions;
}

function computePatch(
  oldText: string,
  newText: string,
  options: DiffOptions,
): { patch: string; additions: number; removals: number } {
  const patchOptions = buildPatchOptions(options);
  let patch: string | undefined;
  try {
    patch = Bun.diff.createPatch(oldText, newText, patchOptions);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new DiffError("invalid_options", `diff could not be computed: ${message}`, { cause: error });
  }
  if (patch === undefined) {
    throw new DiffError("diff_too_large", "diff exceeds maxEditLength; narrow the inputs or raise maxEditLength");
  }
  const stats = patchStats(patch);
  return { patch, ...stats };
}

/**
 * Return a unified diff patch for two texts (`""` when equal). Throws
 * `DiffError` when inputs or output exceed the configured caps.
 */
export function unifiedDiff(oldText: string, newText: string, options: DiffOptions = {}): string {
  const limits = resolveLimits(options);
  const oldValue = assertText(oldText, "oldText", limits);
  const newValue = assertText(newText, "newText", limits);
  const { patch } = computePatch(oldValue, newValue, options);
  const bytes = byteLength(patch);
  if (bytes > limits.maxOutputBytes) {
    throw new DiffError(
      "output_too_large",
      `diff output is ${bytes} bytes, above the ${limits.maxOutputBytes} byte diff output cap`,
    );
  }
  return patch;
}

/**
 * Check helper for expected-output assertions. Never throws for oversized or
 * invalid input; returns a typed failure with a stable code. Large patches are
 * truncated to `maxOutputBytes` and flagged with `truncated: true`.
 */
export function diffForCheck(expected: string, actual: string, options: DiffOptions = {}): DiffCheckResult {
  try {
    const limits = resolveLimits(options);
    const oldValue = assertText(expected, "expected", limits);
    const newValue = assertText(actual, "actual", limits);
    const { patch, additions, removals } = computePatch(oldValue, newValue, options);
    if (patch === "") {
      return {
        ok: true,
        equal: true,
        diff: "",
        additions: 0,
        removals: 0,
        truncated: false,
      };
    }
    const capped = truncateUtf8(patch, limits.maxOutputBytes);
    return {
      ok: true,
      equal: false,
      diff: capped.text,
      additions,
      removals,
      truncated: capped.truncated,
    };
  } catch (error) {
    if (error instanceof DiffError) return { ok: false, code: error.code, message: error.message };
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, code: "invalid_input", message };
  }
}

/**
 * Equality check for two texts. Honours Bun.diff's ignore options and throws
 * `DiffError` only when inputs exceed the configured cap or options are invalid.
 */
export function textsEqual(oldText: string, newText: string, options: EqualityOptions = {}): boolean {
  const limits = resolveLimits(options);
  const oldValue = assertText(oldText, "oldText", limits);
  const newValue = assertText(newText, "newText", limits);
  if (!options.ignoreCase && !options.ignoreWhitespace && !options.stripTrailingCr) {
    return oldValue === newValue;
  }
  try {
    const hunks = Bun.diff.hunks(oldValue, newValue, {
      ...(options.ignoreCase !== undefined ? { ignoreCase: options.ignoreCase } : {}),
      ...(options.ignoreWhitespace !== undefined ? { ignoreWhitespace: options.ignoreWhitespace } : {}),
      ...(options.stripTrailingCr !== undefined ? { stripTrailingCr: options.stripTrailingCr } : {}),
    });
    return hunks.length === 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new DiffError("invalid_options", `text equality could not be checked: ${message}`, { cause: error });
  }
}

/**
 * Parse a unified diff using `Bun.diff.parsePatch`, capping the patch size.
 * Throws `DiffError` with code `invalid_patch` for malformed patches.
 */
export function parseUnifiedPatch(patch: string, limits: Pick<DiffLimits, "maxInputBytes"> = {}): UnifiedPatchFile[] {
  const resolved = resolveLimits(limits);
  const value = assertText(patch, "patch", resolved);
  try {
    return Bun.diff.parsePatch(value);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new DiffError("invalid_patch", `patch could not be parsed: ${message}`, { cause: error });
  }
}

/**
 * Apply a unified diff (string, parsed file patch, or hunk list) to `source`
 * with input/output caps. Throws `DiffError` on caps, malformed patches, or
 * patches that do not apply.
 */
export function applyUnifiedPatch(
  source: string,
  patch: string | UnifiedPatchFile | UnifiedPatchHunk[],
  limits: DiffLimits = {},
): string {
  const resolved = resolveLimits(limits);
  const outputCap = resolved.maxOutputBytes;
  const value = assertText(source, "source", resolved);
  if (typeof patch === "string") assertText(patch, "patch", resolved);
  let result: string;
  try {
    result = Bun.diff.applyPatch(value, patch);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const code = (error as { code?: unknown }).code;
    if (code === "ERR_PATCH_DOES_NOT_APPLY") {
      throw new DiffError("patch_does_not_apply", message, { cause: error });
    }
    throw new DiffError("invalid_patch", `patch could not be applied: ${message}`, { cause: error });
  }
  const outputBytes = byteLength(result);
  if (outputBytes > outputCap) {
    throw new DiffError(
      "output_too_large",
      `patched output is ${outputBytes} bytes, above the ${outputCap} byte diff output cap`,
    );
  }
  return result;
}
