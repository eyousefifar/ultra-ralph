import { fireEvent, render, screen } from "@testing-library/react";
import { runInAction } from "mobx";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkflowCatalogEntryT, WorkflowLibraryItemT } from "@shared/contracts/workflow-ipc";
import { appModeStore } from "@/stores/app-mode-store";
import { workflowStore } from "@/stores/workflow-store";
import { RunnerView } from "./runner-view";

const HASH = `sha256:${"a".repeat(64)}`;

function entry(overrides: Partial<WorkflowCatalogEntryT> = {}): WorkflowCatalogEntryT {
  return {
    id: "ultra/welcome",
    version: "1.0.0",
    name: "Welcome writer",
    description: "A short guided writing workflow.",
    domain: "writing",
    publisher: "ultra",
    license: "free",
    verified: true,
    bundled: true,
    installed: false,
    inputs: [{ name: "audience", mediaType: "text/plain", required: true }],
    outputs: [],
    steps: [{ id: "brief", type: "gate", title: "Brief the greeting" }],
    capabilities: {},
    requiresTools: [],
    setup: [],
    packageTools: [],
    requiresHarnesses: [],
    ...overrides,
  } as WorkflowCatalogEntryT;
}

function item(overrides: Partial<WorkflowLibraryItemT> = {}): WorkflowLibraryItemT {
  return {
    id: "ultra/welcome",
    version: "1.0.0",
    name: "Welcome writer",
    description: "A short guided writing workflow.",
    domain: "writing",
    publisher: "ultra",
    irHash: HASH,
    installedAt: 1,
    source: "catalog",
    verified: true,
    ...overrides,
  } as WorkflowLibraryItemT;
}

afterEach(() => {
  appModeStore.resetForTest();
  runInAction(() => {
    workflowStore.catalog = [];
    workflowStore.installed = [];
    workflowStore.runs = [];
    workflowStore.tab = "market";
    workflowStore.selection = null;
    workflowStore.activeRunId = null;
    workflowStore.activeView = null;
    workflowStore.artifacts = {};
    workflowStore.loading = false;
    workflowStore.starting = false;
    workflowStore.installing = false;
    workflowStore.lastError = "";
  });
});

describe("RunnerView", () => {
  it("frames Workflows with mode-aware copy, install actions, and marketplace cards", () => {
    const onNavigate = vi.fn();
    runInAction(() => {
      workflowStore.catalog = [entry()];
    });
    render(<RunnerView onNavigate={onNavigate} />);
    expect(screen.getByRole("heading", { name: "Workflows" })).toBeVisible();
    expect(screen.getByText(/Author new ones in Studio → Workflows/)).toBeVisible();
    expect(screen.getByTestId("runner-install-local")).toHaveTextContent("Install folder…");
    expect(screen.getByTestId("runner-install-archive")).toHaveTextContent("Install release…");
    expect(screen.getByTestId("runner-open-studio")).toBeVisible();
    fireEvent.click(screen.getByTestId("runner-open-studio"));
    expect(onNavigate).toHaveBeenCalledWith("studio");
    expect(screen.getByTestId("runner-marketplace")).toBeVisible();
    expect(screen.getByTestId("workflow-card-ultra/welcome")).toBeVisible();
    expect(screen.getByTestId("workflow-install-ultra/welcome")).toHaveTextContent("Install & run");
    expect(screen.getByTestId("workflow-permissions-ultra/welcome")).toHaveTextContent("No special permissions");
  });

  it("lists user packages under Your workflows with local badges and prominent Run actions", () => {
    const localEntry = entry({
      id: "me/demo",
      name: "My workflow",
      description: "My own workflow.",
      domain: "custom",
      publisher: "me",
      bundled: false,
      verified: false,
      installed: true,
    });
    const localItem = item({
      id: "me/demo",
      name: "My workflow",
      description: "My own workflow.",
      domain: "custom",
      publisher: "me",
      source: "local",
      verified: false,
    });
    runInAction(() => {
      workflowStore.catalog = [entry(), localEntry];
      workflowStore.installed = [item(), localItem];
      workflowStore.tab = "library";
    });
    render(<RunnerView />);
    expect(screen.getByTestId("runner-library")).toBeVisible();
    expect(screen.getByText("Your workflows")).toBeVisible();
    expect(screen.getByTestId("library-item-me/demo")).toBeVisible();
    expect(screen.getByTestId("library-source-me/demo")).toHaveTextContent("Local package");
    expect(screen.getByTestId("library-source-ultra/welcome")).toHaveTextContent("Bundled");
    expect(screen.getByTestId("library-run-me/demo")).toHaveTextContent("Run");
    expect(screen.getByTestId("library-uninstall-me/demo")).toBeVisible();
    expect(screen.queryByTestId("runner-error")).toBeNull();
  });

  it("guides an empty library toward the Marketplace and Studio", () => {
    runInAction(() => {
      workflowStore.catalog = [entry()];
      workflowStore.installed = [];
      workflowStore.tab = "library";
    });
    render(<RunnerView />);
    expect(screen.getByTestId("library-empty")).toHaveTextContent("Studio → Workflows");
    fireEvent.click(screen.getByTestId("library-empty-market"));
    expect(workflowStore.tab).toBe("market");
  });

  it("shows client-mode framing without developer authoring actions", () => {
    appModeStore.setMode("client");
    runInAction(() => {
      workflowStore.catalog = [entry()];
    });
    render(<RunnerView onNavigate={vi.fn()} />);
    expect(screen.getByText("Client mode")).toBeVisible();
    expect(screen.queryByTestId("runner-open-studio")).toBeNull();
    expect(screen.getByTestId("runner-install-local")).toBeVisible();
  });

  it("surfaces workflow errors once above the active tab", () => {
    runInAction(() => {
      workflowStore.catalog = [entry()];
      workflowStore.lastError = "The marketplace could not be loaded.";
    });
    render(<RunnerView />);
    expect(screen.getAllByTestId("runner-error")).toHaveLength(1);
    expect(screen.getByTestId("runner-error")).toHaveTextContent("could not be loaded");
  });
});
