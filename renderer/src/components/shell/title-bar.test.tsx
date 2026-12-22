import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { runInAction } from "mobx";
import { ThemeProvider } from "@/components/theme-provider";
import { TitleBar } from "./title-bar";
import { graphStore } from "@/stores/graph-store";
import { runStore } from "@/stores/run-store";
import { hostStatus } from "@/stores/host-status";
import { projectStore } from "@/stores/project-store";

function seedAgent() {
  graphStore.loadGraph({
    nodes: [
      {
        id: "node-test",
        agent: "zcode",
        label: "Test",
        md: "test.md",
        purpose: "Test agent.",
        position: { x: 0, y: 0 },
      },
    ],
    edges: [],
  });
}

function renderBar() {
  const onNavigate = vi.fn();
  const result = render(
    <ThemeProvider>
      <TitleBar onNavigate={onNavigate} />
    </ThemeProvider>,
  );
  return { onNavigate, ...result };
}

afterEach(() => {
  graphStore.loadGraph({ nodes: [], edges: [] });
  runStore.clearPersistenceError();
  projectStore.setPath(null);
  projectStore.resetCatalog();
  runStore.setLiveAvailability(false);
  runInAction(() => {
    runStore.errorMessage = "";
    runStore.running = false;
    runStore.finished = false;
    runStore.settledStatus = null;
    hostStatus.updateNotice = false;
    hostStatus.updateReady = false;
    hostStatus.updateDownloading = false;
    hostStatus.updateError = "";
    runStore.reviewOpen = false;
  });
});

function installUltra(select: () => Promise<string | null> = async () => null) {
  window.ultra = {
    flags: { mock: true, test: true, mockScript: null, live: false },
    appearance: { sync: () => false, subscribe: () => () => {} },
    setWindowBackground: () => {},
    run: {
      start: () => {},
      ack: () => {},
      cancel: () => {},
      onEvent: () => () => {},
    },
    library: { importFromDir: async () => ({ files: [], rejected: [] }) },
    state: { load: async () => null, save: () => {} },
    config: { liveConfig: async () => ({ available: false }) },
    project: { select },
    graph: { list: async () => [], open: async () => null },
  };
}

test("has no title-bar tabs and no token readout", () => {
  renderBar();
  expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
  expect(screen.queryByTestId("readout")).not.toBeInTheDocument();
  expect(screen.queryByTestId("readout-tokens")).not.toBeInTheDocument();
  expect(screen.queryByTestId("readout-cost")).not.toBeInTheDocument();
  expect(screen.getByTestId("titlebar-logo")).toBeInTheDocument();
  expect(screen.getByTestId("titlebar-name")).toHaveTextContent("Ultra Ralph");
  expect(screen.queryByTestId("titlebar-filename")).not.toBeInTheDocument();
  expect(screen.queryByText("No graph")).not.toBeInTheDocument();
  expect(screen.getByTestId("search-button")).toHaveTextContent("Search");
  expect(screen.getByTestId("run-button")).toBeDisabled();
  expect(screen.getByTestId("run-button")).toHaveTextContent("Run");
});

test("Search asks the palette to open", () => {
  renderBar();
  const opened = vi.fn();
  window.addEventListener("ultra-open-palette", opened);
  fireEvent.click(screen.getByTestId("search-button"));
  expect(opened).toHaveBeenCalledTimes(1);
  window.removeEventListener("ultra-open-palette", opened);
});

test("the filename is the basename main stored, not a hardcoded fixture", () => {
  projectStore.setPath("/tmp/content-pipeline");
  projectStore.setGraphFile("content-pipeline.graph");
  renderBar();
  expect(screen.getByTestId("titlebar-filename")).toHaveTextContent("content-pipeline.graph");
});

test("the window title is announced for assistive tech", () => {
  renderBar();
  expect(screen.getByTestId("titlebar")).toHaveAccessibleName("Ultra Ralph");
});

test("reserves the traffic-light inset only on macOS", () => {
  const first = renderBar();
  expect(first.getByTestId("titlebar").className).not.toContain("pl-[76px]");
  first.unmount();

  const original = navigator.platform;
  Object.defineProperty(navigator, "platform", { value: "MacIntel", configurable: true });
  try {
    renderBar();
    expect(screen.getByTestId("titlebar").className).toContain("pl-[76px]");
  } finally {
    Object.defineProperty(navigator, "platform", { value: original, configurable: true });
  }
});

test("the Run control reads Stop and cancels while a run is in flight", () => {
  const cancel = vi.fn();
  installUltra();
  window.ultra!.run.cancel = cancel;
  runStore.handleEvent({
    runId: "run-bar",
    seq: 1,
    at: 1725300000000,
    type: "run-started",
  });
  renderBar();
  const button = screen.getByTestId("run-button");
  expect(button).toHaveTextContent("Stop");
  expect(button).toBeEnabled();
  expect(screen.queryByTestId("cancel-run")).not.toBeInTheDocument();
  fireEvent.click(button);
  expect(cancel).toHaveBeenCalledWith("run-bar");
});

test("Review returns to Graph and does not restart or clear the approval", () => {
  installUltra();
  seedAgent();
  const start = vi.spyOn(runStore, "start");
  runInAction(() => {
    runStore.reviewOpen = true;
  });
  const { onNavigate } = renderBar();
  const button = screen.getByTestId("run-button");
  expect(button).toHaveTextContent("Review");
  fireEvent.click(button);
  expect(onNavigate).toHaveBeenCalledWith("graph");
  expect(start).not.toHaveBeenCalled();
  expect(runStore.reviewOpen).toBe(true);
  start.mockRestore();
});

test("Run goes to Graph and opens review", () => {
  installUltra();
  seedAgent();
  const start = vi.spyOn(runStore, "start");
  const { onNavigate } = renderBar();
  const button = screen.getByTestId("run-button");
  expect(button).toHaveTextContent("Run");
  expect(button).toBeEnabled();
  fireEvent.click(button);
  expect(onNavigate).toHaveBeenCalledWith("graph");
  expect(start).toHaveBeenCalledTimes(1);
  expect(onNavigate.mock.invocationCallOrder[0]).toBeLessThan(start.mock.invocationCallOrder[0]!);
  start.mockRestore();
});

test("a failed update download offers a retry instead of a stuck spinner", () => {
  installUltra();
  const download = vi.fn();
  window.ultra = { ...window.ultra!, update: { download, install: () => {} } };
  hostStatus.markUpdateFailed("download failed");
  renderBar();
  const retry = screen.getByTestId("update-error");
  expect(retry).toHaveTextContent("Update failed — Retry");
  fireEvent.click(retry);
  expect(download).toHaveBeenCalledTimes(1);
  expect(hostStatus.updateDownloading).toBe(true);
});

test("a recorded persistence-error is visible in the title bar and is not a run-error", () => {
  runStore.handleEvent({
    kind: "persistence-error",
    message: "state save failed: ENOSPC",
  });
  renderBar();
  expect(screen.getByTestId("persistence-error")).toHaveTextContent("state save failed: ENOSPC");
  expect(screen.queryByTestId("run-error")).not.toBeInTheDocument();
});

test("a start-failure host error is visible next to the Run control", () => {
  runStore.handleEvent({
    kind: "error",
    message: "run refused: operator review approval missing",
  });
  renderBar();
  expect(screen.getByTestId("start-error")).toHaveTextContent("run refused: operator review approval missing");
});

test("a missing-executable host error is visible as start-error", () => {
  runStore.handleEvent({
    kind: "error",
    message: "run-host: executable not found: /no/such/ultra-cli",
  });
  renderBar();
  expect(screen.getByTestId("start-error")).toHaveTextContent(/executable not found/i);
  expect(screen.getByTestId("start-error")).toHaveTextContent("/no/such/ultra-cli");
});

test("a timed-out host error is visible as start-error", () => {
  runStore.handleEvent({
    kind: "error",
    message: "run-host: node timed out after 150ms",
  });
  renderBar();
  expect(screen.getByTestId("start-error")).toHaveTextContent(/timed out/i);
});

test("a provider-failed host error is visible as start-error", () => {
  runStore.handleEvent({
    kind: "error",
    message: "run-host: provider failed (exit code 3)",
  });
  renderBar();
  expect(screen.getByTestId("start-error")).toHaveTextContent(/provider failed/i);
  expect(screen.getByTestId("start-error")).toHaveTextContent("3");
});

test("a cancelled run shows cancelled chrome and is not painted as start-error", () => {
  runStore.handleEvent({
    runId: "run-cxbar",
    seq: 1,
    at: 1725300000000,
    type: "run-started",
  });
  runStore.handleEvent({
    runId: "run-cxbar",
    seq: 2,
    at: 1725300000001,
    type: "run-finished",
    status: "cancelled",
    phase: "cancelled",
    ackedThrough: 2,
  });
  renderBar();
  expect(screen.getByTestId("run-cancelled")).toBeInTheDocument();
  expect(screen.queryByTestId("start-error")).not.toBeInTheDocument();
  expect(runStore.errorMessage).toBe("");
});

test("with no project, the production project control reads Open project and picks directly", async () => {
  const select = vi.fn(async () => null);
  installUltra(select);
  renderBar();
  expect(screen.getByTestId("project-select")).toBeVisible();
  expect(screen.getByTestId("project-select")).toHaveTextContent("Open project");
  fireEvent.click(screen.getByTestId("project-select"));
  expect(screen.queryByTestId("project-menu")).not.toBeInTheDocument();
  await waitFor(() => expect(select).toHaveBeenCalledTimes(1));
});

test("with recent projects, the project control opens the menu instead of the picker", () => {
  const select = vi.fn(async () => null);
  installUltra(select);
  runInAction(() => {
    projectStore.recent = ["/tmp/content-pipeline"];
  });
  renderBar();
  fireEvent.click(screen.getByTestId("project-select"));
  expect(screen.getByTestId("project-menu")).toBeVisible();
  expect(screen.getByTestId("project-menu-select")).toHaveTextContent("Open folder…");
  expect(screen.queryByTestId("project-menu-select")).toHaveAttribute("role", "menuitem");
  expect(select).not.toHaveBeenCalled();
});

test("after the native picker returns a directory, the control shows that directory basename", async () => {
  const select = vi.fn(async () => "/tmp/content-pipeline");
  installUltra(select);
  renderBar();
  fireEvent.click(screen.getByTestId("project-select"));
  await waitFor(() => expect(screen.getByTestId("project-select")).toHaveTextContent("content-pipeline"));
  expect(select).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId("__ultraTest")).not.toBeInTheDocument();
});

test("recent projects use the basename as the label and the full path as the accessible name", () => {
  runInAction(() => {
    projectStore.recent = ["/tmp/content-pipeline", "/tmp/other-app"];
  });
  renderBar();
  fireEvent.click(screen.getByTestId("project-select"));
  const items = screen.getAllByTestId("project-recent");
  expect(items[0]).toHaveTextContent("content-pipeline");
  expect(items[0]).toHaveAccessibleName("/tmp/content-pipeline");
  expect(items[1]).toHaveAccessibleName("/tmp/other-app");
  expect(screen.queryByText("~/Codes/ultra-ralph")).not.toBeInTheDocument();
});

test("choosing a graph shows the name main wrote", async () => {
  const open = vi.fn(async () => "notes.graph");
  installUltra();
  window.ultra = {
    ...window.ultra!,
    graph: { list: async () => ["notes.graph"], open },
  };
  projectStore.setPath("/tmp/content-pipeline");
  runInAction(() => {
    projectStore.graphs = ["notes.graph"];
  });
  renderBar();
  fireEvent.click(screen.getByTestId("project-select"));
  fireEvent.click(screen.getByTestId("project-graph-notes.graph"));
  await waitFor(() => expect(screen.getByTestId("titlebar-filename")).toHaveTextContent("notes.graph"));
  expect(open).toHaveBeenCalledWith("notes.graph");
});

test("Escape closes the project menu and leaves review alone when review is open", () => {
  projectStore.setPath("/tmp/content-pipeline");
  renderBar();
  fireEvent.click(screen.getByTestId("project-select"));
  expect(screen.getByTestId("project-menu")).toBeVisible();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByTestId("project-menu")).not.toBeInTheDocument();

  fireEvent.click(screen.getByTestId("project-select"));
  runInAction(() => {
    runStore.reviewOpen = true;
  });
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.getByTestId("project-menu")).toBeVisible();
});

test("live start without a project is refused with a visible start-error and does not call run.start", () => {
  const start = vi.fn();
  window.ultra = {
    flags: { mock: false, test: true, mockScript: null, live: true },
    appearance: { sync: () => false, subscribe: () => () => {} },
    setWindowBackground: () => {},
    run: { start, ack: () => {}, cancel: () => {}, onEvent: () => () => {} },
    library: { importFromDir: async () => ({ files: [], rejected: [] }) },
    state: { load: async () => null, save: () => {} },
    config: { liveConfig: async () => ({ available: true }) },
    project: { select: async () => null },
  };
  runStore.setLiveAvailability(true);
  seedAgent();
  runStore.handleEvent({ kind: "error", message: "rearm" });
  projectStore.setPath(null);
  runStore.startLive({ nodes: [], edges: [] }, undefined, true);
  expect(start).not.toHaveBeenCalled();
  renderBar();
  expect(screen.getByTestId("start-error")).toHaveTextContent(/select a project/i);
});
