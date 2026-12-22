import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startUiBroker, type UiBroker } from "./broker";
import { FakeUiHost } from "./fake-host";
import { RemoteUiHost } from "./remote-host";

describe("ui broker", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ultra-ui-"));
  const socketPath = path.join(dir, "ui.sock");
  let broker: UiBroker | null = null;
  let host: RemoteUiHost | null = null;

  afterEach(async () => {
    host?.dispose();
    host = null;
    await broker?.close();
    broker = null;
  });

  it("round-trips tool calls over the unix socket", async () => {
    broker = await startUiBroker({
      socketPath,
      token: "tok",
      host: new FakeUiHost(),
    });
    host = new RemoteUiHost(socketPath, "tok");

    const opened = await host.open({ html: "<p>hi</p>", title: "Hi" });
    expect(opened.id).toBe("ui-1");

    const waited = await host.wait({ id: opened.id, timeoutMs: 1000 });
    expect(waited.type).toBe("click");

    const shot = await host.screenshot({ id: opened.id });
    expect(shot.artifact.sha256).toMatch(/^[a-f0-9]{64}$/);

    await expect(host.close({ id: opened.id })).resolves.toEqual({ ok: true });
  });

  it("rejects a bad token", async () => {
    broker = await startUiBroker({
      socketPath,
      token: "tok",
      host: new FakeUiHost(),
    });
    host = new RemoteUiHost(socketPath, "wrong");
    await expect(host.open({ html: "<p>hi</p>", title: "Hi" })).rejects.toMatchObject({
      code: "bad_request",
    });
  });
});
