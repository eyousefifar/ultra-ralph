import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type WebViewBackend = "webkit" | "chrome";

export type WebViewUnavailableReason =
  "api_unavailable" | "disabled" | "unsupported_platform" | "missing_binary" | "invalid_options";

export interface WebViewAvailability {
  available: boolean;
  backend: WebViewBackend | null;
  binaryPath: string | null;
  reason: WebViewUnavailableReason | null;
  message: string;
}

export interface WebViewProbeOptions {
  /** Force a backend. Default `"webkit"` on macOS and `"chrome"` elsewhere. */
  backend?: WebViewBackend;
  /** Explicit Chrome/Chromium executable. Used exclusively when provided. */
  chromePath?: string;
  /** Environment inspected for `BUN_CHROME_PATH`/`PATH`. Default `process.env`. */
  env?: Record<string, string | undefined>;
  /** Search `PATH` and standard install locations. Default `true`. */
  search?: boolean;
  /** Explicitly disable WebView (e.g. headless CI). Default `false`. */
  disabled?: boolean;
  /** Override the platform (tests). Default `process.platform`. */
  platform?: NodeJS.Platform;
}

export function defaultBackend(platform: NodeJS.Platform): WebViewBackend {
  return platform === "darwin" ? "webkit" : "chrome";
}

function isExecutableFile(candidate: string): boolean {
  try {
    const stat = fs.statSync(candidate);
    if (!stat.isFile()) return false;
    fs.accessSync(candidate, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function whichInEnv(name: string, env: Record<string, string | undefined>, platform: NodeJS.Platform): string | null {
  const pathValue = env.PATH ?? env.Path ?? env.path ?? "";
  if (pathValue === "") return null;
  const dirs = pathValue.split(path.delimiter).filter((dir) => dir !== "");
  const extensions =
    platform === "win32"
      ? (env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM")
          .split(";")
          .map((ext) => ext.trim().toLowerCase())
          .filter((ext) => ext !== "")
      : [""];
  for (const dir of dirs) {
    for (const ext of extensions) {
      const candidate = path.join(dir, `${name}${ext}`);
      if (isExecutableFile(candidate)) return candidate;
    }
  }
  return null;
}

function standardChromeLocations(env: Record<string, string | undefined>, platform: NodeJS.Platform): string[] {
  if (platform === "darwin") {
    const home = os.homedir();
    const apps = [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    ];
    const userApps = [
      path.join(home, "Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
      path.join(home, "Applications/Chromium.app/Contents/MacOS/Chromium"),
      path.join(home, "Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"),
      path.join(home, "Applications/Brave Browser.app/Contents/MacOS/Brave Browser"),
    ];
    return [...apps, ...userApps];
  }
  if (platform === "win32") {
    const roots = [env.PROGRAMFILES, env["PROGRAMFILES(X86)"], env.LOCALAPPDATA, env.ProgramFiles].filter(
      (item): item is string => typeof item === "string" && item !== "",
    );
    const relative = [
      "Google\\Chrome\\Application\\chrome.exe",
      "Chromium\\Application\\chrome.exe",
      "BraveSoftware\\Brave-Browser\\Application\\brave.exe",
      "Microsoft\\Edge\\Application\\msedge.exe",
    ];
    const out: string[] = [];
    for (const root of roots) {
      for (const rel of relative) out.push(path.join(root, rel));
    }
    return out;
  }
  return [
    "/usr/bin/google-chrome-stable",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium-browser",
    "/usr/bin/chromium",
    "/usr/bin/brave-browser",
    "/usr/bin/microsoft-edge",
    "/snap/bin/chromium",
    "/snap/bin/chromium-browser",
    "/opt/google/chrome/chrome",
  ];
}

function findChromeBinary(env: Record<string, string | undefined>, platform: NodeJS.Platform): string | null {
  const names =
    platform === "win32"
      ? ["chrome", "chromium", "brave", "msedge"]
      : [
          "google-chrome-stable",
          "google-chrome",
          "chromium-browser",
          "chromium",
          "brave-browser",
          "microsoft-edge",
          "chrome",
        ];
  for (const name of names) {
    const found = whichInEnv(name, env, platform);
    if (found !== null) return found;
  }
  for (const candidate of standardChromeLocations(env, platform)) {
    if (isExecutableFile(candidate)) return candidate;
  }
  return null;
}

/**
 * Probe `Bun.WebView` availability and browser binary presence without
 * constructing a view (no subprocess is spawned). Pure filesystem/env checks.
 */
export function probeWebView(options: WebViewProbeOptions = {}): WebViewAvailability {
  if (typeof options !== "object" || options === null) options = {};
  const platform = options.platform ?? process.platform;
  const backend = options.backend ?? defaultBackend(platform);
  const unavailable = (
    reason: WebViewUnavailableReason,
    message: string,
    binaryPath: string | null = null,
  ): WebViewAvailability => ({
    available: false,
    backend,
    binaryPath,
    reason,
    message,
  });

  if (backend !== "webkit" && backend !== "chrome") {
    return unavailable("invalid_options", `unknown WebView backend ${JSON.stringify(backend)}`);
  }
  if (options.disabled === true) {
    return unavailable("disabled", "Bun.WebView is disabled by configuration");
  }
  if (typeof Bun === "undefined" || typeof Bun.WebView !== "function") {
    return unavailable("api_unavailable", "Bun.WebView is not available in this runtime");
  }
  if (backend === "webkit") {
    if (platform !== "darwin") {
      return unavailable(
        "unsupported_platform",
        'Bun.WebView webkit backend is only available on macOS; use backend "chrome"',
      );
    }
    return {
      available: true,
      backend: "webkit",
      binaryPath: null,
      reason: null,
      message: "",
    };
  }

  if (options.chromePath !== undefined) {
    if (options.chromePath === "" || !isExecutableFile(options.chromePath)) {
      return unavailable(
        "missing_binary",
        `Chrome binary ${JSON.stringify(options.chromePath)} does not exist or is not executable`,
        options.chromePath,
      );
    }
    return {
      available: true,
      backend: "chrome",
      binaryPath: options.chromePath,
      reason: null,
      message: "",
    };
  }

  const env = options.env ?? process.env;
  const preferred = env.BUN_CHROME_PATH;
  if (typeof preferred === "string" && preferred !== "") {
    if (isExecutableFile(preferred)) {
      return {
        available: true,
        backend: "chrome",
        binaryPath: preferred,
        reason: null,
        message: "",
      };
    }
    if (options.search === false) {
      return unavailable(
        "missing_binary",
        `BUN_CHROME_PATH ${JSON.stringify(preferred)} does not exist or is not executable`,
        preferred,
      );
    }
  }
  if (options.search === false) {
    return unavailable("missing_binary", "no Chrome/Chromium binary configured (search disabled)");
  }
  const found = findChromeBinary(env, platform);
  if (found === null) {
    return unavailable(
      "missing_binary",
      "Chrome, Chromium, Edge or Brave executable was not found in PATH or standard install locations",
    );
  }
  return {
    available: true,
    backend: "chrome",
    binaryPath: found,
    reason: null,
    message: "",
  };
}
