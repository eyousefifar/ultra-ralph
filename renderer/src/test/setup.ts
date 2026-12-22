import { afterEach } from "bun:test";
import { cleanup } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

declare global {
  interface Window {
    __setSystemDark(dark: boolean): void;
  }
}

// React 19 needs an explicit act environment under vitest.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// React Flow / MiniMap measure through ResizeObserver; jsdom does not implement it.
if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as typeof ResizeObserver;
}

// cmdk's Command list scrolls the selected item into view; jsdom has no impl.
if (typeof Element !== "undefined" && !Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = function scrollIntoView() {};
}

// jsdom has no matchMedia; provide a controllable stub for the theme provider.
const listeners = new Set<(event: { matches: boolean }) => void>();
let systemDark = false;

function darkMediaQuery() {
  return {
    get matches() {
      return systemDark;
    },
    media: "(prefers-color-scheme: dark)",
    onchange: null,
    addEventListener(_type: "change", listener: (event: { matches: boolean }) => void) {
      listeners.add(listener);
    },
    removeEventListener(_type: "change", listener: (event: { matches: boolean }) => void) {
      listeners.delete(listener);
    },
    addListener(listener: (event: { matches: boolean }) => void) {
      listeners.add(listener);
    },
    removeListener(listener: (event: { matches: boolean }) => void) {
      listeners.delete(listener);
    },
    dispatchEvent() {
      return false;
    },
  };
}

function flatMatchMedia(query: string) {
  return {
    matches: false,
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {
      return false;
    },
  };
}

// The stub is structurally smaller than MediaQueryList; only the members the
// theme provider touches are implemented, so the assignment needs one cast.
window.matchMedia = ((query: string) =>
  query === "(prefers-color-scheme: dark)"
    ? darkMediaQuery()
    : flatMatchMedia(query)) as unknown as typeof window.matchMedia;

window.__setSystemDark = (dark: boolean) => {
  systemDark = dark;
  for (const listener of listeners) listener({ matches: dark });
};

afterEach(() => {
  // Unmount React trees before resetting globals: Bun's test runner does not
  // auto-cleanup @testing-library, and effect cleanups may still read window.
  cleanup();
  // jsdom under some Node builds ships no localStorage (experimental flag) —
  // guard so an environment gap cannot fail every test in afterEach.
  window.localStorage?.clear();
  window.__setSystemDark(false);
  delete window.ultra;
  document.documentElement.dataset.theme = undefined;
  document.documentElement.style.colorScheme = "";
});
