import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import type { PreloadApi } from "@shared/preload-api";
import { HARNESS_OPTIONS } from "@/lib/harnesses";
import { InspectorPanel, EDGE_SENTENCE } from "./inspector-panel";
import { graphStore } from "../../stores/graph-store";
import { modelsStore } from "../../stores/models-store";

beforeEach(() => {
  graphStore.loadGraph({ nodes: [], edges: [] });
  modelsStore.resetForTest();
});

function installModels(
  models: (
    agent: string,
  ) => Promise<{ models: Array<{ id: string; displayName?: string; isDefault?: boolean }>; unavailable?: string }>,
) {
  window.ultra = {
    config: { models },
  } as unknown as PreloadApi;
}

describe("InspectorPanel", () => {
  it("lists every other agent under Registered with, not only neighbors", () => {
    const a = graphStore.addNode({ label: "Alpha" })!;
    const b = graphStore.addNode({ label: "Beta" })!;
    const c = graphStore.addNode({ label: "Gamma" })!;
    graphStore.connect(a, b);
    graphStore.select([c], []);
    render(<InspectorPanel />);
    const registered = screen.getByTestId("inspector-registered");
    expect(registered).toHaveTextContent("Alpha");
    expect(registered).toHaveTextContent("Beta");
    expect(registered).not.toHaveTextContent("Gamma");
    expect(screen.getByTestId("inspector-agent")).toBeInTheDocument();
    expect(screen.getByTestId("inspector-agent")).toHaveAccessibleName("Harness");
    expect(screen.queryByTestId("inspector-multi")).not.toBeInTheDocument();
  });

  it("chooses a harness through the combobox, including omp", () => {
    const id = graphStore.addNode({ label: "Alpha" })!;
    graphStore.select([id], []);
    render(<InspectorPanel />);
    const trigger = screen.getByTestId("inspector-agent");
    expect(trigger).toHaveAttribute("data-value", "zcode");
    fireEvent.click(trigger);
    expect(screen.getAllByRole("option")).toHaveLength(HARNESS_OPTIONS.length);
    expect(screen.getByTestId("inspector-agent-option-omp")).toHaveTextContent("OMP");
    fireEvent.click(screen.getByTestId("inspector-agent-option-omp"));
    expect(graphStore.node(id)?.agent).toBe("omp");
    expect(screen.getByTestId("inspector-agent")).toHaveAttribute("data-value", "omp");
  });

  it("loads the model catalog for the harness and chooses a model or the default", async () => {
    const models = vi.fn(async () => ({
      models: [{ id: "gpt-5", displayName: "GPT-5", isDefault: true }, { id: "o4-mini" }],
    }));
    installModels(models);
    const id = graphStore.addNode({ label: "Alpha" })!;
    graphStore.select([id], []);
    render(<InspectorPanel />);
    await waitFor(() => expect(modelsStore.catalogFor("zcode").status).toBe("ready"));
    expect(models).toHaveBeenCalledWith("zcode");

    fireEvent.click(screen.getByTestId("inspector-model"));
    expect(screen.getByTestId("inspector-model-option-")).toHaveTextContent("(harness default)");
    expect(screen.getByTestId("inspector-model-option-gpt-5")).toHaveTextContent("GPT-5");
    fireEvent.click(screen.getByTestId("inspector-model-option-gpt-5"));
    expect(graphStore.node(id)?.model).toBe("gpt-5");
    expect(screen.getByTestId("inspector-model")).toHaveAttribute("data-value", "gpt-5");

    fireEvent.click(screen.getByTestId("inspector-model"));
    fireEvent.click(screen.getByTestId("inspector-model-option-"));
    expect(graphStore.node(id)?.model).toBe("");
    expect(screen.getByTestId("inspector-model")).toHaveAttribute("data-value", "");
  });

  it("shows an unavailable catalog note and still allows the harness default", async () => {
    installModels(async () => ({ models: [], unavailable: "no credentials for this harness" }));
    const id = graphStore.addNode({ label: "Alpha" })!;
    graphStore.select([id], []);
    render(<InspectorPanel />);
    expect(await screen.findByTestId("inspector-model-note")).toHaveTextContent("no credentials for this harness");
    fireEvent.click(screen.getByTestId("inspector-model"));
    expect(screen.getByTestId("inspector-model-option-")).toHaveTextContent("(harness default)");
    expect(screen.getAllByText("no credentials for this harness").length).toBeGreaterThanOrEqual(1);
  });

  it("shows the fixed sentence for one edge", () => {
    const a = graphStore.addNode({ label: "Alpha" })!;
    const b = graphStore.addNode({ label: "Beta" })!;
    const edge = graphStore.connect(a, b)!;
    graphStore.select([], [edge]);
    render(<InspectorPanel />);
    expect(screen.getByTestId("inspector-edge-copy")).toHaveTextContent(EDGE_SENTENCE);
    expect(screen.getByText("Alpha → Beta")).toBeInTheDocument();
    expect(screen.queryByTestId("inspector-agent")).not.toBeInTheDocument();
  });

  it("uses the multi inspector when two agents are selected", () => {
    const a = graphStore.addNode({ label: "Alpha" })!;
    const b = graphStore.addNode({ label: "Beta" })!;
    graphStore.select([a, b], []);
    render(<InspectorPanel />);
    expect(screen.getByTestId("inspector-multi")).toHaveTextContent("2 agents · 0 connections");
    expect(screen.queryByTestId("inspector-agent")).not.toBeInTheDocument();
  });

  it("commits a purpose edit on blur as one history entry", () => {
    const id = graphStore.addNode({ label: "Alpha", purpose: "Old." })!;
    graphStore.select([id], []);
    render(<InspectorPanel />);
    const input = screen.getByTestId("inspector-purpose");
    fireEvent.change(input, { target: { value: "New purpose." } });
    expect(graphStore.node(id)?.purpose).toBe("Old.");
    fireEvent.blur(input);
    expect(graphStore.node(id)?.purpose).toBe("New purpose.");
    graphStore.undo();
    expect(graphStore.node(id)?.purpose).toBe("Old.");
  });

  it("says no other agents when the canvas has one card", () => {
    const id = graphStore.addNode({ label: "Only" })!;
    graphStore.select([id], []);
    render(<InspectorPanel />);
    expect(screen.getByTestId("inspector-registered")).toHaveTextContent("No other agents.");
  });
});
