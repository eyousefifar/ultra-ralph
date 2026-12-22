import { afterEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { WebViewSession, openWebView, probeWebView, validateWebViewUrl, type WebViewDriver } from "./webview";

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ultra-webview-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

interface FakeDriver extends WebViewDriver {
  calls: {
    navigate: string[];
    evaluate: string[];
    screenshot: Array<{ format?: string; quality?: number }>;
    close: number;
  };
  failNavigate?: Error;
  failEvaluate?: Error;
  failScreenshot?: Error;
  hangNavigate?: boolean;
  hangEvaluate?: boolean;
  screenshotBytes?: Uint8Array;
}

function fakeDriver(): FakeDriver {
  const calls: FakeDriver["calls"] = {
    navigate: [],
    evaluate: [],
    screenshot: [],
    close: 0,
  };
  let currentUrl = "";
  let currentTitle = "";
  const driver: FakeDriver = {
    calls,
    get url() {
      return currentUrl;
    },
    get title() {
      return currentTitle;
    },
    async navigate(url: string) {
      calls.navigate.push(url);
      if (driver.failNavigate) throw driver.failNavigate;
      if (driver.hangNavigate) return await new Promise<void>(() => {});
      currentUrl = url;
      currentTitle = "Fake page";
    },
    async evaluate<T = unknown>(script: string): Promise<T> {
      calls.evaluate.push(script);
      if (driver.failEvaluate) throw driver.failEvaluate;
      if (driver.hangEvaluate) return await new Promise<T>(() => {});
      return { script, ok: true } as unknown as T;
    },
    async screenshot(options) {
      calls.screenshot.push({
        format: options.format,
        quality: options.quality,
      });
      if (driver.failScreenshot) throw driver.failScreenshot;
      return driver.screenshotBytes ?? new Uint8Array([1, 2, 3, 4]);
    },
    close() {
      calls.close += 1;
    },
  };
  return driver;
}

describe("webview probe and open failures", () => {
  it("detects disabled WebView and returns the typed unavailable failure", () => {
    const probe = probeWebView({ disabled: true, backend: "chrome" });
    expect(probe).toMatchObject({
      available: false,
      reason: "disabled",
      backend: "chrome",
    });
    const opened = openWebView({ disabled: true, backend: "chrome" });
    expect(opened).toEqual({
      ok: false,
      code: "webview_unavailable",
      message: expect.any(String),
    });
  });

  it("detects missing Chrome binary without spawning a browser", () => {
    const missing = path.join(os.tmpdir(), `missing-chrome-${process.pid}-definitely-absent`);
    const probe = probeWebView({
      backend: "chrome",
      chromePath: missing,
      search: false,
    });
    expect(probe).toMatchObject({
      available: false,
      reason: "missing_binary",
      binaryPath: missing,
    });
    const opened = openWebView({
      backend: "chrome",
      chromePath: missing,
      search: false,
    });
    expect(opened.ok).toBe(false);
    if (!opened.ok) expect(opened.code).toBe("webview_unavailable");

    const noSearch = probeWebView({
      backend: "chrome",
      env: {},
      search: false,
    });
    expect(noSearch).toMatchObject({
      available: false,
      reason: "missing_binary",
    });
  });

  it("probes configured chrome binary and platform backends without launching", () => {
    const chrome = probeWebView({
      backend: "chrome",
      chromePath: process.execPath,
    });
    expect(chrome).toEqual({
      available: true,
      backend: "chrome",
      binaryPath: process.execPath,
      reason: null,
      message: "",
    });
    const fromEnv = probeWebView({
      backend: "chrome",
      env: { BUN_CHROME_PATH: process.execPath },
      search: false,
    });
    expect(fromEnv.available).toBe(true);
    expect(fromEnv.binaryPath).toBe(process.execPath);

    const webkitLinux = probeWebView({ backend: "webkit", platform: "linux" });
    expect(webkitLinux).toMatchObject({
      available: false,
      reason: "unsupported_platform",
    });
    const webkitMac = probeWebView({ backend: "webkit", platform: "darwin" });
    expect(webkitMac).toMatchObject({
      available: true,
      backend: "webkit",
      binaryPath: null,
    });
    expect(probeWebView({ backend: "nope" as never }).reason).toBe("invalid_options");
  });

  it("reports webview_unavailable when driver creation throws", () => {
    const opened = openWebView({
      createView: () => {
        throw new Error("spawn failed");
      },
    });
    expect(opened.ok).toBe(false);
    if (!opened.ok) {
      expect(opened.code).toBe("webview_unavailable");
      expect(opened.message).toContain("spawn failed");
    }
  });
});

describe("webview URL sandbox", () => {
  it("allows about:blank and data:text/html only", () => {
    expect(validateWebViewUrl("about:blank")).toEqual({
      ok: true,
      url: "about:blank",
    });
    expect(validateWebViewUrl("about:srcdoc")).toMatchObject({
      ok: false,
      code: "url_not_allowed",
    });
    expect(validateWebViewUrl("data:text/html,<h1>hi</h1>")).toEqual({
      ok: true,
      url: "data:text/html,<h1>hi</h1>",
    });
    expect(validateWebViewUrl("data:image/png;base64,AAAA")).toMatchObject({
      ok: false,
      code: "url_not_allowed",
    });
  });

  it("restricts HTTP(S) to loopback/specified origins and rejects credentials/tokens", () => {
    expect(validateWebViewUrl("http://127.0.0.1:3000/page")).toMatchObject({
      ok: true,
    });
    expect(validateWebViewUrl("http://localhost:5173/")).toMatchObject({
      ok: true,
    });
    expect(validateWebViewUrl("http://[::1]:8080/")).toMatchObject({
      ok: true,
    });
    expect(validateWebViewUrl("https://example.com/path")).toMatchObject({
      ok: false,
      code: "url_not_allowed",
    });
    expect(
      validateWebViewUrl("https://example.com/path", {
        allowedOrigins: ["https://example.com"],
      }),
    ).toMatchObject({
      ok: true,
    });
    expect(
      validateWebViewUrl("https://other.example.com/path", {
        allowedOrigins: ["https://example.com"],
      }),
    ).toMatchObject({
      ok: false,
      code: "url_not_allowed",
    });
    expect(validateWebViewUrl("https://evil.example/", { allowAnyHttp: true })).toMatchObject({ ok: true });

    expect(validateWebViewUrl("http://user:pass@127.0.0.1:3000/")).toMatchObject({
      ok: false,
      code: "url_not_allowed",
    });
    for (const query of [
      "token=abc",
      "access_token=abc",
      "auth=abc",
      "api_key=abc",
      "Engine_Token=abc",
      "password=x",
    ]) {
      expect(validateWebViewUrl(`http://127.0.0.1:3000/?${query}`)).toMatchObject({
        ok: false,
        code: "url_not_allowed",
      });
    }
    expect(validateWebViewUrl("http://127.0.0.1:3000/?page=2")).toMatchObject({
      ok: true,
    });
  });

  it("allows file URLs only inside allowedFileRoots", () => {
    const root = tempDir();
    const inside = path.join(root, "page.html");
    const sibling = `${root}-other`;
    fs.writeFileSync(inside, "<h1>hi</h1>");
    fs.mkdirSync(sibling, { recursive: true });
    const outside = path.join(sibling, "secret.txt");
    fs.writeFileSync(outside, "secret");
    try {
      const insideUrl = pathToFileURL(inside).href;
      const outsideUrl = pathToFileURL(outside).href;
      expect(validateWebViewUrl(insideUrl)).toMatchObject({
        ok: false,
        code: "url_not_allowed",
      });
      expect(validateWebViewUrl(insideUrl, { allowedFileRoots: [root] })).toMatchObject({ ok: true });
      expect(validateWebViewUrl(outsideUrl, { allowedFileRoots: [root] })).toMatchObject({
        ok: false,
        code: "url_not_allowed",
      });
      expect(
        validateWebViewUrl(`${insideUrl}?token=abc`, {
          allowedFileRoots: [root],
        }),
      ).toMatchObject({
        ok: true,
      });
      expect(
        validateWebViewUrl("file://remote-host/page.html", {
          allowedFileRoots: [root],
        }),
      ).toMatchObject({
        ok: false,
        code: "url_not_allowed",
      });
      const dotted = path.join(root, "..inside.html");
      fs.writeFileSync(dotted, "<h1>dot</h1>");
      expect(
        validateWebViewUrl(pathToFileURL(dotted).href, {
          allowedFileRoots: [root],
        }),
      ).toMatchObject({
        ok: true,
      });
      const linkDir = path.join(root, "escape");
      fs.symlinkSync(sibling, linkDir);
      expect(
        validateWebViewUrl(pathToFileURL(path.join(linkDir, "secret.txt")).href, { allowedFileRoots: [root] }),
      ).toMatchObject({ ok: false, code: "url_not_allowed" });
      expect(
        validateWebViewUrl(pathToFileURL(path.join(linkDir, "not-yet.txt")).href, { allowedFileRoots: [root] }),
      ).toMatchObject({ ok: false, code: "url_not_allowed" });
    } finally {
      fs.rmSync(sibling, { recursive: true, force: true });
    }
  });

  it("rejects dangerous schemes, control characters and malformed URLs", () => {
    expect(validateWebViewUrl("javascript:alert(1)")).toMatchObject({
      ok: false,
      code: "url_not_allowed",
    });
    expect(validateWebViewUrl("vbscript:msgbox(1)")).toMatchObject({
      ok: false,
      code: "url_not_allowed",
    });
    expect(validateWebViewUrl("blob:http://127.0.0.1:3000/x")).toMatchObject({
      ok: false,
      code: "url_not_allowed",
    });
    expect(validateWebViewUrl("chrome://settings")).toMatchObject({
      ok: false,
      code: "url_not_allowed",
    });
    expect(validateWebViewUrl("")).toMatchObject({
      ok: false,
      code: "invalid_url",
    });
    expect(validateWebViewUrl("not a url")).toMatchObject({
      ok: false,
      code: "invalid_url",
    });
    expect(validateWebViewUrl("http://127.0.0.1:3000/\nnext")).toMatchObject({
      ok: false,
      code: "invalid_url",
    });
    expect(validateWebViewUrl(42 as never)).toMatchObject({
      ok: false,
      code: "invalid_url",
    });
  });
});

describe("webview session with fake driver", () => {
  it("navigates, evaluates and screenshots through the driver", async () => {
    const driver = fakeDriver();
    driver.screenshotBytes = new Uint8Array([137, 80, 78, 71]);
    const opened = openWebView({
      createView: () => driver,
      width: 1024,
      height: 768,
      allowedOrigins: ["https://example.com"],
    });
    expect(opened.ok).toBe(true);
    if (!opened.ok) throw new Error(opened.message);
    const session = opened.value;

    const nav = await session.navigate("https://example.com/page");
    expect(nav).toEqual({
      ok: true,
      value: { url: "https://example.com/page", title: "Fake page" },
    });
    expect(driver.calls.navigate).toEqual(["https://example.com/page"]);

    const evaluated = await session.evaluate<{ script: string; ok: boolean }>("1 + 1");
    expect(evaluated).toEqual({
      ok: true,
      value: { script: "1 + 1", ok: true },
    });

    const shot = await session.screenshot({ format: "jpeg", quality: 85 });
    expect(shot).toEqual({
      ok: true,
      value: new Uint8Array([137, 80, 78, 71]),
    });
    expect(driver.calls.screenshot).toEqual([{ format: "jpeg", quality: 85 }]);

    session.close();
    session.close();
    expect(driver.calls.close).toBe(1);
    expect(session.isClosed).toBe(true);
  });

  it("blocks URLs before touching the driver", async () => {
    const driver = fakeDriver();
    const opened = openWebView({
      createView: () => driver,
      allowedOrigins: [],
    });
    if (!opened.ok) throw new Error(opened.message);
    const session = opened.value;
    expect(await session.navigate("javascript:alert(1)")).toMatchObject({
      ok: false,
      code: "url_not_allowed",
    });
    expect(await session.navigate("https://example.com/")).toMatchObject({
      ok: false,
      code: "url_not_allowed",
    });
    expect(driver.calls.navigate).toEqual([]);
    expect(await session.navigate("http://127.0.0.1:9999/ok")).toMatchObject({
      ok: true,
    });
  });

  it("maps driver failures, caps and timeouts to typed failures", async () => {
    const driver = fakeDriver();
    driver.failNavigate = new Error("dns failure");
    driver.failEvaluate = new Error("page threw");
    driver.failScreenshot = new Error("screenshot failed");
    const opened = openWebView({
      createView: () => driver,
      timeoutMs: 25,
      maxScreenshotBytes: 2,
    });
    if (!opened.ok) throw new Error(opened.message);
    const session = opened.value;

    expect(await session.navigate("http://127.0.0.1:1/")).toMatchObject({
      ok: false,
      code: "navigation_failed",
    });
    expect(await session.evaluate("1")).toMatchObject({
      ok: false,
      code: "evaluate_failed",
    });
    expect(await session.screenshot()).toMatchObject({
      ok: false,
      code: "screenshot_failed",
    });
    expect(await session.evaluate(123 as never)).toMatchObject({
      ok: false,
      code: "invalid_input",
    });
    expect(await session.screenshot({ format: "gif" as never })).toMatchObject({
      ok: false,
      code: "invalid_options",
    });
    expect(await session.screenshot({ format: "png", quality: 101 })).toMatchObject({
      ok: false,
      code: "invalid_options",
    });

    driver.failNavigate = undefined;
    driver.failEvaluate = undefined;
    driver.failScreenshot = undefined;
    expect(await session.evaluate("x".repeat(10))).toMatchObject({ ok: true });
    expect(await session.screenshot({ maxBytes: 1 })).toMatchObject({
      ok: false,
      code: "output_too_large",
    });

    driver.hangNavigate = true;
    expect(await session.navigate("http://127.0.0.1:2/")).toMatchObject({
      ok: false,
      code: "timeout",
    });
    driver.hangNavigate = false;
    driver.hangEvaluate = true;
    expect(await session.evaluate("1")).toMatchObject({
      ok: false,
      code: "timeout",
    });
    driver.hangEvaluate = false;

    session.close();
    expect(await session.navigate("http://127.0.0.1:1/")).toMatchObject({
      ok: false,
      code: "session_closed",
    });
    expect(await session.evaluate("1")).toMatchObject({
      ok: false,
      code: "session_closed",
    });
    expect(await session.screenshot()).toMatchObject({
      ok: false,
      code: "session_closed",
    });
  });

  it("enforces evaluate script cap and rejects invalid session options", async () => {
    const driver = fakeDriver();
    const opened = openWebView({ createView: () => driver, maxScriptBytes: 5 });
    if (!opened.ok) throw new Error(opened.message);
    expect(await opened.value.evaluate("123456")).toMatchObject({
      ok: false,
      code: "invalid_input",
    });
    expect(driver.calls.evaluate).toEqual([]);

    expect(openWebView({ createView: () => driver, width: 0 })).toMatchObject({
      ok: false,
      code: "invalid_options",
    });
    expect(openWebView({ createView: () => driver, timeoutMs: 0 })).toMatchObject({
      ok: false,
      code: "invalid_options",
    });
    expect(() => new WebViewSession({} as WebViewDriver)).toThrow();
  });
});
