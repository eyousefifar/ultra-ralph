import { describe, expect, it } from "vitest";
import { handoffFromTranscript, usedAlternateScreen } from "./handoff-copy";

describe("handoffFromTranscript", () => {
  it("keeps the last meaningful line and strips color/control escapes", () => {
    const raw = "\x1b[32mfirst line\x1b[0m\r\n\x1b[31mfinal answer\x1b[0m\r\n";
    expect(handoffFromTranscript(raw)).toEqual({
      sentence: "final answer",
      body: "first line\nfinal answer",
    });
  });

  it("ignores pure escape junk such as a TUI mode reset", () => {
    const raw = "started\n\x1b[>4;0m\x1b[>4;2m\n\x1b[?25h";
    expect(handoffFromTranscript(raw).sentence).toBe("started");
  });

  it("reports a finished TUI without piping redraw noise into the timeline", () => {
    const raw = "\x1b[?1049h\x1b[2Jscreen redraw\x1b[?1049l\x1b[>4;0m";
    expect(usedAlternateScreen(raw)).toBe(true);
    const text = handoffFromTranscript(raw);
    expect(text.sentence).toBe("harness session finished");
    expect(text.body).toContain("Execution");
    expect(text.body).not.toContain("screen redraw");
  });

  it("detects a full-screen redraw without an alternate buffer", () => {
    const raw = "\x1b[H\x1b[2J\x1b[3J\x1b[?25lredrawn screen\x1b[?25h";
    expect(usedAlternateScreen(raw)).toBe(true);
    expect(handoffFromTranscript(raw).sentence).toBe("harness session finished");
  });

  it("falls back to done when there is no readable line", () => {
    expect(handoffFromTranscript("\x1b[>4;0m\x1b[?25h").sentence).toBe("done");
  });
});
