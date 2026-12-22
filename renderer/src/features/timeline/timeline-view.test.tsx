import { fireEvent, render, screen } from "@testing-library/react";
import { runInAction } from "mobx";
import { TimelineView } from "./timeline-view";
import { runStore } from "@/stores/run-store";

function installUltra(): ReturnType<typeof vi.fn> {
  const start = vi.fn();
  window.ultra = {
    flags: { mock: true, test: true, mockScript: null, live: false },
    appearance: { sync: () => false, subscribe: () => () => {} },
    setWindowBackground: () => {},
    run: { start, ack: () => {}, cancel: () => {}, onEvent: () => () => {} },
    library: { importFromDir: async () => ({ files: [], rejected: [] }) },
    state: { load: async () => null, save: () => {} },
    config: { liveConfig: async () => ({ available: false }) },
  };
  return start;
}

function status(
  seq: number,
  nodeId: string,
  value: "queued" | "running" | "ok" | "failed" | "skipped" | "killed",
  sentence: string,
) {
  return {
    runId: "run-tl",
    seq,
    at: seq,
    type: "node-status" as const,
    nodeId,
    status: value,
    sentence,
    body: sentence,
  };
}

beforeEach(() => {
  installUltra();
  runStore.handleEvent({ kind: "error", message: "rearm" });
  runInAction(() => {
    runStore.reviewOpen = false;
    runStore.transport = "mock";
  });
});

test("an idle timeline asks for Run, and review says it is waiting", () => {
  const view = render(<TimelineView />);
  expect(screen.getByTestId("tl-empty")).toHaveTextContent("No run yet. Press Run…");
  runInAction(() => {
    runStore.reviewOpen = true;
  });
  view.rerender(<TimelineView />);
  expect(screen.getByTestId("tl-empty")).toHaveTextContent("Waiting for review.");
});

test("rows use the handoff words and replay restarts a mock agent", () => {
  runStore.handleEvent({
    runId: "run-tl",
    seq: 1,
    at: 0,
    type: "run-started",
    transport: "mock",
    order: ["node-source", "node-checker", "node-publish"],
  });
  runStore.handleEvent(status(2, "node-source", "ok", "audience: platform engineers"));
  runStore.handleEvent(status(3, "node-checker", "failed", "the draft does not hold"));
  runStore.handleEvent(status(4, "node-publish", "skipped", "did not run"));
  runStore.handleEvent({
    runId: "run-tl",
    seq: 5,
    at: 5,
    type: "run-finished",
    status: "failed",
    phase: "checker-failed",
    ackedThrough: 5,
  });
  render(<TimelineView />);
  expect(screen.getByTestId("tl-count")).toHaveTextContent("3 agents");
  expect(screen.getByTestId("chip-node-source")).toHaveAttribute("data-status", "ok");
  expect(screen.getByTestId("chip-node-source")).toHaveTextContent("done");
  expect(screen.getByTestId("chip-node-checker")).toHaveTextContent("failed");
  expect(screen.getByTestId("chip-node-publish")).toHaveTextContent("did not run");
  expect(screen.getByTestId("replay-note")).toHaveTextContent("Mock fixture only");
  fireEvent.click(screen.getByTestId("replay-from"));
  fireEvent.click(screen.getByTestId("replay-from-option-node-checker"));
  expect(screen.getByTestId("replay-from")).toHaveAttribute("data-value", "node-checker");
  fireEvent.click(screen.getByTestId("replay-go"));
  expect(screen.getByTestId("chip-node-checker")).toHaveAttribute("data-status", "running");
  expect(screen.getByTestId("chip-node-publish")).toHaveAttribute("data-status", "queued");
  expect(screen.getByTestId("replay-note")).toHaveTextContent("Replaying from");
});

test("a live run cannot replay", () => {
  runStore.handleEvent({
    runId: "run-live",
    seq: 1,
    at: 0,
    type: "run-started",
    transport: "live",
    order: ["node-a"],
  });
  runStore.handleEvent({
    runId: "run-live",
    seq: 2,
    at: 1,
    type: "node-status",
    nodeId: "node-a",
    status: "running",
    sentence: "waiting",
    body: "waiting",
  });
  render(<TimelineView />);
  expect(screen.getByTestId("replay-from")).toBeDisabled();
  expect(screen.getByTestId("replay-go")).toBeDisabled();
  expect(screen.getByTestId("replay-note")).toHaveTextContent("A live run has no checkpoint to restart from.");
});
