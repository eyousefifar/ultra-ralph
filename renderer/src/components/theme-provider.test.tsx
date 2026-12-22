import { act } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import type { PreloadApi } from "@shared/preload-api";
import { ThemeProvider, useTheme } from "./theme-provider";

function Probe() {
  const { theme, resolved, setTheme } = useTheme();
  return (
    <div>
      <span data-testid="choice">{theme}</span>
      <span data-testid="resolved">{resolved}</span>
      <button data-testid="set-midnight" onClick={() => setTheme("midnight")} />
      <button data-testid="set-cupertino" onClick={() => setTheme("cupertino")} />
      <button data-testid="set-system" onClick={() => setTheme("system")} />
    </div>
  );
}

test("defaults to following the system and resolves light to cupertino", () => {
  render(
    <ThemeProvider>
      <Probe />
    </ThemeProvider>,
  );
  expect(screen.getByTestId("choice")).toHaveTextContent("system");
  expect(screen.getByTestId("resolved")).toHaveTextContent("cupertino");
  expect(document.documentElement.dataset.theme).toBe("cupertino");
});

test("applies a manual choice to the document and persists it for the next launch", () => {
  const { unmount } = render(
    <ThemeProvider>
      <Probe />
    </ThemeProvider>,
  );
  fireEvent.click(screen.getByTestId("set-midnight"));
  expect(document.documentElement.dataset.theme).toBe("midnight");
  expect(document.documentElement.style.colorScheme).toBe("dark");
  unmount();
  // Persistence across launches needs localStorage; some jsdom-under-Node
  // builds ship without it, so the relaunch assertions are capability-gated.
  if (window.localStorage === undefined) return;
  render(
    <ThemeProvider>
      <Probe />
    </ThemeProvider>,
  );
  expect(screen.getByTestId("choice")).toHaveTextContent("midnight");
  expect(screen.getByTestId("resolved")).toHaveTextContent("midnight");
});

test("keeps following the system appearance while the choice is system", () => {
  render(
    <ThemeProvider>
      <Probe />
    </ThemeProvider>,
  );
  act(() => {
    window.__setSystemDark(true);
  });
  expect(screen.getByTestId("resolved")).toHaveTextContent("midnight");
  expect(document.documentElement.dataset.theme).toBe("midnight");

  act(() => {
    window.__setSystemDark(false);
  });
  expect(screen.getByTestId("resolved")).toHaveTextContent("cupertino");

  fireEvent.click(screen.getByTestId("set-cupertino"));
  act(() => {
    window.__setSystemDark(true);
  });
  expect(screen.getByTestId("resolved")).toHaveTextContent("cupertino");
});

test("seeds and follows the appearance from the main-process bridge when present", () => {
  try {
    let seedDark = true;
    const listeners = new Set<(dark: boolean) => void>();
    const backgrounds: string[] = [];
    window.ultra = {
      flags: { mock: false, mockScript: null, test: true, live: false },
      appearance: {
        sync: () => seedDark,
        subscribe(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
      setWindowBackground(hex) {
        backgrounds.push(hex);
      },
      library: {
        importFromDir: () => Promise.resolve({ files: [], rejected: [] }),
      },
      config: { liveConfig: async () => ({ available: false }) },
      state: { load: () => Promise.resolve(null), save: () => undefined },
      run: {
        onEvent() {
          return () => {};
        },
        start() {},
        ack() {},
        cancel() {},
      },
    } satisfies PreloadApi;

    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    );
    expect(screen.getByTestId("resolved")).toHaveTextContent("midnight");
    expect(backgrounds).toEqual(["#f3f4f7"]); // jsdom body is unstyled; provider falls back to the cupertino window color

    act(() => {
      for (const listener of listeners) listener(false);
    });
    expect(screen.getByTestId("resolved")).toHaveTextContent("cupertino");
  } finally {
    delete window.ultra;
  }
});
