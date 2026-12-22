#!/usr/bin/env bash
# macOS release runbook for the Tauri shell + Bun engine sidecar.
# Requires Developer ID signing identity + notarytool credentials + a Tauri
# updater signing key. Refuses cleanly when prerequisites are missing.
set -euo pipefail
cd "$(dirname "$0")/.."

fail() { echo "✗ $1"; exit 1; }
ok() { echo "✓ $1"; }

[[ "$(uname -s)" == "Darwin" ]] || fail "release packaging runs on macOS"
command -v bun >/dev/null || fail "bun is required"
command -v rustc >/dev/null || fail "rustc is required"

# ── 1. credential preflight ────────────────────────────────────────────────
if [[ -z "${APPLE_SIGNING_IDENTITY:-}" ]]; then
  security find-identity -v -p codesigning | grep "Developer ID Application" >/dev/null || \
    fail "no Developer ID Application identity. Export APPLE_SIGNING_IDENTITY=\"Developer ID Application: <name> (<TEAM>)\""
  ok "Developer ID Application identity present"
else
  ok "APPLE_SIGNING_IDENTITY=$APPLE_SIGNING_IDENTITY"
fi

if [[ -z "${APPLE_ID:-}" && -z "${APPLE_API_KEY:-}" ]]; then
  fail "no notarytool credentials. Export APPLE_ID + APPLE_PASSWORD + APPLE_TEAM_ID, or APPLE_API_KEY + APPLE_API_KEY_ID + APPLE_API_KEY_ISSUER"
fi
ok "notarytool credentials present"

[[ -n "${TAURI_SIGNING_PRIVATE_KEY:-}" ]] || fail "TAURI_SIGNING_PRIVATE_KEY is required for signed updater artifacts"
ok "TAURI_SIGNING_PRIVATE_KEY present"

# ── 2. build + verify ──────────────────────────────────────────────────────
bun install --frozen-lockfile
bun run verify
bun run build
bun run build:app

APP="$(find src-tauri/target/release/bundle/macos -maxdepth 1 -name '*.app' -print -quit)"
[[ -n "$APP" && -d "$APP" ]] || fail "Tauri bundle app not found under src-tauri/target/release/bundle/macos"

# ── 3. verify the signing chain, including the nested sidecar ──────────────
SIDECAR="$APP/Contents/MacOS/ultra-engine"
[[ -f "$SIDECAR" ]] || fail "embedded sidecar missing: $SIDECAR"
codesign --verify --strict --verbose=2 "$SIDECAR" || fail "engine sidecar signature failed"
ok "codesign sidecar: $SIDECAR"
codesign --verify --deep --strict --verbose=2 "$APP" || fail "codesign verification failed"
ok "codesign app: $APP"
spctl -a -t exec -vv "$APP" 2>&1 | head -2
spctl -a -t exec -vv "$APP" | grep -q "accepted" || fail "Gatekeeper rejected the signed app — notarization did not complete"
ok "Gatekeeper: notarization accepted"
xcrun stapler validate "$APP" >/dev/null || fail "staple validation failed"
ok "stapled notarization ticket"

echo ""
echo "release artifacts ready:"
find src-tauri/target/release/bundle -maxdepth 3 -type f \
  \( -name '*.dmg' -o -name '*.app.tar.gz' -o -name '*.sig' -o -name 'latest.json' \) -print
echo ""
echo "publish the dmg + updater bundle/signature + update manifest to the HTTPS feed"
echo "configured in src-tauri/tauri.conf.json (plugins.updater.endpoints), then install"
echo "the DMG on a clean Mac and verify a bumped version sees the update."
