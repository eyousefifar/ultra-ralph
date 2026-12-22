import { describe, expect, it } from "vitest";
import { ParentPortUiHost, type ParentPortLike } from "./parent-host";

class FakePort implements ParentPortLike {
  sent: unknown[] = [];
  private listeners = new Set<(event: { data: unknown }) => void>();

  postMessage(message: unknown): void {
    this.sent.push(message);
  }

  on(_event: "message", listener: (event: { data: unknown }) => void): void {
    this.listeners.add(listener);
  }

  off(_event: "message", listener: (event: { data: unknown }) => void): void {
    this.listeners.delete(listener);
  }

  reply(data: unknown): void {
    for (const listener of [...this.listeners]) listener({ data });
  }

  get listenerCount(): number {
    return this.listeners.size;
  }
}

describe("ParentPortUiHost", () => {
  it("correlates a request with the main-process response", async () => {
    const port = new FakePort();
    const host = new ParentPortUiHost(port);
    const opened = host.open({ html: "<p>hi</p>", title: "Hi" });
    const request = port.sent[0] as { reqId: number; op: string };
    expect(request).toMatchObject({ kind: "ui-host-request", op: "open" });
    port.reply({
      kind: "ui-host-response",
      reqId: request.reqId,
      result: { id: "ui-1" },
    });
    await expect(opened).resolves.toEqual({ id: "ui-1" });
  });

  it("turns a host error into a typed UiToolFailure", async () => {
    const port = new FakePort();
    const host = new ParentPortUiHost(port);
    const waited = host.wait({ id: "ui-1", timeoutMs: 100 });
    const request = port.sent[0] as { reqId: number };
    port.reply({
      kind: "ui-host-response",
      reqId: request.reqId,
      error: { code: "timeout", message: "nobody clicked" },
    });
    await expect(waited).rejects.toMatchObject({
      code: "timeout",
      message: "nobody clicked",
    });
  });

  it("rejects pending calls on dispose", async () => {
    const port = new FakePort();
    const host = new ParentPortUiHost(port);
    const closed = host.close({ id: "ui-1" });
    host.dispose();
    await expect(closed).rejects.toMatchObject({ code: "closed" });
  });

  it("uses distinct reqIds across host instances and removes listeners on dispose", async () => {
    const port = new FakePort();
    const first = new ParentPortUiHost(port);
    const second = new ParentPortUiHost(port);
    const one = first.open({ html: "<p>one</p>", title: "One" });
    const two = second.open({ html: "<p>two</p>", title: "Two" });
    const requests = port.sent as Array<{ reqId: number }>;
    expect(requests[0]?.reqId).not.toBe(requests[1]?.reqId);
    port.reply({
      kind: "ui-host-response",
      reqId: requests[1]?.reqId,
      result: { id: "ui-2" },
    });
    await expect(two).resolves.toEqual({ id: "ui-2" });
    port.reply({
      kind: "ui-host-response",
      reqId: requests[0]?.reqId,
      result: { id: "ui-1" },
    });
    await expect(one).resolves.toEqual({ id: "ui-1" });
    expect(port.listenerCount).toBe(2);
    first.dispose();
    second.dispose();
    expect(port.listenerCount).toBe(0);
  });
});
