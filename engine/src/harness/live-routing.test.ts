import { describe, expect, it } from "bun:test";
import { resolveLivePtyRoute } from "./live-routing";

const lookup = (found: Record<string, string>) => (bin: string) => found[bin] ?? null;

describe("live PTY route resolution", () => {
  it("per-agent env command wins over the fallback", () => {
    const route = resolveLivePtyRoute(
      { ULTRA_LIVE_CLI: "/bin/fallback", ULTRA_LIVE_CLI_ZCODE: "/bin/zcode" },
      "zcode",
      lookup({}),
    );
    expect(route).toEqual({ kind: "pty", command: "/bin/zcode", args: [] });
  });

  it("falls back to the generic env command when no agent command exists", () => {
    const route = resolveLivePtyRoute({ ULTRA_LIVE_CLI: "/bin/fallback" }, "claude", lookup({}));
    expect(route).toEqual({ kind: "pty", command: "/bin/fallback", args: [] });
  });

  it("launches the installed TUI when no env route exists", () => {
    const route = resolveLivePtyRoute({}, "zcode", lookup({ droid: "/opt/homebrew/bin/droid" }));
    expect(route).toEqual({
      kind: "pty",
      command: "/opt/homebrew/bin/droid",
      args: [],
    });
  });

  it("resolves omp as the installed live TUI", () => {
    const route = resolveLivePtyRoute({}, "omp", lookup({ omp: "/home/user/.local/bin/omp" }));
    expect(route).toEqual({
      kind: "pty",
      command: "/home/user/.local/bin/omp",
      args: [],
    });
  });

  it("accepts the zcode fallback binary when droid is absent", () => {
    const route = resolveLivePtyRoute({}, "zcode", lookup({ zcode: "/usr/local/bin/zcode" }));
    expect(route).toEqual({
      kind: "pty",
      command: "/usr/local/bin/zcode",
      args: [],
    });
  });

  it("reports missing when nothing is configured or installed", () => {
    expect(resolveLivePtyRoute({}, "zcode", lookup({}))).toEqual({
      kind: "missing",
    });
  });

  it("parses quoted-free env args deterministically", () => {
    const route = resolveLivePtyRoute(
      { ULTRA_LIVE_CLI: "/bin/cli", ULTRA_LIVE_CLI_ARGS: "--json -p task" },
      "codex",
      lookup({}),
    );
    expect(route).toEqual({
      kind: "pty",
      command: "/bin/cli",
      args: ["--json", "-p", "task"],
    });
  });
});
