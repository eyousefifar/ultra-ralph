import { act, fireEvent, render, screen } from "@testing-library/react";
import { runInAction } from "mobx";
import { RunReviewSheet } from "./run-review-sheet";
import { graphStore } from "@/stores/graph-store";
import { runStore } from "@/stores/run-store";

beforeEach(() => {
  graphStore.loadGraph({ nodes: [], edges: [] });
  runInAction(() => {
    runStore.approved = false;
    runStore.reviewTransport = "mock";
    runStore.liveAvailable = false;
  });
});

test("confirm stays disabled until the canvas has an agent and the checkbox is checked", () => {
  const onConfirm = vi.fn();
  render(<RunReviewSheet onConfirm={onConfirm} onCancel={() => {}} />);
  expect(screen.getByTestId("run-review")).toHaveTextContent("The canvas has no agents.");
  expect(screen.getByTestId("run-review-confirm")).toBeDisabled();
  expect(screen.getByTestId("run-review-confirm")).toHaveTextContent("Add an agent before running");
  act(() => {
    graphStore.loadGraph({
      nodes: [
        {
          id: "node-source",
          agent: "zcode",
          label: "Source",
          md: "source.md",
          purpose: "Read the brief.",
          position: { x: 0, y: 0 },
        },
      ],
      edges: [],
    });
  });
  expect(screen.getByText("Source · source.md · zcode")).toBeInTheDocument();
  expect(screen.getByTestId("run-review-confirm")).toHaveTextContent("Run 1 agent");
  expect(screen.getByTestId("run-review-confirm")).toBeDisabled();
  fireEvent.click(screen.getByTestId("run-review-approve"));
  expect(screen.getByTestId("run-review-confirm")).toBeEnabled();
  fireEvent.click(screen.getByTestId("run-review-confirm"));
  expect(onConfirm).toHaveBeenCalledTimes(1);
});

test("live copy is the harness note and the flow sentence stays undecided", () => {
  runInAction(() => {
    runStore.liveAvailable = true;
    runStore.reviewTransport = "live";
  });
  render(<RunReviewSheet onConfirm={() => {}} onCancel={() => {}} />);
  expect(screen.getByTestId("transport-live")).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByTestId("run-review")).toHaveTextContent(
    "This opens the harness terminals. The run does not finish on its own.",
  );
  expect(screen.getByTestId("run-review")).toHaveTextContent("retry ≤ 2");
  expect(screen.getByTestId("run-review")).toHaveTextContent(
    "Who places a call — the agent, or an orchestrator — is not decided yet.",
  );
  expect(screen.queryByText(/token/i)).not.toBeInTheDocument();
});
