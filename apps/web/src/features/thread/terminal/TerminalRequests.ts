import { BrainId, ThreadId } from "@cairn/domain/Ids";
import { Context, Effect, Layer, PubSub, Schema, Stream } from "effect";
import { Command, UiSchema } from "effect/ui";

import { BrainAccess } from "../../../queries/BrainAccess.ts";
import { BrainCallFailed } from "../../../queries/BrainCommands.ts";
import { BrainHttp } from "../../../queries/BrainHttp.ts";
import { TerminalNumber } from "./TerminalWire.ts";

export const TerminalRequest = UiSchema.TaggedEnum({
  Toggle: {},
  Open: {},
  Run: { command: Schema.String },
});

export type TerminalRequest = typeof TerminalRequest.Type;

interface AddressedRequest {
  readonly threadId: ThreadId;
  readonly request: TerminalRequest;
}

export class TerminalRequests extends Context.Service<
  TerminalRequests,
  {
    publish(threadId: ThreadId, request: TerminalRequest): Effect.Effect<void>;
    requests(threadId: ThreadId): Stream.Stream<TerminalRequest>;
  }
>()("cairn/web/features/thread/terminal/TerminalRequests") {
  static readonly layer = Layer.effect(
    TerminalRequests,
    Effect.gen(function* () {
      const hub = yield* PubSub.unbounded<AddressedRequest>();

      const publish = Effect.fn("TerminalRequests.publish")(function* (
        threadId: ThreadId,
        request: TerminalRequest
      ) {
        yield* PubSub.publish(hub, { threadId, request });
      });

      const requests = (threadId: ThreadId): Stream.Stream<TerminalRequest> =>
        Stream.fromPubSub(hub).pipe(
          Stream.filter((addressed) => addressed.threadId === threadId),
          Stream.map((addressed) => addressed.request)
        );

      return TerminalRequests.of({ publish, requests });
    })
  );
}

export class RequestTerminal extends Command.Service<RequestTerminal>()(
  "cairn/web/RequestTerminal",
  { args: { threadId: ThreadId, request: TerminalRequest } }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const requests = yield* TerminalRequests;

      return ({ threadId, request }) => requests.publish(threadId, request);
    })
  );
}

export class CloseTerminal extends Command.Service<CloseTerminal>()(
  "cairn/web/CloseTerminal",
  {
    args: {
      brainId: BrainId,
      threadId: ThreadId,
      terminalId: TerminalNumber,
      sessionId: Schema.String,
    },
    error: BrainCallFailed,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const access = yield* BrainAccess;
      const http = yield* BrainHttp;

      return ({ brainId, terminalId, threadId, sessionId }) =>
        Effect.flatMap(access.targetOf(brainId), (target) =>
          http.closeTerminal(target, threadId, terminalId, sessionId)
        );
    })
  );
}
