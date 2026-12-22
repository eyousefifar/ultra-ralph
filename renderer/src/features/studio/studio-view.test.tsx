import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { runInAction } from "mobx";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { graphStore } from "@/stores/graph-store";
import { projectStore } from "@/stores/project-store";
import { studioStore } from "@/stores/studio-store";
import { StudioView } from "./studio-view";

function clearGraph(): void {
  runInAction(() => {
    graphStore.nodes.clear();
    graphStore.edges.clear();
    graphStore.order = [];
    graphStore.selectedNodeIds = [];
    graphStore.selectedEdgeIds = [];
  });
}

describe("StudioView package mode", () => {
  beforeEach(() => {
    clearGraph();
    projectStore.setPath(null);
    projectStore.setGraphFile(null);
    studioStore.resetForTest();
  });

  afterEach(() => {
    studioStore.resetForTest();
    projectStore.setPath(null);
    projectStore.setGraphFile(null);
  });

  it("switches to the workflow package view and back", () => {
    render(<StudioView />);
    expect(screen.getByText("Add an agent on the graph to edit it here.")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("studio-mode-workflows"));
    expect(screen.getByTestId("package-view")).toBeInTheDocument();
    expect(screen.getByText(/No package open/)).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("studio-mode-agent"));
    expect(screen.getByText("Add an agent on the graph to edit it here.")).toBeInTheDocument();
  });

  it("guides an empty agent view to the graph or to Workflows authoring", () => {
    const onNavigate = vi.fn();
    render(<StudioView onNavigate={onNavigate} />);
    expect(screen.getByTestId("studio-mode-switch")).toBeVisible();
    expect(screen.getByTestId("studio-open-graph")).toBeVisible();
    fireEvent.click(screen.getByTestId("studio-open-graph"));
    expect(onNavigate).toHaveBeenCalledWith("graph");

    fireEvent.click(screen.getByTestId("studio-use-workflows"));
    expect(screen.getByTestId("package-view")).toBeInTheDocument();
  });

  it("hides the raw no-graph refusal until a project and graph are open", async () => {
    window.ultra = {
      project: {
        read: vi.fn(async ({ path }: { path: string }) => ({ path, text: `BODY ${path}` })),
      },
      studio: {
        write: vi.fn(),
      },
    } as unknown as typeof window.ultra;

    graphStore.replaceCanvas({
      version: 2,
      name: "notes",
      authoredVersion: 0,
      order: ["node-a"],
      nodes: [
        {
          id: "node-a",
          label: "Alpha",
          agent: "zcode",
          model: "",
          md: "a.md",
          purpose: "Alpha purpose.",
          position: { x: 0, y: 0 },
        },
      ],
      edges: [],
    });
    studioStore.seedFrozen("node-a", "# Alpha\n\nAlpha purpose.\n");
    studioStore.focus("node-a");
    runInAction(() => {
      studioStore.lastError = "no graph file is open";
    });

    const view = render(<StudioView />);
    expect(screen.getByTestId("prompt-editor")).toBeInTheDocument();
    expect(screen.queryByTestId("studio-error")).not.toBeInTheDocument();

    projectStore.setPath("/tmp/project");
    projectStore.setGraphFile("notes.graph");
    view.rerender(<StudioView />);
    await waitFor(() => expect(screen.getByTestId("studio-error")).toHaveTextContent("no graph file is open"));
  });
});
