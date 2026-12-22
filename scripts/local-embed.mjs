/**
 * Loopback OpenAI-compatible embeddings.
 * `--fixture` returns deterministic 384-d vectors and does not import transformers.
 * Without it, the process loads Xenova/all-MiniLM-L6-v2 before it listens.
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MODEL = "Xenova/all-MiniLM-L6-v2";
const WIDTH = 384;
const args = process.argv.slice(2);
const fixture = args.includes("--fixture");
const portAt = args.indexOf("--port");
const port = portAt >= 0 ? Number(args[portAt + 1]) : 8081;
const cacheDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", ".cache", "embed");

function hashVector(text) {
  const out = Array.from({ length: WIDTH });
  let hash = 2166136261;
  const source = String(text);
  for (let i = 0; i < WIDTH; i += 1) {
    hash ^= source.charCodeAt(i % Math.max(source.length, 1)) + i;
    hash = Math.imul(hash, 16777619);
    out[i] = ((hash >>> 0) % 1000) / 1000;
  }
  return out;
}

async function loadReal() {
  fs.mkdirSync(cacheDir, { recursive: true });
  const { pipeline, env } = await import("@huggingface/transformers");
  env.cacheDir = cacheDir;
  const extractor = await pipeline("feature-extraction", MODEL, {
    dtype: "fp32",
  });
  return async (text) => {
    const output = await extractor(text, { pooling: "mean", normalize: true });
    const nested = output.tolist();
    const row = Array.isArray(nested[0]) ? nested[0] : nested;
    if (!Array.isArray(row) || row.length !== WIDTH) {
      throw new Error(`expected ${WIDTH} dimensions, got ${Array.isArray(row) ? row.length : 0}`);
    }
    return row;
  };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 1_000_000) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function send(res, status, body) {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(json),
  });
  res.end(json);
}

const embed = fixture ? async (text) => hashVector(text) : await loadReal();
const server = http.createServer(async (req, res) => {
  try {
    if (req.method === "GET" && req.url === "/v1/models") {
      send(res, 200, {
        object: "list",
        data: [{ id: fixture ? "fixture" : MODEL }],
      });
      return;
    }
    if (req.method === "POST" && req.url === "/v1/embeddings") {
      const raw = await readBody(req);
      const parsed = JSON.parse(raw);
      const input = typeof parsed.input === "string" ? [parsed.input] : parsed.input;
      if (!Array.isArray(input) || input.some((item) => typeof item !== "string")) {
        send(res, 400, { error: { message: "input must be a string" } });
        return;
      }
      const data = [];
      for (let index = 0; index < input.length; index += 1) {
        data.push({
          object: "embedding",
          index,
          embedding: await embed(input[index]),
        });
      }
      send(res, 200, {
        object: "list",
        data,
        model: typeof parsed.model === "string" ? parsed.model : MODEL,
      });
      return;
    }
    send(res, 404, { error: { message: "not found" } });
  } catch (err) {
    send(res, 400, {
      error: { message: err instanceof Error ? err.message : "bad request" },
    });
  }
});

server.listen(port, "127.0.0.1", () => {
  const address = server.address();
  const bound = address && typeof address === "object" ? address.port : port;
  console.log(`embed ready 127.0.0.1:${bound}`);
});
