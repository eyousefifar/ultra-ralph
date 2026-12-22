# Headless QEMU VM sandbox tier

`QemuSandbox` executes untrusted workflow package commands inside a disposable,
headless Linux VM. The guest is a tiny initramfs (static busybox + a shell init)
booted with the host kernel; there is no disk, no host directory share, no
monitor, no display, and no default QEMU devices. Commands can only affect the
guest's in-RAM root filesystem, which is destroyed when QEMU is killed.

## Building the boot assets

```sh
bash scripts/build-vm-initramfs.sh
# or: OUT_DIR=/tmp/ultra-vm KERNEL=/boot/vmlinuz-... scripts/build-vm-initramfs.sh
```

The script locates a readable `/boot/vmlinuz*` (or `KERNEL=...`), `/usr/bin/busybox`
(or `BUSYBOX=...`, must be static), and host `cpio`/`gzip`. It writes
`vmlinuz` and `initramfs.cpio.gz` into `app/.cache/vm/` (or `OUT_DIR`/`--out`)
and prints `OUT_DIR=`, `KERNEL=`, `INITRD=` lines.

`QemuSandbox` resolves assets from `kernelPath`/`initrdPath`, `assetDir`,
`ULTRA_VM_ASSET_DIR`, or `.cache/vm` (and `app/.cache/vm` when invoked from the
repo root). If assets or QEMU are missing, `start()` returns
`{ unavailable: true, reason }` instead of throwing.

## API

```ts
import { QemuSandbox } from "./qemu-sandbox";

const vm = new QemuSandbox({
  assetDir: ".cache/vm", // or kernelPath / initrdPath
  memoryMb: 256,
  cpus: 1,
  timeoutMs: 30_000,
  network: false, // default: -nic none
  onLog: (text) => {}, // serial/boot/QEMU stderr
});

const boot = await vm.start();
// { kind: 'kvm' | 'tcg', bootMs: number } | { unavailable: true, reason: string }

const result = await vm.exec({
  command: "sh",
  args: ["-c", "cat input.txt; echo $FOO"],
  cwd: "work",
  files: { "work/input.txt": "hello\n" },
  env: { FOO: "bar" },
  stdin: "stdin bytes\n",
  timeoutMs: 5000,
});
// { ok: true, exitCode, stdout, stderr }
// | { ok: false, code: 'vm_unavailable' | 'timeout' | 'protocol_error' | 'cancelled', message }

vm.status();
// { state: 'stopped' | 'starting' | 'running' | 'error', bootMs?, accelerator?, pid? }

await vm.close();
```

- `command` without `args` is run through `sh -c` as a shell line. With `args`,
  `command` is treated as the executable and every argument is single-quoted
  before appending, then the whole line is run through `sh -c` in the guest.
- Input `files` are base64-decoded and written under a fresh per-command temp dir
  (`/work/run.XXXXXX`); absolute paths and `..` segments are rejected on both
  sides. `cwd` is a safe relative path under that temp dir.
- `exec` calls are serialized. Output is capped at `maxOutputBytes` (default
  1 MiB per stream, hard cap 4 MiB) in both guest and host.
- A guest timeout is enforced by busybox `timeout -s KILL` (about 1s minimum
  granularity). The host also runs a watchdog at `timeoutMs + timeoutGraceMs`;
  if the guest does not answer, the host SIGKILLs the QEMU process tree and
  returns `code: 'timeout'`. The same kill path is used for cancellation
  (`signal`) and `close()`; after a host kill the VM is stopped and `start()`
  must be called again. A guest-side timeout leaves the VM running.
- `close()` sends SIGTERM to the QEMU process group, escalates to SIGKILL if
  needed, resolves any pending exec with `cancelled`, and is idempotent.

## Protocol and boot

QEMU is launched with `-nodefaults -no-user-config -display none -monitor none
-serial stdio -no-reboot -sandbox on -machine pc,accel=... -nic none` (or
`-netdev user,id=net0,restrict=on -device virtio-net-pci,netdev=net0` when
`network: true`). It is bound to no TCP ports, has no drive, no 9p/virtfs
share, and spawns in its own process group so the whole tree can be killed.
KVM is used when `/dev/kvm` is readable+writable, with automatic TCG fallback
if the KVM boot fails.

The kernel boots with `console=ttyS0,115200 quiet loglevel=0 rdinit=/init`.
The guest init mounts proc/sys/devtmpfs, puts ttyS0 in raw no-echo mode, prints
`ULTRA_VM_READY`, then reads lines beginning with `@@REQ ` (base64 JSON). Each
request is handled synchronously; the response is a single line beginning with
`@@RES ` containing `{id, exitCode, timedOut, stdout, stderr}` with base64
output. The serial line is line-framed and binary-safe; boot logs and stray
lines are ignored after the ready marker. The host is bound to serial stdio (not
virtio-serial) so no virtio modules are required; the Ubuntu generic kernel has
8250 serial built in.

## Security notes and limitations

- **Image supply chain**: boot artifacts are built locally from the host kernel
  and a static busybox binary. Verify the provenance/version of both (e.g. apt
  package checksums) before shipping; `KERNEL`/`BUSYBOX` overrides are trusted
  build inputs. The generated `.cache/vm` files should be treated as build
  artifacts and pinned/checksummed for releases.
- **No host share on purpose**: 9p/virtiofs shares let an untrusted guest reach
  host paths or overwhelm the host through a shared filesystem surface, and
  require guest kernel modules. File exchange here happens only through bounded
  protocol payloads into guest RAM.
- **Network disabled by default**: `-nic none` means no network device at all.
  `network: true` attaches a user-mode NIC with `restrict=on` and no `hostfwd`;
  the initramfs contains no DHCP/network tools or configured interfaces, so this
  is only a hook for future images. Do not treat it as general internet access
  for the current busybox initramfs.
- **Serial limits**: everything crosses a 115200-baud 8250 UART line, so large
  file uploads/downloads are slow. Inputs are capped by `maxInputBytes` (default
  4 MiB) and outputs by `maxOutputBytes` (1 MiB default). The guest shell parser
  is a minimal awk JSON decoder for the fixed envelope; strings are base64 so no
  JSON escaping is required. A command that deliberately opens `/dev/ttyS0` can
  emit serial lines, but it is still confined to the VM; it cannot affect the
  host beyond the protocol result.
- **Guest timeout granularity**: busybox `timeout` rounds to whole seconds, so
  short command timeouts take about one second; the host watchdog is the hard
  backstop that kills and stops the VM.
- **KVM vs TCG**: KVM is much faster; TCG works without `/dev/kvm` but takes
  longer to boot and run. `accelerator: 'kvm' | 'tcg'` and `kvmAvailable` exist
  for constrained environments/tests.
- **Future tiers**: a full distro image (e.g. Alpine/Debian cloud image with
  virtio or a read-only virtiofs share for toolchains) can be added behind the
  same `QemuSandbox` API, with image signing/digest verification and an explicit
  mount policy. The current tier is intentionally minimal: one static busybox
  shell, no Node/Python in the guest.
- **QEMU licensing**: QEMU is GPLv2 software. Invoking a system-installed QEMU
  binary as a separate process is the default; if QEMU binaries are bundled with
  an Electron release, comply with GPL source/notice obligations and verify
  licensing before redistribution.

## Tests

```sh
bun test engine/src/workflow/vm/qemu-sandbox.test.ts
ULTRA_VM_IT=1 bun test engine/src/workflow/vm/qemu-sandbox.integration.test.ts
```

The unit tests use an injectable `spawnProcess` abstraction and fake streams.
The integration test is opt-in via `ULTRA_VM_IT=1`; it builds the initramfs,
boots real QEMU (KVM or TCG), checks echo/script/file/stdin/env/cwd round-trips,
host-file invisibility, timeout recovery, and clean shutdown, and logs boot
timing.
