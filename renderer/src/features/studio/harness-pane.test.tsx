import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { modelsStore } from "@/stores/models-store";
import { studioStore } from "@/stores/studio-store";
import { HarnessPane } from "./harness-pane";

afterEach(() => {
  studioStore.resetForTest();
  modelsStore.resetForTest();
  delete window.ultra;
});

describe("HarnessPane", () => {
  it("offers every harness including OMP in a Combobox", () => {
    render(<HarnessPane />);
    const trigger = screen.getByTestId("studio-harness");
    expect(trigger).toHaveAttribute("data-value", "zcode");
    fireEvent.click(trigger);
    expect(screen.getByTestId("studio-harness-option-omp")).toHaveTextContent("OMP");
    fireEvent.click(screen.getByTestId("studio-harness-option-omp"));
    expect(studioStore.harnessId).toBe("omp");
    expect(screen.getByTestId("studio-harness")).toHaveAttribute("data-value", "omp");
  });

  it("offers the harness-default model option and selects a catalog model", async () => {
    window.ultra = {
      config: {
        models: async () => ({
          models: [{ id: "m1", displayName: "Model One", isDefault: true }],
        }),
      },
    } as unknown as typeof window.ultra;
    render(<HarnessPane />);
    const model = screen.getByTestId("studio-model");
    expect(model).toHaveAttribute("data-value", "");
    expect(model).toHaveTextContent("Harness default");
    fireEvent.click(model);
    expect(screen.getByTestId("studio-model-option-")).toBeVisible();
    const option = await waitFor(() => {
      const row = screen.getByTestId("studio-model-option-m1");
      expect(row).toBeVisible();
      return row;
    });
    fireEvent.click(option);
    expect(studioStore.model).toBe("m1");
    expect(screen.getByTestId("studio-model")).toHaveAttribute("data-value", "m1");
  });

  it("keeps the Edit agent.md action available", () => {
    render(<HarnessPane />);
    const edit = screen.getByRole("button", { name: "Edit agent.md" });
    expect(edit).toBeVisible();
    fireEvent.click(edit);
    expect(studioStore.target).toBe("");
  });
});
