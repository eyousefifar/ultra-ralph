import type { RunDriver } from "@shared/run-host/run-engine-types";
import { createPtyDriver, type PtyDriverOptions } from "../pty/driver";

const MISSING = (agent: string): string => `The route is missing for ${agent}. Nothing was written.`;

/**
 * Live graph driver. Every node runs in a visible PTY: an explicit env route
 * or the installed harness TUI. Headless protocol turns are used only by
 * Chat, Studio, and Memory — never by the graph schedule.
 */
export function createLiveDriver(options: PtyDriverOptions): RunDriver {
  const pty = createPtyDriver(options);
  return {
    runNode(emit, signal, nodeId, attempt) {
      const command = options.commandOf?.(nodeId) ?? options.command;
      if (command === "") {
        const agent = options.agentOf?.(nodeId) ?? options.agent;
        const sentence = MISSING(agent).slice(0, 120);
        emit({
          type: "node-status",
          nodeId,
          status: "failed",
          sentence,
          body: sentence,
        });
        return Promise.resolve();
      }
      return pty.runNode(emit, signal, nodeId, attempt);
    },
  };
}
