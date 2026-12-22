import { defaultBackend, probeWebView, type WebViewBackend, type WebViewProbeOptions } from "./webview-probe";
import { validateWebViewUrl, type WebViewSandboxOptions } from "./webview-url";

export * from "./webview-probe";
export * from "./webview-url";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const MAX_DIMENSION = 16_384;
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_SCRIPT_BYTES = 100_000;
const DEFAULT_MAX_SCREENSHOT_BYTES = 10 * 1024 * 1024;

export type WebViewFailureCode =
  | "webview_unavailable"
  | "invalid_options"
  | "invalid_input"
  | "invalid_url"
  | "url_not_allowed"
  | "navigation_failed"
  | "evaluate_failed"
  | "screenshot_failed"
  | "output_too_large"
  | "timeout"
  | "session_closed"
  | "internal";

export type WebViewResult<T> = { ok: true; value: T } | { ok: false; code: WebViewFailureCode; message: string };

export interface WebViewDriver {
  readonly url: string;
  readonly title: string;
  navigate(url: string): Promise<void>;
  evaluate<T = unknown>(script: string): Promise<T>;
  screenshot(options: { encoding: "buffer"; format?: "png" | "jpeg" | "webp"; quality?: number }): Promise<Uint8Array>;
  close(): void;
}

export interface WebViewConstructorConfig {
  width: number;
  height: number;
  backend: WebViewBackend;
  binaryPath: string | null;
}

export interface WebViewSessionOptions extends WebViewProbeOptions, WebViewSandboxOptions {
  width?: number;
  height?: number;
  /** Max duration for each navigate/evaluate/screenshot operation. Default 30s. */
  timeoutMs?: number;
  /** Max evaluate script UTF-8 bytes. Default 100,000. */
  maxScriptBytes?: number;
  /** Max screenshot bytes. Default 10 MiB. */
  maxScreenshotBytes?: number;
  /**
   * Test/dependency-injection seam: build a driver instead of constructing
   * `Bun.WebView` (skips the availability probe).
   */
  createView?: (config: WebViewConstructorConfig) => WebViewDriver;
}

export interface WebViewScreenshotOptions {
  format?: "png" | "jpeg" | "webp";
  /** 0-100 for JPEG/WebP; ignored for PNG. */
  quality?: number;
  /** Per-call byte cap; defaults to the session maxScreenshotBytes. */
  maxBytes?: number;
}

function failure<T>(code: WebViewFailureCode, message: string): WebViewResult<T> {
  return { ok: false, code, message };
}

interface NormalizedSessionOptions {
  width: number;
  height: number;
  timeoutMs: number;
  maxScriptBytes: number;
  maxScreenshotBytes: number;
  sandbox: WebViewSandboxOptions;
}

function normalizeSessionOptions(options: WebViewSessionOptions): NormalizedSessionOptions {
  const width = options.width ?? 800;
  const height = options.height ?? 600;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxScriptBytes = options.maxScriptBytes ?? DEFAULT_MAX_SCRIPT_BYTES;
  const maxScreenshotBytes = options.maxScreenshotBytes ?? DEFAULT_MAX_SCREENSHOT_BYTES;
  if (!Number.isSafeInteger(width) || width < 1 || width > MAX_DIMENSION) {
    throw new Error(`width must be an integer from 1 to ${MAX_DIMENSION}`);
  }
  if (!Number.isSafeInteger(height) || height < 1 || height > MAX_DIMENSION) {
    throw new Error(`height must be an integer from 1 to ${MAX_DIMENSION}`);
  }
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) {
    throw new Error("timeoutMs must be a positive safe integer");
  }
  if (!Number.isSafeInteger(maxScriptBytes) || maxScriptBytes < 1) {
    throw new Error("maxScriptBytes must be a positive safe integer");
  }
  if (!Number.isSafeInteger(maxScreenshotBytes) || maxScreenshotBytes < 1) {
    throw new Error("maxScreenshotBytes must be a positive safe integer");
  }
  return {
    width,
    height,
    timeoutMs,
    maxScriptBytes,
    maxScreenshotBytes,
    sandbox: {
      ...(options.allowedFileRoots !== undefined ? { allowedFileRoots: options.allowedFileRoots } : {}),
      ...(options.allowedOrigins !== undefined ? { allowedOrigins: options.allowedOrigins } : {}),
      ...(options.allowAnyHttp !== undefined ? { allowAnyHttp: options.allowAnyHttp } : {}),
    },
  };
}

function adaptBunWebView(view: Bun.WebView): WebViewDriver {
  return {
    get url() {
      return view.url;
    },
    get title() {
      return view.title;
    },
    navigate: (url) => view.navigate(url),
    evaluate: <T = unknown>(script: string) => view.evaluate<T>(script),
    screenshot: async (options) => {
      const buffer = await view.screenshot(options);
      return new Uint8Array(buffer);
    },
    close: () => view.close(),
  };
}

type RunOutcome<T> = { ok: true; value: T } | { ok: false; timedOut: boolean; message: string };

/**
 * A sandboxed headless browser session. Prefer `openWebView()`; the
 * constructor is public mainly to wrap a custom `WebViewDriver` in tests.
 */
export class WebViewSession {
  private readonly driver: WebViewDriver;
  private readonly config: NormalizedSessionOptions;
  private closed = false;

  constructor(driver: WebViewDriver, options: WebViewSessionOptions = {}) {
    if (
      typeof driver !== "object" ||
      driver === null ||
      typeof driver.navigate !== "function" ||
      typeof driver.evaluate !== "function" ||
      typeof driver.screenshot !== "function" ||
      typeof driver.close !== "function"
    ) {
      throw new TypeError("WebViewSession requires a driver with navigate/evaluate/screenshot/close");
    }
    this.driver = driver;
    this.config = normalizeSessionOptions(options);
  }

  get isClosed(): boolean {
    return this.closed;
  }

  get sandbox(): WebViewSandboxOptions {
    return { ...this.config.sandbox };
  }

  private async run<T>(label: string, action: () => Promise<T>): Promise<RunOutcome<T>> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const guarded: Promise<RunOutcome<T>> = Promise.resolve()
        .then(action)
        .then(
          (value): RunOutcome<T> => ({ ok: true, value }),
          (error): RunOutcome<T> => ({
            ok: false,
            timedOut: false,
            message: errorMessage(error),
          }),
        );
      const timeout = new Promise<RunOutcome<T>>((resolve) => {
        timer = setTimeout(
          () =>
            resolve({
              ok: false,
              timedOut: true,
              message: `${label} timed out after ${this.config.timeoutMs}ms`,
            }),
          this.config.timeoutMs,
        );
        if (typeof timer === "object" && timer !== null && "unref" in timer) {
          (timer as { unref?: () => void }).unref?.();
        }
      });
      return await Promise.race([guarded, timeout]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  /** Navigate to a sandboxed URL and return the resulting URL and title. */
  async navigate(rawUrl: string): Promise<WebViewResult<{ url: string; title: string }>> {
    if (this.closed) return failure("session_closed", "WebView session is closed");
    const validated = validateWebViewUrl(rawUrl, this.config.sandbox);
    if (!validated.ok) return { ok: false, code: validated.code, message: validated.message };
    const outcome = await this.run("navigate", () => this.driver.navigate(validated.url));
    if (!outcome.ok) {
      return outcome.timedOut ? failure("timeout", outcome.message) : failure("navigation_failed", outcome.message);
    }
    return {
      ok: true,
      value: { url: this.driver.url, title: this.driver.title },
    };
  }

  /** Evaluate a JS expression in the page and return its JSON value. */
  async evaluate<T = unknown>(script: string): Promise<WebViewResult<T>> {
    if (this.closed) return failure("session_closed", "WebView session is closed");
    if (typeof script !== "string") return failure("invalid_input", "evaluate script must be a string");
    const bytes = Buffer.byteLength(script, "utf8");
    if (bytes > this.config.maxScriptBytes) {
      return failure(
        "invalid_input",
        `evaluate script is ${bytes} bytes, above the ${this.config.maxScriptBytes} byte cap`,
      );
    }
    const outcome = await this.run("evaluate", () => this.driver.evaluate<T>(script));
    if (!outcome.ok) {
      return outcome.timedOut ? failure("timeout", outcome.message) : failure("evaluate_failed", outcome.message);
    }
    return { ok: true, value: outcome.value };
  }

  /** Capture the viewport as image bytes (PNG by default). */
  async screenshot(options: WebViewScreenshotOptions = {}): Promise<WebViewResult<Uint8Array>> {
    if (this.closed) return failure("session_closed", "WebView session is closed");
    const format = options.format ?? "png";
    if (format !== "png" && format !== "jpeg" && format !== "webp") {
      return failure("invalid_options", `unsupported screenshot format ${JSON.stringify(format)}`);
    }
    if (
      options.quality !== undefined &&
      (!Number.isSafeInteger(options.quality) || options.quality < 0 || options.quality > 100)
    ) {
      return failure("invalid_options", "screenshot quality must be an integer from 0 to 100");
    }
    const maxBytes = options.maxBytes ?? this.config.maxScreenshotBytes;
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
      return failure("invalid_options", "screenshot maxBytes must be a positive safe integer");
    }
    const outcome = await this.run("screenshot", () =>
      this.driver.screenshot({
        encoding: "buffer",
        format,
        ...(options.quality !== undefined ? { quality: options.quality } : {}),
      }),
    );
    if (!outcome.ok) {
      return outcome.timedOut ? failure("timeout", outcome.message) : failure("screenshot_failed", outcome.message);
    }
    const bytes = new Uint8Array(outcome.value);
    if (bytes.byteLength > maxBytes) {
      return failure("output_too_large", `screenshot is ${bytes.byteLength} bytes, above the ${maxBytes} byte cap`);
    }
    return { ok: true, value: bytes };
  }

  /** Close the view and release browser resources. Idempotent. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.driver.close();
    } catch {
      /* best-effort cleanup; never crash on close */
    }
  }
}

export type WebViewOpenResult =
  { ok: true; value: WebViewSession } | { ok: false; code: WebViewFailureCode; message: string };

/**
 * Open a sandboxed WebView session. Returns a typed
 * `{ ok: false, code: "webview_unavailable" }` when `Bun.WebView` or the
 * browser binary is unavailable; never throws.
 */
export function openWebView(options: WebViewSessionOptions = {}): WebViewOpenResult {
  if (typeof options !== "object" || options === null) options = {};
  let normalized: NormalizedSessionOptions;
  try {
    normalized = normalizeSessionOptions(options);
  } catch (error) {
    return failure("invalid_options", errorMessage(error));
  }
  const platform = options.platform ?? process.platform;
  const requestedBackend = options.backend ?? defaultBackend(platform);
  if (requestedBackend !== "webkit" && requestedBackend !== "chrome") {
    return failure("invalid_options", `unknown WebView backend ${JSON.stringify(requestedBackend)}`);
  }

  try {
    if (options.createView !== undefined) {
      try {
        const driver = options.createView({
          width: normalized.width,
          height: normalized.height,
          backend: requestedBackend,
          binaryPath: options.chromePath ?? null,
        });
        return { ok: true, value: new WebViewSession(driver, options) };
      } catch (error) {
        return failure("webview_unavailable", `WebView could not be created: ${errorMessage(error)}`);
      }
    }

    const probe = probeWebView(options);
    if (!probe.available || probe.backend === null) {
      return failure("webview_unavailable", probe.message || "Bun.WebView is unavailable");
    }
    const backend = probe.backend;
    const backendOption: Bun.WebView.Backend =
      backend === "webkit"
        ? { type: "webkit", stdout: "ignore", stderr: "ignore" }
        : {
            type: "chrome",
            ...(probe.binaryPath !== null ? { path: probe.binaryPath } : {}),
            url: false,
            stdout: "ignore",
            stderr: "ignore",
          };
    const view = new Bun.WebView({
      width: normalized.width,
      height: normalized.height,
      headless: true,
      backend: backendOption,
      dataStore: "ephemeral",
    });
    return {
      ok: true,
      value: new WebViewSession(adaptBunWebView(view), options),
    };
  } catch (error) {
    return failure("webview_unavailable", `WebView could not be created: ${errorMessage(error)}`);
  }
}
