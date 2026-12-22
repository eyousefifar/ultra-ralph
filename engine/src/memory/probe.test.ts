import { afterEach, describe, expect, it, vi } from "bun:test";
import {
  embeddingsUrl,
  modelsUrl,
  probeConnection,
  probeProviders,
  probeShared,
  resetProbeGate,
  type ProbeFetch,
} from "./probe";

const embed = {
  where: "local" as const,
  endpoint: "http://127.0.0.1:8081/v1",
  model: "qwen3-embedding-0.6b-q8_0",
};
const llm = {
  where: "local" as const,
  endpoint: "http://127.0.0.1:8080/v1",
  model: "qwen3.8-9b-distill-q4km",
};

afterEach(() => {
  resetProbeGate();
});

describe("provider probe", () => {
  it("refuses an empty endpoint without a network call", async () => {
    const fetchImpl = vi.fn<ProbeFetch>();
    const result = await probeProviders({ ...embed, endpoint: "  " }, llm, fetchImpl);
    expect(result).toEqual({
      reason: "Both models need an endpoint and a model.",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("stays failed when a probe returns an error", async () => {
    const fetchImpl = vi.fn<ProbeFetch>(async (url) => ({
      ok: !url.includes("8081"),
      status: url.includes("8081") ? 500 : 200,
    }));
    const result = await probeProviders(embed, llm, fetchImpl);
    expect(result).toEqual({ reason: "embeddings: HTTP 500" });
  });

  it("does not start a second probe while one is in flight", async () => {
    const pending: Array<(value: { ok: boolean; status: number }) => void> = [];
    const fetchImpl = vi.fn<ProbeFetch>(
      () =>
        new Promise((resolve) => {
          pending.push(resolve);
        }),
    );
    const first = probeShared(embed, llm, fetchImpl);
    const second = probeShared(embed, llm, fetchImpl);
    expect(second).toBe(first);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    for (const resolve of pending) resolve({ ok: true, status: 200 });
    await expect(first).resolves.toEqual({ ok: true });
  });

  it("probes embeddings before one CLI turn and skips the turn when embeddings fail", async () => {
    const cliTurn = vi.fn(async () => "pong");
    const fetchImpl = vi.fn<ProbeFetch>(async () => ({
      ok: false,
      status: 500,
    }));
    const llm = {
      where: "cli" as const,
      endpoint: "droid",
      model: "glm-5.3-flash",
    };
    const failed = await probeConnection(embed, llm, fetchImpl, cliTurn);
    expect(failed).toEqual({ reason: "embeddings: HTTP 500" });
    expect(cliTurn).not.toHaveBeenCalled();
    fetchImpl.mockResolvedValue({ ok: true, status: 200 });
    const quiet = await probeConnection(embed, llm, fetchImpl, async () => "nope");
    expect(quiet).toEqual({
      reason: "language model: reply did not contain pong",
    });
    const ok = await probeConnection(embed, llm, fetchImpl, async () => "PONG");
    expect(ok).toEqual({ ok: true });
  });

  it("posts embeddings to /v1/embeddings and reads chat models from the origin", () => {
    expect(embeddingsUrl("http://127.0.0.1:8081/v1")).toBe("http://127.0.0.1:8081/v1/embeddings");
    expect(modelsUrl("http://127.0.0.1:8080/v1")).toBe("http://127.0.0.1:8080/v1/models");
  });
});
