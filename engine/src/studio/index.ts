import { Value } from "@sinclair/typebox/value";
import {
  StudioClientMessage,
  StudioHostControl,
  StudioHostStart,
  type StudioClientMessageT,
  type StudioHostControlT,
} from "@shared/contracts/studio";
import { StudioSessionRpc } from "@shared/contracts/engine";
import { canonicalDirectory } from "../fs/paths";
import { isSafeMarkdownPath } from "@shared/studio/project-files";
import { expectValue } from "../protocol/errors";
import type { EngineContext, EngineModule } from "../protocol/types";
import { acceptStudioHostMessage, configureStudioSession, endStudioSession } from "./session";

function local(ctx: EngineContext, text: string): void {
  ctx.notify("studio.session", { kind: "text", text });
  ctx.notify("studio.session", { kind: "ended" });
}

function hostMessage(message: StudioClientMessageT, projectRoot: string): StudioHostControlT | null {
  if (message.kind === "end") return { kind: "studio-end" };
  if (message.kind === "send") return { kind: "studio-send", text: message.text };
  // The target and linked docs become harness instructions/cwd-relative edits.
  // Refuse traversal/absolute/symlinked-looking paths before the model sees them.
  if (!isSafeMarkdownPath(message.target)) return null;
  if (!message.files.every((file) => isSafeMarkdownPath(file.path))) return null;
  const start = {
    kind: "studio-start" as const,
    projectRoot,
    agent: message.agent,
    ...(message.model === undefined ? {} : { model: message.model }),
    target: message.target,
    instruction: message.instruction,
    document: message.document,
    files: message.files,
    memory: message.memory,
  };
  return Value.Check(StudioHostStart, start) ? start : null;
}

/** Studio session RPC: converts renderer messages into host controls and notices. */
export function createStudioModule(options?: { env?: Record<string, string | undefined> }): EngineModule {
  const wire = (ctx: EngineContext): void => {
    configureStudioSession({
      notify: (notice) => ctx.notify("studio.session", notice),
      env: options?.env ?? ctx.env,
    });
  };
  return {
    start(ctx) {
      wire(ctx);
    },
    async stop(ctx) {
      wire(ctx);
      await endStudioSession();
    },
    methods: {
      "studio.session": (params, ctx) => {
        wire(ctx);
        const { projectRoot, message } = expectValue<{
          projectRoot: string;
          message: unknown;
        }>(StudioSessionRpc, params, "studio.session");
        if (!Value.Check(StudioClientMessage, message)) {
          local(ctx, "invalid studio session");
          return { ok: false };
        }
        const root = canonicalDirectory(projectRoot);
        if (!root) {
          local(ctx, "No project is open. Nothing was written.");
          return { ok: false };
        }
        const next = hostMessage(message as StudioClientMessageT, root);
        if (next === null || !Value.Check(StudioHostControl, next)) {
          local(ctx, "invalid studio session");
          return { ok: false };
        }
        if (!acceptStudioHostMessage(next)) {
          local(ctx, "invalid studio session");
          return { ok: false };
        }
        return { ok: true };
      },
    },
  };
}
