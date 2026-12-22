import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { runInAction } from "mobx";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkflowRunManifestT } from "@shared/contracts/workflow-run";
import { workflowStore } from "@/stores/workflow-store";
import { RunDetail } from "./run-panel";

function pendingManifest(): WorkflowRunManifestT {
  return {
    runId: "run-1",
    workflow: { id: "ultra/welcome", version: "1.0.0", irHash: `sha256:${"a".repeat(64)}` },
    status: "waiting",
    inputs: {},
    resolved: { harnesses: {}, models: {}, tools: {}, runtime: "test" },
    steps: {
      brief: {
        id: "brief",
        status: "waiting",
        attempts: 1,
        visits: 1,
        artifacts: [],
        checks: [],
      },
    },
    outputs: [],
    budgets: { startedAt: 1 },
    cost: { usd: 0, tokens: 0, calls: 0 },
    createdAt: 1,
    pendingGate: {
      stepId: "brief",
      title: "Brief the greeting",
      openedAt: 2,
      inputs: [],
      form: [
        { id: "audience", label: "Audience", kind: "text", required: true },
        {
          id: "tone",
          label: "Tone",
          kind: "select",
          required: true,
          options: [
            { value: "friendly", label: "Friendly" },
            { value: "formal", label: "Formal" },
          ],
        },
      ],
      actions: [{ id: "approve", label: "Approve", kind: "primary" }],
    },
  } as unknown as WorkflowRunManifestT;
}

afterEach(() => {
  vi.restoreAllMocks();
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
    workflowStore.lastError = "";
  });
});

describe("Gate form", () => {
  it("validates required gate fields", async () => {
    runInAction(() => {
      workflowStore.activeRunId = "run-1";
      workflowStore.activeView = { manifest: pendingManifest(), events: [] };
      workflowStore.tab = "run";
    });
    render(<RunDetail />);
    expect(screen.getByTestId("gate-panel")).toBeVisible();
    fireEvent.click(screen.getByTestId("gate-action-approve"));
    expect(await screen.findByTestId("gate-error")).toHaveTextContent("Audience is required.");
  });

  it("replaces the native select with a portaled Combobox and submits its value", async () => {
    const manifest = pendingManifest();
    runInAction(() => {
      workflowStore.activeRunId = "run-1";
      workflowStore.activeView = { manifest, events: [] };
      workflowStore.tab = "run";
    });
    const submit = vi.spyOn(workflowStore, "submitGate").mockResolvedValue(true);
    render(<RunDetail />);

    fireEvent.change(screen.getByTestId("gate-field-audience"), { target: { value: "the team" } });
    const tone = screen.getByTestId("gate-field-tone");
    expect(tone.tagName).toBe("BUTTON");
    expect(tone).toHaveAttribute("data-value", "");
    fireEvent.click(tone);
    fireEvent.click(screen.getByTestId("gate-field-tone-option-friendly"));
    expect(screen.getByTestId("gate-field-tone")).toHaveAttribute("data-value", "friendly");

    fireEvent.click(screen.getByTestId("gate-action-approve"));
    await waitFor(() =>
      expect(submit).toHaveBeenCalledWith("brief", "approve", { audience: "the team", tone: "friendly" }, undefined),
    );
  });
});
