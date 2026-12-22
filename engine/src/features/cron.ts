/**
 * Bun-native scheduling helpers around `Bun.cron` (Bun 1.5+).
 *
 * This wraps the **in-process** callback form:
 *   Bun.cron(expression, handler, { tz? }) -> CronJob { cron, stop, ref, unref }
 *
 * It does not register OS-level cron jobs (`Bun.cron(path, schedule, title)`)
 * or touch the user's crontab/launchd/Task Scheduler; engine schedules live
 * for the process lifetime and are cancelled via `job.stop()`.
 *
 * Validation uses `Bun.cron.parse()` with an explicit reference time/timezone
 * so callers and tests get deterministic next-run metadata. All callbacks are
 * wrapped so sync throws and rejected promises are reported through `onError`
 * instead of crashing the engine. No dynamic imports or eval.
 */

export const CRON_MAX_EXPRESSION_LENGTH = 200;

export type CronErrorCode =
  "invalid_expression" | "invalid_timezone" | "invalid_options" | "no_next_run" | "schedule_failed";

export interface CronValidationOptions {
  /** IANA time zone; defaults to the system local time zone. */
  tz?: string;
  /** Reference time for next-run calculation. Default `Date.now()`. */
  from?: Date | number;
}

export interface CronScheduleMetadata {
  expression: string;
  timezone: string | null;
  next: Date | null;
  nextIso: string | null;
}

export type CronValidationResult =
  | {
      ok: true;
      expression: string;
      next: Date | null;
      metadata: CronScheduleMetadata;
    }
  | {
      ok: false;
      code: CronErrorCode;
      message: string;
    };

export type CronNextRunsResult =
  { ok: true; runs: Date[]; metadata: CronScheduleMetadata } | { ok: false; code: CronErrorCode; message: string };

export interface ScheduleCronOptions extends CronValidationOptions {
  /** Allow the process to exit while the job is scheduled. Default `true`. */
  unref?: boolean;
  /** Receives sync exceptions and async rejections from the handler. Errors are swallowed if omitted. */
  onError?: (error: unknown) => void;
}

export interface ScheduledCronJob {
  readonly expression: string;
  readonly timezone: string | null;
  /** Next scheduled fire time computed at scheduling time (from `from`/now). */
  readonly next: Date | null;
  readonly stopped: boolean;
  /** Cancel the job. Idempotent. */
  stop(): void;
  /** Keep the process alive while scheduled. No-op after stop. */
  ref(): void;
  /** Allow process exit while scheduled. No-op after stop. */
  unref(): void;
}

export type ScheduleCronResult =
  { ok: true; job: ScheduledCronJob } | { ok: false; code: CronErrorCode; message: string };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

type CronFailure = { ok: false; code: CronErrorCode; message: string };

function normalizeReference(value: Date | number | undefined): number | CronFailure {
  if (value === undefined) return Date.now();
  const ms = value instanceof Date ? value.getTime() : value;
  if (typeof ms !== "number" || !Number.isFinite(ms)) {
    return {
      ok: false,
      code: "invalid_options",
      message: "from must be a valid Date or finite millisecond timestamp",
    };
  }
  return ms;
}

function classifyCronError(error: unknown): {
  code: CronErrorCode;
  message: string;
} {
  const message = errorMessage(error);
  if (/time\s*zone|timezone/i.test(message)) {
    return { code: "invalid_timezone", message };
  }
  if (/invalid cron expression|expected 5|out of range|cron/i.test(message)) {
    return { code: "invalid_expression", message };
  }
  return { code: "schedule_failed", message };
}

/**
 * Validate a 5-field cron expression (or `@yearly`/`@daily`/... nickname) and
 * compute its next fire time relative to `from` and `tz`. Pure/deterministic
 * when `from` and `tz` are provided.
 */
export function validateCronExpression(expression: string, options: CronValidationOptions = {}): CronValidationResult {
  if (typeof expression !== "string") {
    return {
      ok: false,
      code: "invalid_expression",
      message: "cron expression must be a string",
    };
  }
  const normalized = expression.trim();
  if (normalized === "" || normalized.length > CRON_MAX_EXPRESSION_LENGTH || /[\r\n\0]/.test(normalized)) {
    return {
      ok: false,
      code: "invalid_expression",
      message: `cron expression must be 1-${CRON_MAX_EXPRESSION_LENGTH} characters on one line`,
    };
  }
  if (options.tz !== undefined && (typeof options.tz !== "string" || options.tz.trim() === "")) {
    return {
      ok: false,
      code: "invalid_timezone",
      message: "tz must be a non-empty IANA time zone name",
    };
  }
  const reference = normalizeReference(options.from);
  if (typeof reference !== "number") return reference;

  try {
    const next =
      options.tz !== undefined
        ? Bun.cron.parse(normalized, reference, { tz: options.tz })
        : Bun.cron.parse(normalized, reference);
    if (next === null) {
      return {
        ok: false,
        code: "no_next_run",
        message: `cron expression ${JSON.stringify(normalized)} has no upcoming run within 8 years`,
      };
    }
    const metadata: CronScheduleMetadata = {
      expression: normalized,
      timezone: options.tz ?? null,
      next,
      nextIso: next.toISOString(),
    };
    return { ok: true, expression: normalized, next, metadata };
  } catch (error) {
    const classified = classifyCronError(error);
    return { ok: false, code: classified.code, message: classified.message };
  }
}

/**
 * Compute the next `count` fire times for an expression. Deterministic when
 * `from` and `tz` are provided; `count` is capped at 100.
 */
export function nextCronRuns(expression: string, count = 3, options: CronValidationOptions = {}): CronNextRunsResult {
  if (!Number.isSafeInteger(count) || count < 1 || count > 100) {
    return {
      ok: false,
      code: "invalid_options",
      message: "count must be an integer from 1 to 100",
    };
  }
  const validation = validateCronExpression(expression, options);
  if (!validation.ok) return { ok: false, code: validation.code, message: validation.message };
  const reference = normalizeReference(options.from);
  if (typeof reference !== "number") return { ok: false, code: reference.code, message: reference.message };

  const runs: Date[] = [];
  let cursor = reference;
  for (let index = 0; index < count; index += 1) {
    try {
      const next =
        options.tz !== undefined
          ? Bun.cron.parse(validation.expression, cursor, { tz: options.tz })
          : Bun.cron.parse(validation.expression, cursor);
      if (next === null) {
        return {
          ok: false,
          code: "no_next_run",
          message: `cron expression ${JSON.stringify(validation.expression)} has no upcoming run within 8 years`,
        };
      }
      runs.push(next);
      cursor = next.getTime();
    } catch (error) {
      const classified = classifyCronError(error);
      return { ok: false, code: classified.code, message: classified.message };
    }
  }
  return { ok: true, runs, metadata: validation.metadata };
}

/**
 * Schedule an in-process callback with `Bun.cron`. Validates first, wraps the
 * handler to catch sync/async failures, and returns a cancelable job handle.
 * Jobs are `unref()`'d by default so they never keep the process alive unless
 * the caller calls `job.ref()`.
 */
export function scheduleCron(
  expression: string,
  handler: (() => unknown) | ((this: unknown) => unknown),
  options: ScheduleCronOptions = {},
): ScheduleCronResult {
  if (typeof handler !== "function") {
    return {
      ok: false,
      code: "invalid_options",
      message: "cron handler must be a function",
    };
  }
  if (typeof Bun.cron !== "function") {
    return {
      ok: false,
      code: "schedule_failed",
      message: "Bun.cron is not available in this runtime",
    };
  }
  const validation = validateCronExpression(expression, options);
  if (!validation.ok) return validation;

  const report = (error: unknown): void => {
    try {
      options.onError?.(error);
    } catch {
      /* never let error reporting crash the scheduler */
    }
  };
  const wrapped = (): unknown => {
    try {
      const result = handler();
      if (
        result !== null &&
        (typeof result === "object" || typeof result === "function") &&
        typeof (result as { then?: unknown }).then === "function"
      ) {
        return Promise.resolve(result).catch((error: unknown) => {
          report(error);
          return undefined;
        });
      }
      return result;
    } catch (error) {
      report(error);
      return undefined;
    }
  };

  let handle: Bun.CronJob;
  try {
    handle =
      options.tz !== undefined
        ? Bun.cron(validation.expression as Bun.CronWithAutocomplete, wrapped, {
            tz: options.tz,
          })
        : Bun.cron(validation.expression as Bun.CronWithAutocomplete, wrapped);
  } catch (error) {
    const classified = classifyCronError(error);
    return { ok: false, code: classified.code, message: classified.message };
  }

  if (options.unref !== false) {
    try {
      handle.unref();
    } catch {
      /* unref is best-effort */
    }
  }

  let stopped = false;
  const job: ScheduledCronJob = {
    get expression() {
      return validation.expression;
    },
    get timezone() {
      return options.tz ?? null;
    },
    get next() {
      return validation.next;
    },
    get stopped() {
      return stopped;
    },
    stop() {
      if (stopped) return;
      stopped = true;
      try {
        handle.stop();
      } catch {
        /* stopping an already-stopped job is fine */
      }
    },
    ref() {
      if (stopped) return;
      try {
        handle.ref();
      } catch {
        /* ignore handle errors */
      }
    },
    unref() {
      if (stopped) return;
      try {
        handle.unref();
      } catch {
        /* ignore handle errors */
      }
    },
  };
  return { ok: true, job };
}
