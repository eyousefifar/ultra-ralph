import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "bun:test";
import {
  QemuSandbox,
  VM_REQUEST_PREFIX,
  VM_READY_MARKER,
  VM_RESPONSE_PREFIX,
  type VmProcess,
  type VmProcessOptions,
  type VmSandboxOptions,
  type VmSpawner,
} from "./qemu-sandbox";

interface WireRequest {
  id: string;
  op: string;
  command: string;
  args: string[];
  cwd: string;
  stdin: string;
  env: Array<[string, string]>;
  files: Array<[string, string]>;
  timeoutMs: number;
  maxOutputBytes: number;
}

class FakeProcess implements VmProcess {
  readonly pid = 4242;
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly killed: NodeJS.Signals[] = [];
  readonly requests: WireRequest[] = [];
  private readonly requestWaiters: Array<(request: WireRequest) => void> = [];
  private readonly exitListeners: Array<(code: number | null, signal: NodeJS.Signals | null) => void> = [];
  private readonly errorListeners: Array<(error: Error) => void> = [];
  private lineBuffer = "";
  private exited = false;
  private exitCode: number | null = null;
  private exitSignal: NodeJS.Signals | null = null;
  /** When false, kill() records the signal but does not emit exit (tests explicit kill hang). */
  exitOnKill = true;

  constructor() {
    this.stdin.on("data", (chunk: Buffer | string) => {
      this.lineBuffer += chunk.toString();
      let index: number;
      while ((index = this.lineBuffer.indexOf("\n")) >= 0) {
        const line = this.lineBuffer.slice(0, index).replace(/\r$/, "");
        this.lineBuffer = this.lineBuffer.slice(index + 1);
        if (!line.startsWith(VM_REQUEST_PREFIX)) continue;
        const payload = Buffer.from(line.slice(VM_REQUEST_PREFIX.length), "base64").toString("utf8");
        const request = JSON.parse(payload) as WireRequest;
        const waiter = this.requestWaiters.shift();
        if (waiter) waiter(request);
        else this.requests.push(request);
      }
    });
  }

  onExit(listener: (code: number | null, signal: NodeJS.Signals | null) => void): void {
    if (this.exited) {
      queueMicrotask(() => listener(this.exitCode, this.exitSignal));
    } else {
      this.exitListeners.push(listener);
    }
  }

  onError(listener: (error: Error) => void): void {
    this.errorListeners.push(listener);
  }

  emitError(error: Error): void {
    for (const listener of this.errorListeners.splice(0)) listener(error);
  }

  kill(signal: NodeJS.Signals): void {
    this.killed.push(signal);
    if (this.exitOnKill) this.exit(null, signal);
  }

  exit(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.exited) return;
    this.exited = true;
    this.exitCode = code;
    this.exitSignal = signal;
    for (const listener of this.exitListeners.splice(0)) listener(code, signal);
  }

  markReady(): void {
    this.stdout.write(`${VM_READY_MARKER}\n`);
  }

  respond(
    id: string,
    response: {
      exitCode: number;
      stdout?: string;
      stderr?: string;
      timedOut?: boolean;
    },
  ): void {
    const body = JSON.stringify({
      id,
      exitCode: response.exitCode,
      timedOut: response.timedOut ?? false,
      stdout: Buffer.from(response.stdout ?? "", "utf8").toString("base64"),
      stderr: Buffer.from(response.stderr ?? "", "utf8").toString("base64"),
    });
    this.stdout.write(`${VM_RESPONSE_PREFIX}${body}\n`);
  }

  nextRequest(): Promise<WireRequest> {
    const queued = this.requests.shift();
    if (queued) return Promise.resolve(queued);
    return new Promise<WireRequest>((resolve) => this.requestWaiters.push(resolve));
  }
}

class FakeSpawner {
  readonly calls: Array<{
    command: string;
    args: string[];
    options: VmProcessOptions;
  }> = [];
  readonly processes: FakeProcess[] = [];

  constructor(private readonly factory: (index: number) => FakeProcess = () => new FakeProcess()) {}

  readonly spawn: VmSpawner = (command, args, options) => {
    this.calls.push({ command, args, options });
    const process = this.factory(this.processes.length);
    this.processes.push(process);
    return process;
  };
}

const tempDirs: string[] = [];

function makeAssets(): {
  assetDir: string;
  kernelPath: string;
  initrdPath: string;
} {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ultra-vm-test-"));
  tempDirs.push(dir);
  const kernelPath = path.join(dir, "vmlinuz");
  const initrdPath = path.join(dir, "initramfs.cpio.gz");
  fs.writeFileSync(kernelPath, "fake-kernel");
  fs.writeFileSync(initrdPath, "fake-initrd");
  return { assetDir: dir, kernelPath, initrdPath };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

function baseOptions(spawner: FakeSpawner, extra: VmSandboxOptions = {}): VmSandboxOptions {
  const assets = makeAssets();
  return {
    ...assets,
    accelerator: "tcg",
    spawnProcess: spawner.spawn,
    onLog: () => {},
    ...extra,
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 1000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("waitFor timed out");
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

function decode(value: string): string {
  return Buffer.from(value, "base64").toString("utf8");
}

async function startedSandbox(
  spawner: FakeSpawner,
  extra: VmSandboxOptions = {},
): Promise<{ sandbox: QemuSandbox; proc: FakeProcess }> {
  const sandbox = new QemuSandbox(baseOptions(spawner, extra));
  const startPromise = sandbox.start();
  const proc = spawner.processes[0];
  if (!proc) throw new Error("spawner did not spawn a process");
  proc.markReady();
  const result = await startPromise;
  if (!("kind" in result)) throw new Error(`start failed: ${result.reason}`);
  return { sandbox, proc };
}

describe("QemuSandbox", () => {
  it("reports unavailable when boot assets are missing", async () => {
    const spawner = new FakeSpawner();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ultra-vm-missing-"));
    tempDirs.push(dir);
    const sandbox = new QemuSandbox({
      kernelPath: path.join(dir, "nope-vmlinuz"),
      initrdPath: path.join(dir, "nope-initramfs"),
      spawnProcess: spawner.spawn,
    });
    const result = await sandbox.start();
    expect(result.unavailable).toBe(true);
    if (result.unavailable) expect(result.reason).toContain("kernel");
    expect(spawner.calls).toHaveLength(0);
    expect(sandbox.status()).toEqual({ state: "error" });
  });

  it("maps spawn errors to unavailable and does not retry non-retryable failures", async () => {
    const assets = makeAssets();
    const calls: string[] = [];
    const spawner: VmSpawner = (command, args) => {
      calls.push(args.join(" "));
      const error = Object.assign(new Error(`spawn ${command} ENOENT`), {
        code: "ENOENT",
      });
      throw error;
    };
    const sandbox = new QemuSandbox({
      ...assets,
      accelerator: "auto",
      kvmAvailable: true,
      spawnProcess: spawner,
    });
    const result = await sandbox.start();
    expect(result.unavailable).toBe(true);
    if (result.unavailable) expect(result.reason).toContain("ENOENT");
    expect(calls).toHaveLength(1);
    expect(sandbox.status()).toEqual({ state: "error" });
  });

  it("falls back from KVM to TCG and builds isolation flags", async () => {
    const spawner = new FakeSpawner();
    const assets = makeAssets();
    const sandbox = new QemuSandbox({
      ...assets,
      accelerator: "auto",
      kvmAvailable: true,
      spawnProcess: spawner.spawn,
      env: { PATH: "/qemu/bin" },
    });

    expect(sandbox.status()).toEqual({ state: "stopped" });
    const startPromise = sandbox.start();
    expect(sandbox.status().state).toBe("starting");
    expect(spawner.processes).toHaveLength(1);
    const first = spawner.processes[0]!;
    expect(first.pid).toBe(4242);

    first.stderr.write("Could not access KVM kernel module\n");
    first.exit(1, null);
    await waitFor(() => spawner.processes.length === 2);

    const second = spawner.processes[1]!;
    expect(sandbox.status().state).toBe("starting");
    second.markReady();
    const result = await startPromise;
    expect(result).toMatchObject({ kind: "tcg" });
    if ("kind" in result) expect(result.bootMs).toBeGreaterThanOrEqual(0);

    expect(spawner.calls).toHaveLength(2);
    expect(spawner.calls[0]!.options.env).toEqual({ PATH: "/qemu/bin" });
    const kvmArgs = spawner.calls[0]!.args;
    expect(kvmArgs).toContain("pc,accel=kvm");
    const tcgArgs = spawner.calls[1]!.args;
    expect(tcgArgs).toContain("pc,accel=tcg");
    for (const flag of ["-nodefaults", "-no-user-config", "-display", "-monitor", "-serial", "-sandbox"]) {
      expect(tcgArgs).toContain(flag);
    }
    expect(tcgArgs.slice(tcgArgs.indexOf("-nic"), tcgArgs.indexOf("-nic") + 2)).toEqual(["-nic", "none"]);
    expect(tcgArgs).not.toContain("-drive");
    expect(tcgArgs).not.toContain("-virtfs");
    expect(tcgArgs).not.toContain("-hostfwd");
    expect(tcgArgs[tcgArgs.indexOf("-serial") + 1]).toBe("stdio");

    const status = sandbox.status();
    expect(status.state).toBe("running");
    expect(status.accelerator).toBe("tcg");
    expect(status.pid).toBe(4242);
    expect(status.bootMs).toBeGreaterThanOrEqual(0);
  });

  it("enables only a restricted user-mode NIC when network:true", async () => {
    const spawner = new FakeSpawner();
    const assets = makeAssets();
    const sandbox = new QemuSandbox({
      ...assets,
      accelerator: "tcg",
      network: true,
      spawnProcess: spawner.spawn,
    });
    const startPromise = sandbox.start();
    spawner.processes[0]!.markReady();
    await startPromise;
    const args = spawner.calls[0]!.args;
    expect(args).toContain("user,id=net0,restrict=on");
    expect(args).not.toContain("hostfwd");
    expect(args).not.toContain("smb");
  });

  it("runs a command round-trip with env, stdin, files, cwd, exit code and stderr", async () => {
    const spawner = new FakeSpawner();
    const { sandbox, proc } = await startedSandbox(spawner);
    const execPromise = sandbox.exec({
      command: "echo",
      args: ["hello world", "it's"],
      cwd: "nested/dir",
      stdin: "input-data\n",
      env: { FOO: "bar", EMPTY: "" },
      files: {
        "dir/a.txt": "file-contents\n",
        "bin.dat": new Uint8Array([0, 1, 2]),
      },
      timeoutMs: 1234,
    });

    const request = await proc.nextRequest();
    expect(request.op).toBe("exec");
    expect(decode(request.command)).toBe(`'echo' 'hello world' 'it'\\''s'`);
    expect(request.args).toEqual([]);
    expect(decode(request.cwd)).toBe("nested/dir");
    expect(decode(request.stdin)).toBe("input-data\n");
    expect(request.env.map(([k, v]) => [decode(k), decode(v)])).toEqual([
      ["FOO", "bar"],
      ["EMPTY", ""],
    ]);
    expect(request.files.map(([p, d]) => [decode(p), Buffer.from(decode(d), "utf8")])).toEqual([
      ["bin.dat", Buffer.from([0, 1, 2])],
      ["dir/a.txt", Buffer.from("file-contents\n")],
    ]);
    expect(request.timeoutMs).toBe(1234);
    expect(request.maxOutputBytes).toBe(1024 * 1024);

    proc.respond(request.id, { exitCode: 7, stdout: "out\n", stderr: "err\n" });
    await expect(execPromise).resolves.toEqual({
      ok: true,
      exitCode: 7,
      stdout: "out\n",
      stderr: "err\n",
    });
    expect(sandbox.status().state).toBe("running");
  });

  it("runs commands as a raw shell string when args are omitted", async () => {
    const spawner = new FakeSpawner();
    const { sandbox, proc } = await startedSandbox(spawner);
    const execPromise = sandbox.exec({
      command: 'printf "%s" "$X"; exit 3',
      env: { X: "ok" },
    });
    const request = await proc.nextRequest();
    expect(decode(request.command)).toBe('printf "%s" "$X"; exit 3');
    proc.respond(request.id, { exitCode: 3, stdout: "ok" });
    await expect(execPromise).resolves.toEqual({
      ok: true,
      exitCode: 3,
      stdout: "ok",
      stderr: "",
    });
  });

  it("caps stdout and stderr to maxOutputBytes", async () => {
    const spawner = new FakeSpawner();
    const { sandbox, proc } = await startedSandbox(spawner, {
      maxOutputBytes: 8,
    });
    const execPromise = sandbox.exec({ command: "cat big" });
    const request = await proc.nextRequest();
    expect(request.maxOutputBytes).toBe(8);
    proc.respond(request.id, {
      exitCode: 0,
      stdout: "0123456789abcdef",
      stderr: "abcdefghijkl",
    });
    await expect(execPromise).resolves.toEqual({
      ok: true,
      exitCode: 0,
      stdout: "01234567",
      stderr: "abcdefgh",
    });
  });

  it("maps guest-reported timeout and host watchdog timeout", async () => {
    const spawner = new FakeSpawner();
    const { sandbox, proc } = await startedSandbox(spawner, {
      timeoutGraceMs: 5,
    });

    const guestTimeout = sandbox.exec({ command: "sleep 1", timeoutMs: 500 });
    const first = await proc.nextRequest();
    proc.respond(first.id, { exitCode: 137, timedOut: true });
    await expect(guestTimeout).resolves.toEqual({
      ok: false,
      code: "timeout",
      message: "command timed out after 500ms",
    });
    expect(sandbox.status().state).toBe("running");
    expect(proc.killed).toEqual([]);

    const watchdog = sandbox.exec({ command: "sleep 1", timeoutMs: 25 });
    await proc.nextRequest();
    const result = await watchdog;
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("timeout");
      expect(result.message).toContain("25ms");
    }
    expect(proc.killed).toContain("SIGKILL");
    expect(sandbox.status().state).toBe("stopped");
    const after = await sandbox.exec({ command: "echo later" });
    expect(after).toMatchObject({ ok: false, code: "vm_unavailable" });
  });

  it("cancels in-flight and booting operations via AbortSignal and kills QEMU", async () => {
    const spawner = new FakeSpawner();
    const { sandbox, proc } = await startedSandbox(spawner);
    const controller = new AbortController();
    const execPromise = sandbox.exec({
      command: "sleep 99",
      signal: controller.signal,
    });
    await proc.nextRequest();
    controller.abort();
    await expect(execPromise).resolves.toEqual({
      ok: false,
      code: "cancelled",
      message: "execution cancelled",
    });
    expect(proc.killed).toContain("SIGKILL");
    expect(sandbox.status().state).toBe("stopped");

    const bootController = new AbortController();
    const bootSpawner = new FakeSpawner();
    const bootSandbox = new QemuSandbox(
      baseOptions(bootSpawner, {
        signal: bootController.signal,
        accelerator: "auto",
        kvmAvailable: false,
      }),
    );
    const startPromise = bootSandbox.start();
    bootController.abort();
    const bootResult = await startPromise;
    expect(bootResult).toEqual({ unavailable: true, reason: "cancelled" });
    expect(bootSpawner.processes[0]!.killed).toContain("SIGKILL");
    expect(bootSandbox.status()).toEqual({ state: "stopped" });
  });

  it("maps malformed or mismatched responses to protocol_error and kills the VM", async () => {
    const spawner = new FakeSpawner();
    const { sandbox, proc } = await startedSandbox(spawner);
    const execPromise = sandbox.exec({ command: "echo hi" });
    await proc.nextRequest();
    proc.stdout.write(`${VM_RESPONSE_PREFIX}{not-json\n`);
    await expect(execPromise).resolves.toMatchObject({
      ok: false,
      code: "protocol_error",
    });
    expect(proc.killed).toContain("SIGKILL");
    expect(sandbox.status().state).toBe("error");
  });

  it("rejects unsafe request paths and env names without killing a healthy VM", async () => {
    const spawner = new FakeSpawner();
    const { sandbox, proc } = await startedSandbox(spawner);

    const badPath = await sandbox.exec({
      command: "cat x",
      files: { "../escape": "x" },
    });
    expect(badPath).toMatchObject({ ok: false, code: "protocol_error" });
    const badCwd = await sandbox.exec({ command: "ls", cwd: "/etc" });
    expect(badCwd).toMatchObject({ ok: false, code: "protocol_error" });
    const badEnv = await sandbox.exec({
      command: "ls",
      env: { "BAD-NAME": "x" },
    });
    expect(badEnv).toMatchObject({ ok: false, code: "protocol_error" });
    const tooLarge = await sandbox.exec({
      command: "x",
      stdin: "x".repeat(5 * 1024 * 1024),
    });
    expect(tooLarge).toMatchObject({ ok: false, code: "protocol_error" });
    expect(proc.killed).toEqual([]);
    expect(sandbox.status().state).toBe("running");

    const good = sandbox.exec({ command: "echo ok" });
    const request = await proc.nextRequest();
    proc.respond(request.id, { exitCode: 0, stdout: "ok\n" });
    await expect(good).resolves.toMatchObject({ ok: true, stdout: "ok\n" });
  });

  it("maps unexpected process exit while pending to vm_unavailable and error status", async () => {
    const spawner = new FakeSpawner();
    const { sandbox, proc } = await startedSandbox(spawner);
    const execPromise = sandbox.exec({ command: "sleep 99" });
    await proc.nextRequest();
    proc.exit(1, null);
    await expect(execPromise).resolves.toMatchObject({
      ok: false,
      code: "vm_unavailable",
    });
    expect(sandbox.status()).toMatchObject({ state: "error" });
  });

  it("serializes concurrent exec calls in order", async () => {
    const spawner = new FakeSpawner();
    const { sandbox, proc } = await startedSandbox(spawner);
    const first = sandbox.exec({ command: "echo 1" });
    const second = sandbox.exec({ command: "echo 2" });
    const firstReq = await proc.nextRequest();
    expect(decode(firstReq.command)).toBe("echo 1");
    proc.respond(firstReq.id, { exitCode: 0, stdout: "1\n" });
    await expect(first).resolves.toMatchObject({ ok: true, stdout: "1\n" });
    const secondReq = await proc.nextRequest();
    expect(decode(secondReq.command)).toBe("echo 2");
    proc.respond(secondReq.id, { exitCode: 0, stdout: "2\n" });
    await expect(second).resolves.toMatchObject({ ok: true, stdout: "2\n" });
  });

  it("close during boot kills the child and never spawns a fallback accelerator", async () => {
    const spawner = new FakeSpawner();
    const assets = makeAssets();
    const sandbox = new QemuSandbox({
      ...assets,
      accelerator: "auto",
      kvmAvailable: true,
      spawnProcess: spawner.spawn,
    });
    const startPromise = sandbox.start();
    const proc = spawner.processes[0]!;
    expect(sandbox.status().state).toBe("starting");
    const closePromise = sandbox.close();
    const result = await startPromise;
    await closePromise;
    expect(result).toEqual({ unavailable: true, reason: "closed" });
    expect(proc.killed).toContain("SIGTERM");
    expect(spawner.processes).toHaveLength(1);
    expect(sandbox.status()).toEqual({ state: "stopped" });
  });

  it("close kills the process tree, cancels pending work, and is idempotent", async () => {
    const spawner = new FakeSpawner();
    const { sandbox, proc } = await startedSandbox(spawner);
    const execPromise = sandbox.exec({ command: "sleep 99" });
    await proc.nextRequest();
    await sandbox.close();
    await expect(execPromise).resolves.toEqual({
      ok: false,
      code: "cancelled",
      message: "sandbox closed",
    });
    expect(proc.killed).toContain("SIGTERM");
    expect(sandbox.status()).toEqual({ state: "stopped" });
    await sandbox.close();

    const idleSpawner = new FakeSpawner();
    const { sandbox: idle, proc: idleProc } = await startedSandbox(idleSpawner);
    await idle.close();
    expect(idleProc.killed).toContain("SIGTERM");
    expect(idle.status()).toEqual({ state: "stopped" });
    await expect(idle.exec({ command: "echo x" })).resolves.toMatchObject({
      ok: false,
      code: "vm_unavailable",
    });
  });

  it("escalates to SIGKILL when the process ignores SIGTERM", async () => {
    const spawner = new FakeSpawner(() => {
      const proc = new FakeProcess();
      proc.exitOnKill = false;
      const originalKill = proc.kill.bind(proc);
      proc.kill = (signal) => {
        originalKill(signal);
        if (signal === "SIGKILL") proc.exit(null, signal);
      };
      return proc;
    });
    const { sandbox, proc } = await startedSandbox(spawner);
    await sandbox.close();
    expect(proc.killed).toEqual(["SIGTERM", "SIGKILL"]);
    expect(sandbox.status()).toEqual({ state: "stopped" });
  });

  it("streams boot logs to onLog and ignores stray serial lines after ready", async () => {
    const logs: string[] = [];
    const spawner = new FakeSpawner();
    const assets = makeAssets();
    const sandbox = new QemuSandbox({
      ...assets,
      accelerator: "tcg",
      spawnProcess: spawner.spawn,
      onLog: (text) => logs.push(text),
    });
    const startPromise = sandbox.start();
    const proc = spawner.processes[0]!;
    proc.stdout.write("Linux version 6.x\nbooting...\n");
    proc.markReady();
    await startPromise;
    const execPromise = sandbox.exec({ command: "echo hi" });
    const request = await proc.nextRequest();
    proc.stdout.write("late kernel line\n");
    proc.respond(request.id, { exitCode: 0, stdout: "hi\n" });
    await expect(execPromise).resolves.toMatchObject({
      ok: true,
      stdout: "hi\n",
    });
    expect(logs.join("")).toContain("Linux version 6.x");
    expect(logs.join("")).toContain("late kernel line");
    expect(logs.join("")).not.toContain(VM_READY_MARKER);
    await sandbox.close();
  });
});
