import { Thread } from "@cairn/domain/aggregates/Thread";
import {
  AddPhase,
  BeginWorkflow,
  FinishWorkflow,
  Workflow,
} from "@cairn/domain/aggregates/Workflow";
import type {
  WorkflowEnd,
  WorkflowPartialReason,
  WorkflowRecord,
  WorkflowState,
} from "@cairn/domain/aggregates/Workflow";
import type { ThreadId, WorkflowId } from "@cairn/domain/Ids";
import { stopThreadsAsSystem } from "@cairn/domain/policies/StopThreads";
import { Title } from "@cairn/domain/Types";
import {
  isUnstarted,
  launchRunKey,
  LaunchRunWorkflowsView,
} from "@cairn/domain/views/LaunchRunWorkflowsView";
import { WorkflowIndexView } from "@cairn/domain/views/WorkflowIndexView";
import {
  WorkflowGatePort,
  WorkflowNodes,
} from "@cairn/harness/codemode/Codemode";
import type {
  ApprovedLaunch,
  NodeCall,
  NodeOutcome,
} from "@cairn/harness/codemode/Codemode";
import {
  Duration,
  Effect,
  Layer,
  Option,
  Predicate,
  Schedule,
  Schema,
} from "effect";

import { DomainAccess } from "../model/DomainAccess.ts";
import { makeAgentNode, verifyOutcome } from "./WorkflowAgentNode.ts";
import { makeAskNode } from "./WorkflowAskNode.ts";

export const SUPPORTED_NODES: ReadonlyArray<string> = [
  "agent",
  "verify",
  "approve",
  "phase",
  "log",
  "budget",
  "ask",
];

export const GATE_CATCH_UP = Duration.seconds(3);

const GATE_CATCH_UP_POLL = Schedule.spaced(Duration.millis(50));

const decodeTitle = Schema.decodeUnknownOption(Title);

const refused = (reason: string): NodeOutcome => ({
  status: "refused",
  value: null,
  reason,
});

const ok = (value: Schema.Json): NodeOutcome => ({
  status: "ok",
  value,
  reason: null,
});

const titleOf = (args: Schema.Json): Option.Option<Title> => {
  if (Predicate.isString(args)) {
    return decodeTitle(args);
  }

  return Predicate.isObject(args) && !Array.isArray(args) && "title" in args
    ? decodeTitle(args.title)
    : Option.none();
};

const workflowOf = (workflowId: WorkflowId) =>
  Effect.gen(function* () {
    const workflows = yield* WorkflowIndexView;
    const found = yield* workflows.get(Workflow.ref(workflowId));

    return Option.filter(
      found,
      (state): state is WorkflowRecord => state._tag === "Workflow"
    );
  });

const partialReasonOf = (
  end: WorkflowEnd
): Option.Option<WorkflowPartialReason> => {
  switch (end) {
    case "finished": {
      return Option.none();
    }
    case "failed": {
      return Option.some("script_error");
    }
    case "stopped": {
      return Option.some("stopped");
    }
    default: {
      return end satisfies never;
    }
  }
};

const unsettledNodeChildren = (
  workflow: WorkflowState
): ReadonlyArray<ThreadId> =>
  workflow._tag === "Workflow"
    ? workflow.nodes
        .filter(
          (node) =>
            node.status !== "done" &&
            node.status !== "failed" &&
            node.status !== "refused"
        )
        .flatMap((node) => Option.toArray(node.childThreadId))
    : [];

export const approvedLaunchOf = (
  workflow: WorkflowRecord,
  workflowId: WorkflowId
): ApprovedLaunch => ({
  workflowId,
  scriptHash: workflow.envelope.scriptHash,
  args: Option.getOrNull(workflow.args),
  budgetTokens: workflow.budget.maxTokens,
  sample: workflow.runOnOne ? Option.some(1) : Option.none(),
});

export const WorkflowGatePortLive = Layer.effect(
  WorkflowGatePort,
  Effect.gen(function* () {
    const access = yield* DomainAccess;

    const launchOnce = (threadId: ThreadId) =>
      access
        .run(
          Effect.gen(function* () {
            const threads = yield* Thread;
            const workflows = yield* Workflow;
            const launches = yield* LaunchRunWorkflowsView;
            const thread = yield* threads.get(threadId);

            if (thread._tag !== "Thread") {
              return Option.none<ApprovedLaunch>();
            }

            const { runId } = thread.run;

            if (Option.isNone(runId)) {
              return Option.none<ApprovedLaunch>();
            }

            const run = yield* launches.get(
              launchRunKey(threadId, runId.value)
            );
            const unstarted = Option.match(run, {
              onNone: () => [],
              onSome: (view) => view.workflows.filter(isUnstarted),
            });

            for (const listed of unstarted) {
              const state = yield* workflows.get(listed.workflowId);

              if (
                state._tag === "Workflow" &&
                state.status === "approved" &&
                state.launchRunId === runId.value
              ) {
                return Option.some(approvedLaunchOf(state, listed.workflowId));
              }
            }

            return Option.none<ApprovedLaunch>();
          })
        )
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning(
              "could not read the approved workflow",
              cause
            ).pipe(Effect.as(Option.none<ApprovedLaunch>()))
          )
        );

    const approvedLaunch = (threadId: ThreadId) =>
      launchOnce(threadId).pipe(
        Effect.repeat({ until: Option.isSome, schedule: GATE_CATCH_UP_POLL }),
        Effect.timeoutOption(GATE_CATCH_UP),
        Effect.map(Option.flatten)
      );

    const bind = (
      workflowId: WorkflowId,
      conversationId: number,
      taskId: number
    ) =>
      access
        .run(
          Effect.gen(function* () {
            const workflows = yield* Workflow;
            const record = yield* workflowOf(workflowId);

            if (Option.isNone(record)) {
              return;
            }

            yield* workflows.send(
              new BeginWorkflow({
                workflowId,
                runId: record.value.launchRunId,
                scriptHash: record.value.envelope.scriptHash,
              }),
              { commandId: `begin:${workflowId}` }
            );
          })
        )
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("could not begin the workflow", cause).pipe(
              Effect.annotateLogs({ workflowId, conversationId, taskId })
            )
          )
        );

    const finish = Effect.fn("WorkflowGatePort.finish")(
      function* (workflowId: WorkflowId, end: WorkflowEnd) {
        const stopped = yield* access.run(
          Effect.gen(function* () {
            const workflows = yield* Workflow;
            const threads = yield* Thread;

            yield* workflows.send(
              new FinishWorkflow({
                workflowId,
                status: end,
                partialReason: partialReasonOf(end),
              }),
              { commandId: `finish:${workflowId}` }
            );

            if (end !== "stopped") {
              return [];
            }

            const workflow = yield* workflows.get(workflowId);
            const live = yield* Effect.filter(
              unsettledNodeChildren(workflow),
              (childId) =>
                Effect.map(
                  threads.get(childId),
                  (child) => child._tag === "Thread" && !child.stopRequested
                )
            );

            yield* stopThreadsAsSystem(threads, "WorkflowGatePort")(live);

            return live;
          })
        );

        yield* Effect.logInfo("workflow.script_ended").pipe(
          Effect.annotateLogs({
            workflowId,
            end,
            stoppedNodes: stopped.length,
          })
        );
      },
      (effect, workflowId, end) =>
        effect.pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("could not finish the workflow", cause).pipe(
              Effect.annotateLogs({ workflowId, end })
            )
          )
        )
    );

    return WorkflowGatePort.of({ approvedLaunch, bind, finish });
  })
);

export const WorkflowNodesLive = Layer.effect(
  WorkflowNodes,
  Effect.gen(function* () {
    const access = yield* DomainAccess;
    const agent = yield* makeAgentNode;
    const ask = yield* makeAskNode;

    const phase = (call: NodeCall) =>
      Option.match(titleOf(call.args), {
        onNone: () =>
          Effect.succeed(
            refused("phase takes a title of 1 to 200 characters.")
          ),
        onSome: (title) =>
          access
            .run(
              Effect.gen(function* () {
                const workflows = yield* Workflow;

                yield* workflows.send(
                  new AddPhase({ workflowId: call.workflowId, title }),
                  {
                    commandId: `phase:${call.workflowId}:${call.taskId}:${title}`,
                  }
                );

                return ok({ phase: title });
              })
            )
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("could not add a workflow phase", cause).pipe(
                  Effect.as<NodeOutcome>({
                    status: "failed",
                    value: null,
                    reason: "The phase could not be recorded.",
                  })
                )
              )
            ),
      });

    const budget = (call: NodeCall) =>
      access.run(workflowOf(call.workflowId)).pipe(
        Effect.map(
          Option.match({
            onNone: () => refused("The workflow is not known to this brain."),
            onSome: (record) =>
              ok({
                spent: record.spent.tokens,
                remaining: Option.match(record.budget.maxTokens, {
                  onNone: () => null,
                  onSome: (max) => Math.max(0, max - record.spent.tokens),
                }),
              }),
          })
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning("could not read the workflow budget", cause).pipe(
            Effect.as(refused("The workflow budget could not be read."))
          )
        )
      );

    const run = (call: NodeCall): Effect.Effect<NodeOutcome> => {
      if (call.name === "agent") {
        return agent(call);
      }

      if (call.name === "ask") {
        return ask(call);
      }

      if (call.name === "verify") {
        return Effect.succeed(verifyOutcome(call.args));
      }

      if (call.name === "approve") {
        return Effect.succeed(
          refused("approve asks the user from the workflow script's own tool.")
        );
      }

      if (call.name === "phase") {
        return phase(call);
      }

      if (call.name === "budget") {
        return budget(call);
      }

      if (call.name === "log") {
        return Effect.logInfo("workflow log").pipe(
          Effect.annotateLogs({
            workflowId: call.workflowId,
            message: JSON.stringify(call.args).slice(0, 2000),
          }),
          Effect.as(ok(null))
        );
      }

      return Effect.succeed(
        refused(
          `This brain has no ${call.name} node; it runs ${SUPPORTED_NODES.join(", ")}.`
        )
      );
    };

    return WorkflowNodes.of({ run });
  })
);
