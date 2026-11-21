// One Executor `call` or `execute` through Cairn's approval (ADR 0013, ADR 0031), the effect
// sandwich of spikes/4-approvals/brain.ts:
//
// 1. Record the approval in `cairn.approvals` (`ledger.ask`). When the thread's permission mode
//    lets the call through (full access), it is recorded accepted at once with `decidedBy` mode;
//    otherwise the call waits for the user's answer. A program (`execute`) carries its code as the
//    record's payload, so the user approves exactly what the card shows.
// 2. Mark `started` (`ledger.begin`) before anything reaches Executor. A rerun that finds the mark
//    returns "Interrupted after it started, so it may have run. Not retried." and sends nothing.
// 3. Send the call. When Executor answers `approval-required`, record its `apr_` id
//    (`ledger.noteExecutorRequest`) and answer `resume accept` at once: Cairn's approval already
//    covers this call, so Executor's prompt never meets a person. A program may pause again for
//    each nested call; each is accepted the same way, because the program was approved once, as
//    the program (ADR 0031), in every mode.
// 4. Mark `done` (`ledger.finish`) once the outcome is known. A mark that fails is logged and the
//    call's own outcome still answers: the call ran, and the record left at `started` keeps a
//    rerun from sending it again.
//
// `input-required` forms are cancelled with a clear error: Cairn has no form renderer yet. A
// failure after an accept was sent leaves the outcome unknown and is reported as "may have run",
// never retried. The boot sweep (ExecutorSweep.ts) declines every recorded `apr_` whose call never
// reached `done`.
//
// The texts and the status handling are ported from cairn-v1, apps/server/src/ExecutorTools.ts at
// 1a5cd4a (`run`), with v1's approval queue, re-ask after expiry and superseding rows replaced by
// the ledger sandwich (notes/v1.md B7).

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

/** How long a recorded approval stays answerable when it waits for the user. */
const APPROVAL_TTL = Duration.hours(24);

/** How long a best-effort decline or cancel may take before the tool reports anyway. */
const REFUSE_WAIT = Duration.seconds(5);

/** The most pauses one program may raise before Cairn stops answering them. */
const MAX_ROUNDS = 64;

/** One gated Executor request. */
export interface GatedRequest {
  readonly kind: "call" | "execute";
  /** What Executor receives: `{calls: [{path, input}]}` or `{code}`. */
  readonly request: JsonObject;
  /** One line for the approval record. */
  readonly summary: string;
  /** Frozen on the record: a program's code, so the card shows what the user approves. */
  readonly payload: Option.Option<ApprovalPayloadState>;
  /** The mode that lets the call through without asking (the record is still written). */
  readonly acceptedBy: Option.Option<RuntimeMode>;
}

/** What a failure says about the call: nothing ran before an accept, it may have run after one. */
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

/**
 * Runs one gated request to its final outcome. Never fails: every failure is an outcome the model
 * reads. Interrupting it declines a request Executor asked about and Cairn had not answered.
 */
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

  // One reply of the conversation with Executor, to its final outcome. `accepted` is true once an
  // accept was sent, after which an unknown outcome may have run.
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
      // No structured outcome: Executor refused the request, and says why.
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
          yield* ledger.noteExecutorRequest(requestId).pipe(
            Effect.catchTag("ApprovalLedgerError", (error) =>
              // The record must hold the `apr_` id before an accept is sent, so the boot sweep
              // can decline it; without it, decline now.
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
          // A later pause of a program fails after earlier accepts ran nested calls.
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

    // The call already ran (or failed) on Executor: its outcome is the answer whatever the record
    // says. A record left at `started` makes a rerun refuse, which is the safe side.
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
