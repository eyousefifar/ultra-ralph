#!/usr/bin/env bash
# Dev launcher with live CLI routing enabled.
# The run host refuses live runs unless each agent kind resolves to a command
# (ULTRA_LIVE_CLI_<AGENT> → ULTRA_LIVE_CLI → none), so wire all five here.
# Falls back silently per agent if a CLI is not installed — unset vars mean
# that agent runs on the mock engine only.
set -euo pipefail
cd "$(dirname "$0")"

route() { # <AGENT> <cli>
  if command -v "$2" >/dev/null 2>&1; then
    export "ULTRA_LIVE_CLI_$1=$(command -v "$2")"
  else
    echo "dev-live: '$2' not found on PATH — $1 stays on the mock engine" >&2
  fi
}

route ZCODE  zcode
route CODEX  codex
route CLAUDE claude
route GEMINI gemini
route GROK   grok

exec npm run dev
