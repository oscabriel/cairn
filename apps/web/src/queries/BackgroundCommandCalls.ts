import { BrainId, ThreadId } from "@cairn/domain/Ids";
import { NonNegativeInt } from "@cairn/domain/Types";
import { BackgroundCommandStopped } from "@cairn/domain/wire/ThreadRequests";
import { Effect } from "effect";
import { Command } from "effect/ui";

import { BrainAccess } from "./BrainAccess.ts";
import { BrainCallFailed } from "./BrainCommands.ts";
import { BrainHttp } from "./BrainHttp.ts";

export class StopBackgroundCommand extends Command.Service<StopBackgroundCommand>()(
  "cairn/web/StopBackgroundCommand",
  {
    args: {
      brainId: BrainId,
      threadId: ThreadId,
      commandId: NonNegativeInt,
    },
    success: BackgroundCommandStopped,
    error: BrainCallFailed,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const access = yield* BrainAccess;
      const http = yield* BrainHttp;

      return ({ brainId, threadId, commandId }) =>
        Effect.flatMap(access.targetOf(brainId), (target) =>
          http.stopBackgroundCommand(target, threadId, commandId)
        );
    })
  );
}
