import { render, screen } from "@testing-library/react";
import { NodeFace } from "./node-card";

describe("NodeFace", () => {
  it("shows the pip, name, harness, purpose, and markdown filename", () => {
    render(
      <NodeFace id="node-spec" label="Spec" agent="zcode" md="spec.md" purpose="Write the brief." status="running" />,
    );
    expect(screen.getByTestId("node-card-node-spec")).toHaveTextContent("Spec");
    expect(screen.getByTestId("node-harness-node-spec")).toHaveTextContent("zcode");
    expect(screen.getByTestId("node-purpose-node-spec")).toHaveTextContent("Write the brief.");
    expect(screen.getByTestId("node-file-node-spec")).toHaveTextContent("spec.md");
    expect(screen.getByTestId("node-pip-node-spec")).toHaveAttribute("data-status", "running");
    expect(screen.getByTestId("node-card-node-spec")).not.toHaveAttribute("data-reduce");
  });
});
