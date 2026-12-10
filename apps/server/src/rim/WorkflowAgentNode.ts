import { RequestLaunch, Thread } from "@cairn/domain/aggregates/Thread";
import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import {
  RecordSpend,
  ReserveNode,
  SettleNode,
  Workflow,
} from "@cairn/domain/aggregates/Workflow";
import type { WorkflowRecord } from "@cairn/domain/aggregates/Workflow";
import { asSystem } from "@cairn/domain/AsSystem";
import { NodeId, ThreadId } from "@cairn/domain/Ids";
import type { WorkflowId } from "@cairn/domain/Ids";
import { RequestId } from "@cairn/domain/Ports";
import {
  clampMode,
  DisplayText,
  isModeWithin,
  ModelSpec,
  NO_LIMIT_BUDGET,
  Title,
} from "@cairn/domain/Types";
import type { PermissionMode, Workspace } from "@cairn/domain/Types";
import { ThreadIndexView } from "@cairn/domain/views/ThreadIndexView";
import { WorkflowIndexView } from "@cairn/domain/views/WorkflowIndexView";
import type { NodeCall, NodeOutcome } from "@cairn/harness/codemode/Codemode";
import { Duration, Effect, Option, Predicate, Schedule, Schema } from "effect";

import { DomainAccess } from "../model/DomainAccess.ts";
import {
  conversationUsageOf,
  lastAssistantText,
  receiptOfUsage,
} from "./CommitFeedRim.ts";
import { HarnessAccess } from "./HarnessAccess.ts";

export const NODE_LAUNCH_TIMEOUT = Duration.minutes(2);

const LAUNCH_POLL = Schedule.spaced("100 millis");

const SYSTEM_NAME = "workflow";

const ID_PREFIX_CHARS = 100;

const AgentArgs = Schema.Struct({
  prompt: Schema.String,
  label: Schema.optional(Schema.NullOr(Schema.String)),
  phase: Schema.optional(Schema.NullOr(Schema.String)),
  model: Schema.optional(Schema.NullOr(Schema.String)),
});

type AgentArgs = typeof AgentArgs.Type;

const decodeAgentArgs = Schema.decodeUnknownOption(AgentArgs);
const decodeDisplayText = Schema.decodeUnknownOption(DisplayText);
const decodeTitle = Schema.decodeUnknownOption(Title);
const decodeModelSpec = Schema.decodeUnknownOption(ModelSpec);

const refused = (reason: string): NodeOutcome => ({
  status: "refused",
  value: null,
  reason,
});

const failed = (reason: string): NodeOutcome => ({
  status: "failed",
  value: null,
  reason,
});

export interface AgentPlan {
  readonly workflowId: WorkflowId;
  readonly nodeId: NodeId;
  readonly childThreadId: ThreadId;
  readonly parentThreadId: ThreadId;
  readonly parent: ThreadRecord;
  readonly prompt: DisplayText;
  readonly label: DisplayText;
  readonly phase: Option.Option<Title>;
  readonly model: ModelSpec;
  readonly write: boolean;
  readonly mode: PermissionMode;
}

export const nodeIdsOf = (workflowId: WorkflowId, taskId: number) => {
  const prefix = workflowId.slice(0, ID_PREFIX_CHARS);
  const task = String(Math.trunc(taskId));

  return {
    nodeId: NodeId.make(`${prefix}.n${task}`),
    childThreadId: ThreadId.make(`${prefix}.c${task}`),
  };
};

export const widestMode = (
  modes: ReadonlyArray<PermissionMode>
): Option.Option<PermissionMode> => {
  let widest = Option.none<PermissionMode>();

  for (const mode of modes) {
    if (Option.isNone(widest) || isModeWithin(widest.value, mode)) {
      widest = Option.some(mode);
    }
  }

  return widest;
};

const opened = (child: Option.Option<ThreadRecord>): boolean =>
  Option.exists(
    child,
    (thread) =>
      thread.launched ||
      thread.stopRequested ||
      thread.run.activity === "failed" ||
      thread.run.activity === "stopped"
  );

const childWorkspaceOf = (parent: ThreadRecord): Workspace =>
  parent.workspace._tag === "ScratchDir"
    ? { _tag: "ScratchDir", path: Option.none() }
    : { _tag: "ProjectCheckout", branch: Option.none(), path: Option.none() };

export const planAgentNode = (
  call: NodeCall,
  args: AgentArgs,
  workflow: WorkflowRecord,
  parent: ThreadRecord
): Option.Option<AgentPlan> | string => {
  const prompt = decodeDisplayText(args.prompt.trim());

  if (Option.isNone(prompt)) {
    return "agent takes a prompt of 1 to 4096 characters.";
  }

  const model = Option.orElse(
    Option.flatMap(Option.fromNullishOr(args.model), decodeModelSpec),
    () => Option.fromUndefinedOr(workflow.envelope.models[0]?.spec)
  );
  const ceiling = widestMode(workflow.envelope.modes);

  if (Option.isNone(model) || Option.isNone(ceiling)) {
    return "The workflow's envelope grants no model or mode to run a node with.";
  }

  const ids = nodeIdsOf(call.workflowId, call.taskId);

  return Option.some({
    workflowId: call.workflowId,
    ...ids,
    parentThreadId: workflow.threadId,
    parent,
    prompt: prompt.value,
    label: Option.getOrElse(
      Option.flatMap(Option.fromNullishOr(args.label), decodeDisplayText),
      () => DisplayText.make(prompt.value.slice(0, 200))
    ),
    phase: Option.flatMap(Option.fromNullishOr(args.phase), decodeTitle),
    model: model.value,
    write: workflow.envelope.models.some(
      (granted) => granted.spec === model.value && granted.write
    ),
    mode: clampMode(parent.permissions.mode, ceiling.value),
  });
};

export const makeAgentNode = Effect.gen(function* () {
  const access = yield* DomainAccess;
  const harnessAccess = yield* HarnessAccess;

  const read = (call: NodeCall) =>
    access.run(
      Effect.gen(function* () {
        const workflows = yield* WorkflowIndexView;
        const threads = yield* ThreadIndexView;
        const workflow = yield* workflows.get(Workflow.ref(call.workflowId));

        if (Option.isNone(workflow) || workflow.value._tag !== "Workflow") {
          return Option.none<readonly [WorkflowRecord, ThreadRecord]>();
        }

        const parent = yield* threads.get(Thread.ref(workflow.value.threadId));

        return Option.isSome(parent) && parent.value._tag === "Thread"
          ? Option.some([workflow.value, parent.value] as const)
          : Option.none<readonly [WorkflowRecord, ThreadRecord]>();
      })
    );

  const reserve = (plan: AgentPlan) =>
    access
      .run(
        Effect.gen(function* () {
          const workflows = yield* Workflow;

          yield* workflows.send(
            new ReserveNode({
              workflowId: plan.workflowId,
              nodeId: plan.nodeId,
              phase: plan.phase,
              label: plan.label,
              model: plan.model,
              write: plan.write,
              mode: plan.mode,
              briefId: Option.none(),
            }),
            { commandId: `reserve:${plan.nodeId}` }
          );
        })
      )
      .pipe(
        Effect.as(Option.none<string>()),
        Effect.catchTags({
          BudgetSpent: () =>
            Effect.succeedSome("The workflow's budget is spent."),
          EnvelopeExceeded: (error) =>
            Effect.succeedSome(
              `The node falls outside the approved envelope (${error.reason}).`
            ),
          InvalidWorkflowTransition: () =>
            Effect.succeedSome("The workflow is not running."),
          WorkflowNotFound: () =>
            Effect.succeedSome("The workflow is not known to this brain."),
        })
      );

  const settle = (
    plan: AgentPlan,
    status: "running" | "done" | "failed" | "stopped"
  ) =>
    access.run(
      Effect.gen(function* () {
        const workflows = yield* Workflow;

        yield* workflows.send(
          new SettleNode({
            workflowId: plan.workflowId,
            nodeId: plan.nodeId,
            status,
            childThreadId: Option.some(plan.childThreadId),
          }),
          { commandId: `settle:${plan.nodeId}:${status}` }
        );
      })
    );

  const launch = (plan: AgentPlan) =>
    access.run(
      Effect.gen(function* () {
        const threads = yield* Thread;
        const root = Option.match(plan.parent.lineage, {
          onNone: () => plan.parentThreadId,
          onSome: (lineage) => lineage.rootThreadId,
        });

        yield* threads
          .send(
            new RequestLaunch({
              threadId: plan.childThreadId,
              projectId: plan.parent.projectId,
              lineage: Option.some({
                parentThreadId: plan.parentThreadId,
                rootThreadId: root,
                relation: "workflow_node",
              }),
              launch: {
                title: decodeTitle(plan.label.slice(0, 200)),
                model: Option.some(plan.model),
                workspace: childWorkspaceOf(plan.parent),
                modeCeiling: plan.mode,
                permissions: { mode: plan.mode, allow: [] },
                budget: NO_LIMIT_BUDGET,
              },
              initialPrompt: Option.none(),
              doneWhen: Option.none(),
            }),
            { commandId: `launch:${plan.nodeId}` }
          )
          .pipe(
            asSystem(SYSTEM_NAME),
            Effect.asVoid,
            Effect.catchTag("ThreadExists", () =>
              Effect.logDebug("the node's thread already exists")
            )
          );
      })
    );

  const childState = (plan: AgentPlan) =>
    access.run(
      Effect.gen(function* () {
        const threads = yield* ThreadIndexView;
        const child = yield* threads.get(Thread.ref(plan.childThreadId));

        return Option.filter(
          child,
          (state): state is ThreadRecord => state._tag === "Thread"
        );
      })
    );

  const awaitOpen = (plan: AgentPlan) =>
    childState(plan).pipe(
      Effect.repeat({ until: opened, schedule: LAUNCH_POLL }),
      Effect.andThen(childState(plan)),
      Effect.timeoutOption(NODE_LAUNCH_TIMEOUT),
      Effect.map(Option.flatten)
    );

  const recordSpend = (plan: AgentPlan) =>
    Effect.gen(function* () {
      const harness = yield* harnessAccess.harness;
      const entries = yield* harness.readEntries(plan.childThreadId);
      const receipt = receiptOfUsage(conversationUsageOf(entries));

      yield* access.run(
        Effect.gen(function* () {
          const workflows = yield* Workflow;

          yield* workflows.send(
            new RecordSpend({
              workflowId: plan.workflowId,
              nodeId: plan.nodeId,
              receipt,
            }),
            { commandId: `spend:${plan.nodeId}` }
          );
        })
      );

      return lastAssistantText(entries);
    });

  const converse = (plan: AgentPlan) =>
    Effect.gen(function* () {
      const harness = yield* harnessAccess.harness;

      yield* harness.waitForIdle(plan.childThreadId);

      const submitted = yield* harness.submitTurn({
        threadId: plan.childThreadId,
        requestId: RequestId.make(`node:${plan.nodeId}:prompt`),
        kind: "follow_up",
        inputKind: "brain",
        text: Option.some(plan.prompt),
        attachments: [],
      });
      const settled = yield* Option.match(submitted.submissionId, {
        onNone: () => Effect.succeedNone,
        onSome: (id) => harness.awaitSubmission(id),
      });

      yield* harness.waitForIdle(plan.childThreadId);

      return Option.exists(settled, (record) => record.status === "done");
    });

  const finish = (plan: AgentPlan, answered: boolean) =>
    Effect.gen(function* () {
      const answer = yield* recordSpend(plan);
      const child = yield* childState(plan);
      const stopped = Option.exists(child, (thread) => thread.stopRequested);

      if (stopped) {
        yield* settle(plan, "stopped");

        return failed("The node's thread was stopped.");
      }

      if (!answered || Option.isNone(answer)) {
        yield* settle(plan, "failed");

        return failed("The node's thread gave no answer.");
      }

      yield* settle(plan, "done");

      return {
        status: "ok",
        value: answer.value,
        reason: null,
      } satisfies NodeOutcome;
    });

  const execute = (plan: AgentPlan) =>
    Effect.gen(function* () {
      const refusal = yield* reserve(plan);

      if (Option.isSome(refusal)) {
        return refused(refusal.value);
      }

      yield* launch(plan);
      yield* settle(plan, "running");

      const child = yield* awaitOpen(plan);

      if (Option.isNone(child) || !child.value.launched) {
        yield* settle(plan, "failed");

        return failed("The node's thread did not open.");
      }

      if (child.value.stopRequested) {
        yield* settle(plan, "stopped");

        return failed("The node's thread was stopped.");
      }

      const answered = yield* converse(plan);

      return yield* finish(plan, answered);
    }).pipe(
      Effect.onInterrupt(() =>
        settle(plan, "stopped").pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("could not settle an interrupted node", cause)
          )
        )
      )
    );

  const run = (call: NodeCall): Effect.Effect<NodeOutcome> =>
    Effect.gen(function* () {
      const args = decodeAgentArgs(call.args);

      if (Option.isNone(args)) {
        return refused(
          "agent takes a prompt and optional label, phase, model."
        );
      }

      const found = yield* read(call);

      if (Option.isNone(found)) {
        return refused(
          "The workflow or its thread is not known to this brain."
        );
      }

      const [workflow, parent] = found.value;
      const plan = planAgentNode(call, args.value, workflow, parent);

      if (typeof plan === "string") {
        return refused(plan);
      }

      return Option.isNone(plan)
        ? refused("The node could not be planned.")
        : yield* execute(plan.value);
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("the agent node failed", cause).pipe(
          Effect.annotateLogs({ workflowId: call.workflowId }),
          Effect.as(failed("The node could not run."))
        )
      )
    );

  return run;
});

const VerifyArgs = Schema.Struct({
  result: Schema.optional(Schema.NullOr(Schema.Json)),
});

const decodeVerifyArgs = Schema.decodeUnknownOption(VerifyArgs);

const isEmptyResult = (result: Schema.Json): boolean =>
  Predicate.isString(result) && result.trim().length === 0;

export const verifyOutcome = (args: Schema.Json): NodeOutcome => {
  const result = Option.flatMap(decodeVerifyArgs(args), (decoded) =>
    Option.fromNullishOr(decoded.result)
  );
  const empty = Option.isNone(result) || isEmptyResult(result.value);

  return {
    status: "ok",
    value: empty
      ? { verdict: "failed", reason: "The node gave no result to check." }
      : {
          verdict: "unverified",
          reason:
            "This brain records the claim but has no verifier to check it.",
        },
    reason: null,
  };
};
