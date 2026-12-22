import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PreloadApi } from "@shared/preload-api";
import { ChatStore } from "./chat-store";

function installTurn() {
  const turn = vi.fn();
  window.ultra = { chat: { turn } } as unknown as PreloadApi;
  return turn;
}

describe("ChatStore model selection", () => {
  let store: ChatStore;

  beforeEach(() => {
    store = new ChatStore();
  });

  afterEach(() => {
    delete window.ultra;
  });

  it("omits model from the start message when empty", () => {
    const turn = installTurn();
    store.send("Plan a workflow");
    expect(turn).toHaveBeenCalledTimes(1);
    const message = turn.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(message.kind).toBe("start");
    expect(message.agent).toBe("grok");
    expect(message).not.toHaveProperty("model");
  });

  it("sends the chosen model when non-empty", () => {
    const turn = installTurn();
    store.setModel("gpt-5.2");
    store.send("Plan a workflow");
    const message = turn.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(message.model).toBe("gpt-5.2");
    expect(message.agent).toBe("grok");
  });

  it("resets the model when the harness changes and accepts omp", () => {
    const turn = installTurn();
    store.setModel("gpt-5.2");
    store.setHarness("omp");
    expect(store.harness).toBe("omp");
    expect(store.model).toBe("");
    store.send("Plan a workflow");
    const message = turn.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(message.agent).toBe("omp");
    expect(message).not.toHaveProperty("model");
  });

  it("keeps the chosen model when the same harness is selected again", () => {
    store.setModel("gpt-5.2");
    store.setHarness("grok");
    expect(store.model).toBe("gpt-5.2");
  });
});
