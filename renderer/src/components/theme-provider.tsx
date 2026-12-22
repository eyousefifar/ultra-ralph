import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

export type ThemeChoice = "cupertino" | "midnight" | "system";
export type ResolvedTheme = "cupertino" | "midnight";

const STORAGE_KEY = "ultra.theme";

interface ThemeContextValue {
  /** What the user picked; 'system' follows the OS appearance. */
  theme: ThemeChoice;
  /** The theme actually painted right now. */
  resolved: ResolvedTheme;
  setTheme: (choice: ThemeChoice) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

function readStoredChoice(): ThemeChoice {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === "cupertino" || stored === "midnight" || stored === "system") return stored;
  } catch {
    // Storage unavailable: session-only system follow.
  }
  return "system";
}

function systemPrefersDark(): boolean {
  if (typeof window !== "undefined" && window.ultra) return window.ultra.appearance.sync();
  return typeof window !== "undefined" && (window.matchMedia?.("(prefers-color-scheme: dark)")?.matches ?? false);
}

function bodyHex(): string {
  // Read the token directly: body has a background-color transition, so a
  // computed-style read right after flipping data-theme would return the
  // previous theme's (still-animating) colour.
  const token = getComputedStyle(document.documentElement).getPropertyValue("--background").trim();
  if (/^#[0-9a-fA-F]{6}$/.test(token)) return token.toLowerCase();
  const [r, g, b, alpha] = (getComputedStyle(document.body).backgroundColor.match(/[\d.]+/g) ?? []).map(Number);
  // Transparent (unstyled) body — e.g. jsdom — falls back to the cupertino window.
  if (r === undefined || g === undefined || b === undefined || alpha === 0) return "#f3f4f7";
  return `#${[r, g, b].map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<ThemeChoice>(readStoredChoice);
  const [systemDark, setSystemDark] = useState(systemPrefersDark);

  useEffect(() => {
    // Prefer the main-process push (renderer media queries don't track nativeTheme
    // in Electron 43). Resync once at mount: the preload seed predates any appearance
    // change that happened while the bundle was still loading.
    if (window.ultra) {
      setSystemDark(window.ultra.appearance.sync());
    }
    if (window.ultra) return window.ultra.appearance.subscribe(setSystemDark);
    const query = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!query) return;
    const onChange = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  const resolved: ResolvedTheme = theme === "system" ? (systemDark ? "midnight" : "cupertino") : theme;

  // useLayoutEffect: the attribute must exist before first paint, or e2e (and the
  // user) can observe an unthemed frame on startup.
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = resolved;
    document.documentElement.style.colorScheme = resolved === "midnight" ? "dark" : "light";
    // Keep the native window paint in sync with the token layer (reads the CSS
    // variable via the body, so the hex lives in globals.css only).
    if (window.ultra) window.ultra.setWindowBackground(bodyHex());
  }, [resolved]);

  const setTheme = useCallback((choice: ThemeChoice) => {
    try {
      localStorage.setItem(STORAGE_KEY, choice);
    } catch {
      // Persisting failed; the choice still applies for this session.
    }
    setThemeState(choice);
  }, []);

  const value = useMemo(() => ({ theme, resolved, setTheme }), [theme, resolved, setTheme]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme must be used inside <ThemeProvider>");
  return ctx;
}
