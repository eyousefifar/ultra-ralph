import { observer } from "mobx-react-lite";
import { hostStatus } from "@/stores/host-status";
import { runStore } from "@/stores/run-store";

/** The title-bar notices. Does not read token or cost getters. */
export const StatusChips = observer(function StatusChips() {
  return (
    <>
      {hostStatus.updateNotice &&
        (hostStatus.updateReady ? (
          <button
            type="button"
            data-testid="update-notice"
            className="h-7 rounded-full border border-border bg-secondary/70 px-2.5 text-[11.5px] font-medium text-muted-foreground transition-colors hover:text-foreground"
            onClick={() => window.ultra?.update?.install()}
          >
            Update ready — Restart
          </button>
        ) : hostStatus.updateError !== "" ? (
          <button
            type="button"
            data-testid="update-error"
            title={hostStatus.updateError}
            className="h-7 rounded-full border border-status-red/40 bg-status-red/10 px-2.5 text-[11.5px] font-medium text-status-red transition-colors hover:border-status-red/60"
            onClick={() => {
              hostStatus.beginUpdateDownload();
              window.ultra?.update?.download();
            }}
          >
            Update failed — Retry
          </button>
        ) : hostStatus.updateDownloading ? (
          <span
            data-testid="update-notice"
            className="inline-flex h-7 items-center rounded-full border border-border bg-secondary/70 px-2.5 text-[11.5px] font-medium text-muted-foreground"
          >
            Downloading update…
          </span>
        ) : (
          <button
            type="button"
            data-testid="update-notice"
            className="h-7 rounded-full border border-border bg-secondary/70 px-2.5 text-[11.5px] font-medium text-muted-foreground transition-colors hover:text-foreground"
            onClick={() => {
              hostStatus.beginUpdateDownload();
              window.ultra?.update?.download();
            }}
          >
            Update available
          </button>
        ))}
      {runStore.persistenceError !== "" && (
        <span
          data-testid="persistence-error"
          title={runStore.persistenceError}
          className="inline-flex h-7 max-w-[16rem] items-center truncate rounded-full border border-status-red/40 bg-status-red/10 px-2.5 text-[11.5px] font-medium text-status-red"
        >
          {runStore.persistenceError}
        </span>
      )}
      {runStore.settledStatus === "cancelled" && runStore.errorMessage === "" && (
        <span
          data-testid="run-cancelled"
          className="inline-flex h-7 items-center rounded-full border border-status-orange/40 bg-status-orange/10 px-2.5 text-[11.5px] font-medium text-status-orange"
        >
          Cancelled
        </span>
      )}
      {runStore.errorMessage !== "" && (
        <span
          data-testid="start-error"
          title={runStore.errorMessage}
          className="inline-flex h-7 max-w-[16rem] items-center truncate rounded-full border border-status-red/40 bg-status-red/10 px-2.5 text-[11.5px] font-medium text-status-red"
        >
          {runStore.errorMessage}
        </span>
      )}
    </>
  );
});
