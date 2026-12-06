import type { ThreadId } from "@cairn/protocol/Ids";
import { DateTime, Effect, Option } from "effect";

import { BridgeCwd } from "../models/BridgeCwdExtension.ts";
import { BridgeProvider } from "../models/BridgeProvider.ts";
import type { StopHook } from "./StopHooks.ts";

export const bridgeStopHook: StopHook<never, BridgeCwd> = {
  name: "claude-bridge abort",
  run: Effect.fn("BridgeStopHook.run")(function* (
    threadId: ThreadId,
    stoppedAt: DateTime.Utc
  ) {
    const bridge = yield* BridgeProvider;

    if (Option.isNone(bridge.claude)) {
      return;
    }

    const claude = bridge.claude.value;
    const sessions = yield* BridgeCwd.use((cwd) => cwd.sessionsOf(threadId));

    yield* Effect.forEach(sessions, (sessionId) =>
      claude.abortConversation(sessionId, DateTime.toEpochMillis(stoppedAt))
    );

    if (sessions.length > 0) {
      yield* Effect.logInfo("claude bridge sessions aborted").pipe(
        Effect.annotateLogs({
          event: "claude_stop",
          threadId,
          sessions: sessions.length,
        })
      );
    }
  }),
};
