import type { ThreadId } from "@cairn/protocol/Ids";
import { ConversationId as ProtocolConversationId } from "@cairn/protocol/Ids";
import type { ModelRef } from "@cairn/protocol/Models";
import type {
  CriterionProposal,
  SetCriteriaInput,
} from "@cairn/protocol/Policy";
import { AgentDoc } from "@earendil-works/pi-durable";
import type { ConversationId } from "@earendil-works/pi-durable";
import { Context, Effect, Layer, Option, Result, Schema } from "effect";

import { Brain } from "../brain/Brain.ts";
import { ThreadReceipt } from "../brain/CairnDocs.ts";
import { durable } from "../brain/Durable.ts";
import type { DurableCallError } from "../brain/Durable.ts";
import { piConversationId } from "../brain/PiIds.ts";
import { ChildDoc, isLinked } from "../brain/SubagentDocs.ts";
import { ModelSpecs } from "../models/ModelSpecs.ts";
import { judgeModelRefusal, judgeSpecOf } from "./ModelJudge.ts";
import {
  BindOutcome,
  bindCriteria,
  markByUser,
  MAX_CRITERIA,
} from "./Verdicts.ts";
import type { BindInput, MarkOutcome } from "./Verdicts.ts";

export class GoalError extends Schema.TaggedError<GoalError>()("GoalError", {
  message: Schema.String,
  threadId: Schema.String,
  reason: Schema.Literals([
    "thread_not_found",
    "criterion_not_found",
    "invalid_input",
    "unavailable",
    "store_failed",
  ]),
  field: Schema.OptionFromNullOr(Schema.String),
}) {}

export interface MarkInput {
  readonly threadId: ThreadId;
  readonly criterionId: string;
  readonly ok: boolean;
  readonly note: Option.Option<string>;
}

const failure = (
  threadId: ThreadId,
  reason: GoalError["reason"],
  message: string,
  field: Option.Option<string> = Option.none()
) => new GoalError({ message, threadId, reason, field });

const storeFailed = (threadId: ThreadId) => (cause: DurableCallError) =>
  failure(
    threadId,
    cause.closed ? "unavailable" : "store_failed",
    `Changing the goal of thread ${threadId} failed: ${cause.message}. Nothing changed; retry.`
  );

export const missing = (threadId: ThreadId) =>
  failure(
    threadId,
    "thread_not_found",
    `Thread ${threadId} does not exist in the brain. Refresh and pick a thread that does.`
  );

export interface GoalThread<Key> {
  readonly key: Key;
  readonly child: boolean;
  readonly model: Option.Option<ModelRef>;
}

export interface GoalHost<Key> {
  readonly threadOf: (
    threadId: ThreadId
  ) => Effect.Effect<Option.Option<GoalThread<Key>>, GoalError>;
  readonly resolveJudge: (
    threadId: ThreadId,
    spec: string
  ) => Effect.Effect<Result.Result<ModelRef, string>, GoalError>;
  readonly bind: (
    threadId: ThreadId,
    key: Key,
    input: BindInput
  ) => Effect.Effect<BindOutcome, GoalError>;
  readonly mark: (
    input: MarkInput,
    key: Key
  ) => Effect.Effect<MarkOutcome, GoalError>;
}

export const goalBookOver = <Key>(host: GoalHost<Key>): GoalBook["Service"] => {
  const threadOf = Effect.fn("GoalBook.threadOf")(function* (
    threadId: ThreadId
  ) {
    const found = yield* host.threadOf(threadId);

    if (Option.isNone(found)) {
      return yield* missing(threadId);
    }

    if (found.value.child) {
      return yield* failure(
        threadId,
        "invalid_input",
        `Thread ${threadId} is a subagent: its parent accepts its result, so it has no goal of its own. Give the goal to the thread that owns it.`
      );
    }

    return found.value;
  });

  const checkJudge = Effect.fn("GoalBook.checkJudge")(function* (
    threadId: ThreadId,
    model: Option.Option<ModelRef>,
    proposal: CriterionProposal,
    index: number
  ) {
    const field = Option.some(`criteria[${String(index)}].judge`);

    if (proposal.judge.kind === "verification") {
      return yield* failure(
        threadId,
        "invalid_input",
        "Verification recipes arrive in phase 4. Judge this criterion by a command, by you or by a model.",
        field
      );
    }

    if (proposal.judge.kind !== "model") {
      return yield* Effect.void;
    }

    const named = judgeSpecOf(proposal.judge.spec);

    const resolved = yield* Option.match(named, {
      onNone: () =>
        Effect.succeed(
          Option.match(model, {
            onNone: () =>
              Result.fail(
                `Thread ${threadId} runs on no model a judge can use. Name the judge's model as provider/modelId.`
              ),
            onSome: (found) => Result.succeed(found),
          })
        ),
      onSome: (spec) => host.resolveJudge(threadId, spec),
    });

    if (Result.isFailure(resolved)) {
      return yield* failure(threadId, "invalid_input", resolved.failure, field);
    }

    const refusal = judgeModelRefusal(
      resolved.success,
      Option.isSome(named) ? "user" : "none",
      model
    );

    if (Option.isSome(refusal)) {
      return yield* failure(threadId, "invalid_input", refusal.value, field);
    }

    return yield* Effect.void;
  });

  const setCriteria = Effect.fn("GoalBook.setCriteria")(function* (
    input: SetCriteriaInput
  ) {
    const thread = yield* threadOf(input.threadId);

    for (const [index, proposal] of input.criteria.entries()) {
      yield* checkJudge(input.threadId, thread.model, proposal, index);
    }

    const outcome = yield* host.bind(input.threadId, thread.key, {
      objective: input.objective,
      criteria: input.criteria,
      mode: "replace",
    });

    if (BindOutcome.$is("TooMany")(outcome)) {
      return yield* failure(
        input.threadId,
        "invalid_input",
        `A goal holds at most ${String(MAX_CRITERIA)} criteria; this would hold ${String(outcome.total)}. Bind fewer.`,
        Option.some("criteria")
      );
    }

    return yield* Effect.void;
  });

  const mark = Effect.fn("GoalBook.mark")(function* (input: MarkInput) {
    const thread = yield* threadOf(input.threadId);
    const outcome = yield* host.mark(input, thread.key);

    if (outcome === "not_found") {
      return yield* failure(
        input.threadId,
        "criterion_not_found",
        `Criterion ${input.criterionId} is not on thread ${input.threadId}'s goal. Refresh the goal; it may have changed.`
      );
    }

    if (outcome === "not_user_judge") {
      return yield* failure(
        input.threadId,
        "invalid_input",
        `Criterion ${input.criterionId} is decided by its judge's run, not by hand. Ask the thread to check it.`,
        Option.some("criterionId")
      );
    }

    return outcome;
  });

  return { setCriteria, mark };
};

export class GoalBook extends Context.Service<
  GoalBook,
  {
    setCriteria(input: SetCriteriaInput): Effect.Effect<void, GoalError>;
    mark(input: MarkInput): Effect.Effect<MarkOutcome, GoalError>;
  }
>()("cairn/server/verdicts/GoalBook") {
  static readonly layerNoDeps = Layer.effect(
    GoalBook,
    Effect.gen(function* () {
      const brain = yield* Brain;
      const specs = yield* ModelSpecs;

      const sessionFor = (threadId: ThreadId) =>
        brain.session.pipe(
          Effect.mapError((down) =>
            failure(
              threadId,
              "unavailable",
              `${down.message} Nothing changed; retry once the brain is up.`
            )
          )
        );

      const threadOf = Effect.fn("GoalBook.readThread")(function* (
        threadId: ThreadId
      ) {
        const session = yield* sessionFor(threadId);

        return yield* durable("goal.read-thread", async (context) => {
          const receipt = await session.harness.snapshot(
            ThreadReceipt,
            threadId,
            context
          );

          if (receipt === undefined || receipt.conversationId < 1) {
            return Option.none<GoalThread<ConversationId>>();
          }

          const conversationId = piConversationId(
            ProtocolConversationId.make(receipt.conversationId)
          );

          const link = await session.harness.snapshot(
            ChildDoc,
            conversationId,
            context
          );

          const agent = await session.harness.snapshot(
            AgentDoc,
            conversationId,
            context
          );

          return Option.some<GoalThread<ConversationId>>({
            key: conversationId,
            child: isLinked(link),
            model: Option.fromUndefinedOr(agent?.model),
          });
        }).pipe(Effect.mapError(storeFailed(threadId)));
      });

      const resolveJudge = (
        threadId: ThreadId,
        spec: string
      ): Effect.Effect<Result.Result<ModelRef, string>, GoalError> =>
        specs.resolve(spec).pipe(
          Effect.map((resolved) => Result.succeed(resolved.model)),
          Effect.catchTags({
            ModelSpecError: (error) =>
              Effect.succeed(Result.fail(error.message)),
            ModelSpecsUnavailable: (error) =>
              Effect.fail(
                failure(
                  threadId,
                  "unavailable",
                  `${error.message} Nothing changed; retry.`
                )
              ),
          })
        );

      const bind = Effect.fn("GoalBook.bind")(function* (
        threadId: ThreadId,
        conversationId: ConversationId,
        input: BindInput
      ) {
        const session = yield* sessionFor(threadId);

        return yield* durable(
          "goal.set-criteria",
          async (context) =>
            await session.harness.commit(
              async (tx) =>
                await bindCriteria(tx, conversationId, input, brain.now()),
              context
            )
        ).pipe(Effect.mapError(storeFailed(threadId)));
      });

      const mark = Effect.fn("GoalBook.recordMark")(function* (
        input: MarkInput,
        conversationId: ConversationId
      ) {
        const session = yield* sessionFor(input.threadId);

        return yield* durable(
          "goal.mark",
          async (context) =>
            await session.harness.commit(
              async (tx) =>
                await markByUser(tx, conversationId, {
                  criterionId: input.criterionId,
                  ok: input.ok,
                  note: input.note,
                  at: brain.now(),
                }),
              context
            )
        ).pipe(Effect.mapError(storeFailed(input.threadId)));
      });

      return goalBookOver<ConversationId>({
        threadOf,
        resolveJudge,
        bind,
        mark,
      });
    })
  );

  static readonly layer = GoalBook.layerNoDeps.pipe(
    Layer.provide(ModelSpecs.layerNoDeps)
  );

  static readonly layerOff = Layer.succeed(
    GoalBook,
    GoalBook.of({
      setCriteria: (input) =>
        Effect.fail(
          failure(
            input.threadId,
            "unavailable",
            `Thread ${input.threadId} cannot take a goal: this brain holds no goals.`
          )
        ),
      mark: (input) =>
        Effect.fail(
          failure(
            input.threadId,
            "unavailable",
            `Thread ${input.threadId} cannot take a mark: this brain holds no goals.`
          )
        ),
    })
  );
}
