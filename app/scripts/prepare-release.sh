#!/bin/zsh
# Release runbook (outcome 7): credential preflight → sign + notarize → verify.
# Activates the moment the signing materials exist; refuses cleanly without.

set -euo pipefail
cd "$(dirname "$0")/.."

fail() { echo "✗ $1"; exit 1; }
ok() { echo "✓ $1"; }

# ── 1. credential preflight ────────────────────────────────────────────────
if [[ -z "${CSC_NAME:-}" && -z "${CSC_LINK:-}" ]]; then
  security find-identity -v -p codesigning | grep "Developer ID Application" || \
    fail "no Developer ID Application identity. Either:
  - import it into the login keychain and export CSC_NAME=\"Developer ID Application: <name>\", or
  - export CSC_LINK=/path/to/developer-id.p12 (+CSC_KEY_PASSWORD)"
fi
[[ -n "${CSC_NAME:-}" ]] && ok "CSC_NAME=$CSC_NAME"
[[ -n "${CSC_LINK:-}" ]] && ok "CSC_LINK set"

if [[ -n "${APPLE_ID:-}" ]]; then
  ok "notarytool via APPLE_ID (needs APPLE_APP_SPECIFIC_PASSWORD + APPLE_TEAM_ID)"
elif [[ -n "${APPLE_API_KEY:-}" ]]; then
  ok "notarytool via App Store Connect API key (APPLE_API_KEY/_ID/_ISSUER)"
else
  fail "no notarytool credentials. Export either:
  - APPLE_ID + APPLE_APP_SPECIFIC_PASSWORD + APPLE_TEAM_ID, or
  - APPLE_API_KEY + APPLE_API_KEY_ID + APPLE_API_KEY_ISSUER
  (one-time convenience: xcrun notarytool store-credentials ...)"
fi

# ── 2. build, sign, notarize, staple ───────────────────────────────────────
npm run verify
npm run dist
npm run test:e2e:packaged

APP="release/mac-arm64/Ultra Ralph.app"

# ── 3. verify the chain ────────────────────────────────────────────────────
codesign --verify --strict --verbose=2 "$APP" || fail "codesign verification failed"
ok "codesign: $APP"
codesign --verify --verbose=2 "release/mac-arm64/Ultra Ralph-0.1.0-arm64-mac.zip" 2>/dev/null \
  && ok "zip signature present" || echo "⚠ zip not signed (acceptable: updater serves the zip, macOS verifies the .app)"

spctl -a -t exec -vv "$APP" 2>&1 | head -2
spctl -a -t exec -vv "$APP" | grep -q "accepted" || fail "Gatekeeper rejected the signed app — notarization did not complete"
ok "Gatekeeper: notarization accepted"

xcrun stapler validate "$APP" 2>&1 | head -2 || fail "staple validation failed"

echo ""
echo "release artifacts ready in release/:"
ls -la release/*.dmg release/*-mac.zip release/latest-mac.yml 2>/dev/null
echo ""
echo "── publish ──"
echo "upload release/*.dmg release/*-mac.zip release/*.blockmap release/latest-mac.yml"
echo "to the HTTPS feed root configured in electron-builder.yml (publish.url),"
echo "then verify: open the DMG on this Mac, drag to /Applications, launch, and"
echo "re-run with a bumped version in package.json to watch the update flow:"
echo "  ULTRA_UPDATE_FEED=https://<feed>/arm64 open /Applications/Ultra\\ Ralph.app"
