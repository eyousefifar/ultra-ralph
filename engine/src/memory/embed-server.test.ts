import path from "node:path";
import { describe, expect, it } from "bun:test";

const script = path.resolve(import.meta.dir, "../../../scripts/local-embed.mjs");
const repoRoot = path.resolve(import.meta.dir, "../../..");

function startFixture(): Promise<{ port: number; stop: () => Promise<void> }> {
  const child = Bun.spawn([process.execPath, script, "--fixture", "--port", "0"], {
    cwd: repoRoot,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  return new Promise((resolve, reject) => {
    let buf = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGTERM");
      reject(new Error("fixture embed server did not start"));
    }, 10_000);
    const reader = child.stdout.getReader();
    const decoder = new TextDecoder();
    const read = async (): Promise<void> => {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const match = buf.match(/embed ready 127\.0\.0\.1:(\d+)/);
          if (match && !settled) {
            settled = true;
            clearTimeout(timer);
            resolve({
              port: Number(match[1]),
              stop: async () => {
                child.kill("SIGTERM");
                await child.exited.catch(() => 0);
              },
            });
          }
        }
      } catch {
        /* the exit handler reports startup failures */
      }
    };
    void read();
    void child.exited.then((code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`fixture embed server exited ${code}: ${buf}`));
    });
  });
}

describe("local embed fixture", () => {
  it("serves a deterministic 384-d vector without a model download", async () => {
    const server = await startFixture();
    try {
      const models = await fetch(`http://127.0.0.1:${server.port}/v1/models`);
      expect(models.ok).toBe(true);
      const embedded = await fetch(`http://127.0.0.1:${server.port}/v1/embeddings`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "fixture", input: "x" }),
      });
      const body = (await embedded.json()) as {
        data: Array<{ embedding: number[] }>;
      };
      expect(body.data[0]?.embedding).toHaveLength(384);
      const again = await fetch(`http://127.0.0.1:${server.port}/v1/embeddings`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "fixture", input: "x" }),
      });
      const second = (await again.json()) as {
        data: Array<{ embedding: number[] }>;
      };
      expect(second.data[0]?.embedding).toEqual(body.data[0]?.embedding);
    } finally {
      await server.stop();
    }
  });
});
