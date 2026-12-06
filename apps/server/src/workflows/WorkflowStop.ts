import {
  Conflict,
  Internal,
  NotFound,
  Unavailable,
} from "@cairn/protocol/Errors";
import type { ThreadId } from "@cairn/protocol/Ids";
import type {
  WorkflowState,
  WorkflowStopInput,
  WorkflowStopNodeInput,
} from "@cairn/protocol/Workflows";
import type { Context as ChordContext } from "@earendil-works/chord/context";
import type { ConversationId, Harness } from "@earendil-works/pi-durable";
import { Context, Duration, Effect, Exit, Layer, Option } from "effect";

import { Brain } from "../brain/Brain.ts";
import type { BrainUnavailable } from "../brain/Brain.ts";
import { ThreadReceipt } from "../brain/CairnDocs.ts";
import { durable } from "../brain/Durable.ts";
import type { DurableCallError, DurableRunner } from "../brain/Durable.ts";
import { emit } from "../brain/Events.ts";
import { WorkflowsDoc } from "../brain/WorkflowsDoc.ts";
import { conversationOf, taskOf } from "../subagents/Delivery.ts";
import { isNodeEnded, isWorkflowEnded, resultRefOf } from "./WorkflowDocs.ts";

export const throwIfStopped = (signal: AbortSignal | undefined): void => {
  signal?.throwIfAborted();
};

export const untilStopped = async <A>(
  run: DurableRunner,
  signal: AbortSignal | undefined,
  work: Promise<A>
): Promise<A> => {
  if (signal === undefined) {
    return await work;
  }

  const exit = await run.promiseExit(
    Effect.promise(async () => await work),
    { signal }
  );

  throwIfStopped(signal);

  return Exit.isSuccess(exit) ? exit.value : await work;
};

export type StopOutcome =
  | { readonly kind: "not_found"; readonly resource: "workflow" | "node" }
  | { readonly kind: "not_started" }
  | { readonly kind: "ended"; readonly state: string }
  | { readonly kind: "stopped_before_start" }
  | {
      readonly kind: "aborted";
      readonly taskId: number;
      readonly result: "marked" | "terminal";
    };

export type StopHarness = Pick<Harness, "commit" | "abortTask" | "snapshot">;

type Decision =
  | { readonly kind: "done"; readonly outcome: StopOutcome }
  | { readonly kind: "abort"; readonly taskId: number };

const done = (outcome: StopOutcome): Decision => ({ kind: "done", outcome });

const settle = async (
  harness: StopHarness,
  decision: Decision,
  context: ChordContext
): Promise<StopOutcome> => {
  if (decision.kind === "done") {
    return decision.outcome;
  }

  const result = await harness.abortTask(taskOf(decision.taskId), context);

  return { kind: "aborted", taskId: decision.taskId, result };
};

export const stopWorkflowIn = async (
  harness: StopHarness,
  conversation: ConversationId,
  workflowId: string,
  now: number,
  context: ChordContext
): Promise<StopOutcome> => {
  const decision = await harness.commit(async (tx): Promise<Decision> => {
    const ledger = await tx.doc(WorkflowsDoc, conversation);
    const row = ledger.items[workflowId];

    if (row === undefined) {
      return done({ kind: "not_found", resource: "workflow" });
    }

    if (isWorkflowEnded(row.state)) {
      return done({ kind: "ended", state: row.state });
    }

    if (row.state === "proposed") {
      return done({ kind: "not_started" });
    }

    if (row.state === "running" && row.codemodeTaskId !== null) {
      return { kind: "abort", taskId: row.codemodeTaskId };
    }

    const stopped: WorkflowState = "stopped";

    row.state = stopped;
    row.outcome = { kind: "partial", reason: "stopped" };
    row.endedAt = now;
    row.result =
      row.codemodeTaskId === null ? null : resultRefOf(row.codemodeTaskId);

    await emit(tx, {
      name: "workflow.finished",
      data: {
        workflowId: row.id,
        state: row.state,
        outcome: { kind: "partial", reason: "stopped" },
      },
      at: now,
      context: Option.none(),
    });

    return done({ kind: "stopped_before_start" });
  }, context);

  return await settle(harness, decision, context);
};

export const stopNodeIn = async (
  harness: StopHarness,
  conversation: ConversationId,
  workflowId: string,
  nodeId: string,
  context: ChordContext
): Promise<StopOutcome> => {
  const decision = await harness.commit(async (tx): Promise<Decision> => {
    const ledger = await tx.doc(WorkflowsDoc, conversation);
    const row = ledger.items[workflowId];

    if (row === undefined) {
      return done({ kind: "not_found", resource: "workflow" });
    }

    const node = row.nodes[nodeId];

    if (node === undefined) {
      return done({ kind: "not_found", resource: "node" });
    }

    if (isNodeEnded(node.state) || node.nestedTaskId === null) {
      return done({ kind: "ended", state: node.state });
    }

    return { kind: "abort", taskId: node.nestedTaskId };
  }, context);

  return await settle(harness, decision, context);
};

export const STOP_ANSWER_WAIT = Duration.seconds(10);

export type StopError = Unavailable | Internal | NotFound | Conflict;

const brainDown = (failure: BrainUnavailable) =>
  new Unavailable({ message: failure.message });

const fromDurable =
  (operation: string) =>
  (failure: DurableCallError): Effect.Effect<never, Unavailable | Internal> =>
    failure.closed
      ? Effect.fail(
          new Unavailable({
            message:
              "The brain is closing, so the stop was not made. Try again in a moment.",
          })
        )
      : Effect.logError("workflow stop failed").pipe(
          Effect.annotateLogs({
            event: "workflow_stop_failed",
            operation,
            error: failure.message,
          }),
          Effect.andThen(
            Effect.fail(
              new Internal({
                message:
                  "Stopping the workflow failed inside the brain. Retry; check the brain's log (workflow_stop_failed) if it repeats.",
              })
            )
          )
        );

const answerOf = (
  outcome: StopOutcome,
  input: WorkflowStopInput | WorkflowStopNodeInput
): Effect.Effect<void, StopError> => {
  if (outcome.kind === "not_found") {
    const id =
      outcome.resource === "node" && "nodeId" in input
        ? input.nodeId
        : input.workflowId;

    return Effect.fail(
      new NotFound({
        message: `${outcome.resource === "node" ? "Node" : "Workflow"} ${id} is not in thread ${input.threadId}'s ledger.`,
        resource: outcome.resource,
        id,
      })
    );
  }

  if (outcome.kind === "not_started") {
    return Effect.fail(
      new Conflict({
        message: `Workflow ${input.workflowId} has not started: its launch is still waiting for an answer. Decline it on the launch card instead.`,
        reason: "stale_state",
      })
    );
  }

  return Effect.void;
};

export class WorkflowStops extends Context.Service<
  WorkflowStops,
  {
    stop(input: WorkflowStopInput): Effect.Effect<void, StopError>;
    stopNode(input: WorkflowStopNodeInput): Effect.Effect<void, StopError>;
  }
>()("cairn/server/workflows/WorkflowStops") {
  static readonly make = (
    harness: Effect.Effect<StopHarness, BrainUnavailable>,
    now: () => number
  ) => {
    const conversationOfThread = Effect.fn("WorkflowStops.conversation")(
      function* (open: StopHarness, threadId: ThreadId) {
        const receipt = yield* durable(
          "receipt.read",
          async (context) =>
            await open.snapshot(ThreadReceipt, threadId, context)
        ).pipe(Effect.catchTag("DurableCallError", fromDurable("receipt")));

        if (receipt === undefined || receipt.conversationId < 1) {
          return yield* new NotFound({
            message: `Thread ${threadId} does not exist in the brain.`,
            resource: "thread",
            id: threadId,
          });
        }

        return conversationOf(receipt.conversationId);
      }
    );

    const run = Effect.fn("WorkflowStops.run")(function* (
      input: WorkflowStopInput | WorkflowStopNodeInput,
      operation: string,
      stopIn: (
        open: StopHarness,
        conversation: ConversationId,
        context: ChordContext
      ) => Promise<StopOutcome>
    ) {
      const open = yield* harness.pipe(Effect.mapError(brainDown));
      const conversation = yield* conversationOfThread(open, input.threadId);

      const outcome = yield* durable(
        operation,
        async (context) => await stopIn(open, conversation, context)
      ).pipe(
        Effect.catchTag("DurableCallError", fromDurable(operation)),
        Effect.timeoutOption(STOP_ANSWER_WAIT)
      );

      if (Option.isNone(outcome)) {
        yield* Effect.logInfo("workflow stop still ending").pipe(
          Effect.annotateLogs({
            event: "workflow_stop_pending",
            threadId: input.threadId,
            workflowId: input.workflowId,
          })
        );

        return;
      }

      yield* answerOf(outcome.value, input);
    });

    return WorkflowStops.of({
      stop: (input) =>
        run(
          input,
          "workflow.stop",
          async (open, conversation, context) =>
            await stopWorkflowIn(
              open,
              conversation,
              input.workflowId,
              now(),
              context
            )
        ),
      stopNode: (input) =>
        run(
          input,
          "workflow.stopNode",
          async (open, conversation, context) =>
            await stopNodeIn(
              open,
              conversation,
              input.workflowId,
              input.nodeId,
              context
            )
        ),
    });
  };

  static readonly layer = Layer.effect(
    WorkflowStops,
    Brain.useSync((brain) =>
      WorkflowStops.make(
        Effect.map(brain.session, (session) => session.harness),
        () => brain.now()
      )
    )
  );

  static readonly layerOff = Layer.succeed(
    WorkflowStops,
    WorkflowStops.of({
      stop: (input) =>
        Effect.fail(
          new NotFound({
            message: `Workflow ${input.workflowId} is not in thread ${input.threadId}'s ledger: this brain runs no workflows.`,
            resource: "workflow",
            id: input.workflowId,
          })
        ),
      stopNode: (input) =>
        Effect.fail(
          new NotFound({
            message: `Workflow ${input.workflowId} is not in thread ${input.threadId}'s ledger: this brain runs no workflows.`,
            resource: "workflow",
            id: input.workflowId,
          })
        ),
    })
  );
}
