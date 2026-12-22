import { runStore } from "./run-store";
import { hostStatus } from "./host-status";

describe("run store — cancel an in-flight run (inv.run.cancel)", () => {
  it("asks the run channel to abort the current run without touching settlement", () => {
    const cancel = vi.fn();
    window.ultra = {
      flags: { mock: true, test: true, mockScript: null, live: false },
      appearance: { sync: () => false, subscribe: () => () => {} },
      setWindowBackground: () => {},
      run: { start: () => {}, ack: () => {}, cancel, onEvent: () => () => {} },
      library: { importFromDir: async () => ({ files: [], rejected: [] }) },
      state: { load: async () => null, save: () => {} },
      config: { liveConfig: async () => ({ available: false }) },
    };
    runStore.handleEvent({
      runId: "run-cancel1",
      seq: 1,
      at: 1725300000000,
      type: "run-started",
    });
    expect(runStore.running).toBe(true);
    expect(runStore.currentRunId).toBe("run-cancel1");
    runStore.cancel();
    expect(cancel).toHaveBeenCalledWith("run-cancel1");
    // the host settles cancelled; the store does not lie ahead of the stream
    expect(runStore.running).toBe(true);
    expect(runStore.settledStatus).toBeNull();
  });

  it("a cancelled settlement leaves errorMessage empty", () => {
    runStore.handleEvent({
      runId: "run-cxstore",
      seq: 1,
      at: 1725300000000,
      type: "run-started",
    });
    runStore.handleEvent({
      runId: "run-cxstore",
      seq: 2,
      at: 1725300000001,
      type: "run-finished",
      status: "cancelled",
      phase: "cancelled",
      ackedThrough: 2,
    });
    expect(runStore.settledStatus).toBe("cancelled");
    expect(runStore.errorMessage).toBe("");
    expect(runStore.running).toBe(false);
    expect(runStore.finished).toBe(true);
  });

  it("an update-downloaded notice never falsifies run state", () => {
    runStore.handleEvent({
      runId: "run-upd",
      seq: 1,
      at: 1725300000000,
      type: "run-started",
    });
    runStore.handleEvent({ kind: "update-downloaded", version: "0.1.1" });
    expect(hostStatus.updateNotice).toBe(true);
    expect(runStore.errorMessage).toBe("");
    expect(runStore.running).toBe(true);
  });

  it("an update-error notice clears the download spinner and preserves run state", () => {
    runStore.handleEvent({
      runId: "run-upderr",
      seq: 1,
      at: 1725300000000,
      type: "run-started",
    });
    hostStatus.beginUpdateDownload();
    runStore.handleEvent({ kind: "update-error", message: "download failed" });
    expect(hostStatus.updateDownloading).toBe(false);
    expect(hostStatus.updateError).toBe("download failed");
    expect(runStore.errorMessage).toBe("");
    expect(runStore.running).toBe(true);
  });
});
