import { act, render, screen } from "@testing-library/react";
import { runInAction } from "mobx";
import { ReviewOverlay } from "./review-overlay";
import { runStore } from "@/stores/run-store";

afterEach(() => {
  runInAction(() => {
    runStore.reviewOpen = false;
  });
});

test("review stays mounted and hides off Graph", () => {
  runInAction(() => {
    runStore.reviewOpen = true;
  });
  const { rerender } = render(<ReviewOverlay active="timeline" />);
  const sheet = screen.getByTestId("run-review");
  expect(sheet.parentElement).toHaveClass("hidden");
  rerender(<ReviewOverlay active="graph" />);
  expect(screen.getByTestId("run-review")).toBe(sheet);
  expect(sheet.parentElement).toHaveClass("contents");
  rerender(<ReviewOverlay active="studio" />);
  expect(screen.getByTestId("run-review")).toBe(sheet);
  expect(sheet.parentElement).toHaveClass("hidden");
});

test("closing review unmounts the sheet", () => {
  runInAction(() => {
    runStore.reviewOpen = true;
  });
  render(<ReviewOverlay active="graph" />);
  expect(screen.getByTestId("run-review")).toBeInTheDocument();
  act(() => {
    runInAction(() => {
      runStore.reviewOpen = false;
    });
  });
  expect(screen.queryByTestId("run-review")).not.toBeInTheDocument();
});
