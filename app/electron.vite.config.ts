import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'

// ESM main + forced-CJS preload (docs/platform/electron.md): sandboxed preload
// scripts must be CommonJS, so the preload bundle is emitted as .cjs regardless
// of the package-level "type": "module".
export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: { '@shared': resolve('src/shared') },
    },
    build: {
      rollupOptions: {
        input: {
          index: resolve('src/main/index.ts'),
          // utilityProcess entry: the mock/live run host (docs/platform/engine-and-skills.md)
          'run-host': resolve('src/run-host/main.ts'),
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
