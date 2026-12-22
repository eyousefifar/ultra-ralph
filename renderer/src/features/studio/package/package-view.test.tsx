import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { runInAction } from "mobx";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PackageApi } from "@shared/preload-api";
import { PackageStore } from "@/stores/package-store";
import { workflowStore } from "@/stores/workflow-store";
import { PackageView } from "./package-view";

const LOCK = {
  workflow: { id: "acme/report", version: "1.2.0" },
  irHash: "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
};

function install(overrides: Partial<PackageApi> = {}): PackageApi {
  const disk = new Map<string, string>([
    ["workflow.json", '{"id":"acme/report"}'],
    ["steps/a.md", "# Step A"],
    ["steps/b.md", "# Step B"],
  ]);
  const api: PackageApi = {
    open: vi.fn(async () => ({ root: "/tmp/pkg" })),
    root: vi.fn(async () => ({ root: "/tmp/pkg" })),
    close: vi.fn(async () => ({ ok: true as const })),
    list: vi.fn(async () => ({ root: "/tmp/pkg", paths: [...disk.keys()] })),
    read: vi.fn(async ({ path }) => {
      const text = disk.get(path);
      return text === undefined ? { path, reason: "not found" } : { path, text };
    }),
    write: vi.fn(async ({ path, text }) => {
      disk.set(path, text);
      return { ok: true as const, path };
    }),
    compile: vi.fn(async () => ({ ok: true as const, lock: LOCK })),
    ...overrides,
  };
  window.ultra = { package: api } as unknown as typeof window.ultra;
  return api;
}

async function openPackage(): Promise<void> {
  fireEvent.click(screen.getByTestId("package-open"));
  await screen.findByTestId("package-tree");
}

beforeEach(() => {
  delete window.ultra;
});

afterEach(() => {
  workflowStore.detach();
  runInAction(() => {
    workflowStore.catalog = [];
    workflowStore.installed = [];
    workflowStore.runs = [];
    workflowStore.tab = "market";
    workflowStore.lastError = "";
    workflowStore.installing = false;
  });
  delete window.ultra;
});

const ITEM = {
  id: "acme/report",
  version: "1.2.0",
  name: "Report",
  description: "Write a report",
  domain: "writing",
  publisher: "acme",
  irHash: LOCK.irHash,
  installedAt: 1,
  source: "local" as const,
  verified: false,
};

function installWorkflowApi(installLocalAt: ReturnType<typeof vi.fn>): {
  catalog: ReturnType<typeof vi.fn>;
  onEvent: () => () => void;
} {
  const workflowApi = {
    installLocalAt,
    catalog: vi.fn(async () => ({
      entries: [],
      installed: [ITEM],
      runs: [],
    })),
    onEvent: () => () => {},
  };
  window.ultra = { ...(window.ultra ?? {}), workflow: workflowApi } as unknown as typeof window.ultra;
  return workflowApi;
}

describe("PackageView", () => {
  it("shows the empty state when no package is open", () => {
    render(<PackageView store={new PackageStore()} />);
    expect(screen.getByText("No package open. Open a folder with workflow.json.")).toBeInTheDocument();
    expect(screen.queryByTestId("package-tree")).toBeNull();
  });

  it("opens a package, lists its files, and edits the selected one", async () => {
    install();
    render(<PackageView store={new PackageStore()} />);
    await openPackage();
    expect(screen.getByTestId("package-root")).toHaveTextContent("/tmp/pkg");
    expect(screen.getByTestId("package-file-steps/a.md")).toHaveTextContent("a.md");
    expect(screen.getByTestId("package-file-workflow.json")).toHaveAttribute("aria-current", "true");

    fireEvent.click(screen.getByTestId("package-file-steps/a.md"));
    await waitFor(() => expect(screen.getByTestId("package-editor")).toHaveValue("# Step A"));
    expect(screen.getByTestId("package-file-steps/a.md")).toHaveAttribute("aria-current", "true");
  });

  it("writes the edited text when Save is clicked", async () => {
    const api = install();
    render(<PackageView store={new PackageStore()} />);
    await openPackage();
    const editor = screen.getByTestId("package-editor");
    fireEvent.change(editor, { target: { value: "# Edited manifest" } });
    fireEvent.click(screen.getByTestId("package-save"));
    await waitFor(() =>
      expect(api.write).toHaveBeenCalledWith({
        path: "workflow.json",
        text: "# Edited manifest",
      }),
    );
    expect(editor).not.toHaveValue("");
  });

  it("shows compiler issues and selects the file behind an issue", async () => {
    install({
      compile: vi.fn(async () => ({
        ok: false as const,
        issues: [
          {
            file: "steps/a.md",
            field: "prompt",
            message: "prompt is required",
          },
        ],
      })),
    });
    render(<PackageView store={new PackageStore()} />);
    await openPackage();
    fireEvent.click(screen.getByTestId("package-compile"));
    const issue = await screen.findByText("prompt is required");
    expect(screen.getByTestId("package-problems")).toHaveTextContent("steps/a.md");

    fireEvent.click(issue);
    await waitFor(() => expect(screen.getByTestId("package-editor")).toHaveValue("# Step A"));
    expect(screen.getByTestId("package-file-steps/a.md")).toHaveAttribute("aria-current", "true");
  });

  it("adds a compiled package to Workflows and opens the library", async () => {
    install();
    const installLocalAt = vi.fn(async () => ({ ok: true as const, item: ITEM }));
    const workflowApi = installWorkflowApi(installLocalAt);
    const onNavigate = vi.fn();
    render(<PackageView store={new PackageStore()} onNavigate={onNavigate} />);
    await openPackage();
    expect(screen.queryByTestId("package-install")).toBeNull();
    fireEvent.click(screen.getByTestId("package-compile"));
    const add = await screen.findByTestId("package-install");
    fireEvent.click(add);
    const success = await screen.findByTestId("package-install-success");
    expect(success).toHaveTextContent("Report");
    expect(installLocalAt).toHaveBeenCalledWith("/tmp/pkg");
    expect(workflowApi.catalog).toHaveBeenCalled();
    expect(workflowStore.installed).toHaveLength(1);

    fireEvent.click(screen.getByTestId("package-open-workflows"));
    expect(workflowStore.tab).toBe("library");
    expect(onNavigate).toHaveBeenCalledWith("runner");
  });

  it("keeps Open in Workflows available when the package is already installed", async () => {
    install();
    const installLocalAt = vi.fn(async () => ({
      ok: false as const,
      reason: "acme/report@1.2.0 is already installed",
    }));
    installWorkflowApi(installLocalAt);
    render(<PackageView store={new PackageStore()} onNavigate={vi.fn()} />);
    await openPackage();
    fireEvent.click(screen.getByTestId("package-compile"));
    fireEvent.click(await screen.findByTestId("package-install"));
    const already = await screen.findByTestId("package-install-already");
    expect(already).toHaveTextContent("Already in Workflows");
    expect(screen.getByTestId("package-error")).toHaveTextContent("already installed");
    expect(screen.getByTestId("package-open-workflows")).toBeVisible();
  });

  it("shows a local install refusal and keeps the add action", async () => {
    install();
    const installLocalAt = vi.fn(async () => ({
      ok: false as const,
      reason: "steps/a.md: prompt is required",
    }));
    installWorkflowApi(installLocalAt);
    render(<PackageView store={new PackageStore()} />);
    await openPackage();
    fireEvent.click(screen.getByTestId("package-compile"));
    fireEvent.click(await screen.findByTestId("package-install"));
    const error = await screen.findByTestId("package-error");
    expect(error).toHaveTextContent("prompt is required");
    expect(screen.getByTestId("package-install")).toBeVisible();
  });

  it("shows id@version and irHash after a successful compile", async () => {
    install();
    render(<PackageView store={new PackageStore()} />);
    await openPackage();
    expect(screen.queryByTestId("package-lock")).toBeNull();
    fireEvent.click(screen.getByTestId("package-compile"));
    const lock = await screen.findByTestId("package-lock");
    expect(lock).toHaveTextContent("acme/report@1.2.0");
    expect(lock).toHaveTextContent(LOCK.irHash);
    expect(screen.getByTestId("package-problems")).toHaveTextContent("No problems.");
  });
});
