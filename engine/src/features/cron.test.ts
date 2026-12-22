import { describe, expect, it, jest } from "bun:test";
import { nextCronRuns, scheduleCron, validateCronExpression, type ScheduledCronJob } from "./cron";

const BASE = Date.parse("2026-01-01T00:00:00.000Z");

describe("cron validation", () => {
  it("parses valid expressions deterministically with from/tz", () => {
    const every15 = validateCronExpression("*/15 * * * *", {
      from: BASE,
      tz: "UTC",
    });
    expect(every15.ok).toBe(true);
    if (!every15.ok) throw new Error(every15.message);
    expect(every15.expression).toBe("*/15 * * * *");
    expect(every15.next?.toISOString()).toBe("2026-01-01T00:15:00.000Z");
    expect(every15.metadata).toEqual({
      expression: "*/15 * * * *",
      timezone: "UTC",
      next: new Date("2026-01-01T00:15:00.000Z"),
      nextIso: "2026-01-01T00:15:00.000Z",
    });

    const daily = validateCronExpression("@daily", {
      from: Date.parse("2026-01-01T12:00:00Z"),
      tz: "UTC",
    });
    expect(daily.ok).toBe(true);
    if (daily.ok) expect(daily.next?.toISOString()).toBe("2026-01-02T00:00:00.000Z");

    const weekdays = validateCronExpression("30 9 * * MON-FRI", {
      from: BASE,
      tz: "UTC",
    });
    expect(weekdays.ok).toBe(true);
    if (weekdays.ok) expect(weekdays.next?.toISOString()).toBe("2026-01-01T09:30:00.000Z");

    const trimmed = validateCronExpression("  @hourly  ", {
      from: BASE,
      tz: "UTC",
    });
    expect(trimmed.ok).toBe(true);
    if (trimmed.ok) expect(trimmed.expression).toBe("@hourly");
  });

  it("reports invalid expressions, timezones, impossible schedules and options", () => {
    expect(validateCronExpression("bad", { from: BASE })).toMatchObject({
      ok: false,
      code: "invalid_expression",
    });
    expect(validateCronExpression("60 * * * *", { from: BASE, tz: "UTC" })).toMatchObject({
      ok: false,
      code: "invalid_expression",
    });
    expect(validateCronExpression("* * * * * *", { from: BASE, tz: "UTC" })).toMatchObject({
      ok: false,
      code: "invalid_expression",
    });
    expect(validateCronExpression("", { from: BASE })).toMatchObject({
      ok: false,
      code: "invalid_expression",
    });
    expect(validateCronExpression("a".repeat(201), { from: BASE })).toMatchObject({
      ok: false,
      code: "invalid_expression",
    });
    expect(validateCronExpression("* * * * *\nnext", { from: BASE })).toMatchObject({
      ok: false,
      code: "invalid_expression",
    });
    expect(validateCronExpression("0 * * * *", { tz: "Not/AZone", from: BASE })).toMatchObject({
      ok: false,
      code: "invalid_timezone",
    });
    expect(validateCronExpression("0 0 30 2 *", { tz: "UTC", from: BASE })).toMatchObject({
      ok: false,
      code: "no_next_run",
    });
    expect(validateCronExpression("* * * * *", { from: new Date("invalid") })).toMatchObject({
      ok: false,
      code: "invalid_options",
    });
    expect(validateCronExpression(42 as never)).toMatchObject({
      ok: false,
      code: "invalid_expression",
    });
  });

  it("computes upcoming runs deterministically", () => {
    const result = nextCronRuns("*/15 * * * *", 3, { from: BASE, tz: "UTC" });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.message);
    expect(result.runs.map((date) => date.toISOString())).toEqual([
      "2026-01-01T00:15:00.000Z",
      "2026-01-01T00:30:00.000Z",
      "2026-01-01T00:45:00.000Z",
    ]);
    expect(nextCronRuns("* * * * *", 0, { from: BASE })).toMatchObject({
      ok: false,
      code: "invalid_options",
    });
    expect(nextCronRuns("* * * * *", 101, { from: BASE })).toMatchObject({
      ok: false,
      code: "invalid_options",
    });
    expect(nextCronRuns("0 0 30 2 *", 1, { from: BASE, tz: "UTC" })).toMatchObject({
      ok: false,
      code: "no_next_run",
    });
  });

  it("rejects invalid schedule requests before creating a job", () => {
    expect(scheduleCron("bad", () => {})).toMatchObject({
      ok: false,
      code: "invalid_expression",
    });
    expect(scheduleCron("* * * * *", 42 as never)).toMatchObject({
      ok: false,
      code: "invalid_options",
    });
    expect(scheduleCron("0 * * * *", () => {}, { tz: "Nope/Nope", from: BASE })).toMatchObject({
      ok: false,
      code: "invalid_timezone",
    });
  });
});

describe("in-process scheduling", () => {
  it("fires callbacks under fake timers, reports errors and cancels cleanly", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(BASE + 30_000));
    let job: ScheduledCronJob | null = null;
    try {
      let calls = 0;
      const errors: unknown[] = [];
      const scheduled = scheduleCron(
        "* * * * *",
        () => {
          calls += 1;
          if (calls === 2) throw new Error("sync boom");
          if (calls === 3) return Promise.reject(new Error("async boom"));
        },
        {
          tz: "UTC",
          onError: (error) => errors.push(error),
        },
      );
      expect(scheduled.ok).toBe(true);
      if (!scheduled.ok) throw new Error(scheduled.message);
      job = scheduled.job;
      expect(job.expression).toBe("* * * * *");
      expect(job.timezone).toBe("UTC");
      expect(job.next?.toISOString()).toBe("2026-01-01T00:01:00.000Z");
      expect(job.stopped).toBe(false);

      jest.advanceTimersByTime(60_000);
      await Promise.resolve();
      expect(calls).toBe(1);
      expect(errors).toHaveLength(0);

      jest.advanceTimersByTime(60_000);
      await Promise.resolve();
      expect(calls).toBe(2);
      expect(errors).toHaveLength(1);
      expect((errors[0] as Error).message).toBe("sync boom");

      jest.advanceTimersByTime(60_000);
      await Promise.resolve();
      await Promise.resolve();
      expect(calls).toBe(3);
      expect(errors).toHaveLength(2);
      expect((errors[1] as Error).message).toBe("async boom");

      job.stop();
      expect(job.stopped).toBe(true);
      job.stop();
      job.ref();
      job.unref();
      jest.advanceTimersByTime(180_000);
      expect(calls).toBe(3);
    } finally {
      job?.stop();
      jest.useRealTimers();
    }
  });
});
