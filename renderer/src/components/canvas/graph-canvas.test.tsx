import { render, screen } from "@testing-library/react";
import { GraphCanvas } from "./graph-canvas";
import { graphStore } from "@/stores/graph-store";
import { runStore } from "@/stores/run-store";

describe("GraphCanvas", () => {
  it("shows the design empty state until the first agent is added", () => {
    graphStore.loadGraph({ nodes: [], edges: [] });
    const { unmount } = render(
      <div style={{ width: 800, height: 600 }}>
        <GraphCanvas />
      </div>,
    );
    expect(screen.getByTestId("empty-state")).toHaveTextContent("Empty canvas");
    unmount();

    graphStore.addNode({ label: "First" });
    render(
      <div style={{ width: 800, height: 600 }}>
        <GraphCanvas />
      </div>,
    );
    expect(screen.queryByTestId("empty-state")).not.toBeInTheDocument();
  });

  it("renders an agent card, its filename, and a minimap", () => {
    graphStore.loadGraph({
      nodes: [
        {
          id: "node-spec",
          kind: "agent",
          agent: "zcode",
          label: "Spec",
          md: "spec.md",
          purpose: "Write the brief.",
          position: { x: 40, y: 40 },
        },
      ],
      edges: [],
    });
    runStore.nodeStatus["node-spec"] = "ok";
    render(
      <div style={{ width: 800, height: 600 }}>
        <GraphCanvas />
      </div>,
    );
    expect(screen.getByTestId("graph-canvas")).toBeInTheDocument();
    expect(screen.getByTestId("node-card-node-spec")).toHaveTextContent("Spec");
    expect(screen.getByTestId("node-purpose-node-spec")).toHaveTextContent("Write the brief.");
    expect(screen.getByTestId("node-file-node-spec")).toHaveTextContent("spec.md");
    expect(screen.getByTestId("node-pip-node-spec")).toHaveAttribute("data-status", "ok");
    expect(screen.getByTestId("handle-src-node-spec")).toBeInTheDocument();
    expect(screen.queryByTestId("add-reduce")).not.toBeInTheDocument();
    expect(document.querySelector(".react-flow__minimap.ultra-minimap")).not.toBeNull();
    expect(screen.getByTestId("zoom-cluster")).toHaveClass("flex-col");
    expect(screen.getByTestId("zoom-in")).toHaveTextContent("+");
    expect(screen.getByTestId("zoom-out")).toHaveTextContent("−");
    expect(screen.getByTestId("zoom-reset")).toHaveTextContent("⌂");
    delete runStore.nodeStatus["node-spec"];
  });
});
