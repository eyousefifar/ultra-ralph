import { describe, expect, it } from "vitest";
import { reportGate } from "./gate-report";
import type { GatePrereqs } from "./gate-report";

const missing: GatePrereqs = {
  packagedExists: false,
  signed: false,
  liveCliConfigured: false,
};

describe("gate-report", () => {
  it("missing packaged app → incomplete release gate", () => {
    const result = reportGate("release", missing);
    expect(result.exitCode === 1 || result.exitCode === 2).toBe(true);
    expect(result.stdout).toContain("INCOMPLETE");
    expect(result.stdout).toMatch(/INCOMPLETE:.*missing/i);
  });

  it("unsigned packaged app → incomplete release gate", () => {
    const result = reportGate("release", {
      packagedExists: true,
      signed: false,
      liveCliConfigured: false,
    });
    expect(result.exitCode === 1 || result.exitCode === 2).toBe(true);
    expect(result.stdout).toContain("INCOMPLETE");
    expect(result.stdout).toMatch(/INCOMPLETE:.*unsigned/i);
  });

  it("present and signed packaged app → release gate ready", () => {
    const result = reportGate("release", {
      packagedExists: true,
      signed: true,
      liveCliConfigured: false,
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toMatch(/^RELEASE: ready$/m);
  });

  it("no live CLI installed or configured → incomplete providers gate", () => {
    const result = reportGate("providers", missing);
    expect(result.exitCode === 1 || result.exitCode === 2).toBe(true);
    expect(result.stdout).toContain("INCOMPLETE");
    expect(result.stdout).toMatch(/INCOMPLETE:.*live CLI installed or configured/i);
  });

  it("live CLI configured → providers gate ready", () => {
    const result = reportGate("providers", {
      packagedExists: false,
      signed: false,
      liveCliConfigured: true,
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toMatch(/^PROVIDER: ready$/m);
  });

  it("prints SOURCE, PROVIDER, and RELEASE status lines", () => {
    const result = reportGate("source", missing);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toMatch(/^SOURCE:/m);
    expect(result.stdout).toMatch(/^PROVIDER:/m);
    expect(result.stdout).toMatch(/^RELEASE:/m);
  });

  it("source gate stays exit 0 even when release is incomplete", () => {
    const result = reportGate("source", {
      packagedExists: true,
      signed: false,
      liveCliConfigured: false,
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toMatch(/^RELEASE: INCOMPLETE: packaged app is unsigned$/m);
  });
});
