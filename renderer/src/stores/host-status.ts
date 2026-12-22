import { makeAutoObservable } from "mobx";

/**
 * Host notices that are not part of the run state machine: harness discovery
 * and the update lifecycle. Split from RunStore to keep its ratchet ceiling.
 */
export class HostStatusStore {
  harnessStatus: Record<string, { binary: string; found: boolean }> = {};
  updateNotice = false;
  updateReady = false;
  updateDownloading = false;
  updateError = "";

  constructor() {
    makeAutoObservable(this);
  }

  setLiveConfig(config: {
    available: boolean;
    harnesses?: Array<{ agent: string; binary: string; found: boolean }>;
  }): void {
    void config.available;
    const next: Record<string, { binary: string; found: boolean }> = {};
    for (const harness of config.harnesses ?? [])
      next[harness.agent] = { binary: harness.binary, found: harness.found };
    this.harnessStatus = next;
  }

  markUpdateAvailable(): void {
    this.updateNotice = true;
    this.updateReady = false;
    this.updateError = "";
  }

  markUpdateDownloaded(): void {
    this.updateNotice = true;
    this.updateReady = true;
    this.updateDownloading = false;
    this.updateError = "";
  }

  markUpdateFailed(message: string): void {
    this.updateNotice = true;
    this.updateReady = false;
    this.updateDownloading = false;
    this.updateError = message.slice(0, 300);
  }

  beginUpdateDownload(): void {
    this.updateDownloading = true;
    this.updateError = "";
  }
}

export const hostStatus = new HostStatusStore();
