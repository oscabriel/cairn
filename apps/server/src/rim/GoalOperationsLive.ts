import { Approval, RequestApproval } from "@cairn/domain/aggregates/Approval";
import { Settings } from "@cairn/domain/aggregates/Settings";
import { Thread } from "@cairn/domain/aggregates/Thread";
import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import { BRAIN_KEY } from "@cairn/domain/Ids";
import { ModelCatalogPort } from "@cairn/domain/Ports";
import type { CriterionSpec, ModelSpec } from "@cairn/domain/Types";
import {
  GoalOperations,
  GoalProposalRefused,
  GoalsUnavailable,
} from "@cairn/harness/tools/GoalTools";
import type { GoalProposal } from "@cairn/harness/tools/GoalTools";
import { Effect, Layer, Option } from "effect";

import { DomainAccess } from "../model/DomainAccess.ts";
import { approvalCommandId } from "./ApprovalRequesterLive.ts";

const THINKING_SUFFIX = /:(?:off|minimal|low|medium|high|xhigh|max)$/u;

export const modelIdOf = (spec: ModelSpec): string =>
  spec.replace(THINKING_SUFFIX, "").split("/").slice(1).join("/").toLowerCase();

export const isSameModel = (left: ModelSpec, right: ModelSpec): boolean =>
  modelIdOf(left) === modelIdOf(right);

const refused = (
  proposal: GoalProposal,
  reason: GoalProposalRefused["reason"],
  message: string
) =>
  new GoalProposalRefused({
    approvalId: proposal.approvalId,
    reason,
    message,
  });

const unavailable = (retryable: boolean) => (cause: unknown) =>
  Effect.logWarning("a goal proposal could not be recorded", cause).pipe(
    Effect.annotateLogs({ operation: "propose" }),
    Effect.andThen(
      Effect.fail(
        new GoalsUnavailable({ operation: "propose", retryable, cause })
      )
    )
  );

interface JudgeModels {
  readonly own: Option.Option<ModelSpec>;
  readonly judge: Option.Option<ModelSpec>;
}

export const GoalOperationsLive = Layer.effect(
  GoalOperations,
  Effect.gen(function* () {
    const access = yield* DomainAccess;
    const catalog = yield* ModelCatalogPort;

    const threadRecord = (proposal: GoalProposal) =>
      access.run(
        Effect.gen(function* () {
          const threads = yield* Thread;
          const state = yield* threads.get(proposal.threadId);

          return state._tag === "Thread"
            ? state
            : yield* refused(
                proposal,
                "unknown_thread",
                `This brain holds no thread ${proposal.threadId}.`
              );
        })
      );

    const brainSettings = access.run(
      Effect.gen(function* () {
        const settings = yield* Settings;

        return yield* settings.get(BRAIN_KEY);
      })
    );

    const checkAvailable = Effect.fn("GoalOperations.checkAvailable")(
      function* (
        proposal: GoalProposal,
        criterion: CriterionSpec,
        spec: ModelSpec
      ) {
        const availability = yield* catalog.check(spec);

        return yield* availability._tag === "Unavailable"
          ? Effect.fail(
              refused(
                proposal,
                "model_unavailable",
                `Criterion ${criterion.id}'s judge model ${spec} cannot run now (${availability.reason}). Call models and name one it lists.`
              )
            )
          : Effect.void;
      }
    );

    const checkModelJudge = Effect.fn("GoalOperations.checkModelJudge")(
      function* (
        proposal: GoalProposal,
        models: JudgeModels,
        criterion: CriterionSpec,
        spec: Option.Option<ModelSpec>
      ) {
        if (Option.isNone(spec)) {
          return Option.isNone(models.judge)
            ? yield* refused(
                proposal,
                "no_judge_model",
                `Criterion ${criterion.id} names no judge model, and the user has set no judge model in Settings. Name a model that is not this thread's own, as the models tool lists it.`
              )
            : yield* checkAvailable(proposal, criterion, models.judge.value);
        }

        const named = spec.value;

        return Option.exists(models.own, (own) => isSameModel(own, named))
          ? yield* refused(
              proposal,
              "own_model",
              `Criterion ${criterion.id} names ${named}, this thread's own model, so its judge would grade its own work. Name another model, or leave model out to judge on the judge model the user set in Settings.`
            )
          : yield* checkAvailable(proposal, criterion, named);
      }
    );

    const checkJudge = (
      proposal: GoalProposal,
      models: JudgeModels,
      criterion: CriterionSpec
    ) =>
      criterion.judge._tag === "model"
        ? checkModelJudge(proposal, models, criterion, criterion.judge.spec)
        : Effect.void;

    const request = (proposal: GoalProposal, thread: ThreadRecord) =>
      access.run(
        Effect.gen(function* () {
          const approvals = yield* Approval;

          yield* approvals
            .send(
              new RequestApproval({
                approvalId: proposal.approvalId,
                threadId: proposal.threadId,
                parentThreadId: Option.map(
                  thread.lineage,
                  (line) => line.parentThreadId
                ),
                rootThreadId: Option.match(thread.lineage, {
                  onNone: () => proposal.threadId,
                  onSome: (line) => line.rootThreadId,
                }),
                origin: thread.origin,
                route: "user",
                payload: {
                  _tag: "goal_criteria",
                  objective: proposal.objective,
                  criteria: proposal.criteria,
                },
              }),
              { commandId: approvalCommandId(proposal) }
            )
            .pipe(
              Effect.catchTag("ApprovalExists", () =>
                Effect.logDebug("goal proposal already requested")
              )
            );
        })
      );

    const proposeChecked = Effect.fn("GoalOperations.proposeChecked")(
      function* (proposal: GoalProposal) {
        const thread = yield* threadRecord(proposal);
        const settings = yield* brainSettings;
        const models: JudgeModels = {
          own: Option.orElse(thread.model, () => settings.lastUsedModel),
          judge: settings.judgeModel,
        };

        yield* Effect.forEach(
          proposal.criteria,
          (criterion) => checkJudge(proposal, models, criterion),
          { discard: true }
        );
        yield* request(proposal, thread);
        yield* Effect.logInfo("goal.proposed").pipe(
          Effect.annotateLogs({
            event: "goal.proposed",
            threadId: proposal.threadId,
            approvalId: proposal.approvalId,
            criteria: proposal.criteria.length,
          })
        );
      }
    );

    const propose = (proposal: GoalProposal) =>
      proposeChecked(proposal).pipe(
        Effect.tapErrorTag("GoalProposalRefused", (refusal) =>
          Effect.logInfo("goal.proposal_refused").pipe(
            Effect.annotateLogs({
              event: "goal.proposal_refused",
              threadId: proposal.threadId,
              approvalId: proposal.approvalId,
              reason: refusal.reason,
            })
          )
        ),
        Effect.catchTags({
          CommandIdReused: unavailable(false),
          InvalidRoute: unavailable(false),
        }),
        Effect.catchDefect(unavailable(false))
      );

    return GoalOperations.of({ propose });
  })
);
