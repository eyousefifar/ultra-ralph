import type { PreloadApi } from '@shared/preload-api'

declare global {
  interface Window {
    /** Present in the real app; absent under vitest unless a test installs a fake. */
    ultra?: PreloadApi
  }
}

export {}
