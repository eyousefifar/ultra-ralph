import { describe, expect, it, vi } from "bun:test";
import { askCli } from "./cli-chat";

describe("memory ask", () => {
  it("does not call a CLI when none is connected", async () => {
    const turn = vi.fn(async () => "pong");
    await expect(askCli(null, "hi", turn)).resolves.toEqual({
      reason: "Ask needs a connected CLI language model",
    });
    expect(turn).not.toHaveBeenCalled();
  });

  it("returns the reply and does not write anything else", async () => {
    const turn = vi.fn(async () => "  grok-ok  ");
    await expect(askCli({ endpoint: "droid", model: "glm-5.3-flash" }, "question", turn)).resolves.toEqual({
      text: "grok-ok",
    });
    expect(turn).toHaveBeenCalledWith({
      endpoint: "droid",
      model: "glm-5.3-flash",
      prompt: "question",
    });
  });
});
