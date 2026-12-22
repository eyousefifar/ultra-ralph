type Listener<T> = (value: T) => void;

/** Small listener channel with optional pre-subscription buffering. */
export class BridgeChannel<T = unknown> {
  private readonly listeners = new Set<Listener<T>>();
  private pending: T[] = [];

  constructor(private readonly bufferLimit = 0) {}

  subscribe(listener: Listener<T>): () => void {
    this.listeners.add(listener);
    if (this.pending.length > 0) {
      const queued = this.pending;
      this.pending = [];
      for (const item of queued) {
        try {
          listener(item);
        } catch (error) {
          console.error("[bridge] queued listener failed:", error);
        }
      }
    }
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit(value: T): void {
    if (this.listeners.size === 0) {
      if (this.bufferLimit > 0) {
        this.pending.push(value);
        if (this.pending.length > this.bufferLimit) this.pending.shift();
      }
      return;
    }
    for (const listener of [...this.listeners]) {
      try {
        listener(value);
      } catch (error) {
        console.error("[bridge] listener failed:", error);
      }
    }
  }
}
