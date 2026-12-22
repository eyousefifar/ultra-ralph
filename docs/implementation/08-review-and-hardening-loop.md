# Review and hardening loop

This slice was implemented, reviewed, fixed, and re-verified in four passes.

## The loop

1. **Build the vertical slice** with tests and the frozen design constraints.
2. **Run the full gate**: `npm run verify` (typecheck + ratchet + unit + build +
   headless e2e).
3. **Independent review** (read-only) from three angles: security/correctness,
   product/UX/accessibility, reliability/performance/test coverage.
4. **Fix every Critical/High finding**, add regression tests, then repeat steps
   2–3. Document residual Medium/Low limits honestly.

## Pass 1 — baseline

- Wired workflow library, Runner/Marketplace/Runner wizard, durable gates,
  artifact preview/export/history, package tools/setup consent, signed release
  install + trust ring, QEMU headless sandbox + VM step executor, generative UI
  catalog/forms/overlay + tools (`ask_user`, `ui_render`, `ui_wait_surface`,
  `ui_close_surface`, `open_external`, existing HTML windows).
- Initial full gate: 102 unit files / 539 tests pass, source e2e 48 passed
  (11 opt-in skips), typecheck + ratchet pass.

## Pass 2 — security findings fixed

- **Untrusted command checks**: host-side command checks are disabled in the VM
  tier; untrusted archives with any checks route to the VM tier; host command
  checks require the binary in `capabilities.exec`.
- **Package integrity/path collision**: records store full file-hash maps,
  identity + hashes are re-verified on resolve/start/gate/cancel, installed
  paths are `publisher/slug/version`, and tampered files invalidate a record.
- **Contract-length wedges**: error/check message limits are capped at 1000
  characters exactly; invalid host results fall back to a typed error notice.
- **Sandbox metadata**: `sandbox` is mandatory in run metadata and run-host
  requests; gate/cancel cannot downgrade to host when metadata is missing.
- **Symlink writes**: artifact accept, attempt work dirs, and event log refuse
  symlinked components / open with `O_NOFOLLOW`.
- **Setup consent**: the wizard checkbox is backed by a native main-process
  confirmation dialog listing the commands; a renderer boolean alone cannot
  run setup.
- **Environment leakage**: package tools, setup, and command checks receive a
  minimal OS allowlist plus declared `capabilities.secrets`; harnesses keep
  their own auth environment.
- **VM lifecycle**: closing cancels queued execs and clears pending timers;
  sandbox restarts after timeout/protocol failure; run abort signal reaches VM
  boot/exec; VM tool inputs are copied into the guest; command-check and
  artifact path edge cases fixed.
- **UI caps**: queued asks, surface count/size, broker/stdio/bridge line sizes,
  and pending UI request counts are bounded; closing a surface resolves a
  pending wait.

## Pass 3 — UX/accessibility findings fixed

- Waiting runs are visible on the rail and remain in view after leaving and
  returning to Runner; tab/selection live in the store.
- A waiting run can be cancelled (`Cancel run`) even when its gate has no
  reject action; run cancellation shows a stopping state.
- Background run settle updates Library/history even when another run is open.
- Marketplace/Library loading/empty/error states, retry, busy states, and
  install-then-open behavior are explicit.
- Verified badges distinguish **Bundled**, **Trusted publisher**, **Local**, and
  **Untrusted publisher** instead of one ambiguous badge.
- Gate submission shows the clicked action as submitting, an aria-live status,
  focuses the gate heading on open/new gate, and always keeps an optional notes
  field. Required gate errors block submission; required inputs use ARIA
  attributes and focus the first missing input; Start is disabled until setup
  consent is given.
- Ask/surface overlays support Escape, focus entry/restore, labeled tabs,
  single title header, artifact prefetch to avoid false "not found" flashes,
  copy/save/reload output actions, human-readable status labels, interrupted /
  cancelled explanations, and contextual aria-labels.

## Pass 4 — reliability findings fixed

- UI bridge path resolves beside bundled `run-host.cjs` and `ui-bridge.cjs` is
  verified in the built artifact.
- `ParentPortUiHost` shares req ids across instances and removes its port
  listener on dispose.
- Cancelling a waiting checkpoint returns `cancelled`, clears `pendingGate`,
  and writes `run.cancelled`; host does not boot a VM for an already-aborted
  request.
- Run-host crash marks in-flight runs `interrupted` immediately and persists the
  manifest; prepare failures persist a failed manifest instead of resurrecting
  a stale checkpoint.
- Workflow runs are serialized (one non-terminal run at a time), removing
  cross-run UI clearing/artifact resolution hazards.
- Gate output JSON schemas are validated before acceptance.
- CLI `run/test` removes temp run dirs unless `--keep`; waiting runs exit 1.
- `npm run ratchet` baseline entries were reviewed and frozen for the new large
  domain modules rather than raising the default 400-line rule elsewhere.

## Residual limits (documented, not hidden)

- Windows-specific process/shell/pipe behavior is not covered by CI; the
  current release targets macOS arm64 and the Linux-first VM tier.
- VM boot assets are built locally and not committed; packaged macOS builds
  fail closed with `vm_unavailable` for untrusted executable archives until a
  vetted asset/image pipeline ships.
- The minimal VM guest is busybox-only (no Node/Python/package installs).
- Only Grok ACP has a verified MCP tool loop; other harnesses run prompt-only
  steps.
- Compile caching and multiple-form field-id namespacing remain optimizations
  for a later pass.

## Final evidence

- `npm run verify` → exit 0: typecheck, ratchet, 102 unit files passed + 1 skipped
  (539 tests passed, 3 skipped), build, 48 source e2e tests passed (11 opt-in skips).
- Real QEMU (`ULTRA_VM_IT=1 KERNEL=...`): 10 tests passed across
  `qemu-sandbox.integration`, `vm-executor`, and `host` (KVM boot ~0.5–0.8s,
  tool runs in guest, host files isolated, timeout/close clean).
