import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { test, expect } from "./fixtures";

test.describe("memory setup", () => {
  test("shows local defaults and refuses an empty endpoint", async ({ win }) => {
    await win.setViewportSize({ width: 1680, height: 1050 });
    await win.getByTestId("rail-memory").click();

    await expect(win.getByTestId("view-memory")).toBeVisible();
    await expect(win.getByTestId("memory-status")).toHaveText("Not connected");
    await expect(win.getByTestId("embed-endpoint")).toHaveValue("http://127.0.0.1:8081/v1");
    await expect(win.getByTestId("embed-model")).toHaveValue("qwen3-embedding-0.6b-q8_0");
    await expect(win.getByTestId("llm-endpoint")).toHaveValue("http://127.0.0.1:8080/v1");
    await expect(win.getByTestId("llm-model")).toHaveValue("qwen3.8-9b-distill-q4km");
    await expect(win.getByText("MEMORY SERVICE")).toHaveCount(0);
    await expect(win.getByText("http://memory.local")).toHaveCount(0);

    await win.getByTestId("embed-endpoint").fill("   ");
    await win.getByTestId("memory-connect").click();
    await expect(win.getByTestId("memory-error")).toHaveText("Both models need an endpoint and a model.");
    await expect(win.getByTestId("memory-status")).toHaveText("Not connected");
    await expect(win.getByTestId("mem-canvas")).toHaveCount(0);
  });

  test("restores a remote endpoint after switching away and back", async ({ win }) => {
    await win.getByTestId("rail-memory").click();
    await win.getByTestId("embed-remote").click();
    await expect(win.getByTestId("embed-endpoint")).toHaveValue("");
    await win.getByTestId("embed-endpoint").fill("https://embed.example/v1");
    await win.getByTestId("embed-local").click();
    await expect(win.getByTestId("embed-endpoint")).toHaveValue("http://127.0.0.1:8081/v1");
    await win.getByTestId("embed-remote").click();
    await expect(win.getByTestId("embed-endpoint")).toHaveValue("https://embed.example/v1");
  });
});

function probeServer(): Promise<{ server: Server; origin: string }> {
  const server = createServer((req, res) => {
    if (req.method === "GET" && req.url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"data":[]}');
      return;
    }
    if (req.method === "POST" && req.url === "/v1/embeddings") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"data":[{"embedding":[0]}]}');
      return;
    }
    res.writeHead(404);
    res.end();
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as AddressInfo).port;
      resolve({ server, origin: `http://127.0.0.1:${port}/v1` });
    });
  });
}

test("memory connect shows the seed, search, and the cite neighborhood", async ({ win }) => {
  test.setTimeout(60_000);
  const { server, origin } = await probeServer();
  try {
    await win.setViewportSize({ width: 1680, height: 1050 });
    await win.getByTestId("rail-memory").click();
    for (const kind of ["embed", "llm"] as const) {
      await win.getByTestId(`${kind}-remote`).click();
      await win.getByTestId(`${kind}-endpoint`).fill(origin);
      await win.getByTestId(`${kind}-model`).fill(kind === "embed" ? "embed-stub" : "llm-stub");
    }
    await win.getByTestId("memory-connect").click();
    await expect(win.getByTestId("memory-status")).toHaveText(
      "Connected · embeddings remote · embed-stub · language model remote · llm-stub",
    );
    await expect(win.getByTestId("fact-count")).toHaveText("4");
    await expect(win.getByTestId("memory-count")).toHaveText("6");
    await expect(win.getByTestId("fact-row-fr-cite")).toBeVisible();
    const cite = win.getByTestId("mem-node-u-4877");
    await expect(cite).toBeVisible();
    await expect(cite).toHaveAttribute("type", "button");
    await expect(cite).toHaveClass(/m-node/);
    await expect(win.locator(".m-node")).toHaveCount(3);
    await expect(win.getByTestId("mem-node-u-1944")).toHaveClass(/closed/);
    await expect(win.getByTestId("mem-graph-note")).toHaveText("3 memories around u-4877. Depth 2.");
    await expect(win.getByTestId("mem-graph-note")).not.toContainText("The rest stay in the lists.");
    await expect(win.locator("#world .m-node")).toHaveCount(0);

    await win.getByTestId("fact-search").fill("LINK");
    await expect(win.getByTestId("fact-count")).toHaveText("1 of 4");
    await expect(win.getByTestId("fact-row-fr-cite")).toBeVisible();
    await expect(win.getByTestId("fact-row-fr-tone")).toHaveCount(0);
    await win.getByTestId("fact-search").fill("");

    await win.getByTestId("memory-search").fill("BRIEF");
    await expect(win.getByTestId("memory-count")).toHaveText("1 of 6");
    await win.getByTestId("memory-search").fill("");

    await win.getByTestId("fact-search").fill("no-such-fact");
    await expect(win.getByTestId("fact-scroll")).toContainText("Nothing matches.");

    await win.getByTestId("memory-row-u-3001").click();
    await expect(win.getByTestId("mem-node-u-3001")).toHaveClass(/on/);
    await win.getByTestId("memory-disconnect").click();
    await expect(win.getByTestId("memory-status")).toHaveText("Not connected");
    await expect(win.getByTestId("embed-endpoint")).toHaveValue(origin);
    await win.getByTestId("memory-connect").click();
    await expect(win.getByTestId("mem-node-u-3001")).toHaveClass(/on/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
