import { Value } from "@sinclair/typebox/value";
import { MemoryPrefs } from "../contracts/memory";
import {
  CLI_DROID_MODEL,
  defaultEmbed,
  defaultLlm,
  editProvider,
  providerReady,
  switchProvider,
  visibleProvider,
} from "./providers";

describe("provider stash", () => {
  it("restores a remote endpoint after switching away and back", () => {
    const remote = editProvider(switchProvider(defaultEmbed(), "remote"), "endpoint", "https://embed.example/v1");
    const local = switchProvider(remote, "local");
    expect(visibleProvider(local).endpoint).toBe("http://127.0.0.1:8081/v1");
    expect(visibleProvider(local).model).toBe("qwen3-embedding-0.6b-q8_0");
    const back = switchProvider(local, "remote");
    expect(visibleProvider(back).endpoint).toBe("https://embed.example/v1");
    expect(back.endpoint).toBe("http://127.0.0.1:8081/v1");
  });

  it("keeps the local URL when the language model moves to a CLI and back", () => {
    const cli = switchProvider(defaultLlm(), "cli");
    expect(visibleProvider(cli)).toEqual({
      endpoint: "droid",
      model: CLI_DROID_MODEL,
    });
    expect(providerReady(cli)).toBe(true);
    const local = switchProvider(cli, "local");
    expect(visibleProvider(local).endpoint).toBe("http://127.0.0.1:8080/v1");
    const grok = editProvider(switchProvider(local, "cli"), "endpoint", "grok");
    const cleared = editProvider(grok, "model", "");
    expect(providerReady(cleared)).toBe(true);
    expect(Value.Check(MemoryPrefs, { embed: defaultEmbed(), llm: defaultLlm() })).toBe(true);
  });
});
