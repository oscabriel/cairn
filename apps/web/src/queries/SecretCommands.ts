import { ApprovalId, ThreadId } from "@cairn/domain/Ids";
import { SecretProvided } from "@cairn/domain/wire/ThreadRequests";
import { Effect, Schema } from "effect";
import { Command } from "effect/ui";

import { BrainHttp, BrainRequestFailed } from "./BrainHttp.ts";
import type { BrainTarget } from "./BrainHttp.ts";

export class ProvideSecret extends Command.Service<ProvideSecret>()(
  "cairn/web/ProvideSecret",
  {
    args: {
      threadId: ThreadId,
      approvalId: ApprovalId,
      value: Schema.Redacted(Schema.String),
    },
    success: SecretProvided,
    error: BrainRequestFailed,
  }
) {
  static readonly layerFor = (target: BrainTarget) =>
    this.toLayer(
      Effect.gen(function* () {
        const http = yield* BrainHttp;

        return (args) =>
          http.provideSecret(
            target,
            args.threadId,
            args.approvalId,
            args.value
          );
      })
    );
}
