/** Fixture sentences from design/ui/data.js. The app does not import that file. */

export interface HandoffText {
  sentence: string;
  body: string;
}

const BY_KEY: Record<string, HandoffText> = {
  source: {
    sentence: "audience: platform engineers",
    body: "Read the brief.\nAudience is platform engineers.",
  },
  outline: {
    sentence: "audience, claims, cite format",
    body: "1. Audience\n2. Claims\n3. Cite format: link + id",
  },
  draft: {
    sentence: "draft written for platform engineers",
    body: "The draft follows the outline.\nCites are link + id.",
  },
  checker: {
    sentence: "the draft holds",
    body: "Cite format, tone, and audience hold.",
  },
  publish: {
    sentence: "summary written, cites are link + id",
    body: "Wrote the summary.\nCites: link + id.",
  },
};

const CHECKER_FAIL: HandoffText = {
  sentence: "the draft does not hold",
  body: "The draft does not hold.\nCites are bare urls. Cite format is link + id.",
};

const PUBLISH_SKIP: HandoffText = {
  sentence: "did not run",
  body: "Checker reported a fail. Publish did not run.",
};

export const STATUS_WORD: Record<string, string> = {
  ok: "done",
  running: "waiting",
  failed: "failed",
  skipped: "did not run",
  killed: "stopped",
  queued: "has not started",
};

export function handoffKey(id: string, label: string): string {
  const fromLabel = label.trim().toLowerCase();
  if (BY_KEY[fromLabel]) return fromLabel;
  const slug = id.replace(/^node-/, "");
  return BY_KEY[slug] ? slug : fromLabel;
}

export function handoffText(id: string, label: string, status: string, checkerFailed = false): HandoffText {
  const key = handoffKey(id, label);
  if (status === "skipped")
    return key === "publish" ? PUBLISH_SKIP : { sentence: "did not run", body: "This agent did not run." };
  if (status === "queued") return { sentence: "has not started", body: "Has not started." };
  if (status === "killed")
    return {
      sentence: "operator stopped the run",
      body: "The operator stopped the run.",
    };
  if (status === "running") return { sentence: "waiting", body: "This harness is waiting." };
  if (status === "failed" && (key === "checker" || checkerFailed)) return CHECKER_FAIL;
  return BY_KEY[key] ?? { sentence: "waiting", body: "This harness is waiting." };
}

/** A full-screen TUI paints an alternate buffer or clears the screen between
 *  frames; its raw byte stream is redraw noise, not a line transcript. The
 *  renderer keeps the last frame. */
export function usedAlternateScreen(raw: string): boolean {
  return /\x1b\[\?(?:1049|1047|47)[hl]/.test(raw) || /\x1b\[(?:[0-9;]*H)?[0-9;]*[23]J/.test(raw);
}

/** Strip CSI/OSC/DCS/charset escapes and non-newline C0 controls. */
export function stripTerminalControls(raw: string): string {
  return raw
    .replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b[_^X][\s\S]*?\x1b\\/g, "")
    .replace(/\x1bP[\s\S]*?\x1b\\/g, "")
    .replace(/\x9b[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b[()][A-Z0-9]/g, "")
    .replace(/\x1b[=>78]/g, "")
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "")
    .replace(/\r/g, "");
}

function meaningfulLines(raw: string): string[] {
  return stripTerminalControls(raw)
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line !== "" && /[\p{L}\p{N}]/u.test(line));
}

/** Last meaningful line, trimmed, at most 120 characters. Body is the tail. */
export function handoffFromTranscript(raw: string): HandoffText {
  if (usedAlternateScreen(raw)) {
    return {
      sentence: "harness session finished",
      body: "The live harness ran in an alternate screen. Open Execution to view the last rendered frame.",
    };
  }
  const lines = meaningfulLines(raw);
  const sentence = (lines.at(-1) ?? "done").slice(0, 120);
  const body = lines.slice(-80).join("\n").slice(-16_000);
  return { sentence: sentence === "" ? "done" : sentence, body };
}
