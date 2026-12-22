import { act, fireEvent, render, screen } from "@testing-library/react";
import { runInAction } from "mobx";
import { IconRail } from "./icon-rail";
import { runStore } from "@/stores/run-store";
import { appModeStore } from "@/stores/app-mode-store";
import type { TabId } from "./tab-ids";

function renderRail(active: TabId = "timeline") {
  const onNavigate = vi.fn();
  render(<IconRail active={active} onNavigate={onNavigate} />);
  return { onNavigate };
}

afterEach(() => {
  appModeStore.resetForTest();
  runInAction(() => {
    runStore.running = false;
    for (const key of Object.keys(runStore.nodeStatus)) delete runStore.nodeStatus[key];
  });
});

test("shows the six surfaces with visible labels", () => {
  renderRail();
  for (const id of ["chat", "graph", "timeline", "execution", "studio", "memory"]) {
    const button = screen.getByTestId(`rail-${id}`);
    expect(button).toHaveAccessibleName(id.charAt(0).toUpperCase() + id.slice(1));
    expect(button).toHaveTextContent(id.charAt(0).toUpperCase() + id.slice(1));
  }
  expect(screen.queryByTestId("rail-forge")).not.toBeInTheDocument();
  expect(screen.queryByTestId("rail-system")).not.toBeInTheDocument();
});

test("marks the active surface and navigates on click", () => {
  const { onNavigate } = renderRail();
  expect(screen.getByTestId("rail-timeline")).toHaveAttribute("aria-current", "true");
  expect(screen.getByTestId("rail-graph")).not.toHaveAttribute("aria-current");

  fireEvent.click(screen.getByTestId("rail-studio"));
  expect(onNavigate).toHaveBeenCalledWith("studio");
});

test("client mode hides developer surfaces and labels the runner Workflows", () => {
  appModeStore.setMode("client");
  renderRail("timeline");
  for (const id of ["chat", "timeline", "runner"]) {
    expect(screen.getByTestId(`rail-${id}`)).toBeInTheDocument();
  }
  expect(screen.getByTestId("rail-runner")).toHaveTextContent("Workflows");
  expect(screen.getByTestId("rail-runner")).toHaveAccessibleName("Workflows");
  for (const id of ["graph", "execution", "studio", "memory"]) {
    expect(screen.queryByTestId(`rail-${id}`)).not.toBeInTheDocument();
  }
});

test("shows a live dot on Execution while a run row is running", () => {
  renderRail("graph");
  expect(screen.queryByTestId("execution-live-dot")).not.toBeInTheDocument();
  act(() => {
    runStore.handleEvent({
      runId: "run-dot",
      seq: 1,
      at: 1,
      type: "run-started",
    });
    runStore.handleEvent({
      runId: "run-dot",
      seq: 2,
      at: 2,
      type: "node-status",
      nodeId: "node-a",
      status: "running",
    });
  });
  expect(screen.getByTestId("execution-live-dot")).toBeVisible();
});
