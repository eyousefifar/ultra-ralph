import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MemoryApi } from "@shared/preload-api";
import { MemoryView } from "./memory-view";
import { resetMemorySession } from "./session";

const STATUS =
  "Connected · embeddings local · qwen3-embedding-0.6b-q8_0 · language model local · qwen3.8-9b-distill-q4km";

const cite = {
  id: "fr-cite",
  subject: "cite format",
  predicate: "is",
  object: "link + id",
  unitId: "u-4877",
  state: "approved" as const,
};

function graphFor(focusId: string, clipped = false) {
  return {
    nodes: [
      {
        id: focusId,
        kind: "fact" as const,
        text: "line",
        closed: false,
        depth: 0,
        line: "line",
      },
      {
        id: "u-2201",
        kind: "source" as const,
        text: "ADR",
        closed: false,
        depth: 1,
        line: "ADR",
      },
      {
        id: "u-1944",
        kind: "fact" as const,
        text: "old",
        closed: true,
        depth: 1,
        line: "old",
      },
    ],
    edges: [] as Array<{
      id: string;
      source: string;
      target: string;
      type: "SUPERSEDES" | "DERIVED_FROM";
    }>,
    clipped,
  };
}

function install(): MemoryApi {
  const memory: MemoryApi = {
    connect: vi.fn(async () => ({ ok: true as const })),
    disconnect: vi.fn(async () => ({ ok: true as const })),
    facts: vi.fn(async ({ q }: { q: string }) => {
      const folded = q.trim().toLowerCase();
      if (!folded) return { total: 4, matched: 4, rows: [cite] };
      if (folded === "link") return { total: 4, matched: 1, rows: [cite] };
      return { total: 4, matched: 0, rows: [] };
    }),
    memories: vi.fn(async () => ({
      total: 6,
      matched: 6,
      rows: [
        {
          id: "u-4877",
          kind: "fact" as const,
          text: "Cite format is link + id. No free text.",
          closed: false,
        },
        {
          id: "u-3001",
          kind: "source" as const,
          text: "Project brief b-2941.",
          closed: false,
        },
      ],
    })),
    neighborhood: vi.fn(async ({ focusId }: { focusId: string }) => graphFor(focusId)),
    ask: vi.fn(async () => ({ text: "pong" })),
  };
  window.ultra = { memory } as typeof window.ultra;
  return memory;
}

describe("MemoryView", () => {
  let memory: MemoryApi;

  beforeEach(() => {
    resetMemorySession();
    memory = install();
  });

  afterEach(() => {
    resetMemorySession();
  });

  it("refuses an empty endpoint without a network call", () => {
    render(<MemoryView />);
    expect(screen.getByTestId("embed-endpoint")).toHaveValue("http://127.0.0.1:8081/v1");
    expect(screen.getByTestId("embed-model")).toHaveValue("qwen3-embedding-0.6b-q8_0");
    expect(screen.getByTestId("llm-endpoint")).toHaveValue("http://127.0.0.1:8080/v1");
    expect(screen.getByTestId("llm-model")).toHaveValue("qwen3.8-9b-distill-q4km");
    fireEvent.change(screen.getByTestId("embed-endpoint"), {
      target: { value: "   " },
    });
    fireEvent.click(screen.getByTestId("memory-connect"));
    expect(memory.connect).not.toHaveBeenCalled();
    expect(screen.getByTestId("memory-error")).toHaveTextContent("Both models need an endpoint and a model.");
    expect(screen.getByTestId("memory-status")).toHaveTextContent("Not connected");
    expect(screen.queryByTestId("mem-canvas")).toBeNull();
  });

  it("stays on setup when the probe fails", async () => {
    vi.mocked(memory.connect).mockResolvedValue({
      reason: "embeddings: connection refused",
    });
    render(<MemoryView />);
    fireEvent.click(screen.getByTestId("memory-connect"));
    expect(await screen.findByTestId("memory-error")).toHaveTextContent("embeddings: connection refused");
    expect(screen.getByTestId("memory-status")).toHaveTextContent("Not connected");
    expect(screen.queryByTestId("mem-canvas")).toBeNull();
    expect(screen.getByTestId("memory-connect")).toBeInTheDocument();
  });

  it("shows the connected status line", async () => {
    render(<MemoryView />);
    fireEvent.click(screen.getByTestId("memory-connect"));
    expect(await screen.findByTestId("memory-status")).toHaveTextContent(STATUS);
    expect(screen.getByTestId("mem-graph-note")).toHaveTextContent("3 memories around u-4877. Depth 2.");
    expect(screen.getByTestId("mem-graph-note").textContent).not.toContain("The rest stay in the lists.");
    expect(screen.queryByText(/2,000/)).toBeNull();
    expect(screen.queryByText(/dreaming/i)).toBeNull();
    expect(screen.queryByText(/recall mode/i)).toBeNull();
    expect(screen.queryByText("http://memory.local")).toBeNull();
    expect(screen.queryByText("MEMORY SERVICE")).toBeNull();
  });

  it("restores a remote endpoint after switching away and back", () => {
    render(<MemoryView />);
    fireEvent.click(screen.getByTestId("embed-remote"));
    expect(screen.getByTestId("embed-endpoint")).toHaveValue("");
    fireEvent.change(screen.getByTestId("embed-endpoint"), {
      target: { value: "https://embed.example/v1" },
    });
    fireEvent.click(screen.getByTestId("embed-local"));
    expect(screen.getByTestId("embed-endpoint")).toHaveValue("http://127.0.0.1:8081/v1");
    fireEvent.click(screen.getByTestId("embed-remote"));
    expect(screen.getByTestId("embed-endpoint")).toHaveValue("https://embed.example/v1");
  });

  it("keeps the focused id across disconnect", async () => {
    render(<MemoryView />);
    fireEvent.click(screen.getByTestId("memory-connect"));
    fireEvent.click(await screen.findByTestId("memory-row-u-3001"));
    await waitFor(() =>
      expect(memory.neighborhood).toHaveBeenLastCalledWith({
        focusId: "u-3001",
      }),
    );
    expect(vi.mocked(memory.neighborhood).mock.calls[0]?.[0]).toEqual({
      focusId: "u-4877",
    });
    fireEvent.click(screen.getByTestId("memory-disconnect"));
    expect(await screen.findByTestId("memory-connect")).toBeInTheDocument();
    expect(screen.getByTestId("embed-endpoint")).toHaveValue("http://127.0.0.1:8081/v1");
    fireEvent.click(screen.getByTestId("memory-connect"));
    await waitFor(() =>
      expect(memory.neighborhood).toHaveBeenLastCalledWith({
        focusId: "u-3001",
      }),
    );
  });

  it("reports N of M and the empty filter copy", async () => {
    render(<MemoryView />);
    fireEvent.click(screen.getByTestId("memory-connect"));
    expect(await screen.findByTestId("fact-count")).toHaveTextContent("4");
    fireEvent.change(screen.getByTestId("fact-search"), {
      target: { value: "LINK" },
    });
    await waitFor(() => expect(screen.getByTestId("fact-count")).toHaveTextContent("1 of 4"));
    fireEvent.change(screen.getByTestId("fact-search"), {
      target: { value: "zzzz" },
    });
    expect(await screen.findByText("Nothing matches.")).toBeInTheDocument();
    expect(screen.getByTestId("fact-count")).toHaveTextContent("0 of 4");
  });

  it("does not start a second probe while connecting", async () => {
    let release: (value: { ok: true }) => void = () => {};
    vi.mocked(memory.connect).mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    render(<MemoryView />);
    fireEvent.click(screen.getByTestId("memory-connect"));
    fireEvent.click(screen.getByTestId("memory-connect"));
    expect(memory.connect).toHaveBeenCalledTimes(1);
    release({ ok: true });
    expect(await screen.findByTestId("memory-status")).toHaveTextContent(STATUS);
  });

  it("chooses the CLI binary through the combobox and resets a stale droid model for grok", () => {
    render(<MemoryView />);
    fireEvent.click(screen.getByTestId("llm-cli-mode"));
    const trigger = screen.getByTestId("llm-cli");
    expect(trigger.tagName).toBe("BUTTON");
    expect(trigger).toHaveAttribute("data-value", "droid");
    expect(screen.getByTestId("llm-model")).toHaveValue("glm-5.3-flash");
    fireEvent.click(trigger);
    expect(screen.getByTestId("llm-cli-option-droid")).toHaveTextContent("Factory Droid");
    expect(screen.getByTestId("llm-cli-option-grok")).toHaveTextContent("Grok");
    fireEvent.click(screen.getByTestId("llm-cli-option-grok"));
    expect(screen.getByTestId("llm-cli")).toHaveAttribute("data-value", "grok");
    expect(screen.getByTestId("llm-model")).toHaveValue("");
  });

  it("shows the clipped neighborhood sentence", async () => {
    vi.mocked(memory.neighborhood).mockImplementation(async ({ focusId }) => graphFor(focusId, true));
    render(<MemoryView />);
    fireEvent.click(screen.getByTestId("memory-connect"));
    expect(await screen.findByTestId("mem-graph-note")).toHaveTextContent(
      "3 memories around u-4877. Depth 2. The rest stay in the lists.",
    );
  });
});
