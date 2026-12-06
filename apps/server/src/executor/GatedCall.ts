import type { RuntimeMode } from "@cairn/protocol/Policy";
import { Duration, Effect, Option, Ref, Result } from "effect";

import { settlementOf, settlementText } from "../approvals/ApprovalLedger.ts";
import type { ApprovalLedger } from "../approvals/ApprovalLedger.ts";
import type { ApprovalPayloadState } from "../brain/CairnDocs.ts";
import { ExecutorLink } from "./ExecutorLink.ts";
import type { ExecutorCallError } from "./ExecutorLink.ts";
import {
  callOutcome,
  executeOutcome,
  failed,
  INTERRUPTED,
  matchOutcome,
  outcomeOf,
  REFUSED,
  RERUN_AFTER_START,
} from "./ExecutorReply.ts";
import type {
  ExecutorReply,
  JsonObject,
  ToolOutcome,
} from "./ExecutorReply.ts";

const APPROVAL_TTL = Duration.hours(24);

const REFUSE_WAIT = Duration.seconds(5);

const MAX_ROUNDS = 64;

export interface GatedRequest {
  readonly kind: "call" | "execute";
  readonly request: JsonObject;
  readonly summary: string;
  readonly payload: Option.Option<ApprovalPayloadState>;
  readonly acceptedBy: Option.Option<RuntimeMode>;
}

const refusalText = (accepted: boolean) => (accepted ? INTERRUPTED : REFUSED);

const callFailure = (error: ExecutorCallError, accepted: boolean) => {
  if (error.reason === "sign_in_required") {
    return failed(
      `${error.message} Tell the user; they connect Executor from Cairn's settings.`
    );
  }

  if (!error.sent) {
    return failed(
      accepted
        ? `${error.message} The approved call was not sent again, and Executor will let it expire.`
        : `${error.message} Nothing ran.`
    );
  }

  return failed(`${INTERRUPTED} (${error.message})`);
};

export const gatedCall = Effect.fn("GatedCall.run")(function* (
  ledger: ApprovalLedger,
  gated: GatedRequest
) {
  const link = yield* ExecutorLink;
  const format = gated.kind === "call" ? callOutcome : executeOutcome;
  const unanswered = yield* Ref.make(Option.none<string>());

  const refuse = (requestId: string, action: "decline" | "cancel") =>
    link
      .call("resume", { requestId, response: { action } })
      .pipe(Effect.timeout(REFUSE_WAIT), Effect.ignore);

  const step = (
    reply: ExecutorReply,
    accepted: boolean,
    round: number
  ): Effect.Effect<ToolOutcome> => {
    if (round >= MAX_ROUNDS) {
      return Effect.succeed(
        failed(
          `The program asked Executor for more than ${MAX_ROUNDS} approvals, so Cairn stopped answering. ${INTERRUPTED}`
        )
      );
    }

    if (Option.isNone(reply.structured)) {
      const text =
        reply.text === "" ? "Executor refused the request." : reply.text;

      return Effect.succeed(failed(`${text} ${refusalText(accepted)}`));
    }

    return matchOutcome(outcomeOf(reply.structured.value), {
      Completed: ({ value }) =>
        Effect.succeed(
          reply.images.length === 0
            ? format(value)
            : { ...format(value), images: reply.images }
        ),
      ApprovalRequired: ({ requestId }) =>
        Effect.gen(function* () {
          yield* ledger
            .noteExecutorRequest(requestId)
            .pipe(
              Effect.catchTag("ApprovalLedgerError", (error) =>
                refuse(requestId, "decline").pipe(
                  Effect.andThen(Effect.fail(error))
                )
              )
            );

          yield* Ref.set(unanswered, Option.some(requestId));

          const resumed = yield* link
            .call("resume", { requestId, response: { action: "accept" } })
            .pipe(
              Effect.result,
              Effect.ensuring(Ref.set(unanswered, Option.none()))
            );

          if (Result.isFailure(resumed)) {
            return callFailure(resumed.failure, true);
          }

          return yield* step(resumed.success, true, round + 1);
        }).pipe(
          Effect.catchTag("ApprovalLedgerError", (ledgerFailure) =>
            Effect.succeed(
              failed(`${ledgerFailure.message} ${refusalText(accepted)}`)
            )
          )
        ),
      InputRequired: ({ requestId, name }) =>
        refuse(requestId, "cancel").pipe(
          Effect.as(
            failed(
              `${name} asked for input with a form, and Cairn can't answer tool input forms yet, so it was cancelled. It may have done some work before it asked. ${INTERRUPTED}`
            )
          )
        ),
      Unavailable: ({ reason, message }) => {
        const detail = message === "" ? "" : ` ${message}`;

        if (!accepted) {
          return Effect.succeed(
            failed(
              `Executor no longer has this request (${reason}).${detail} ${refusalText(false)}`
            )
          );
        }

        const neverRan =
          gated.kind === "call" &&
          (reason === "expired" || reason === "not-found");

        return Effect.succeed(
          failed(
            neverRan
              ? `Executor no longer had the request when Cairn accepted it (${reason}), so the call did not run. It is not retried.`
              : `Executor no longer has this request (${reason}).${detail} ${INTERRUPTED}`
          )
        );
      },
      Other: ({ status }) => {
        const refused =
          !accepted && (status === "busy" || status === "capacity-exceeded");

        return Effect.succeed(
          failed(
            `Executor answered ${status}. ${refused ? REFUSED : INTERRUPTED}`
          )
        );
      },
    });
  };

  const drive = link.call(gated.kind, gated.request).pipe(
    Effect.matchEffect({
      onFailure: (failure) => Effect.succeed(callFailure(failure, false)),
      onSuccess: (reply) => step(reply, false, 0),
    })
  );

  const sandwich = Effect.gen(function* () {
    const record = yield* ledger.ask({
      tool: `executor_${gated.kind}`,
      kind: "executor-call",
      summary: gated.summary,
      ttlMillis: Duration.toMillis(APPROVAL_TTL),
      payload: gated.payload,
      acceptedBy: gated.acceptedBy,
    });

    const settlement =
      record.status === "pending"
        ? yield* ledger.awaitSettlement
        : settlementOf(record);

    if (settlement.status !== "accepted") {
      return failed(
        `Cairn's approval for this call was ${settlementText(settlement)}, so nothing was sent to Executor.`
      );
    }

    const prior = yield* ledger.begin;

    if (Option.isSome(prior)) {
      yield* ledger.finish;

      return failed(RERUN_AFTER_START);
    }

    const outcome = yield* drive;

    yield* ledger.finish.pipe(
      Effect.catchTag("ApprovalLedgerError", (error) =>
        Effect.logWarning(
          "an Executor call ran but its approval was not marked done"
        ).pipe(
          Effect.annotateLogs({
            event: "executor_finish_unrecorded",
            approvalId: error.approvalId,
            cause: error.message,
          })
        )
      )
    );

    return outcome;
  });

  return yield* sandwich.pipe(
    Effect.catchTag("ApprovalLedgerError", (error) =>
      Effect.succeed(failed(error.message))
    ),
    Effect.onInterrupt(() =>
      Ref.get(unanswered).pipe(
        Effect.flatMap((requestId) =>
          Option.match(requestId, {
            onNone: () => Effect.void,
            onSome: (id) => refuse(id, "decline"),
          })
        )
      )
    )
  );
});
