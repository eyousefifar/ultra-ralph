import type { PreloadApi } from '../src/shared/preload-api'

declare global {
  interface Window {
    ultra: PreloadApi
  }
}

export {}
