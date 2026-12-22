import { Value } from "@sinclair/typebox/value";
import type { PreloadApi } from "@shared/preload-api";
import { PtyAttachedNotice, PtyDataNotice, PtySessionNotice } from "@shared/contracts/pty";
import { BridgeChannel } from "./channels";
import { PrefsContext } from "./context";
import type { EngineClient } from "./engine-client";
import { errorText } from "./errors";

function graphRefusalMessage(value: unknown): string | null {
  if (typeof value === "string" && value.trim() !== "") return value;
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (typeof record.refused === "string" && record.refused.trim() !== "") return record.refused;
    if (typeof record.message === "string" && record.message.trim() !== "") return record.message;
  }
  return null;
}

/** Shared state and event channels for one bridge instance. */
export class BridgeRuntime {
  readonly client: EngineClient;
  readonly context: PrefsContext;
  readonly flags: PreloadApi["flags"];
  dark: boolean;
  runInFlight = false;
  runStoppedByStatus = false;
  runStatusNotice: "exited" | "fenced" | null = null;
  readonly run = new BridgeChannel<unknown>(500);
  readonly workflow = new BridgeChannel<unknown>(200);
  readonly studio = new BridgeChannel<unknown>(100);
  readonly chat = new BridgeChannel<unknown>(100);
  readonly ui = new BridgeChannel<unknown>(50);
  readonly ptySession = new BridgeChannel<unknown>(0);
  readonly ptyData = new BridgeChannel<unknown>(0);
  readonly graphRefused = new BridgeChannel<string>(0);
  readonly appearance = new BridgeChannel<boolean>(0);
  private graphWriteTail: Promise<void> = Promise.resolve();
  private fileWriteTail: Promise<void> = Promise.resolve();
  private persistTail: Promise<void> = Promise.resolve();

  constructor(client: EngineClient, context: PrefsContext, flags: PreloadApi["flags"], initialDark: boolean) {
    this.client = client;
    this.context = context;
    this.flags = flags;
    this.dark = initialDark;
    this.bindEngineEvents();
  }

  setDark(dark: boolean): void {
    this.dark = dark;
    this.appearance.emit(dark);
  }

  persistenceError(error: unknown): void {
    const message = errorText(error, "state save failed").slice(0, 200);
    this.run.emit({ kind: "persistence-error", message });
  }

  runError(message: string): void {
    this.runInFlight = false;
    this.run.emit({ kind: "error", message: message.slice(0, 300) });
  }

  /** Serialize graph writes so an older HTTP response cannot overwrite a newer canvas. */
  enqueueGraphWrite(task: () => Promise<void>): void {
    const run = this.graphWriteTail.then(task, task);
    this.graphWriteTail = run.then(
      () => undefined,
      () => undefined,
    );
  }

  waitForGraphWrite(): Promise<void> {
    return this.graphWriteTail;
  }

  /** Serialize Studio/Chat document writes so quit flush can await them. */
  enqueueFileWrite(task: () => Promise<void>): void {
    const run = this.fileWriteTail.then(task, task);
    this.fileWriteTail = run.then(
      () => undefined,
      () => undefined,
    );
  }

  waitForFileWrites(): Promise<void> {
    return this.fileWriteTail;
  }

  /** Serialize prefs_save/prefs_flush invocations in call order. */
  enqueuePersist<T>(task: () => Promise<T>): Promise<T> {
    const run = this.persistTail.then(task, task);
    this.persistTail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  waitForPersistence(): Promise<void> {
    return this.persistTail;
  }

  /** Wait until prefs, graph, and Studio/chat write chains are quiescent. */
  async waitForWrites(): Promise<void> {
    for (let round = 0; round < 5; round += 1) {
      const persist = this.persistTail;
      const graph = this.graphWriteTail;
      const files = this.fileWriteTail;
      await Promise.all([persist, graph, files]);
      if (persist === this.persistTail && graph === this.graphWriteTail && files === this.fileWriteTail) return;
    }
  }

  private bindEngineEvents(): void {
    const client = this.client;
    client.subscribe("run.event", (params) => {
      if (params !== null && typeof params === "object") {
        const record = params as Record<string, unknown>;
        if (record.type === "run-finished" || record.kind === "error") this.runInFlight = false;
      }
      this.run.emit(params);
    });
    client.subscribe("workflow.event", (params) => this.workflow.emit(params));
    client.subscribe("studio.session", (params) => this.studio.emit(params));
    client.subscribe("chat.turn", (params) => this.chat.emit(params));
    client.subscribe("ui.request", (params) => this.ui.emit(params));
    client.subscribe("graph.refused", (params) => {
      const message = graphRefusalMessage(params);
      if (message !== null) this.graphRefused.emit(message);
    });
    client.subscribe("pty.session", (params) => {
      if (Value.Check(PtySessionNotice, params)) this.ptySession.emit(params);
    });
    client.subscribe("pty.attached", (params) => {
      if (Value.Check(PtyAttachedNotice, params)) this.ptySession.emit(params);
    });
    client.subscribe("pty.data", (params) => {
      if (Value.Check(PtyDataNotice, params)) this.ptyData.emit(params);
    });
    client.onConnectionLost(() => {
      // A transient events-WS drop is recoverable: the socket reconnects with
      // lastEventSeq replay. Engine death is signalled separately by the
      // shell's engine:status event, which latches the terminal error.
      this.runInFlight = false;
    });
  }
}
