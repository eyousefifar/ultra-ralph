import type { PreloadApi } from "@ultra/contracts/preload-api";

declare global {
  interface Window {
    ultra: PreloadApi;
  }
}

export {};
