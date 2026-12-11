import { Approval, RequestApproval } from "@cairn/domain/aggregates/Approval";
import { Settings } from "@cairn/domain/aggregates/Settings";
import { Thread } from "@cairn/domain/aggregates/Thread";
import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import { ProposeWorkflow, Workflow } from "@cairn/domain/aggregates/Workflow";
import { BRAIN_KEY } from "@cairn/domain/Ids";
import type { RunId, ThreadId } from "@cairn/domain/Ids";
import { ModelCatalogPort } from "@cairn/domain/Ports";
import type {
  Budget,
  CallSite,
  EnvelopeModel,
  ModelSpec,
} from "@cairn/domain/Types";
import { WorkflowStepsView } from "@cairn/domain/views/WorkflowStepsView";
import type { DryRunSite } from "@cairn/harness/codemode/WorkflowDryRun";
import {
  DEFAULT_MAX_NODES,
  PLAN_MAX_NODES,
  WorkflowProposalRefused,
  WorkflowProposer,
  WorkflowsUnavailable,
} from "@cairn/harness/codemode/WorkflowPlanTool";
import type { WorkflowProposal } from "@cairn/harness/codemode/WorkflowPlanTool";
import { Duration, Effect, Layer, Option, Schedule } from "effect";

import { DomainAccess } from "../model/DomainAccess.ts";
import { approvalCommandId } from "./ApprovalRequesterLive.ts";

export const RUN_CATCH_UP = Duration.seconds(5);

const RUN_CATCH_UP_POLL = Schedule.spaced(Duration.millis(50));

export const proposeCommandId = (proposal: WorkflowProposal): string =>
  `propose:${proposal.workflowId}`;

interface LiveRun {
  readonly thread: ThreadRecord;
  readonly runId: RunId;
}

const liveRunOf = (
  thread: Option.Option<ThreadRecord>
): Option.Option<LiveRun> =>
  Option.flatMap(
    Option.filter(thread, (found) => found.run.activity === "working"),
    (found) =>
      Option.map(found.run.runId, (runId) => ({ thread: found, runId }))
  );

export const budgetOf = (
  proposal: WorkflowProposal,
  fallback: Budget
): Budget => ({
  maxListMicros: Option.orElse(
    proposal.maxListMicros,
    () => fallback.maxListMicros
  ),
  maxTokens: Option.orElse(proposal.maxTokens, () => fallback.maxTokens),
  warnPercent: fallback.warnPercent,
});

export const callSiteOf =
  (models: ReadonlyArray<EnvelopeModel>) =>
  (site: DryRunSite): CallSite => {
    const model = Option.orElse(site.model, () =>
      Option.fromUndefinedOr(models[0]?.spec)
    );

    return {
      line: site.line,
      column: site.column,
      model,
      label: site.label,
      phase: site.phase,
      schemaName: Option.none(),
      write: Option.exists(model, (spec) =>
        models.some((granted) => granted.spec === spec && granted.write)
      ),
      maxCount: site.bounded ? Option.some(site.runs) : Option.none(),
    };
  };

export const nodeCapOf = (proposal: WorkflowProposal): number =>
  Option.getOrElse(
    Option.filter(proposal.maxNodes, (cap) => cap > 0),
    () =>
      proposal.unbounded
        ? DEFAULT_MAX_NODES
        : Math.min(
            PLAN_MAX_NODES,
            Math.max(DEFAULT_MAX_NODES, proposal.nodeCount)
          )
  );

const refused = (
  proposal: WorkflowProposal,
  reason: WorkflowProposalRefused["reason"],
  message: string
) =>
  new WorkflowProposalRefused({
    workflowId: proposal.workflowId,
    reason,
    message,
  });

const unavailable =
  (operation: WorkflowsUnavailable["operation"], retryable: boolean) =>
  (cause: unknown) =>
    Effect.logWarning("a workflow operation could not finish", cause).pipe(
      Effect.annotateLogs({ operation }),
      Effect.andThen(
        Effect.fail(new WorkflowsUnavailable({ operation, retryable, cause }))
      )
    );

export const WorkflowProposerLive = Layer.effect(
  WorkflowProposer,
  Effect.gen(function* () {
    const access = yield* DomainAccess;
    const catalog = yield* ModelCatalogPort;

    const threadRecord = (threadId: ThreadId) =>
      access.run(
        Effect.gen(function* () {
          const threads = yield* Thread;
          const state = yield* threads.get(threadId);

          return state._tag === "Thread"
            ? Option.some(state)
            : Option.none<ThreadRecord>();
        })
      );

    const brainSettings = access.run(
      Effect.gen(function* () {
        const settings = yield* Settings;

        return yield* settings.get(BRAIN_KEY);
      })
    );

    const caughtUp = (threadId: ThreadId) =>
      threadRecord(threadId).pipe(
        Effect.map(liveRunOf),
        Effect.repeat({
          until: Option.isSome,
          schedule: RUN_CATCH_UP_POLL,
        }),
        Effect.timeoutOption(RUN_CATCH_UP),
        Effect.map(Option.flatten)
      );

    const checkModel = Effect.fn("WorkflowProposer.checkModel")(function* (
      proposal: WorkflowProposal,
      spec: ModelSpec
    ) {
      const availability = yield* catalog.check(spec);

      return yield* availability._tag === "Unavailable"
        ? Effect.fail(
            refused(
              proposal,
              "model_unavailable",
              `The model ${spec} cannot run a node now (${availability.reason}). Call models and name one it lists, or leave models out to run on this thread's model.`
            )
          )
        : Effect.void;
    });

    const modelsOf = Effect.fn("WorkflowProposer.modelsOf")(function* (
      proposal: WorkflowProposal,
      thread: ThreadRecord,
      lastUsed: Option.Option<ModelSpec>
    ) {
      if (proposal.models.length > 0) {
        yield* Effect.forEach(
          proposal.models,
          (model) => checkModel(proposal, model.spec),
          { discard: true }
        );

        return proposal.models;
      }

      const own = Option.orElse(thread.model, () => lastUsed);

      if (Option.isNone(own)) {
        return yield* refused(
          proposal,
          "no_model",
          "This thread names no model for the nodes to run on. Name one in models, as the models tool lists it."
        );
      }

      return [{ spec: own.value, write: true }] satisfies Array<EnvelopeModel>;
    });

    const proposeChecked = Effect.fn("WorkflowProposer.proposeChecked")(
      function* (proposal: WorkflowProposal) {
        const { thread, runId } = yield* caughtUp(proposal.threadId).pipe(
          Effect.flatMap(
            Option.match({
              onNone: () =>
                Effect.fail(
                  refused(
                    proposal,
                    "no_live_run",
                    "workflow_plan runs only inside a working run of this thread, and none is live."
                  )
                ),
              onSome: Effect.succeed,
            })
          )
        );
        const settings = yield* brainSettings;
        const models = yield* modelsOf(
          proposal,
          thread,
          settings.lastUsedModel
        );
        const budget = budgetOf(proposal, settings.defaultBudget);
        const maxNodes = nodeCapOf(proposal);
        const callSites = proposal.callSites.map(callSiteOf(models));

        yield* access.run(
          Effect.gen(function* () {
            const workflows = yield* Workflow;
            const approvals = yield* Approval;

            yield* workflows
              .send(
                new ProposeWorkflow({
                  workflowId: proposal.workflowId,
                  threadId: proposal.threadId,
                  origin: thread.origin,
                  launchRunId: runId,
                  approvalId: proposal.approvalId,
                  name: proposal.name,
                  description: proposal.description,
                  args: proposal.args,
                  envelope: {
                    scriptHash: proposal.scriptHash,
                    models,
                    modes: [thread.permissions.mode],
                    maxNodes,
                    budget,
                  },
                  callSites,
                  phases: [],
                }),
                { commandId: proposeCommandId(proposal) }
              )
              .pipe(
                Effect.catchTag("WorkflowExists", () =>
                  Effect.logDebug("workflow already proposed")
                )
              );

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
                    _tag: "workflow_launch",
                    workflowId: proposal.workflowId,
                    scriptHash: proposal.scriptHash,
                    nodeCount: proposal.nodeCount,
                    budget,
                    plan: Option.some({
                      name: proposal.name,
                      description: proposal.description,
                      callSites,
                      unbounded: proposal.unbounded,
                      estimate: proposal.estimate,
                      nodeCap: maxNodes,
                      models,
                      args: proposal.args,
                    }),
                  },
                }),
                { commandId: approvalCommandId(proposal) }
              )
              .pipe(
                Effect.catchTag("ApprovalExists", () =>
                  Effect.logDebug("launch approval already requested")
                )
              );
          })
        );

        yield* Effect.logInfo("workflow.proposed").pipe(
          Effect.annotateLogs({
            threadId: proposal.threadId,
            workflowId: proposal.workflowId,
            approvalId: proposal.approvalId,
            runId,
          })
        );
      }
    );

    const propose = (proposal: WorkflowProposal) =>
      proposeChecked(proposal).pipe(
        Effect.tapErrorTag("WorkflowProposalRefused", (refusal) =>
          Effect.logInfo("workflow.proposal_refused").pipe(
            Effect.annotateLogs({
              threadId: proposal.threadId,
              workflowId: proposal.workflowId,
              reason: refusal.reason,
            })
          )
        ),
        Effect.catchTags({
          CommandIdReused: unavailable("propose", false),
          InvalidRoute: unavailable("propose", false),
        }),
        Effect.catchDefect(unavailable("propose", false))
      );

    const status = (threadId: ThreadId) =>
      access
        .run(
          Effect.gen(function* () {
            const steps = yield* WorkflowStepsView;
            const found = yield* steps.get(Thread.ref(threadId));

            return Option.match(found, {
              onNone: () => [],
              onSome: (view) => view.workflows,
            });
          })
        )
        .pipe(
          Effect.catchTag("ConsistencyTimeout", unavailable("status", true)),
          Effect.catchDefect(unavailable("status", false))
        );

    return WorkflowProposer.of({ propose, status });
  })
);
