// PTY law (docs/platform/pty-engine.md §7): on this machine the `node` on PATH
// is a Bun shim, and Bun silently delivers no pty data — PTY unit/e2e tests
// hang or fail under it in ways that look like product bugs. Refuse the shim
// up front with a readable message instead. ULTRA_ALLOW_BUN=1 escapes for
// Bun-specific experiments.
if (process.versions.bun !== undefined && process.env.ULTRA_ALLOW_BUN !== '1') {
  console.error(
    'check-node: running under Bun masquerading as node (process.versions.bun is set).\n' +
      'PTY tests deliver no data under Bun — run the suite with real Node:\n' +
      '  PATH="/opt/homebrew/bin:$PATH" npm run test:unit\n' +
      '(ULTRA_ALLOW_BUN=1 overrides for Bun-specific experiments.)',
  )
  process.exit(1)
}
