import { render, screen } from "@testing-library/react";
import { EmptyState } from "./empty-state";

test("names the surface and shows its empty-state copy", () => {
  render(<EmptyState surface="graph" />);
  expect(screen.getByRole("heading")).toHaveTextContent("Empty canvas");
  expect(screen.getByTestId("empty-state")).toHaveTextContent(/add an agent/i);
});

test("every surface has copy", () => {
  for (const surface of ["chat", "timeline", "execution", "studio", "memory"] as const) {
    const { unmount } = render(<EmptyState surface={surface} />);
    expect(screen.getByRole("heading")).toHaveTextContent(/\S/);
    unmount();
  }
});
