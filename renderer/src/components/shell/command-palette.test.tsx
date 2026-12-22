import { fireEvent, render, screen } from "@testing-library/react";
import { runInAction } from "mobx";
import { CommandPalette } from "./command-palette";
import { runStore } from "@/stores/run-store";
import { appModeStore } from "@/stores/app-mode-store";

afterEach(() => {
  appModeStore.resetForTest();
  runInAction(() => {
    runStore.reviewOpen = false;
  });
});

describe("CommandPalette", () => {
  it("opens on Meta+K and navigates when a surface is chosen", () => {
    const onNavigate = vi.fn();
    render(<CommandPalette onNavigate={onNavigate} />);
    expect(screen.queryByTestId("command-palette-input")).not.toBeInTheDocument();
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    expect(screen.getByTestId("command-palette-input")).toBeVisible();
    expect(screen.getByTestId("command-palette-input")).toHaveAttribute("placeholder", "Jump to a surface…");
    expect(screen.queryByTestId("palette-forge")).not.toBeInTheDocument();
    expect(screen.queryByTestId("palette-system")).not.toBeInTheDocument();
    expect(screen.queryByTestId("palette-run")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("palette-studio"));
    expect(onNavigate).toHaveBeenCalledWith("studio");
  });

  it("filters by case-insensitive substring and Enter activates the first visible row", () => {
    const onNavigate = vi.fn();
    render(<CommandPalette onNavigate={onNavigate} />);
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const input = screen.getByTestId("command-palette-input");
    fireEvent.change(input, { target: { value: "REV" } });
    expect(screen.getByTestId("palette-review")).toBeVisible();
    expect(screen.queryByTestId("palette-graph")).not.toBeInTheDocument();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onNavigate).toHaveBeenCalledWith("graph");
  });

  it("Open run review navigates to Graph and starts review", () => {
    const onNavigate = vi.fn();
    const start = vi.spyOn(runStore, "start").mockImplementation(() => {});
    render(<CommandPalette onNavigate={onNavigate} />);
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    fireEvent.click(screen.getByTestId("palette-review"));
    expect(onNavigate).toHaveBeenCalledWith("graph");
    expect(start).toHaveBeenCalledTimes(1);
    start.mockRestore();
  });

  it("client mode only lists consumer surfaces and labels the runner Workflows", () => {
    appModeStore.setMode("client");
    const onNavigate = vi.fn();
    render(<CommandPalette onNavigate={onNavigate} />);
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    expect(screen.getByTestId("palette-runner")).toHaveTextContent("Workflows");
    expect(screen.getByTestId("palette-timeline")).toBeVisible();
    expect(screen.getByTestId("palette-chat")).toBeVisible();
    for (const hidden of ["graph", "execution", "studio", "memory"]) {
      expect(screen.queryByTestId(`palette-${hidden}`)).not.toBeInTheDocument();
    }
    fireEvent.click(screen.getByTestId("palette-runner"));
    expect(onNavigate).toHaveBeenCalledWith("runner");
  });

  it("Escape closes the palette before a later listener runs", () => {
    render(<CommandPalette onNavigate={() => {}} />);
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    const later = vi.fn();
    window.addEventListener("keydown", later, true);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("command-palette-input")).not.toBeInTheDocument();
    expect(later).not.toHaveBeenCalled();
    window.removeEventListener("keydown", later, true);
  });
});
