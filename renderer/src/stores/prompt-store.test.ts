import { beforeEach, describe, expect, it } from "vitest";
import { hashPromptText } from "@shared/contracts/prompt";
import { PromptStore, makeVersion, promptStore } from "./prompt-store";

describe("PromptStore", () => {
  beforeEach(() => promptStore.resetForTest());

  it("keeps a draft editable and hashes the text", () => {
    const store = new PromptStore([makeVersion(1, "draft", "hello")]);
    store.setText("hello there");
    expect(store.selectedLabel).toBe("draft");
    expect(store.selectedText).toBe("hello there");
    expect(store.selected?.hash).toBe(hashPromptText("hello there"));
    expect(hashPromptText("hello there")).toMatch(/^[a-f0-9]{7}$/);
  });

  it("publish freezes the selected row in place and appends the next draft", () => {
    const store = new PromptStore([makeVersion(1, "draft", "keep me")]);
    const pin = store.publish();
    expect(pin).toEqual({ version: 1, hash: hashPromptText("keep me") });
    expect(store.versions.map((row) => [row.version, row.label, row.text])).toEqual([
      [1, "frozen", "keep me"],
      [2, "draft", "keep me"],
    ]);
    expect(store.selectedVersion).toBe(2);
    store.select(1);
    expect(store.publish()).toBeNull();
    expect(store.versions).toHaveLength(2);
    store.setText("nope");
    expect(store.selectedText).toBe("keep me");
  });

  it("a harness-sized edit does not create a version", () => {
    const store = new PromptStore([makeVersion(4, "draft", "v4")]);
    store.setText("v4\nrewritten by the file");
    expect(store.versions).toHaveLength(1);
    expect(store.selectedLabel).toBe("draft");
  });

  it("refuses a document over 100000 characters", () => {
    const store = new PromptStore([makeVersion(1, "draft", "ok")]);
    store.setText("x".repeat(100_001));
    expect(store.selectedText).toBe("ok");
    expect(store.lastError).toMatch(/100000/);
  });
});
