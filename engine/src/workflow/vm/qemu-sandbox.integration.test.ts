import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "bun:test";
import { QemuSandbox } from "./qemu-sandbox";

// Real QEMU integration test.  Opt-in because it builds an initramfs, boots a
// kernel under KVM/TCG and adds seconds to `npm run test:unit`.
// Run with: ULTRA_VM_IT=1 bun test engine/src/workflow/vm/qemu-sandbox.integration.test.ts
const enabled = process.env.ULTRA_VM_IT === "1";

const tempDirs: string[] = [];

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterAll(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe.skipIf(!enabled)("QemuSandbox real QEMU integration", () => {
  it("builds the initramfs, boots headless Linux, runs commands, and isolates host files", async () => {
    const scriptPath = path.resolve(process.cwd(), "scripts/build-vm-initramfs.sh");
    expect(fs.existsSync(scriptPath)).toBe(true);
    const assetDir = tempDir("ultra-vm-it-assets-");
    const buildOutput = execFileSync("bash", [scriptPath], {
      env: { ...process.env, OUT_DIR: assetDir },
      encoding: "utf8",
      timeout: 120_000,
    });
    expect(buildOutput).toContain("INITRD=");
    expect(fs.existsSync(path.join(assetDir, "vmlinuz"))).toBe(true);
    expect(fs.existsSync(path.join(assetDir, "initramfs.cpio.gz"))).toBe(true);

    const sandbox = new QemuSandbox({
      assetDir,
      memoryMb: 256,
      cpus: 1,
      timeoutMs: 15_000,
      onLog: () => {},
    });

    try {
      const startedAt = Date.now();
      const startResult = await sandbox.start();
      expect(startResult.unavailable).not.toBe(true);
      if (startResult.unavailable) throw new Error(startResult.reason);
      const wallBootMs = Date.now() - startedAt;
      console.log(
        `[vm-it] accelerator=${startResult.kind} reportedBootMs=${startResult.bootMs} wallBootMs=${wallBootMs}`,
      );
      expect(["kvm", "tcg"]).toContain(startResult.kind);
      expect(startResult.bootMs).toBeGreaterThanOrEqual(0);
      const status = sandbox.status();
      expect(status.state).toBe("running");
      expect(status.accelerator).toBe(startResult.kind);
      expect(status.pid).toBeTypeOf("number");

      // 1. Simple command output.
      const echo = await sandbox.exec({ command: "echo hello" });
      expect(echo).toEqual({
        ok: true,
        exitCode: 0,
        stdout: "hello\n",
        stderr: "",
      });

      // 2. Script writing/reading files in the guest, non-zero exit, stderr.
      const script = await sandbox.exec({
        command: "sh",
        args: ["-c", 'printf "alpha\\n" > out.txt; cat out.txt; printf "err line\\n" >&2; exit 7'],
      });
      expect(script).toEqual({
        ok: true,
        exitCode: 7,
        stdout: "alpha\n",
        stderr: "err line\n",
      });

      // 3. Passed files, cwd, env, and stdin round-trip.
      const inputs = await sandbox.exec({
        command: "sh",
        args: ["-c", 'cat input.txt; printf "|%s|%s\\n" "$MY_VAR" "$(basename "$(pwd)")"; cat'],
        cwd: "nested/dir",
        files: { "nested/dir/input.txt": "from-file\n" },
        env: { MY_VAR: "env-value" },
        stdin: "from-stdin\n",
      });
      expect(inputs).toEqual({
        ok: true,
        exitCode: 0,
        stdout: "from-file\n|env-value|dir\nfrom-stdin\n",
        stderr: "",
      });

      // 4. Host filesystem is not visible inside the guest.
      const hostDir = tempDir("ultra-vm-it-host-");
      const secretPath = path.join(hostDir, "host-secret.txt");
      fs.writeFileSync(secretPath, "HOST_ONLY_SECRET\n");
      const hostProbe = await sandbox.exec({
        command: "cat",
        args: [secretPath],
      });
      expect(hostProbe.ok).toBe(true);
      if (hostProbe.ok) {
        expect(hostProbe.exitCode).not.toBe(0);
        expect(hostProbe.stdout).not.toContain("HOST_ONLY_SECRET");
        expect(hostProbe.stderr.length).toBeGreaterThan(0);
      }

      // 5. Guest-side timeout returns timeout and leaves the VM usable.
      const timed = await sandbox.exec({ command: "sleep 30", timeoutMs: 300 });
      expect(timed).toMatchObject({ ok: false, code: "timeout" });
      expect(sandbox.status().state).toBe("running");
      const afterTimeout = await sandbox.exec({ command: "echo alive" });
      expect(afterTimeout).toEqual({
        ok: true,
        exitCode: 0,
        stdout: "alive\n",
        stderr: "",
      });

      // 6. Close cleanly stops QEMU.
      const pid = sandbox.status().pid;
      await sandbox.close();
      expect(sandbox.status()).toEqual({ state: "stopped" });
      if (pid !== undefined) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        let alive = true;
        try {
          process.kill(pid, 0);
        } catch {
          alive = false;
        }
        expect(alive).toBe(false);
      }
    } finally {
      await sandbox.close();
    }
  }, 180_000);
});
