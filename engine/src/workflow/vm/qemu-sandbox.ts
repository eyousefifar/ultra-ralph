import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Readable, Writable } from "node:stream";

/**
 * Headless Linux VM sandbox tier for untrusted workflow package commands.
 *
 * The guest is a static busybox initramfs booted by QEMU with no disk, no host
 * directory shares, no monitor, no display, no default devices and no network
 * by default.  Host <-> guest communication is a line-framed base64 JSON
 * protocol over the 8250 serial console (ttyS0); no virtio modules are needed.
 */

export const VM_READY_MARKER = "ULTRA_VM_READY";
export const VM_REQUEST_PREFIX = "@@REQ ";
export const VM_RESPONSE_PREFIX = "@@RES ";

export type VmAccelerator = "kvm" | "tcg";
export type VmAcceleratorPreference = "auto" | VmAccelerator;

export interface VmSandboxOptions {
  /** Kernel image path (default: <assetDir>/vmlinuz). */
  kernelPath?: string;
  /** Gzipped cpio initramfs path (default: <assetDir>/initramfs.cpio.gz). */
  initrdPath?: string;
  /** QEMU binary (default: ULTRA_VM_QEMU, /usr/bin/qemu-system-x86_64 or PATH). */
  qemuBinary?: string;
  memoryMb?: number;
  cpus?: number;
  /** Default per-command timeout in milliseconds (default: 30000). */
  timeoutMs?: number;
  /** Network disabled unless explicitly true.  When true, a user-mode NIC with
   * restrict=on is attached; no hostfwd are configured and the initramfs has no
   * network configuration tools. */
  network?: boolean;
  /** Aborts boot/exec and kills the QEMU process tree (SIGKILL). */
  signal?: AbortSignal;
  /** Environment passed to the QEMU process (default: process.env). */
  env?: NodeJS.ProcessEnv;
  /** Directory holding vmlinuz and initramfs.cpio.gz. */
  assetDir?: string;
  /** Receives boot logs, QEMU stderr and non-protocol serial lines. */
  onLog?: (text: string) => void;

  // --- injectable / tuning extras (mainly for tests and embedding) ---
  /** Process spawner abstraction; defaults to child_process.spawn with a detached process group. */
  spawnProcess?: VmSpawner;
  /** Accelerator selection; 'auto' tries KVM when /dev/kvm is usable, then falls back to TCG. */
  accelerator?: VmAcceleratorPreference;
  /** Override /dev/kvm probe result (testing / restricted environments). */
  kvmAvailable?: boolean;
  /** Maximum time to wait for ULTRA_VM_READY (default: 45000). */
  bootTimeoutMs?: number;
  /** Maximum stdout/stderr bytes returned per command (default: 1 MiB, hard cap 4 MiB). */
  maxOutputBytes?: number;
  /** Maximum raw input bytes (command/args/env/stdin/files) per request (default: 4 MiB). */
  maxInputBytes?: number;
  /** Extra time on the host watchdog beyond the guest timeout (default: 2000 ms). */
  timeoutGraceMs?: number;
}

export interface VmExecRequest {
  /** Shell command string (when args are present, this is treated as the executable and quoted). */
  command: string;
  /** Optional argv; shell-quoted and appended to command, then run with sh -c. */
  args?: string[];
  /** Safe relative working directory inside the per-command temp dir. */
  cwd?: string;
  stdin?: string | Uint8Array;
  timeoutMs?: number;
  env?: Record<string, string>;
  /** Safe relative paths mapped to string or binary contents, created in the temp dir. */
  files?: Record<string, string | Uint8Array>;
  /** Optional per-exec cancellation signal; aborts by killing the VM process tree. */
  signal?: AbortSignal;
}

export type VmExecFailureCode = "vm_unavailable" | "timeout" | "protocol_error" | "cancelled";

export type VmExecResult =
  | { ok: true; exitCode: number; stdout: string; stderr: string }
  | { ok: false; code: VmExecFailureCode; message: string };

export type VmStartResult =
  { kind: VmAccelerator; bootMs: number; unavailable?: false } | { unavailable: true; reason: string };

export type VmSandboxState = "stopped" | "starting" | "running" | "error";

export interface VmSandboxStatus {
  state: VmSandboxState;
  bootMs?: number;
  accelerator?: VmAccelerator;
  pid?: number;
}

export interface VmProcessOptions {
  env: NodeJS.ProcessEnv;
}

/** Minimal process abstraction so lifecycle logic can be unit-tested without QEMU. */
export interface VmProcess {
  readonly pid?: number;
  readonly stdin: Writable | null;
  readonly stdout: Readable | null;
  readonly stderr: Readable | null;
  onExit(listener: (code: number | null, signal: NodeJS.Signals | null) => void): void;
  onError(listener: (error: Error) => void): void;
  kill(signal: NodeJS.Signals): void;
}

export type VmSpawner = (command: string, args: string[], options: VmProcessOptions) => VmProcess;

export const DEFAULT_MEMORY_MB = 256;
export const DEFAULT_CPUS = 1;
export const DEFAULT_TIMEOUT_MS = 30_000;
export const DEFAULT_BOOT_TIMEOUT_MS = 45_000;
export const DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024;
export const MAX_OUTPUT_BYTES_HARD_CAP = 4 * 1024 * 1024;
export const DEFAULT_MAX_INPUT_BYTES = 4 * 1024 * 1024;
const MAX_INPUT_BYTES_HARD_CAP = 16 * 1024 * 1024;
export const DEFAULT_TIMEOUT_GRACE_MS = 2000;

const KERNEL_APPEND = "console=ttyS0,115200n8 quiet loglevel=0 rdinit=/init panic=-1";
const CLOSE_TERM_GRACE_MS = 150;
const CLOSE_KILL_GRACE_MS = 1500;

interface PendingExec {
  id: string;
  timeoutMs: number;
  resolve: (result: VmExecResult) => void;
  timer: NodeJS.Timeout;
  cleanupAbort: () => void;
}

type BootAttemptResult = { ok: true; bootMs: number } | { ok: false; retryable: boolean; reason: string };

function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function checkReadableFile(filePath: string, label: string): string | null {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return `${label} is not a regular file: ${filePath}`;
    fs.accessSync(filePath, fs.constants.R_OK);
    return null;
  } catch {
    const hint = label === "kernel" || label === "initramfs" ? " (run scripts/build-vm-initramfs.sh)" : "";
    return `${label} not found or unreadable: ${filePath}${hint}`;
  }
}

function summarizeErrorTail(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length === 0) return "";
  return trimmed.split(/\r?\n/).slice(-4).join(" | ").slice(0, 1000);
}

function swallowStreamErrors(stream: Readable | Writable | null | undefined): void {
  if (!stream) return;
  (
    stream as {
      on(event: string, listener: (...args: unknown[]) => void): unknown;
    }
  ).on("error", () => {});
}

/** Quotes a string as one POSIX shell word. */
export function shellQuote(value: string): string {
  if (value.length === 0) return "''";
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function toBuffer(value: string | Uint8Array): Buffer {
  return typeof value === "string" ? Buffer.from(value, "utf8") : Buffer.from(value);
}

function decodeBase64Strict(value: string): Buffer {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value)) throw new Error("invalid base64 characters");
  if (value.length % 4 !== 0) throw new Error("invalid base64 length");
  return Buffer.from(value, "base64");
}

function isSafeRelativePath(value: string, opts: { allowEmpty: boolean; allowDot: boolean }): boolean {
  if (value.includes("\0") || value.includes("\n") || value.includes("\r")) return false;
  if (value.length === 0) return opts.allowEmpty;
  if (value.startsWith("/")) return false;
  if (value === "." && !opts.allowDot) return false;
  if (value.endsWith("/")) return false;
  const segments = value.split("/");
  for (const segment of segments) {
    if (segment === "..") return false;
  }
  return true;
}

const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

function validateExecRequest(request: VmExecRequest, maxInputBytes: number): string | null {
  if (typeof request !== "object" || request === null) return "request must be an object";
  if (typeof request.command !== "string") return "command must be a string";
  if (request.command.includes("\0")) return "command must not contain NUL bytes";
  if (request.args !== undefined) {
    if (!Array.isArray(request.args)) return "args must be an array of strings";
    for (const arg of request.args) {
      if (typeof arg !== "string") return "args must contain only strings";
      if (arg.includes("\0")) return "args must not contain NUL bytes";
    }
  }
  if (request.cwd !== undefined) {
    if (typeof request.cwd !== "string") return "cwd must be a string";
    if (!isSafeRelativePath(request.cwd, { allowEmpty: true, allowDot: true })) {
      return `cwd must be a safe relative path inside the work dir: ${request.cwd}`;
    }
  }
  if (request.timeoutMs !== undefined) {
    if (typeof request.timeoutMs !== "number" || !Number.isFinite(request.timeoutMs) || request.timeoutMs <= 0) {
      return "timeoutMs must be a positive finite number";
    }
  }
  if (request.stdin !== undefined) {
    if (typeof request.stdin !== "string" && !(request.stdin instanceof Uint8Array)) {
      return "stdin must be a string or Uint8Array";
    }
  }
  if (request.env !== undefined) {
    if (typeof request.env !== "object" || request.env === null || Array.isArray(request.env)) {
      return "env must be an object of string values";
    }
    for (const [key, value] of Object.entries(request.env)) {
      if (!ENV_NAME_RE.test(key)) return `invalid environment variable name: ${key}`;
      if (typeof value !== "string") return `environment variable ${key} must be a string`;
      if (value.includes("\0")) return `environment variable ${key} must not contain NUL bytes`;
    }
  }
  if (request.files !== undefined) {
    if (typeof request.files !== "object" || request.files === null || Array.isArray(request.files)) {
      return "files must be an object of paths to contents";
    }
    for (const [filePath, content] of Object.entries(request.files)) {
      if (!isSafeRelativePath(filePath, { allowEmpty: false, allowDot: false })) {
        return `files path must be a safe relative path: ${filePath}`;
      }
      if (typeof content !== "string" && !(content instanceof Uint8Array)) {
        return `file ${filePath} must be a string or Uint8Array`;
      }
    }
  }

  let inputBytes = Buffer.byteLength(request.command, "utf8");
  if (request.args) {
    for (const arg of request.args) inputBytes += Buffer.byteLength(arg, "utf8");
  }
  if (request.stdin !== undefined) inputBytes += toBuffer(request.stdin).byteLength;
  if (request.env) {
    for (const [key, value] of Object.entries(request.env)) {
      inputBytes += Buffer.byteLength(key, "utf8") + Buffer.byteLength(value, "utf8");
    }
  }
  if (request.files) {
    for (const [filePath, content] of Object.entries(request.files)) {
      inputBytes += Buffer.byteLength(filePath, "utf8") + toBuffer(content).byteLength;
    }
  }
  if (inputBytes > maxInputBytes) {
    return `request input is ${inputBytes} bytes, exceeding the ${maxInputBytes} byte limit`;
  }
  return null;
}

function buildQemuArgs(params: {
  accel: VmAccelerator;
  kernelPath: string;
  initrdPath: string;
  memoryMb: number;
  cpus: number;
  network: boolean;
}): string[] {
  const args = [
    "-nodefaults",
    "-no-user-config",
    "-display",
    "none",
    "-monitor",
    "none",
    "-serial",
    "stdio",
    "-no-reboot",
    "-sandbox",
    "on",
    "-machine",
    `pc,accel=${params.accel}`,
    "-m",
    String(params.memoryMb),
    "-smp",
    String(params.cpus),
    "-kernel",
    params.kernelPath,
    "-initrd",
    params.initrdPath,
    "-append",
    KERNEL_APPEND,
  ];
  if (params.network) {
    // isolated user-mode stack: no hostfwd, no SMB, restrict disallows guest->host access.
    args.push("-netdev", "user,id=net0,restrict=on", "-device", "virtio-net-pci,netdev=net0");
  } else {
    args.push("-nic", "none");
  }
  return args;
}

function defaultSpawnProcess(command: string, args: string[], options: VmProcessOptions): VmProcess {
  const child = spawn(command, args, {
    stdio: ["pipe", "pipe", "pipe"],
    detached: true,
    env: options.env,
  });
  return {
    pid: child.pid,
    stdin: child.stdin,
    stdout: child.stdout,
    stderr: child.stderr,
    onExit(listener) {
      child.once("close", (code, signal) => listener(code, signal));
    },
    onError(listener) {
      child.once("error", listener);
    },
    kill(signal) {
      const pid = child.pid;
      let delivered = false;
      if (pid !== undefined) {
        try {
          process.kill(-pid, signal);
          delivered = true;
        } catch {
          // group may already be gone or not yet created; fall back to direct child kill
        }
      }
      if (!delivered) {
        try {
          child.kill(signal);
        } catch {
          // already exited
        }
      }
    },
  };
}

export class QemuSandbox {
  private readonly options: VmSandboxOptions;
  private readonly memoryMb: number;
  private readonly cpus: number;
  private readonly defaultTimeoutMs: number;
  private readonly bootTimeoutMs: number;
  private readonly maxOutputBytes: number;
  private readonly maxInputBytes: number;
  private readonly timeoutGraceMs: number;
  private readonly maxResponseLineBytes: number;

  private state: VmSandboxState = "stopped";
  private bootMs?: number;
  private accelerator?: VmAccelerator;
  private child?: VmProcess;
  private childExit?: { code: number | null; signal: NodeJS.Signals | null };
  private childExitWaiters: Array<() => void> = [];
  private pending?: PendingExec;
  private serialBuffer = "";
  private startPromise?: Promise<VmStartResult>;
  private execQueue: Promise<void> = Promise.resolve();
  private requestCounter = 0;
  private closing = false;
  private closeEpoch = 0;
  private readonly abortListener: (() => void) | null = null;

  constructor(options: VmSandboxOptions = {}) {
    this.options = options;
    this.memoryMb = clampInt(options.memoryMb, DEFAULT_MEMORY_MB, 32, 8192);
    this.cpus = clampInt(options.cpus, DEFAULT_CPUS, 1, 64);
    this.defaultTimeoutMs = clampInt(options.timeoutMs, DEFAULT_TIMEOUT_MS, 1, 24 * 60 * 60 * 1000);
    this.bootTimeoutMs = clampInt(options.bootTimeoutMs, DEFAULT_BOOT_TIMEOUT_MS, 1, 10 * 60 * 1000);
    this.maxOutputBytes = clampInt(options.maxOutputBytes, DEFAULT_MAX_OUTPUT_BYTES, 1, MAX_OUTPUT_BYTES_HARD_CAP);
    this.maxInputBytes = clampInt(options.maxInputBytes, DEFAULT_MAX_INPUT_BYTES, 1, MAX_INPUT_BYTES_HARD_CAP);
    this.timeoutGraceMs = clampInt(options.timeoutGraceMs, DEFAULT_TIMEOUT_GRACE_MS, 0, 60_000);
    this.maxResponseLineBytes = Math.max(4 * this.maxOutputBytes + 128 * 1024, 1024 * 1024);

    if (options.signal) {
      const listener = (): void => {
        this.failPendingAndTerminate({
          ok: false,
          code: "cancelled",
          message: "execution cancelled",
        });
      };
      this.abortListener = listener;
      options.signal.addEventListener("abort", listener, { once: true });
    }
  }

  status(): VmSandboxStatus {
    const result: VmSandboxStatus = { state: this.state };
    if (this.bootMs !== undefined) result.bootMs = this.bootMs;
    if (this.accelerator !== undefined) result.accelerator = this.accelerator;
    const pid = this.child?.pid;
    if (pid !== undefined && (this.state === "running" || this.state === "starting")) result.pid = pid;
    return result;
  }

  async start(): Promise<VmStartResult> {
    if (this.state === "running" && this.child && !this.childExit) {
      return { kind: this.accelerator ?? "tcg", bootMs: this.bootMs ?? 0 };
    }
    if (this.startPromise) return this.startPromise;
    this.closing = false;
    const promise = this.startInternal();
    const wrapped = promise.finally(() => {
      if (this.startPromise === wrapped) this.startPromise = undefined;
    });
    this.startPromise = wrapped;
    return wrapped;
  }

  async exec(request: VmExecRequest): Promise<VmExecResult> {
    if (this.closing) return { ok: false, code: "cancelled", message: "sandbox is closing" };
    const task = this.execQueue.then(() =>
      this.closing
        ? Promise.resolve<VmExecResult>({
            ok: false,
            code: "cancelled",
            message: "sandbox is closing",
          })
        : this.execNow(request),
    );
    this.execQueue = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }

  async close(): Promise<void> {
    this.closing = true;
    this.closeEpoch += 1;
    if (this.abortListener !== null) {
      this.options.signal?.removeEventListener("abort", this.abortListener);
    }
    if (this.pending) {
      this.resolvePending({
        ok: false,
        code: "cancelled",
        message: "sandbox closed",
      });
    }
    const proc = this.child;
    if (proc && !this.childExit) {
      try {
        proc.kill("SIGTERM");
      } catch {
        // already gone
      }
      let exited = await this.waitForExit(CLOSE_TERM_GRACE_MS);
      if (!exited) {
        try {
          proc.kill("SIGKILL");
        } catch {
          // already gone
        }
        exited = await this.waitForExit(CLOSE_KILL_GRACE_MS);
      }
      if (!exited) {
        // Last resort: QEMU ignored both signals.  Do not keep waiting forever.
      }
    }
    if (this.pending) {
      this.resolvePending({
        ok: false,
        code: "cancelled",
        message: "sandbox closed",
      });
    }
    // Wait for an in-flight boot to observe the epoch change after its child
    // is killed. If it cannot settle promptly, the epoch guard still prevents
    // any later accelerator attempt from spawning a new process.
    const starting = this.startPromise;
    if (starting !== undefined) {
      await Promise.race([
        starting.then(
          () => undefined,
          () => undefined,
        ),
        new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 1_000);
          timer.unref?.();
        }),
      ]);
    }
    this.child = undefined;
    this.childExit = undefined;
    this.childExitWaiters = [];
    this.pending = undefined;
    this.serialBuffer = "";
    this.state = "stopped";
    this.bootMs = undefined;
    this.accelerator = undefined;
    this.closing = false;
  }

  // --- internals ---------------------------------------------------------

  private log(text: string): void {
    const cb = this.options.onLog;
    if (!cb || text.length === 0) return;
    try {
      cb(text);
    } catch {
      // logging must never break the sandbox
    }
  }

  private isKvmAvailable(): boolean {
    if (this.options.kvmAvailable !== undefined) return this.options.kvmAvailable;
    try {
      fs.accessSync("/dev/kvm", fs.constants.R_OK | fs.constants.W_OK);
      return true;
    } catch {
      return false;
    }
  }

  private plannedAccelerators(): VmAccelerator[] {
    const pref = this.options.accelerator ?? "auto";
    if (pref === "tcg") return ["tcg"];
    if (pref === "kvm") return ["kvm"];
    return this.isKvmAvailable() ? ["kvm", "tcg"] : ["tcg"];
  }

  private resolveQemuBinary(): string {
    const configured = this.options.qemuBinary ?? process.env.ULTRA_VM_QEMU;
    if (configured && configured.length > 0) return configured;
    const standard = "/usr/bin/qemu-system-x86_64";
    try {
      fs.accessSync(standard, fs.constants.X_OK);
      return standard;
    } catch {
      return "qemu-system-x86_64";
    }
  }

  private resolveAssets(): { kernelPath: string; initrdPath: string } {
    const explicitKernel = this.options.kernelPath;
    const explicitInitrd = this.options.initrdPath;
    const envDir = process.env.ULTRA_VM_ASSET_DIR;
    const configuredDir = this.options.assetDir ?? (envDir && envDir.length > 0 ? envDir : undefined);

    if (explicitKernel && explicitInitrd) {
      return { kernelPath: explicitKernel, initrdPath: explicitInitrd };
    }
    if (configuredDir) {
      return {
        kernelPath: explicitKernel ?? path.join(configuredDir, "vmlinuz"),
        initrdPath: explicitInitrd ?? path.join(configuredDir, "initramfs.cpio.gz"),
      };
    }
    if (explicitKernel && !explicitInitrd) {
      return {
        kernelPath: explicitKernel,
        initrdPath: path.join(path.dirname(explicitKernel), "initramfs.cpio.gz"),
      };
    }
    if (explicitInitrd && !explicitKernel) {
      return {
        kernelPath: path.join(path.dirname(explicitInitrd), "vmlinuz"),
        initrdPath: explicitInitrd,
      };
    }
    const resourcesPath = (process as typeof process & { resourcesPath?: string }).resourcesPath;
    const candidates = [
      ...(typeof resourcesPath === "string" && resourcesPath.length > 0 ? [path.join(resourcesPath, "vm")] : []),
      path.resolve(process.cwd(), ".cache/vm"),
      path.resolve(process.cwd(), "app/.cache/vm"),
    ];
    const assetDir = candidates.find((dir) => fs.existsSync(path.join(dir, "vmlinuz"))) ?? candidates[0]!;
    return {
      kernelPath: path.join(assetDir, "vmlinuz"),
      initrdPath: path.join(assetDir, "initramfs.cpio.gz"),
    };
  }

  private async startInternal(): Promise<VmStartResult> {
    const epoch = this.closeEpoch;
    this.state = "starting";
    this.bootMs = undefined;
    this.accelerator = undefined;
    this.serialBuffer = "";

    const oldChild = this.child;
    if (oldChild && !this.childExit) {
      try {
        oldChild.kill("SIGKILL");
      } catch {
        // ignore
      }
    }
    this.child = undefined;
    this.childExit = undefined;
    this.childExitWaiters = [];

    const signal = this.options.signal;
    const aborted = (): boolean => signal?.aborted === true || this.closing || epoch !== this.closeEpoch;

    if (signal?.aborted) {
      this.state = "stopped";
      return { unavailable: true, reason: "cancelled" };
    }

    const assets = this.resolveAssets();
    const kernelError = checkReadableFile(assets.kernelPath, "kernel");
    if (kernelError) {
      this.state = "error";
      return { unavailable: true, reason: kernelError };
    }
    const initrdError = checkReadableFile(assets.initrdPath, "initramfs");
    if (initrdError) {
      this.state = "error";
      return { unavailable: true, reason: initrdError };
    }

    const qemuBinary = this.resolveQemuBinary();
    if (qemuBinary.includes("/") || qemuBinary.includes("\\")) {
      try {
        fs.accessSync(qemuBinary, fs.constants.X_OK);
      } catch {
        const reason = `QEMU binary not found or not executable: ${qemuBinary}`;
        this.state = "error";
        return { unavailable: true, reason };
      }
    }

    const spawner = this.options.spawnProcess ?? defaultSpawnProcess;
    const accels = this.plannedAccelerators();
    let lastReason = "no usable accelerator";

    for (let index = 0; index < accels.length; index += 1) {
      const accel = accels[index]!;
      if (aborted()) {
        this.state = "stopped";
        return {
          unavailable: true,
          reason: signal?.aborted ? "cancelled" : "closed",
        };
      }
      const attempt = await this.bootOnce(spawner, {
        qemuBinary,
        accel,
        kernelPath: assets.kernelPath,
        initrdPath: assets.initrdPath,
      });
      if (epoch !== this.closeEpoch || this.closing) {
        this.state = "stopped";
        return {
          unavailable: true,
          reason: signal?.aborted ? "cancelled" : "closed",
        };
      }
      if (attempt.ok) {
        return { kind: accel, bootMs: attempt.bootMs };
      }
      lastReason = attempt.reason;
      if (!attempt.retryable || index + 1 >= accels.length) break;
      this.log(`VM boot with ${accel} failed (${attempt.reason}); retrying with ${accels[index + 1]}\n`);
      if (aborted()) {
        this.state = "stopped";
        return {
          unavailable: true,
          reason: signal?.aborted ? "cancelled" : "closed",
        };
      }
    }

    if (signal?.aborted) {
      this.state = "stopped";
      return { unavailable: true, reason: "cancelled" };
    }
    if (this.closing) {
      this.state = "stopped";
      return { unavailable: true, reason: "closed" };
    }
    this.state = "error";
    this.child = undefined;
    this.childExit = undefined;
    this.childExitWaiters = [];
    return { unavailable: true, reason: lastReason };
  }

  private bootOnce(
    spawner: VmSpawner,
    params: {
      qemuBinary: string;
      accel: VmAccelerator;
      kernelPath: string;
      initrdPath: string;
    },
  ): Promise<BootAttemptResult> {
    const args = buildQemuArgs({
      accel: params.accel,
      kernelPath: params.kernelPath,
      initrdPath: params.initrdPath,
      memoryMb: this.memoryMb,
      cpus: this.cpus,
      network: this.options.network === true,
    });
    const spawnEnv = this.options.env ?? process.env;

    return new Promise<BootAttemptResult>((resolve) => {
      let proc: VmProcess;
      try {
        proc = spawner(params.qemuBinary, args, { env: spawnEnv });
      } catch (error) {
        resolve({
          ok: false,
          retryable: false,
          reason: `QEMU failed to start: ${errorMessage(error)}`,
        });
        return;
      }

      const startedAt = Date.now();
      this.child = proc;
      this.childExit = undefined;
      this.childExitWaiters = [];
      this.serialBuffer = "";

      swallowStreamErrors(proc.stdin);
      swallowStreamErrors(proc.stdout);
      swallowStreamErrors(proc.stderr);

      let settled = false;
      let ready = false;
      let errTail = "";
      let bootTimer: NodeJS.Timeout | undefined;
      let abortHandler: (() => void) | undefined;

      const cleanup = (): void => {
        if (bootTimer !== undefined) {
          clearTimeout(bootTimer);
          bootTimer = undefined;
        }
        if (abortHandler && this.options.signal) {
          this.options.signal.removeEventListener("abort", abortHandler);
          abortHandler = undefined;
        }
      };

      const finishFailure = (reason: string, retryable: boolean): void => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve({ ok: false, retryable, reason });
      };

      const finishReady = (): void => {
        if (settled) return;
        settled = true;
        ready = true;
        cleanup();
        const bootMs = Math.max(0, Date.now() - startedAt);
        this.state = "running";
        this.accelerator = params.accel;
        this.bootMs = bootMs;
        resolve({ ok: true, bootMs });
      };

      const killLostAttempt = (): void => {
        if (proc === this.child) {
          // move out of the way so late events from this attempt don't disturb a retry
          this.child = undefined;
        }
        try {
          proc.kill("SIGKILL");
        } catch {
          // ignore
        }
      };

      proc.onExit((code, signal) => {
        if (proc === this.child) {
          this.childExit = { code, signal };
          const waiters = this.childExitWaiters.splice(0);
          for (const waiter of waiters) waiter();
        }
        if (!settled) {
          const tail = summarizeErrorTail(errTail);
          const reason =
            tail || `QEMU exited before boot completed (code=${code ?? "null"}, signal=${signal ?? "null"})`;
          finishFailure(reason, true);
          return;
        }
        if (ready && proc === this.child) {
          if (this.state === "running") this.state = "error";
          if (this.pending) {
            this.resolvePending({
              ok: false,
              code: "vm_unavailable",
              message: `VM exited unexpectedly (code=${code ?? "null"}, signal=${signal ?? "null"})`,
            });
          }
        }
      });

      proc.onError((error) => {
        const errno = (error as NodeJS.ErrnoException).code;
        const retryable = !(errno === "ENOENT" || errno === "EACCES" || errno === "EPERM");
        if (!settled) {
          finishFailure(`QEMU failed to start: ${error.message}`, retryable);
          return;
        }
        if (ready && proc === this.child) {
          if (this.state === "running") this.state = "error";
          if (this.pending) {
            this.resolvePending({
              ok: false,
              code: "vm_unavailable",
              message: `QEMU process error: ${error.message}`,
            });
          }
        }
      });

      proc.stderr?.on("data", (chunk: Buffer | string) => {
        if (proc !== this.child) return;
        const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
        errTail = (errTail + text).slice(-2048);
        this.log(text);
      });

      proc.stdout?.on("data", (chunk: Buffer | string) => {
        if (proc !== this.child) return;
        const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
        this.serialBuffer += text;

        if (ready && this.serialBuffer.length > this.maxResponseLineBytes) {
          this.serialBuffer = "";
          if (this.pending) {
            this.failProtocol(this.pending, `VM response exceeded the ${this.maxResponseLineBytes} byte line limit`);
          }
          return;
        }

        let newlineIndex: number;
        while ((newlineIndex = this.serialBuffer.indexOf("\n")) >= 0) {
          let line = this.serialBuffer.slice(0, newlineIndex);
          this.serialBuffer = this.serialBuffer.slice(newlineIndex + 1);
          if (line.endsWith("\r")) line = line.slice(0, -1);
          if (!ready) {
            if (line.includes(VM_READY_MARKER)) {
              finishReady();
            } else if (line.length > 0) {
              this.log(line + "\n");
            }
          } else {
            this.handleSerialLine(line);
          }
        }

        if (!ready && this.serialBuffer.includes(VM_READY_MARKER)) {
          const markerIndex = this.serialBuffer.indexOf(VM_READY_MARKER);
          let rest = this.serialBuffer.slice(markerIndex + VM_READY_MARKER.length);
          if (rest.startsWith("\r\n")) rest = rest.slice(2);
          else if (rest.startsWith("\n")) rest = rest.slice(1);
          this.serialBuffer = rest;
          finishReady();
        }
      });

      bootTimer = setTimeout(() => {
        if (settled) return;
        const reason = `VM boot timed out after ${this.bootTimeoutMs}ms`;
        finishFailure(reason, true);
        killLostAttempt();
      }, this.bootTimeoutMs);

      if (this.options.signal) {
        abortHandler = () => {
          if (settled) return;
          finishFailure("cancelled", false);
          killLostAttempt();
        };
        if (this.options.signal.aborted) {
          abortHandler();
        } else {
          this.options.signal.addEventListener("abort", abortHandler, {
            once: true,
          });
        }
      }
    });
  }

  private handleSerialLine(line: string): void {
    if (line.length === 0) return;
    if (line.startsWith(VM_RESPONSE_PREFIX)) {
      this.handleResponseLine(line.slice(VM_RESPONSE_PREFIX.length));
      return;
    }
    this.log(line + "\n");
  }

  private handleResponseLine(jsonText: string): void {
    const pending = this.pending;
    if (!pending) return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonText);
    } catch (error) {
      this.failProtocol(pending, `invalid JSON response: ${errorMessage(error)}`);
      return;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      this.failProtocol(pending, "response is not a JSON object");
      return;
    }
    const obj = parsed as Record<string, unknown>;
    if (obj.id !== pending.id) {
      this.failProtocol(pending, `response id mismatch (expected ${pending.id})`);
      return;
    }
    if (typeof obj.exitCode !== "number" || !Number.isFinite(obj.exitCode)) {
      this.failProtocol(pending, "response exitCode is invalid");
      return;
    }
    if (typeof obj.stdout !== "string" || typeof obj.stderr !== "string") {
      this.failProtocol(pending, "response stdout/stderr must be base64 strings");
      return;
    }
    if (obj.timedOut !== undefined && typeof obj.timedOut !== "boolean") {
      this.failProtocol(pending, "response timedOut must be a boolean");
      return;
    }

    let stdoutBuf: Buffer;
    let stderrBuf: Buffer;
    try {
      stdoutBuf = decodeBase64Strict(obj.stdout);
      stderrBuf = decodeBase64Strict(obj.stderr);
    } catch (error) {
      this.failProtocol(pending, `response output is not valid base64: ${errorMessage(error)}`);
      return;
    }
    if (stdoutBuf.byteLength > this.maxOutputBytes) stdoutBuf = stdoutBuf.subarray(0, this.maxOutputBytes);
    if (stderrBuf.byteLength > this.maxOutputBytes) stderrBuf = stderrBuf.subarray(0, this.maxOutputBytes);

    if (obj.timedOut === true) {
      this.resolvePending({
        ok: false,
        code: "timeout",
        message: `command timed out after ${pending.timeoutMs}ms`,
      });
      return;
    }

    this.resolvePending({
      ok: true,
      exitCode: Math.trunc(obj.exitCode),
      stdout: stdoutBuf.toString("utf8"),
      stderr: stderrBuf.toString("utf8"),
    });
  }

  private failProtocol(pending: PendingExec, message: string): void {
    if (this.pending !== pending) return;
    if (this.state === "running") this.state = "error";
    const proc = this.child;
    this.resolvePending({ ok: false, code: "protocol_error", message });
    if (proc && !this.childExit) {
      try {
        proc.kill("SIGKILL");
      } catch {
        // ignore
      }
    }
  }

  private resolvePending(result: VmExecResult): void {
    const pending = this.pending;
    if (!pending) return;
    this.pending = undefined;
    clearTimeout(pending.timer);
    pending.cleanupAbort();
    pending.resolve(result);
  }

  private failPendingAndTerminate(result: VmExecResult): void {
    if (this.state === "running" || this.state === "starting") this.state = "stopped";
    const proc = this.child;
    this.resolvePending(result);
    if (proc && !this.childExit) {
      try {
        proc.kill("SIGKILL");
      } catch {
        // ignore
      }
    }
  }

  private waitForExit(timeoutMs: number): Promise<boolean> {
    if (this.childExit) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      let settled = false;
      let timer: NodeJS.Timeout | undefined;
      const waiter = (): void => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        resolve(true);
      };
      timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        const index = this.childExitWaiters.indexOf(waiter);
        if (index >= 0) this.childExitWaiters.splice(index, 1);
        resolve(false);
      }, timeoutMs);
      this.childExitWaiters.push(waiter);
    });
  }

  private execNow(request: VmExecRequest): Promise<VmExecResult> {
    if (this.closing) {
      return Promise.resolve({
        ok: false,
        code: "cancelled",
        message: "sandbox is closing",
      });
    }
    if (request.signal?.aborted || this.options.signal?.aborted) {
      return Promise.resolve({
        ok: false,
        code: "cancelled",
        message: "execution cancelled",
      });
    }
    if (this.state !== "running" || !this.child || this.childExit) {
      return Promise.resolve({
        ok: false,
        code: "vm_unavailable",
        message: `VM is not running (state: ${this.state})`,
      });
    }

    const validationError = validateExecRequest(request, this.maxInputBytes);
    if (validationError) {
      return Promise.resolve({
        ok: false,
        code: "protocol_error",
        message: validationError,
      });
    }

    const timeoutMs =
      request.timeoutMs === undefined ? this.defaultTimeoutMs : Math.max(1, Math.floor(request.timeoutMs));
    const id = `req-${++this.requestCounter}`;

    const shellLine =
      request.args && request.args.length > 0
        ? [request.command, ...request.args].map(shellQuote).join(" ")
        : request.command;

    const envEntries = Object.entries(request.env ?? {});
    const fileEntries = Object.entries(request.files ?? {}).sort(([a], [b]) => a.localeCompare(b));
    const wireRequest = {
      id,
      op: "exec",
      command: Buffer.from(shellLine, "utf8").toString("base64"),
      args: [] as string[],
      cwd: Buffer.from(request.cwd ?? "", "utf8").toString("base64"),
      stdin: toBuffer(request.stdin ?? "").toString("base64"),
      env: envEntries.map(([key, value]) => [
        Buffer.from(key, "utf8").toString("base64"),
        Buffer.from(value, "utf8").toString("base64"),
      ]),
      files: fileEntries.map(([filePath, content]) => [
        Buffer.from(filePath, "utf8").toString("base64"),
        toBuffer(content).toString("base64"),
      ]),
      timeoutMs,
      maxOutputBytes: this.maxOutputBytes,
    };
    const line = `${VM_REQUEST_PREFIX}${Buffer.from(JSON.stringify(wireRequest), "utf8").toString("base64")}\n`;

    return new Promise<VmExecResult>((resolve) => {
      let onAbort: (() => void) | undefined;
      const pending: PendingExec = {
        id,
        timeoutMs,
        resolve,
        timer: undefined as unknown as NodeJS.Timeout,
        cleanupAbort: () => {
          if (onAbort && request.signal) request.signal.removeEventListener("abort", onAbort);
        },
      };
      // Install pending BEFORE checking an already-aborted signal so the
      // cancellation path resolves this promise and clears its timer.
      this.pending = pending;

      pending.timer = setTimeout(() => {
        if (this.pending !== pending) return;
        this.failPendingAndTerminate({
          ok: false,
          code: "timeout",
          message: `command timed out after ${timeoutMs}ms`,
        });
      }, timeoutMs + this.timeoutGraceMs);

      if (request.signal) {
        onAbort = () => {
          if (this.pending !== pending) return;
          this.failPendingAndTerminate({
            ok: false,
            code: "cancelled",
            message: "execution cancelled",
          });
        };
        if (request.signal.aborted) {
          onAbort();
          return;
        }
        request.signal.addEventListener("abort", onAbort, { once: true });
      }

      const stdin = this.child?.stdin;
      if (!stdin) {
        this.resolvePending({
          ok: false,
          code: "vm_unavailable",
          message: "VM stdin is unavailable",
        });
        return;
      }
      try {
        stdin.write(line, (err?: Error | null) => {
          if (err && this.pending === pending) {
            this.resolvePending({
              ok: false,
              code: "vm_unavailable",
              message: `failed to write request to VM: ${err.message}`,
            });
          }
        });
      } catch (error) {
        if (this.pending === pending) {
          this.resolvePending({
            ok: false,
            code: "vm_unavailable",
            message: `failed to write request to VM: ${errorMessage(error)}`,
          });
        }
      }
    });
  }
}
