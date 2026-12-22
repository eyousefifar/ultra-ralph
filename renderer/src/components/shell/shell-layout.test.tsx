import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { appModeStore } from "@/stores/app-mode-store";
import { ThemeProvider } from "@/components/theme-provider";
import { AppModeBar, ShellLayout } from "./shell-layout";

afterEach(() => {
  appModeStore.resetForTest();
});

describe("AppModeBar", () => {
  it("shows the active mode and reports mode changes", () => {
    const onModeChange = vi.fn();
    const view = render(<AppModeBar mode="client" onModeChange={onModeChange} />);
    expect(screen.getByTestId("app-mode-switch")).toHaveAttribute("role", "radiogroup");
    expect(screen.getByTestId("mode-client")).toHaveAttribute("aria-checked", "true");
    expect(screen.getByTestId("mode-developer")).toHaveAttribute("aria-checked", "false");
    expect(screen.getByTestId("mode-description")).toHaveTextContent("Client mode");

    fireEvent.click(screen.getByTestId("mode-developer"));
    expect(onModeChange).toHaveBeenCalledWith("developer");

    view.rerender(<AppModeBar mode="developer" onModeChange={onModeChange} />);
    expect(screen.getByTestId("mode-developer")).toHaveAttribute("aria-checked", "true");
    expect(screen.getByTestId("mode-description")).toHaveTextContent("Developer mode");
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
  });

  it("switches the shell to client mode and moves off a hidden surface", async () => {
    render(
      <ThemeProvider>
        <ShellLayout />
      </ThemeProvider>,
    );
    expect(screen.getByTestId("rail-graph")).toHaveAttribute("aria-current", "true");
    fireEvent.click(screen.getByTestId("mode-client"));
    await waitFor(() => expect(screen.getByTestId("rail-runner")).toHaveAttribute("aria-current", "true"));
    expect(screen.getByTestId("rail-runner")).toHaveAttribute("aria-label", "Workflows");
    expect(screen.queryByTestId("rail-graph")).not.toBeInTheDocument();
    expect(screen.queryByTestId("rail-studio")).not.toBeInTheDocument();
    expect(screen.getByTestId("rail-timeline")).toBeVisible();

    fireEvent.click(screen.getByTestId("rail-timeline"));
    await waitFor(() => expect(screen.getByTestId("rail-timeline")).toHaveAttribute("aria-current", "true"));

    fireEvent.click(screen.getByTestId("mode-developer"));
    await waitFor(() => expect(screen.getByTestId("rail-graph")).toBeInTheDocument());
    expect(screen.getByTestId("rail-studio")).toBeVisible();
  });
});
