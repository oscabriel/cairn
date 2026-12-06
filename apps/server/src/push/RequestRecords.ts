import { approvalRecordsOf } from "@cairn/client-logic/PendingRequests";
import type { ThreadId } from "@cairn/protocol/Ids";
import { APPROVALS_DOCUMENT } from "@cairn/protocol/Policy";
import type { ApprovalRecord } from "@cairn/protocol/Policy";
import { Context, Duration, Effect, Layer, Option } from "effect";

import { HarnessSeam } from "../brain/HarnessSeam.ts";

const READ_TIMEOUT = Duration.seconds(5);

export class RequestRecords extends Context.Service<
  RequestRecords,
  {
    of(threadId: ThreadId): Effect.Effect<ReadonlyArray<ApprovalRecord>>;
  }
>()("cairn/server/push/RequestRecords") {
  static readonly layer = Layer.effect(
    RequestRecords,
    Effect.gen(function* () {
      const harness = yield* HarnessSeam;

      const of = Effect.fn("RequestRecords.of")(
        function* (threadId: ThreadId) {
          const document = yield* harness
            .document(threadId, APPROVALS_DOCUMENT)
            .pipe(Effect.timeoutOption(READ_TIMEOUT));

          return approvalRecordsOf(
            Option.getOrUndefined(Option.flatten(document))
          );
        },
        (effect, threadId) =>
          effect.pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("approval records not read", cause).pipe(
                Effect.annotateLogs({
                  event: "push_records_unread",
                  threadId,
                }),
                Effect.as([])
              )
            )
          )
      );

      return RequestRecords.of({ of });
    })
  );

  static readonly layerFrom = (
    records: (threadId: ThreadId) => ReadonlyArray<ApprovalRecord>
  ) =>
    Layer.succeed(
      RequestRecords,
      RequestRecords.of({
        of: (threadId) => Effect.sync(() => records(threadId)),
      })
    );

  static readonly layerNone = RequestRecords.layerFrom(() => []);
}
