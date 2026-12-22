import path from "node:path";
import { describe, expect, it } from "vitest";
import { uiBridgeArgs, uiMcpServer } from "./descriptor";

describe("uiMcpServer", () => {
  it("describes a per-run dev bridge without app secrets", () => {
    const mainPath = path.resolve(import.meta.dir, "../main.ts");
    expect(
      uiMcpServer({
        socketPath: "/tmp/ultra-ui.sock",
        token: "run-token",
      }),
    ).toEqual({
      name: "ultra-ui",
      command: process.execPath,
      args: [mainPath, "--ui-bridge"],
      env: {
        ULTRA_UI_SOCKET: "/tmp/ultra-ui.sock",
        ULTRA_UI_TOKEN: "run-token",
      },
    });
  });

  it("uses --ui-bridge directly for a standalone executable", () => {
    expect(uiBridgeArgs(true)).toEqual(["--ui-bridge"]);
    expect(uiBridgeArgs(false, "/repo/engine/src/main.ts")).toEqual(["/repo/engine/src/main.ts", "--ui-bridge"]);
  });

  it("accepts explicit command and args overrides", () => {
    expect(
      uiMcpServer({
        socketPath: "/tmp/ultra-ui.sock",
        token: "run-token",
        command: "/opt/ultra/engine",
        args: ["--custom-bridge"],
      }),
    ).toEqual({
      name: "ultra-ui",
      command: "/opt/ultra/engine",
      args: ["--custom-bridge"],
      env: {
        ULTRA_UI_SOCKET: "/tmp/ultra-ui.sock",
        ULTRA_UI_TOKEN: "run-token",
      },
    });
  });
});
