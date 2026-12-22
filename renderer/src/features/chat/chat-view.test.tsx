import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PreloadApi } from "@shared/preload-api";
import { ChatView } from "./chat-view";
import { chatStore } from "@/stores/chat-store";
import { graphStore } from "@/stores/graph-store";
import { modelsStore } from "@/stores/models-store";
import { projectStore } from "@/stores/project-store";
import { resetMemorySession } from "@/features/memory/session";

beforeEach(() => {
  graphStore.loadGraph({ nodes: [], edges: [] });
  projectStore.setPath(null);
  projectStore.resetCatalog();
  modelsStore.resetForTest();
  resetMemorySession();
  chatStore.resetForProject();
  chatStore.setHarness("grok");
  chatStore.setModel("");
});

afterEach(() => {
  chatStore.resetForProject();
  chatStore.setHarness("grok");
  chatStore.setModel("");
  modelsStore.resetForTest();
});

function emptyChat() {
  return { version: 1, active: "c-new", threads: [{ id: "c-new", messages: [] }] };
}

describe("ChatView selectors", () => {
  it("shows the harness combobox with blurbs and omp, defaulting to grok", () => {
    render(<ChatView onNavigate={vi.fn()} />);
    const trigger = screen.getByTestId("chat-harness");
    expect(trigger.tagName).toBe("BUTTON");
    expect(trigger).toHaveAttribute("data-value", "grok");
    expect(trigger).toHaveTextContent("Grok");
    fireEvent.click(trigger);
    expect(screen.getByTestId("chat-harness-option-omp")).toHaveTextContent("OMP");
    expect(screen.getByTestId("chat-harness-option-omp")).toHaveTextContent("OMP agent");
    fireEvent.click(screen.getByTestId("chat-harness-option-omp"));
    expect(chatStore.harness).toBe("omp");
    expect(screen.getByTestId("chat-harness")).toHaveAttribute("data-value", "omp");
  });

  it("loads the model catalog for the selected harness and sends the chosen model", async () => {
    const turn = vi.fn();
    const models = vi.fn(async () => ({
      models: [{ id: "m-1", displayName: "Model One", isDefault: true }],
    }));
    window.ultra = {
      chat: { turn, read: async () => emptyChat(), write: () => {} },
      config: { models },
    } as unknown as PreloadApi;

    render(<ChatView onNavigate={vi.fn()} />);
    await waitFor(() => expect(modelsStore.catalogFor("grok").status).toBe("ready"));
    expect(models).toHaveBeenCalledWith("grok");

    fireEvent.click(screen.getByTestId("chat-model"));
    expect(screen.getByTestId("chat-model-option-")).toHaveTextContent("(harness default)");
    expect(screen.getByTestId("chat-model-option-m-1")).toHaveTextContent("Model One");
    fireEvent.click(screen.getByTestId("chat-model-option-m-1"));
    expect(chatStore.model).toBe("m-1");
    expect(screen.getByTestId("chat-model")).toHaveAttribute("data-value", "m-1");

    fireEvent.change(screen.getByTestId("chat-input"), { target: { value: "Draft a plan" } });
    fireEvent.keyDown(screen.getByTestId("chat-input"), { key: "Enter" });
    await waitFor(() => expect(turn).toHaveBeenCalledTimes(1));
    const message = turn.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(message.kind).toBe("start");
    expect(message.agent).toBe("grok");
    expect(message.model).toBe("m-1");
  });

  it("resets the model when the harness changes", () => {
    chatStore.setModel("m-1");
    render(<ChatView onNavigate={vi.fn()} />);
    expect(screen.getByTestId("chat-model")).toHaveAttribute("data-value", "m-1");
    fireEvent.click(screen.getByTestId("chat-harness"));
    fireEvent.click(screen.getByTestId("chat-harness-option-claude"));
    expect(chatStore.harness).toBe("claude");
    expect(chatStore.model).toBe("");
    expect(screen.getByTestId("chat-model")).toHaveAttribute("data-value", "");
  });
});
