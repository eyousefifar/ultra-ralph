import { Value } from "@sinclair/typebox/value";
import { ChatClientMessage, ChatHostControl, ChatHostStart, type ChatClientMessageT } from "@shared/contracts/chat";
import { ChatTurnRpc } from "@shared/contracts/engine";
import { canonicalDirectory } from "../fs/paths";
import { expectValue } from "../protocol/errors";
import type { EngineContext, EngineModule } from "../protocol/types";
import { acceptChatHostMessage, configureChatTurn, stopChatTurn } from "./turn";

function local(ctx: EngineContext, text: string): void {
  ctx.notify("chat.turn", { kind: "error", text: text.slice(0, 500) });
  ctx.notify("chat.turn", { kind: "ended" });
}

function hostMessage(message: ChatClientMessageT): unknown | null {
  if (message.kind === "stop") return { kind: "chat-stop" };
  const start = {
    kind: "chat-start" as const,
    agent: message.agent,
    ...(message.model === undefined ? {} : { model: message.model }),
    text: message.text,
    snapshot: message.snapshot,
    pins: message.pins,
  };
  return Value.Check(ChatHostStart, start) ? start : null;
}

/** Chat turn RPC: converts renderer messages into host controls and notices. */
export function createChatModule(options?: { env?: Record<string, string | undefined> }): EngineModule {
  const wire = (ctx: EngineContext): void => {
    configureChatTurn({
      notify: (notice) => ctx.notify("chat.turn", notice),
      env: options?.env ?? ctx.env,
    });
  };
  return {
    start(ctx) {
      wire(ctx);
    },
    async stop(ctx) {
      wire(ctx);
      stopChatTurn();
    },
    methods: {
      "chat.turn": (params, ctx) => {
        wire(ctx);
        const { projectRoot, message } = expectValue<{
          projectRoot: string;
          message: unknown;
        }>(ChatTurnRpc, params, "chat.turn");
        if (!Value.Check(ChatClientMessage, message)) {
          local(ctx, "invalid chat turn");
          return { ok: false };
        }
        if (canonicalDirectory(projectRoot) === null) {
          local(ctx, "No project is open. Nothing was written.");
          return { ok: false };
        }
        const next = hostMessage(message as ChatClientMessageT);
        if (next === null || !Value.Check(ChatHostControl, next)) {
          local(ctx, "invalid chat turn");
          return { ok: false };
        }
        if (!acceptChatHostMessage(next)) {
          local(ctx, "invalid chat turn");
          return { ok: false };
        }
        return { ok: true };
      },
    },
  };
}
