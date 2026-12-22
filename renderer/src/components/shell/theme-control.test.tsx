import { fireEvent, render, screen } from "@testing-library/react";
import type { ThemeChoice } from "@/components/theme-provider";
import { ThemeControl } from "./theme-control";

function renderControl(choice: ThemeChoice = "system") {
  const onChoose = vi.fn();
  render(<ThemeControl choice={choice} onChoose={onChoose} />);
  return { onChoose };
}

test("offers light, dark, and system and marks the active choice", () => {
  renderControl("midnight");
  expect(screen.getByTestId("theme-control")).toHaveAccessibleName("Appearance");
  expect(screen.getByTestId("theme-light")).toHaveAttribute("aria-checked", "false");
  expect(screen.getByTestId("theme-dark")).toHaveAttribute("aria-checked", "true");
  expect(screen.getByTestId("theme-system")).toHaveAttribute("aria-checked", "false");
});

test("chooses an appearance on click", () => {
  const { onChoose } = renderControl("system");
  fireEvent.click(screen.getByTestId("theme-light"));
  expect(onChoose).toHaveBeenCalledWith("cupertino");
  fireEvent.click(screen.getByTestId("theme-system"));
  expect(onChoose).toHaveBeenCalledWith("system");
});
