import { afterEach, describe, expect, it, vi } from "vitest";
import { MISSING_FILE } from "@shared/studio/document";
import { countTokens } from "@shared/text/token-count";
import { studioStore } from "./studio-store";

const PRESENT = "docs/present.md";
const MISSING = "docs/missing.md";
const BODY = "BODY_PRESENT the linked file";
const DOC = `# Agent\n\nHello.\n\n## Reads\n- ${PRESENT}\n- ${MISSING}\n`;

function installUltra(session: ReturnType<typeof vi.fn>, read: ReturnType<typeof vi.fn>): void {
  (window as unknown as { ultra: unknown }).ultra = {
    project: { read },
    studio: { session },
  };
}

function openDraft(): void {
  studioStore.seedFrozen("node-a", DOC);
  studioStore.focus("node-a");
}

describe("studio linked reads", () => {
  afterEach(() => {
    studioStore.resetForTest();
  });

  it("reads an uncached path for compile, the meter, and send", async () => {
    const session = vi.fn();
    const read = vi.fn(async ({ path }: { path: string }) => {
      if (path === PRESENT) return { path, text: BODY };
      return { path, reason: MISSING_FILE };
    });
    installUltra(session, read);
    openDraft();
    expect(studioStore.reads.has(PRESENT)).toBe(false);

    await studioStore.compile();
    const form = studioStore.window?.text ?? "";
    expect(form).toContain(`---\n${PRESENT}\n\n${BODY}`);
    expect(form).toContain(`---\n${MISSING}\n\n${MISSING_FILE}`);
    expect(form).not.toContain(`---\n${PRESENT}\n\n${MISSING_FILE}`);
    const document = studioStore.doc?.selectedText ?? "";
    expect(studioStore.meterTokens).toBe(countTokens(document) + countTokens(BODY));

    studioStore.resetForTest();
    installUltra(session, read);
    session.mockClear();
    read.mockClear();
    openDraft();
    expect(studioStore.reads.has(PRESENT)).toBe(false);
    await studioStore.send("tighten the lede");
    expect(read).toHaveBeenCalledWith({ path: PRESENT });
    expect(read).toHaveBeenCalledWith({ path: MISSING });
    expect(session).toHaveBeenCalledTimes(1);
    const payload = session.mock.calls[0]?.[0] as {
      kind: string;
      files: Array<{ path: string; text: string }>;
      memory: unknown[];
    };
    expect(payload.kind).toBe("start");
    expect(payload.files).toEqual([{ path: PRESENT, text: BODY }]);
    expect(payload.memory).toEqual([]);
    expect(payload.files.some((file) => file.path === MISSING)).toBe(false);
  });

  it("the meter starts a read for an uncached path and adds 0 until the body arrives", async () => {
    const read = vi.fn(async ({ path }: { path: string }) => {
      if (path === PRESENT) return { path, text: BODY };
      return { path, reason: MISSING_FILE };
    });
    installUltra(vi.fn(), read);
    openDraft();
    const base = countTokens(studioStore.doc?.selectedText ?? "");
    expect(studioStore.meterTokens).toBe(base);
    await vi.waitFor(() => {
      expect(studioStore.meterTokens).toBe(base + countTokens(BODY));
    });
    expect(read).toHaveBeenCalledWith({ path: PRESENT });
  });
});
