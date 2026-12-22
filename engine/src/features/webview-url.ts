import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const MAX_URL_LENGTH = 4096;

export type UrlValidationErrorCode = "invalid_url" | "url_not_allowed";

export interface WebViewSandboxOptions {
  /** Roots allowed for `file://` navigation. File URLs are denied when empty. */
  allowedFileRoots?: readonly string[];
  /** Extra allowed HTTP(S) origins (e.g. `http://127.0.0.1:5173`). Loopback is always allowed. */
  allowedOrigins?: readonly string[];
  /** Allow any HTTP(S) host. Default `false`. */
  allowAnyHttp?: boolean;
}

export type WebViewUrlResult = { ok: true; url: string } | { ok: false; code: UrlValidationErrorCode; message: string };

const SENSITIVE_QUERY_NAMES = new Set([
  "auth",
  "authorization",
  "api_key",
  "apikey",
  "secret",
  "password",
  "credential",
  "credentials",
  "session",
  "sessionid",
  "sig",
  "signature",
]);

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "[::1]" ||
    host === "::1" ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)
  );
}

function isPathInside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function normalizeAllowedOrigins(origins: readonly string[] | undefined): Set<string> {
  const result = new Set<string>();
  if (origins === undefined) return result;
  for (const origin of origins) {
    try {
      const parsed = new URL(origin);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") result.add(parsed.origin);
    } catch {
      /* ignore invalid configured origin */
    }
  }
  return result;
}

function normalizeRoot(root: string): string {
  return path.resolve(root);
}

/**
 * Validate and sandbox a WebView navigation URL.
 *
 * Allowed:
 * - `about:blank`
 * - `data:text/html,...` (data URLs for other media types are rejected)
 * - `file://` paths strictly inside `sandbox.allowedFileRoots`
 * - `http(s)://` loopback origins, origins in `sandbox.allowedOrigins`, or any
 *   origin when `sandbox.allowAnyHttp` is true
 *
 * Rejected: credentials in URLs, token-like query parameters, control
 * characters, `javascript:`, `vbscript:`, `blob:`, and unknown schemes.
 */
export function validateWebViewUrl(rawUrl: string, sandbox: WebViewSandboxOptions = {}): WebViewUrlResult {
  if (typeof rawUrl !== "string") {
    return { ok: false, code: "invalid_url", message: "URL must be a string" };
  }
  const trimmed = rawUrl.trim();
  if (trimmed === "") {
    return { ok: false, code: "invalid_url", message: "URL must not be empty" };
  }
  if (trimmed.length > MAX_URL_LENGTH) {
    return {
      ok: false,
      code: "invalid_url",
      message: `URL exceeds ${MAX_URL_LENGTH} characters`,
    };
  }
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    return {
      ok: false,
      code: "invalid_url",
      message: "URL must not contain control characters",
    };
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return {
      ok: false,
      code: "invalid_url",
      message: "URL is not a valid absolute URL",
    };
  }

  const protocol = url.protocol.toLowerCase();
  if (protocol === "about:") {
    if (trimmed.toLowerCase() === "about:blank") return { ok: true, url: "about:blank" };
    return {
      ok: false,
      code: "url_not_allowed",
      message: "only about:blank is allowed",
    };
  }

  if (protocol === "data:") {
    if (!/^data:text\/html(?:[;,]|$)/i.test(trimmed)) {
      return {
        ok: false,
        code: "url_not_allowed",
        message: "only data:text/html URLs are allowed",
      };
    }
    return { ok: true, url: trimmed };
  }

  if (protocol === "file:") {
    if (url.hostname !== "" && url.hostname.toLowerCase() !== "localhost") {
      return {
        ok: false,
        code: "url_not_allowed",
        message: "remote file URLs are not allowed",
      };
    }
    const roots = sandbox.allowedFileRoots ?? [];
    if (roots.length === 0) {
      return {
        ok: false,
        code: "url_not_allowed",
        message: "file URLs are denied: no allowedFileRoots configured",
      };
    }
    let filePath: string;
    try {
      filePath = path.resolve(fileURLToPath(url));
    } catch {
      return {
        ok: false,
        code: "invalid_url",
        message: "file URL could not be resolved to a path",
      };
    }
    let matchedRoot: string | null = null;
    for (const rawRoot of roots) {
      const root = normalizeRoot(rawRoot);
      if (!isPathInside(root, filePath)) continue;
      // When both exist, resolve symlinks so a link inside the root cannot
      // escape it. For a not-yet-existing target, resolve the nearest existing
      // ancestor so a symlinked parent directory cannot smuggle it out either.
      try {
        if (fs.existsSync(root)) {
          const realRoot = fs.realpathSync(root);
          if (fs.existsSync(filePath)) {
            if (!isPathInside(realRoot, fs.realpathSync(filePath))) continue;
          } else {
            let probe = path.dirname(filePath);
            while (!fs.existsSync(probe)) {
              const parent = path.dirname(probe);
              if (parent === probe) break;
              probe = parent;
            }
            const realProbe = fs.realpathSync(probe);
            const resolved = path.resolve(realProbe, path.relative(probe, filePath));
            if (!isPathInside(realRoot, resolved)) continue;
          }
        }
      } catch {
        continue;
      }
      matchedRoot = root;
      break;
    }
    if (matchedRoot === null) {
      return {
        ok: false,
        code: "url_not_allowed",
        message: "file URL is outside allowedFileRoots",
      };
    }
    return { ok: true, url: trimmed };
  }

  if (protocol === "http:" || protocol === "https:") {
    if (url.username !== "" || url.password !== "") {
      return {
        ok: false,
        code: "url_not_allowed",
        message: "URL credentials are not allowed",
      };
    }
    for (const key of url.searchParams.keys()) {
      const lower = key.toLowerCase();
      if (lower.includes("token") || SENSITIVE_QUERY_NAMES.has(lower)) {
        return {
          ok: false,
          code: "url_not_allowed",
          message: `query parameter ${JSON.stringify(key)} is not allowed in WebView navigation URLs`,
        };
      }
    }
    if (sandbox.allowAnyHttp === true) return { ok: true, url: trimmed };
    if (isLoopbackHost(url.hostname)) return { ok: true, url: trimmed };
    const allowedOrigins = normalizeAllowedOrigins(sandbox.allowedOrigins);
    if (allowedOrigins.has(url.origin)) return { ok: true, url: trimmed };
    return {
      ok: false,
      code: "url_not_allowed",
      message: `origin ${url.origin} is not allowed by the WebView sandbox`,
    };
  }

  return {
    ok: false,
    code: "url_not_allowed",
    message: `URL scheme ${JSON.stringify(protocol)} is not allowed`,
  };
}
