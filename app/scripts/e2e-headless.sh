#!/bin/sh
# Headless e2e runner. Playwright's Electron driver needs an X display; on Linux
# this starts its own Xvfb so tests never open windows on the operator's desktop.
#
# Fail closed: an existing DISPLAY is NOT reused unless ULTRA_ALLOW_VISIBLE=1.
# (A visible `:0`/`:1` run is what made local e2e launch dozens of app windows.)
set -eu

# Default to the source project, but respect an explicit --project.
project_seen=0
for arg in "$@"; do
  case "$arg" in
    --project|--project=*) project_seen=1 ;;
  esac
done
if [ "$project_seen" -eq 0 ]; then
  set -- --project=source "$@"
fi

if [ "${ULTRA_ALLOW_VISIBLE:-0}" = "1" ]; then
  echo "e2e-headless: ULTRA_ALLOW_VISIBLE=1 — using the current display" >&2
  exec npx playwright test "$@"
fi

# macOS CI has a window server and no Xvfb; the Linux-only fail-closed rule
# must not break the existing darwin verify job.
if [ "$(uname -s)" = "Darwin" ]; then
  exec npx playwright test "$@"
fi

if command -v xvfb-run >/dev/null 2>&1; then
  exec xvfb-run -a -s "-screen 0 1680x1050x24" npx playwright test "$@"
fi

XVFB=$(node scripts/ensure-xvfb.mjs) || exit 1

display=99
while [ -e "/tmp/.X11-unix/X$display" ] || [ -e "/tmp/.X$display-lock" ]; do
  display=$((display + 1))
  if [ "$display" -gt 160 ]; then
    echo "e2e-headless: no free X display between :99 and :160" >&2
    exit 1
  fi
done

"$XVFB" ":$display" -screen 0 1680x1050x24 -nolisten tcp >/dev/null 2>&1 &
xvfb_pid=$!
cleanup() {
  kill "$xvfb_pid" 2>/dev/null || true
  wait "$xvfb_pid" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

waited=0
while [ ! -e "/tmp/.X11-unix/X$display" ]; do
  waited=$((waited + 1))
  if [ "$waited" -ge 50 ]; then
    echo "e2e-headless: Xvfb did not start on :$display" >&2
    exit 1
  fi
  sleep 0.1
done

export DISPLAY=":$display"
npx playwright test "$@"
