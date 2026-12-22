import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, expect, test as base, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { delay, startEngines, stopEngines, type EngineInfo, type EngineProcess } from "./engine";
import { createShellStub, flagsFromEnv, type ShellCall, type ShellFlags, type ShellStub } from "./shell-stub";

export { expect };
export type { ShellCall, ShellFlags };

export const APP_URL = process.env.ULTRA_E2E_URL ?? "http://127.0.0.1:4173";
export const DEFAULT_ENV: Record<string, string> = {
  ULTRA_TEST: "1",
  ULTRA_MOCK: "1",
  ULTRA_MOCK_SCRIPT: "fixtures/graph-run.json",
};

/** Process env filtered to string values (ELECTRON_RENDERER_URL stripped). */
export function launchEnv(extra: Record<string, string | undefined> = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key !== "ELECTRON_RENDERER_URL") out[key] = value;
  }
  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined) out[key] = value;
    else delete out[key];
  }
  return out;
}

const activeApps = new Set<App>();

export interface LaunchOptions {
  env?: Record<string, string | undefined>;
  userData?: string;
  dataDir?: string;
  flags?: Partial<ShellFlags>;
  dark?: boolean;
  viewport?: { width: number; height: number };
  /** Keep temp userData/data dirs after close (e.g. relaunch tests). */
  keep?: boolean;
  readyTimeoutMs?: number;
  url?: string;
}

export interface App {
  readonly page: Page;
  readonly win: Page;
  readonly userData: string;
  readonly dataDir: string;
  readonly flags: ShellFlags;
  readonly calls: ShellCall[];
  emit(event: string, payload: unknown): Promise<void>;
  setAppearance(dark: boolean): Promise<void>;
  setPickDirectory(dir: string | null): void;
  setPickFile(file: string | null): void;
  setSavePath(file: string | null): void;
  emitEngineStatus(role: "run" | "memory", state: "exited" | "fenced" | string): Promise<void>;
  emitEngineReady(info: EngineInfo): Promise<void>;
  emitUpdater(status: unknown): Promise<void>;
  windowBackground(): string;
  close(): Promise<void>;
}

function enginePayload(info: EngineInfo): EngineInfo {
  return {
    port: info.port,
    token: info.token,
    protocol: info.protocol ?? 1,
    ...(info.pid === undefined ? {} : { pid: info.pid }),
  };
}

async function waitForReady(
  page: Page,
  options: {
    expectTestBridge: boolean;
    timeoutMs: number;
    consoleErrors: string[];
  },
): Promise<void> {
  const deadline = Date.now() + options.timeoutMs;
  let last = "";
  while (Date.now() < deadline) {
    if (page.isClosed()) throw new Error("page closed before the bridge mounted");
    const state = await page.evaluate(() => {
      const w = window as unknown as Record<string, unknown>;
      const fatal = document.querySelector<HTMLElement>('[data-testid="bridge-fatal"]');
      const ultra = w.ultra as { flags?: unknown } | undefined;
      return {
        fatal: fatal === null ? null : fatal.innerText,
        hasUltra: ultra !== undefined && ultra !== null && typeof ultra === "object" && ultra.flags !== undefined,
        hasTestBridge: typeof w.__ultraTest === "object" && w.__ultraTest !== null,
        watch: w.__ultraWatchRan === true,
        titlebar: document.querySelector('[data-testid="titlebar"]') !== null,
      };
    });
    if (state.fatal !== null) {
      throw new Error(`bridge fatal panel:\n${state.fatal}\nconsole:\n${options.consoleErrors.slice(-10).join("\n")}`);
    }
    const ready = options.expectTestBridge
      ? state.hasUltra && state.hasTestBridge && state.watch
      : state.hasUltra && state.titlebar;
    if (ready) return;
    last = JSON.stringify(state);
    await delay(50);
  }
  throw new Error(
    `timed out waiting for the renderer bridge (${last})\nconsole:\n${options.consoleErrors.slice(-10).join("\n")}`,
  );
}

/** Prefer an installed Chromium when Playwright's pinned build is absent. */
function chromiumExecutable(): string | undefined {
  if (process.env.ULTRA_E2E_CHROMIUM) return process.env.ULTRA_E2E_CHROMIUM;
  const roots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    path.join(os.homedir(), ".cache", "ms-playwright"),
    path.join(os.homedir(), "Library", "Caches", "ms-playwright"),
  ].filter((entry): entry is string => typeof entry === "string" && entry !== "");
  for (const root of roots) {
    let entries: string[];
    try {
      entries = fs.readdirSync(root);
    } catch {
      continue;
    }
    const versions = entries
      .filter((name) => /^chromium-\d+$/.test(name))
      .sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]));
    for (const version of versions) {
      const dir = path.join(root, version);
      for (const platform of ["chrome-linux64", "chrome-linux", "chrome-mac", "chrome-win"]) {
        const candidate = path.join(
          dir,
          platform,
          platform === "chrome-win"
            ? "chrome.exe"
            : platform.startsWith("chrome-mac")
              ? "Chromium.app/Contents/MacOS/Chromium"
              : "chrome",
        );
        if (fs.existsSync(candidate)) return candidate;
      }
    }
    const shells = entries
      .filter((name) => /^chromium_headless_shell-\d+$/.test(name))
      .sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]));
    for (const version of shells) {
      const dir = path.join(root, version);
      for (const platform of [
        "chrome-headless-shell-linux64",
        "chrome-headless-shell-mac-arm64",
        "chrome-headless-shell-mac-x64",
        "chrome-headless-shell-win64",
      ]) {
        const candidate = path.join(
          dir,
          platform,
          platform.endsWith("win64") ? "chrome-headless-shell.exe" : "chrome-headless-shell",
        );
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  }
  return undefined;
}

export async function launchApp(options: LaunchOptions = {}): Promise<App> {
  const env = launchEnv(options.env);
  const flags = flagsFromEnv(env, options.flags);
  const userData = options.userData ?? fs.mkdtempSync(path.join(os.tmpdir(), "ultra-e2e-"));
  const dataDir = options.dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), "ultra-e2e-data-"));
  const keep = options.keep === true;
  const shell: ShellStub = createShellStub({
    userData,
    flags,
    dark: options.dark ?? false,
  });
  const consoleErrors: string[] = [];
  let browser: Browser | null = null;
  let context: BrowserContext | null = null;
  let engines: { run: EngineProcess; memory: EngineProcess } | null = null;

  const cleanupDirs = (): void => {
    const dirs = keep ? [dataDir] : [userData, dataDir];
    for (const dir of dirs) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* best effort */
      }
    }
  };

  try {
    engines = await startEngines({ dataDir, env });
    const executablePath = chromiumExecutable();
    browser = await chromium.launch({
      headless: true,
      ...(executablePath === undefined ? {} : { executablePath }),
    });
    context = await browser.newContext({
      viewport: options.viewport ?? { width: 1440, height: 900 },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();
    page.on("pageerror", (error) => consoleErrors.push(`pageerror: ${String(error)}`));
    page.on("console", (message) => {
      if (message.type() === "error") consoleErrors.push(`console: ${message.text()}`);
    });
    await page.exposeFunction("__ultraE2eInvoke", (command: string, args?: Record<string, unknown>) =>
      shell.invoke(command, args),
    );
    const engineInfo = {
      run: enginePayload(engines.run.info),
      memory: enginePayload(engines.memory.info),
    };
    await context.addInitScript(
      (init: { engine: unknown }) => {
        const w = window as unknown as Record<string, unknown> & {
          __ultraE2eInvoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
        };
        w.__ULTRA_TEST_ENGINE__ = init.engine;
        const handlers = new Map<string, Set<(raw: unknown) => void>>();
        w.__ULTRA_TEST_SHELL__ = {
          invoke: (command: string, args?: Record<string, unknown>) => w.__ultraE2eInvoke(command, args),
          listen: (event: string, handler: (raw: unknown) => void) => {
            let set = handlers.get(event);
            if (set === undefined) {
              set = new Set();
              handlers.set(event, set);
            }
            set.add(handler);
            return () => {
              set?.delete(handler);
            };
          },
        };
        w.__ULTRA_E2E_EMIT__ = (event: string, payload: unknown) => {
          for (const handler of [...(handlers.get(event) ?? [])]) {
            try {
              handler({ payload });
            } catch (error) {
              console.error(`[e2e] shell listener failed for ${event}:`, error);
            }
          }
        };
      },
      { engine: engineInfo },
    );

    const url = options.url ?? APP_URL;
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await waitForReady(page, {
      expectTestBridge: flags.test,
      timeoutMs: options.readyTimeoutMs ?? 20_000,
      consoleErrors,
    });

    let closing: Promise<void> | null = null;
    const app: App = {
      page,
      win: page,
      userData,
      dataDir,
      flags,
      calls: shell.calls,
      async emit(event, payload) {
        if (page.isClosed()) return;
        await page.evaluate(
          (args: { event: string; payload: unknown }) => {
            const w = window as unknown as {
              __ULTRA_E2E_EMIT__?: (event: string, payload: unknown) => void;
            };
            w.__ULTRA_E2E_EMIT__?.(args.event, args.payload);
          },
          { event, payload },
        );
      },
      async setAppearance(dark) {
        shell.dark = dark;
        await app.emit("shell:appearance", dark);
      },
      setPickDirectory(dir) {
        shell.pickDirectory = dir;
      },
      setPickFile(file) {
        shell.pickFile = file;
      },
      setSavePath(file) {
        shell.savePath = file;
      },
      async emitEngineStatus(role, state) {
        await app.emit("engine:status", { role, state });
      },
      async emitEngineReady(info) {
        await app.emit("engine:ready", { role: "run", ...enginePayload(info) });
      },
      async emitUpdater(status) {
        await app.emit("updater:status", status);
      },
      windowBackground: () => shell.windowBackground,
      close() {
        if (closing !== null) return closing;
        closing = (async () => {
          try {
            if (!page.isClosed()) {
              await page
                .evaluate(() => {
                  const w = window as unknown as {
                    __ULTRA_E2E_EMIT__?: (event: string, payload: unknown) => void;
                  };
                  w.__ULTRA_E2E_EMIT__?.("shell:closing", {});
                })
                .catch(() => undefined);
              await delay(400);
            }
          } finally {
            shell.flush();
            if (context !== null) await context.close().catch(() => undefined);
            if (browser !== null) await browser.close().catch(() => undefined);
            await stopEngines(engines);
            engines = null;
            cleanupDirs();
            activeApps.delete(app);
          }
        })();
        return closing;
      },
    };
    activeApps.add(app);
    return app;
  } catch (error) {
    if (context !== null) await context.close().catch(() => undefined);
    if (browser !== null) await browser.close().catch(() => undefined);
    await stopEngines(engines);
    cleanupDirs();
    const detail = consoleErrors.length > 0 ? `\nconsole:\n${consoleErrors.slice(-10).join("\n")}` : "";
    throw new Error(`${error instanceof Error ? error.message : String(error)}${detail}`);
  }
}

type Fixtures = { app: App; win: Page; cleanupApps: void };

export const test = base.extend<Fixtures>({
  cleanupApps: [
    async ({}, use) => {
      await use();
      for (const app of [...activeApps]) {
        await app.close().catch(() => undefined);
      }
    },
    { auto: true },
  ],
  app: async ({}, use) => {
    const app = await launchApp({ env: DEFAULT_ENV });
    await use(app);
    await app.close();
  },
  win: async ({ app }, use) => {
    await use(app.win);
  },
});

export { delay };
