import type { Api, Message, Model, ThinkingLevel } from "@earendil-works/pi-ai";
import type { Option } from "effect";
import { Context, Effect, Layer } from "effect";

import { ONE_SHOT_UNAVAILABLE_TEXT } from "./ClaudeGuards.ts";
import type { TurnSink } from "./ClaudeStream.ts";
import { emptyUsage } from "./ClaudeTokens.ts";

export interface OneShotRequest {
  readonly model: Model<Api>;
  readonly messages: ReadonlyArray<Message>;
  readonly reasoning: Option.Option<ThinkingLevel>;
  readonly signal: Option.Option<AbortSignal>;
  readonly cwd: string;
  readonly startedAt: number;
}

export class ClaudeOneShot extends Context.Service<
  ClaudeOneShot,
  {
    run(request: OneShotRequest, sink: TurnSink): Effect.Effect<void>;
  }
>()("cairn/bridge/ClaudeOneShot") {
  static readonly layer: Layer.Layer<ClaudeOneShot> = Layer.succeed(
    ClaudeOneShot,
    ClaudeOneShot.of({
      run: (request, sink) =>
        Effect.sync(() => {
          sink.push({
            type: "error",
            reason: "error",
            error: {
              role: "assistant",
              content: [],
              api: request.model.api,
              provider: request.model.provider,
              model: request.model.id,
              usage: emptyUsage(),
              stopReason: "error",
              errorMessage: ONE_SHOT_UNAVAILABLE_TEXT,
              timestamp: request.startedAt,
            },
          });
          sink.end();
        }),
    })
  );
}
