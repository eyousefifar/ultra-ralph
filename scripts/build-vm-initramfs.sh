#!/usr/bin/env bash
#
# Build a tiny, self-contained Linux initramfs for the Ultra Ralph workflow VM
# sandbox tier.  The guest is a static busybox plus a shell init that speaks a
# line-framed base64 JSON protocol over the 8250 serial console (ttyS0).
#
# Usage:
#   scripts/build-vm-initramfs.sh                # -> app/.cache/vm/{vmlinuz,initramfs.cpio.gz}
#   OUT_DIR=/tmp/vm scripts/build-vm-initramfs.sh
#   KERNEL=/boot/vmlinuz-6.8.0-generic scripts/build-vm-initramfs.sh
#   scripts/build-vm-initramfs.sh --out /tmp/vm --kernel /boot/vmlinuz
#
# Environment:
#   KERNEL   host kernel image to copy (default: newest readable /boot/vmlinuz-*)
#   BUSYBOX  static busybox binary (default: /usr/bin/busybox, then `busybox` on PATH)
#   OUT_DIR  output directory (default: <app>/.cache/vm, or the first positional arg)
#
# The resulting files can be pointed at directly with QemuSandboxOptions
# (kernelPath/initrdPath), via assetDir, or via ULTRA_VM_ASSET_DIR.

set -euo pipefail

APP_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_DIR="${OUT_DIR:-}"
KERNEL_IN="${KERNEL:-}"
BUSYBOX_IN="${BUSYBOX:-}"

usage() {
  sed -n '2,24p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --out)
      [ "$#" -ge 2 ] || { echo "build-vm-initramfs: --out needs a directory" >&2; exit 2; }
      OUT_DIR="$2"
      shift 2
      ;;
    --kernel)
      [ "$#" -ge 2 ] || { echo "build-vm-initramfs: --kernel needs a file" >&2; exit 2; }
      KERNEL_IN="$2"
      shift 2
      ;;
    --busybox)
      [ "$#" -ge 2 ] || { echo "build-vm-initramfs: --busybox needs a file" >&2; exit 2; }
      BUSYBOX_IN="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    -*)
      echo "build-vm-initramfs: unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
    *)
      if [ -z "$OUT_DIR" ]; then
        OUT_DIR="$1"
        shift
      else
        echo "build-vm-initramfs: unexpected argument: $1" >&2
        exit 2
      fi
      ;;
  esac
done

OUT_DIR="${OUT_DIR:-$APP_ROOT/.cache/vm}"

die() {
  echo "build-vm-initramfs: $*" >&2
  exit 1
}

# --- locate a static busybox ------------------------------------------------
find_busybox() {
  if [ -n "$BUSYBOX_IN" ]; then
    printf '%s\n' "$BUSYBOX_IN"
    return
  fi
  if [ -x /usr/bin/busybox ]; then
    printf '%s\n' /usr/bin/busybox
    return
  fi
  if command -v busybox >/dev/null 2>&1; then
    command -v busybox
    return
  fi
  return 1
}

BUSYBOX_PATH="$(find_busybox)" || die "no busybox found; set BUSYBOX=/path/to/static/busybox"
[ -x "$BUSYBOX_PATH" ] || die "busybox is not executable: $BUSYBOX_PATH"
if command -v ldd >/dev/null 2>&1; then
  if ldd "$BUSYBOX_PATH" 2>&1 | grep -q '=>'; then
    die "busybox is dynamically linked; the initramfs needs a static busybox ($BUSYBOX_PATH)"
  fi
fi

# --- locate the host kernel -------------------------------------------------
find_kernel() {
  if [ -n "$KERNEL_IN" ]; then
    printf '%s\n' "$KERNEL_IN"
    return
  fi
  local candidates=()
  local f
  for f in /boot/vmlinuz /boot/vmlinuz-*; do
    if [ -r "$f" ] && [ -s "$f" ]; then
      candidates+=("$f")
    fi
  done
  if [ "${#candidates[@]}" -eq 0 ]; then
    return 1
  fi
  printf '%s\n' "${candidates[@]}" | sort -V | tail -n 1
}

KERNEL_PATH="$(find_kernel)" || die "no readable kernel found under /boot/vmlinuz*; set KERNEL=/path/to/vmlinuz"
[ -f "$KERNEL_PATH" ] && [ -r "$KERNEL_PATH" ] || die "kernel is not a readable file: $KERNEL_PATH"
[ -s "$KERNEL_PATH" ] || die "kernel file is empty: $KERNEL_PATH"

# --- host tools -------------------------------------------------------------
command -v gzip >/dev/null 2>&1 || die "gzip is required"
command -v find >/dev/null 2>&1 || die "find is required"
command -v sort >/dev/null 2>&1 || die "sort is required"
if command -v cpio >/dev/null 2>&1; then
  CPIO_CMD=(cpio)
elif "$BUSYBOX_PATH" cpio --help >/dev/null 2>&1; then
  CPIO_CMD=("$BUSYBOX_PATH" cpio)
else
  die "cpio is required (GNU cpio, or built into busybox)"
fi

# --- build the initramfs tree ----------------------------------------------
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/ultra-vm-initramfs.XXXXXX")"
trap 'rm -rf "$WORK_DIR"' EXIT
ROOTFS="$WORK_DIR/rootfs"
mkdir -p "$ROOTFS"/{bin,sbin,usr/bin,usr/sbin,etc,proc,sys,dev,tmp,work,root}

cp "$BUSYBOX_PATH" "$ROOTFS/bin/busybox"
chmod 755 "$ROOTFS/bin/busybox"

# Guest-side init.  Runs as PID 1, mounts the pseudo filesystems, puts ttyS0
# into raw/no-echo mode, prints ULTRA_VM_READY, then serves @@REQ lines one at
# a time.  All user data lives in RAM; no host filesystem or disk is mounted.
cat > "$ROOTFS/init" <<'INIT'
#!/bin/busybox sh
# Ultra Ralph VM guest init (PID 1).  Self-contained single-file shell agent.

export PATH=/bin:/sbin:/usr/bin:/usr/sbin
/bin/busybox --install -s /bin 2>/dev/null

mount -t proc proc /proc 2>/dev/null
mount -t sysfs sysfs /sys 2>/dev/null
mount -t devtmpfs devtmpfs /dev 2>/dev/null
mkdir -p /tmp /work /dev/pts 2>/dev/null

# Silence kernel printk entirely so protocol frames on ttyS0 are not interleaved.
echo 0 0 0 0 > /proc/sys/kernel/printk 2>/dev/null
dmesg -n 1 2>/dev/null

# Serial console.  Prefer ttyS0, fall back to /dev/console if devtmpfs is absent.
if [ -c /dev/ttyS0 ]; then
  exec 0<>/dev/ttyS0 2>/dev/null
elif [ -c /dev/console ]; then
  exec 0<>/dev/console 2>/dev/null
fi
if [ ! -t 0 ] && [ -c /dev/console ]; then
  exec 0<>/dev/console 2>/dev/null
fi
exec 1>&0 2>&0

# Raw line-oriented serial: no echo, no canonical 4K line limit, no CR/LF
# translation, no XON/XOFF swallowing and no signals from input bytes.
stty -echo -icanon -opost -isig -ixon 2>/dev/null

printf 'ULTRA_VM_READY\n'

respond() {
  # $1=id $2=exitCode $3=timedOut $4=stdout_b64 $5=stderr_b64
  printf '@@RES {"id":"%s","exitCode":%s,"timedOut":%s,"stdout":"%s","stderr":"%s"}\n' \
    "$1" "$2" "$3" "$4" "$5"
}

safe_rel() {
  case "$1" in
    ''|/*|..|../*|*/..|*/../*) return 1 ;;
  esac
  return 0
}

seq=0
while IFS= read -r line; do
  case "$line" in
    @@REQ\ *) ;;
    *) continue ;;
  esac
  payload=${line#@@REQ }
  seq=$((seq + 1))

  reqdir=/tmp/req
  rm -rf "$reqdir"
  mkdir -p "$reqdir"
  if ! printf '%s\n' "$payload" | base64 -d > "$reqdir/request.json" 2>/dev/null; then
    respond "unknown" 126 false "" "$(printf 'protocol decode error' | base64 -w 0)"
    continue
  fi

  if ! awk -f /bin/vmparse.awk "$reqdir/request.json" > "$reqdir/fields" 2>/dev/null; then
    respond "unknown" 126 false "" "$(printf 'protocol parse error' | base64 -w 0)"
    continue
  fi

  req_id="unknown"
  op="exec"
  command_b64=""
  cwd_b64=""
  stdin_b64=""
  timeout_ms=30000
  max_out=1048576
  : > "$reqdir/env"
  : > "$reqdir/files"

  while IFS=' ' read -r kind a b; do
    case "$kind" in
      id) req_id="$a" ;;
      op) op="$a" ;;
      command) command_b64="$a" ;;
      cwd) cwd_b64="$a" ;;
      stdin) stdin_b64="$a" ;;
      env) printf '%s %s\n' "$a" "$b" >> "$reqdir/env" ;;
      file) printf '%s %s\n' "$a" "$b" >> "$reqdir/files" ;;
      timeoutMs) timeout_ms="$a" ;;
      maxOutputBytes) max_out="$a" ;;
    esac
  done < "$reqdir/fields"

  case "$timeout_ms" in ''|*[!0-9]*) timeout_ms=30000 ;; esac
  [ "$timeout_ms" -lt 1 ] 2>/dev/null && timeout_ms=1
  case "$max_out" in ''|*[!0-9]*) max_out=1048576 ;; esac
  [ "$max_out" -lt 1 ] 2>/dev/null && max_out=1
  [ "$max_out" -gt 4194304 ] 2>/dev/null && max_out=4194304

  # busybox timeout has ~1 second granularity (fractions are truncated).
  timeout_s=$(( (timeout_ms + 999) / 1000 ))
  [ "$timeout_s" -lt 1 ] && timeout_s=1

  run_dir=$(mktemp -d /work/run.XXXXXX 2>/dev/null)
  if [ -z "$run_dir" ]; then
    run_dir="/work/run.$seq"
    mkdir -p "$run_dir"
  fi

  bad=""
  while IFS=' ' read -r pb db; do
    [ -z "$pb" ] && continue
    p=$(printf '%s\n' "$pb" | base64 -d 2>/dev/null)
    if [ -z "$p" ] || [ "$p" = "." ] || ! safe_rel "$p"; then
      bad="invalid file path"
      continue
    fi
    case "$p" in
      */) bad="invalid file path"; continue ;;
    esac
    dest="$run_dir/$p"
    mkdir -p "$(dirname "$dest")" 2>/dev/null || { bad="failed to create parent directory"; continue; }
    if ! printf '%s\n' "$db" | base64 -d > "$dest" 2>/dev/null; then
      bad="failed to decode input file"
    fi
  done < "$reqdir/files"

  if [ -z "$bad" ]; then
    cwd="."
    if [ -n "$cwd_b64" ]; then
      cwd=$(printf '%s\n' "$cwd_b64" | base64 -d 2>/dev/null)
      [ -z "$cwd" ] && cwd="."
      if ! safe_rel "$cwd"; then
        bad="invalid cwd"
      fi
    fi
  fi

  if [ -z "$bad" ]; then
    target="$run_dir/$cwd"
    if ! mkdir -p "$target" 2>/dev/null; then
      bad="failed to create working directory"
    fi
  fi

  if [ -n "$bad" ]; then
    respond "$req_id" 126 false "" "$(printf '%s' "$bad" | base64 -w 0)"
    rm -rf "$reqdir" "$run_dir"
    continue
  fi

  printf '%s\n' "$command_b64" | base64 -d > "$reqdir/cmd.sh" 2>/dev/null
  : > "$reqdir/stdin"
  if [ -n "$stdin_b64" ]; then
    if ! printf '%s\n' "$stdin_b64" | base64 -d > "$reqdir/stdin" 2>/dev/null; then
      : > "$reqdir/stdin"
    fi
  fi

  # Build env arguments as positional parameters.
  set --
  while IFS=' ' read -r kb vb; do
    [ -z "$kb" ] && continue
    k=$(printf '%s\n' "$kb" | base64 -d 2>/dev/null)
    v=$(printf '%s\n' "$vb" | base64 -d 2>/dev/null)
    set -- "$@" "$k=$v"
  done < "$reqdir/env"

  out="$reqdir/stdout"
  err="$reqdir/stderr"
  rcfile="$reqdir/rc"
  : > "$out"
  : > "$err"
  rm -f "$rcfile"

  (
    if ! cd "$target" 2>/dev/null; then
      printf '125\n' > "$rcfile"
      exit 125
    fi
    exec env -i PATH=/bin:/sbin:/usr/bin:/usr/sbin HOME="$run_dir" TMPDIR=/tmp "$@" \
      timeout -s KILL "$timeout_s" /bin/sh /bin/vmrun.sh "$reqdir/cmd.sh" "$rcfile"
  ) < "$reqdir/stdin" > "$out" 2> "$err"
  rc=$?

  timed=false
  if [ -f "$rcfile" ]; then
    rc=$(cat "$rcfile" 2>/dev/null)
    case "$rc" in ''|*[!0-9]*) rc=1 ;; esac
  else
    timed=true
    rc=137
  fi

  # Kill any leftover background processes from this command before answering.
  for d in /proc/[0-9]*; do
    p=${d#/proc/}
    [ -z "$p" ] && continue
    [ "$p" = "$$" ] && continue
    kill -9 "$p" 2>/dev/null
  done

  stdout_b64=$(head -c "$max_out" "$out" 2>/dev/null | base64 -w 0)
  stderr_b64=$(head -c "$max_out" "$err" 2>/dev/null | base64 -w 0)
  respond "$req_id" "$rc" "$timed" "$stdout_b64" "$stderr_b64"
  rm -rf "$run_dir" "$reqdir"
done

# Host closed the serial input (or we got EOF).  Stop the VM.
poweroff -f 2>/dev/null
INIT
chmod 755 "$ROOTFS/init"

# Command wrapper: runs the user's shell script in a child shell and records
# its exit code in $rcfile.  If the guest-side timeout SIGKILLs this wrapper,
# the marker file is absent, which reliably distinguishes timeout from a
# command that merely exited with 137/143.
cat > "$ROOTFS/bin/vmrun.sh" <<'VMRUN'
#!/bin/busybox sh
script="$1"
rcfile="$2"
/bin/sh "$script"
rc=$?
printf '%s\n' "$rc" > "$rcfile"
exit "$rc"
VMRUN
chmod 755 "$ROOTFS/bin/vmrun.sh"

# Minimal JSON parser for the fixed request envelope.  The host base64-encodes
# every variable string, so strings contain only [A-Za-z0-9+/=] and need no
# JSON unescaping.  Emits whitespace-separated tagged records:
#   id <id> | op <op> | command <b64> | cwd <b64> | stdin <b64>
#   env <b64k> <b64v> | file <b64path> <b64data>
#   timeoutMs <n> | maxOutputBytes <n>
cat > "$ROOTFS/bin/vmparse.awk" <<'AWK'
function skip_ws() {
  while (P <= N) {
    c = substr(S, P, 1)
    if (c == " " || c == "\t" || c == "\r" || c == "\n") P++
    else break
  }
}
function read_str(   start) {
  P++
  start = P
  while (P <= N && substr(S, P, 1) != "\"") P++
  v = substr(S, start, P - start)
  P++
  return v
}
function read_number(   start) {
  start = P
  while (P <= N) {
    c = substr(S, P, 1)
    if (c == "," || c == "}" || c == "]" || c == " " || c == "\t") break
    P++
  }
  return substr(S, start, P - start)
}
function read_strings(tag,   val, c) {
  P++
  skip_ws()
  if (substr(S, P, 1) == "]") { P++; return }
  while (P <= N) {
    skip_ws()
    val = read_str()
    print tag " " val
    skip_ws()
    c = substr(S, P, 1)
    if (c == ",") { P++; continue }
    if (c == "]") { P++; break }
    break
  }
}
function read_pairs(tag,   a, b, c) {
  P++
  skip_ws()
  if (substr(S, P, 1) == "]") { P++; return }
  while (P <= N) {
    skip_ws()
    if (substr(S, P, 1) != "[") break
    P++
    skip_ws()
    a = read_str()
    skip_ws()
    if (substr(S, P, 1) != ",") break
    P++
    skip_ws()
    b = read_str()
    skip_ws()
    if (substr(S, P, 1) != "]") break
    P++
    print tag " " a " " b
    skip_ws()
    c = substr(S, P, 1)
    if (c == ",") { P++; continue }
    if (c == "]") { P++; break }
    break
  }
}
{
  S = $0
  N = length(S)
  P = 1
  skip_ws()
  if (substr(S, P, 1) != "{") exit 2
  P++
  while (P <= N) {
    skip_ws()
    c = substr(S, P, 1)
    if (c == "}") break
    if (c == ",") { P++; continue }
    if (c != "\"") exit 2
    key = read_str()
    skip_ws()
    if (substr(S, P, 1) != ":") exit 2
    P++
    skip_ws()
    c = substr(S, P, 1)
    if (c == "[") {
      if (key == "env") read_pairs("env")
      else if (key == "files") read_pairs("file")
      else read_strings(key == "args" ? "arg" : key)
    } else if (c == "\"") {
      print key " " read_str()
    } else {
      print key " " read_number()
    }
  }
  exit 0
}
AWK
chmod 644 "$ROOTFS/bin/vmparse.awk"

# --- pack initramfs + copy kernel ------------------------------------------
mkdir -p "$OUT_DIR"
OUT_DIR="$(cd "$OUT_DIR" && pwd)"
STAGE="$OUT_DIR/.stage.$$"
rm -rf "$STAGE"
mkdir -p "$STAGE"
trap 'rm -rf "$WORK_DIR" "$STAGE"' EXIT

cp -f "$KERNEL_PATH" "$STAGE/vmlinuz"
chmod 644 "$STAGE/vmlinuz"

(
  cd "$ROOTFS"
  find . -print | LC_ALL=C sort | "${CPIO_CMD[@]}" -o -H newc 2>/dev/null | gzip -9 -n > "$STAGE/initramfs.cpio.gz"
)

[ -s "$STAGE/initramfs.cpio.gz" ] || die "failed to create initramfs.cpio.gz"
[ -s "$STAGE/vmlinuz" ] || die "failed to copy kernel"

mv -f "$STAGE/vmlinuz" "$OUT_DIR/vmlinuz"
mv -f "$STAGE/initramfs.cpio.gz" "$OUT_DIR/initramfs.cpio.gz"
rmdir "$STAGE" 2>/dev/null || true

echo "OUT_DIR=$OUT_DIR"
echo "KERNEL=$OUT_DIR/vmlinuz"
echo "INITRD=$OUT_DIR/initramfs.cpio.gz"
echo "KERNEL_SOURCE=$KERNEL_PATH"
echo "BUSYBOX_SOURCE=$BUSYBOX_PATH"
