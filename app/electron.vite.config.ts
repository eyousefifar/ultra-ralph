import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'

// Dev/watch builds emit ESM `out/main/run-host.js`. Main forks
// `run-host.cjs` (utilityProcess loads CommonJS). This shim keeps that
// contract without waiting for the production esbuild step.
function writeUtilityCjsShims() {
  return {
    name: 'write-utility-cjs-shims',
    closeBundle() {
      for (const name of ['run-host', 'memory-host']) {
        writeFileSync(
          resolve(`out/main/${name}.cjs`),
          `import('./${name}.js').catch((err) => { console.error(err); process.exit(1) })\n`,
        )
      }
    },
  }
}

// ESM main + forced-CJS preload (docs/platform/electron.md): sandboxed preload
// scripts must be CommonJS, so the preload bundle is emitted as .cjs regardless
// of the package-level "type": "module".
export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin(), writeUtilityCjsShims()],
    resolve: {
      alias: { '@shared': resolve('src/shared') },
    },
    build: {
      rollupOptions: {
        input: {
          index: resolve('src/main/index.ts'),
          // utilityProcess entry: the mock/live run host (docs/platform/engine-and-skills.md)
          'run-host': resolve('src/run-host/main.ts'),
          // utilityProcess entry: SQLite and provider probes. Not run-host.
          'memory-host': resolve('src/memory-host/main.ts'),
        },
      },
    },
  },
  preload: {
    // No externalizeDepsPlugin here on purpose: sandboxed preload scripts have a
    // restricted require that cannot load npm modules, so runtime deps (TypeBox in
    // P2) must be bundled INTO the single .cjs artifact. `electron` stays external
    // via electron-vite's built-in handling (review 2026-09-01).
    build: {
      rollupOptions: {
        input: {
          index: resolve('src/preload/index.ts'),
          // Sandboxed harness window bridge. No app API, no Node.
          'harness-window': resolve('src/preload/harness-window.ts'),
        },
        output: {
          format: 'cjs',
          entryFileNames: '[name].cjs',
          chunkFileNames: '[name].cjs',
          assetFileNames: '[name].cjs',
        },
      },
    },
  },
  renderer: {
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        '@': resolve('src/renderer/src'),
        '@shared': resolve('src/shared'),
      },
    },
  },
})
