import { EngineSocket, type EngineSocketDeps } from "./engine-socket";

export interface EngineEventsDeps extends EngineSocketDeps {
  onConnectionLost: () => void;
}

/**
 * `/v1/events` text WebSocket: sequenced notification demux, replay via
 * `lastEventSeq` (duplicates at or below the high-water mark are dropped) and
 * disconnect notices once per live connection.
 */
export class EngineEventsSocket extends EngineSocket {
  private readonly eventsDeps: EngineEventsDeps;
  private lostNotified = false;
  private lastEventSeq = 0;

  constructor(deps: EngineEventsDeps) {
    super(deps, "events");
    this.eventsDeps = deps;
  }

  override resetState(): void {
    super.resetState();
    this.lastEventSeq = 0;
    this.lostNotified = false;
  }

  protected override helloParams(info: { port: number; token: string }): Record<string, unknown> {
    const params = super.helloParams(info);
    if (this.lastEventSeq > 0) params.lastEventSeq = this.lastEventSeq;
    return params;
  }

  protected override onAuthed(): void {
    this.lostNotified = false;
  }

  protected override onAuthenticatedClose(): void {
    if (this.lostNotified) return;
    this.lostNotified = true;
    this.eventsDeps.onConnectionLost();
  }

  protected handleMessage(ws: WebSocket, data: unknown): void {
    if (typeof data !== "string") return;
    let raw: unknown;
    try {
      raw = JSON.parse(data);
    } catch {
      return;
    }
    if (raw === null || typeof raw !== "object") return;
    const message = raw as Record<string, unknown>;
    if (typeof message.id === "number" || typeof message.id === "string") {
      if (this.helloId !== null && message.id === this.helloId) this.handleHelloResult(ws, message);
      return;
    }
    if (typeof message.method !== "string") return;
    if (typeof message.seq === "number" && Number.isInteger(message.seq)) {
      if (message.seq <= this.lastEventSeq) return;
      this.lastEventSeq = message.seq;
    }
    this.deps.emit(message.method, message.params);
  }
}
