import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import type { WorkflowNode } from "@cairn/domain/aggregates/Workflow";
import { NodeId, ThreadId, WorkflowId } from "@cairn/domain/Ids";
import type { RelationToParent } from "@cairn/domain/Types";
import type { WorkflowStep } from "@cairn/domain/views/WorkflowStepsView";
import { Match, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, UiSchema } from "effect/ui";
import type { View } from "effect/ui";
import { Html } from "effect/ui/html";

import { StatusBadge } from "../../kit/Badge.ts";
import type { Status } from "../../kit/Badge.ts";
import { Button, buttonDefaults } from "../../kit/Button.ts";
import { TYPE, WEIGHT_MEDIUM, WEIGHT_STRONG } from "../../kit/Classes.ts";
import { CairnUi } from "../../queries/CairnUi.ts";
import { commandFailureText, spentText, titleOr } from "../Describe.ts";

export const StopTarget = UiSchema.TaggedEnum({
  Thread: {},
  Workflow: { workflowId: WorkflowId },
  Node: { workflowId: WorkflowId, nodeId: NodeId },
});

export type StopTarget = typeof StopTarget.Type;

export const WorkPanelMessage = UiSchema.TaggedEnum({
  AskedStop: { target: StopTarget },
  CancelledStop: {},
  ConfirmedStop: {},
  SucceededStop: {},
  FailedStop: { reason: Schema.String },
  ClickedThread: { threadId: ThreadId },
});

export type WorkPanelMessage = typeof WorkPanelMessage.Type;

export const WorkPanelEvents = UiSchema.TaggedEnum({
  OpenedThread: { threadId: ThreadId },
});

export const WorkPanelProps = Schema.Struct({ threadId: ThreadId });

export const WorkPanelModel = Schema.Struct({
  confirming: Schema.Option(StopTarget),
  error: Schema.Option(Schema.String),
});

export type WorkPanelModel = typeof WorkPanelModel.Type;

const WorkPanelDef = Html.component({
  name: "WorkPanel",
  props: WorkPanelProps,
  model: WorkPanelModel,
  message: WorkPanelMessage,
  events: WorkPanelEvents,
  queries: {
    steps: {
      query: CairnUi.WorkflowStepsView,
      args: ({ props }) => ({ key: props.threadId }),
    },
    detail: {
      query: CairnUi.ThreadDetailView,
      args: ({ props }) => ({ key: props.threadId }),
    },
  },
});

const stopped = {
  onSuccess: () => WorkPanelMessage.SucceededStop(),
  onFailure: (failure: Parameters<typeof commandFailureText>[0]) =>
    WorkPanelMessage.FailedStop({ reason: commandFailureText(failure) }),
};

const handleConfirmed = WorkPanelDef.update("ConfirmedStop", ($) => {
  if (Option.isNone($.model.confirming)) {
    return $.model;
  }

  const next = $.evolve({ confirming: Option.none(), error: Option.none() });

  return Match.valueTags($.model.confirming.value, {
    Thread: () =>
      next.run(
        CairnUi.RequestStop.make({
          input: { threadId: $.props.threadId, subagents: "stop" },
        }).pipe(Command.match(stopped))
      ),
    Workflow: ({ workflowId }) =>
      next.run(
        CairnUi.StopWorkflow.make({ input: { workflowId } }).pipe(
          Command.match(stopped)
        )
      ),
    Node: ({ workflowId, nodeId }) =>
      next.run(
        CairnUi.StopNode.make({ input: { workflowId, nodeId } }).pipe(
          Command.match(stopped)
        )
      ),
  });
});

const sameTarget = (left: StopTarget, right: StopTarget): boolean =>
  JSON.stringify(left) === JSON.stringify(right);

const NODE_STATUS: Readonly<Record<WorkflowNode["status"], Status>> = {
  queued: { tone: "neutral", mark: "todo", word: "Queued" },
  running: { tone: "working", mark: "busy", word: "Running" },
  held: { tone: "waiting", mark: "needs", word: "Held" },
  unknown: { tone: "waiting", mark: "warning", word: "Unknown" },
  done: { tone: "done", mark: "done", word: "Done" },
  failed: { tone: "failed", mark: "failed", word: "Failed" },
  stopped: { tone: "neutral", mark: "idle", word: "Stopped" },
  refused: { tone: "failed", mark: "failed", word: "Refused" },
};

const WORKFLOW_STATUS: Readonly<
  Record<WorkflowStep["workflow"]["status"], Status>
> = {
  proposed: { tone: "waiting", mark: "needs", word: "Proposed" },
  approved: { tone: "accent", mark: "todo", word: "Approved" },
  running: { tone: "working", mark: "busy", word: "Running" },
  finished: { tone: "done", mark: "done", word: "Finished" },
  failed: { tone: "failed", mark: "failed", word: "Failed" },
  stopped: { tone: "neutral", mark: "idle", word: "Stopped" },
  declined: { tone: "neutral", mark: "idle", word: "Declined" },
};

const RUN_STATUS: Readonly<Record<ThreadRecord["run"]["activity"], Status>> = {
  preparing: { tone: "working", mark: "busy", word: "Preparing" },
  idle: { tone: "neutral", mark: "idle", word: "Resting" },
  working: { tone: "working", mark: "busy", word: "Working" },
  failed: { tone: "failed", mark: "failed", word: "Failed" },
  stopped: { tone: "neutral", mark: "idle", word: "Stopped" },
};

export const runStatus = (thread: ThreadRecord): Status =>
  RUN_STATUS[thread.run.activity];

const stopControl = (
  h: Html.H<WorkPanelMessage>,
  model: WorkPanelModel,
  target: StopTarget,
  label: string,
  busy: boolean
) => {
  const confirming = Option.exists(model.confirming, (shown) =>
    sameTarget(shown, target)
  );

  if (!confirming) {
    return Button(
      h,
      {
        ...buttonDefaults<WorkPanelMessage>(),
        size: "small",
        variant: "ghost",
        isDisabled: busy,
        label: Option.some(label),
        onPress: Option.some(WorkPanelMessage.AskedStop({ target })),
      },
      ["Stop"]
    );
  }

  return h.span
    .attr("role", "group")
    .attr("aria-label", `${label}?`)
    .class("inline-flex items-center gap-(--space-1)")
    .children(
      h.span.class("text-ink-2", TYPE.small).children("Stop?"),
      Button(
        h,
        {
          ...buttonDefaults<WorkPanelMessage>(),
          size: "small",
          variant: "ghost",
          onPress: Option.some(WorkPanelMessage.CancelledStop()),
        },
        ["Keep going"]
      ),
      Button(
        h,
        {
          ...buttonDefaults<WorkPanelMessage>(),
          size: "small",
          variant: "danger",
          onPress: Option.some(WorkPanelMessage.ConfirmedStop()),
        },
        ["Stop now"]
      )
    );
};

const PARENT_LABEL: Readonly<Record<RelationToParent, string>> = {
  subagent: "The thread that started this subagent",
  workflow_node: "The thread that runs this workflow",
  judge: "The thread this judge checks",
};

export const parentLabel = (relation: RelationToParent): string =>
  PARENT_LABEL[relation];

const threadLink = (
  h: Html.H<WorkPanelMessage>,
  threadId: ThreadId,
  label: string
) =>
  h.button
    .attr("type", "button")
    .class(
      "min-w-0 truncate text-start text-accent-text underline-offset-2 hover:underline"
    )
    .on("click", WorkPanelMessage.ClickedThread({ threadId }))
    .children(label);

const nodeRow = (
  h: Html.H<WorkPanelMessage>,
  model: WorkPanelModel,
  step: WorkflowStep,
  node: WorkflowNode,
  busy: boolean
) =>
  h.li
    .key(node.nodeId)
    .attrs({ "data-slot": "workflow-node", "data-node": node.nodeId })
    .class("flex flex-wrap items-center gap-(--space-2)")
    .children(
      StatusBadge(h, NODE_STATUS[node.status]),
      Option.match(node.childThreadId, {
        onNone: () => h.span.class("min-w-0 truncate").children(node.label),
        onSome: (childThreadId) => threadLink(h, childThreadId, node.label),
      }),
      h.span
        .class("text-ink-3 tabular-nums", TYPE.small)
        .children(spentText(node.spent)),
      step.stoppableNodeIds.includes(node.nodeId) &&
        stopControl(
          h,
          model,
          StopTarget.Node({ workflowId: step.workflowId, nodeId: node.nodeId }),
          `Stop ${node.label}`,
          busy
        )
    );

const workflowCard = (
  h: Html.H<WorkPanelMessage>,
  model: WorkPanelModel,
  step: WorkflowStep,
  busy: boolean
) =>
  h.li
    .key(step.workflowId)
    .attrs({ "data-slot": "workflow", "data-workflow": step.workflowId })
    .class(
      "flex flex-col gap-(--space-2) rounded-(--radius-small) border border-stroke-1 bg-surface-raised p-(--space-3)"
    )
    .children(
      h.div
        .class("flex flex-wrap items-center gap-(--space-2)")
        .children(
          h.h3
            .class("min-w-0 flex-1 truncate text-ink-1", WEIGHT_STRONG)
            .children(step.workflow.name),
          StatusBadge(h, WORKFLOW_STATUS[step.workflow.status]),
          step.stoppable &&
            stopControl(
              h,
              model,
              StopTarget.Workflow({ workflowId: step.workflowId }),
              `Stop ${step.workflow.name}`,
              busy
            )
        ),
      h.p
        .class("text-ink-3 tabular-nums", TYPE.small)
        .children(
          `${String(step.liveNodeCount)} of ${String(step.nodeCount)} nodes live, ${spentText(step.workflow.spent)}`
        ),
      step.phases.length === 0
        ? h.ul
            .attr("aria-label", "Nodes")
            .class("flex flex-col gap-(--space-1)")
            .children(
              step.workflow.nodes.map((node) =>
                nodeRow(h, model, step, node, busy)
              )
            )
        : h.ol.class("flex flex-col gap-(--space-2)").children(
            step.phases.map((phase) =>
              h.li
                .key(phase.title)
                .attr("data-phase-state", phase.state)
                .class("flex flex-col gap-(--space-1)")
                .children(
                  h.h4
                    .class("text-ink-2", TYPE.small, WEIGHT_MEDIUM)
                    .children(phase.title),
                  h.ul
                    .attr("aria-label", `${phase.title} nodes`)
                    .class("flex flex-col gap-(--space-1)")
                    .children(
                      step.workflow.nodes
                        .filter((node) => phase.nodeIds.includes(node.nodeId))
                        .map((node) => nodeRow(h, model, step, node, busy))
                    )
                )
            )
          )
    );

const section = <C extends View.Children<WorkPanelMessage>>(
  h: Html.H<WorkPanelMessage>,
  title: string,
  children: C
) =>
  h.section
    .attr("aria-label", title)
    .class("flex flex-col gap-(--space-2)")
    .children(
      h.h2.class("text-ink-2", TYPE.small, WEIGHT_MEDIUM).children(title),
      children
    );

export const WorkPanelNoDeps = WorkPanelDef.make({
  init: () => ({ confirming: Option.none(), error: Option.none() }),
  update: {
    AskedStop: ($, { target }) =>
      $.evolve({ confirming: Option.some(target), error: Option.none() }),
    CancelledStop: ($) => $.evolve({ confirming: Option.none() }),
    ConfirmedStop: handleConfirmed,
    SucceededStop: ($) => $.model,
    FailedStop: ($, { reason }) => $.evolve({ error: Option.some(reason) }),
    ClickedThread: ($, { threadId }) =>
      $.emit(WorkPanelEvents.OpenedThread({ threadId })),
  },
  view: (h, model) => {
    const busy =
      h.isRunning(CairnUi.RequestStop) ||
      h.isRunning(CairnUi.StopWorkflow) ||
      h.isRunning(CairnUi.StopNode);

    const lineage = AsyncResult.match(h.queries.detail, {
      onInitial: () => [h.p.class("text-ink-3").children("Loading")],
      onFailure: () => [
        h.p
          .attr("role", "alert")
          .class("text-tone-failed")
          .children("This thread could not be read."),
      ],
      onSuccess: ({ value }) => {
        if (
          Option.isNone(value.state) ||
          value.state.value.thread._tag !== "Thread"
        ) {
          return [h.p.class("text-ink-3").children("No thread here.")];
        }

        const { thread, children } = value.state.value;
        const working =
          thread.run.activity === "working" ||
          thread.run.activity === "preparing";

        return [
          h.div
            .class("flex flex-wrap items-center gap-(--space-2)")
            .children(
              StatusBadge(h, runStatus(thread)),
              h.span
                .class("text-ink-3 tabular-nums", TYPE.small)
                .children(spentText(thread.spent)),
              working &&
                !thread.stopRequested &&
                stopControl(
                  h,
                  model,
                  StopTarget.Thread(),
                  "Stop this thread",
                  busy
                )
            ),
          Option.isSome(thread.lineage) &&
            h.p
              .class("text-ink-2", TYPE.small)
              .children(
                "Parent: ",
                threadLink(
                  h,
                  thread.lineage.value.parentThreadId,
                  parentLabel(thread.lineage.value.relation)
                )
              ),
          children.length === 0
            ? h.p.class("text-ink-3", TYPE.small).children("No subagents.")
            : h.ul
                .attr("aria-label", "Subagents")
                .class("flex flex-col gap-(--space-1)")
                .children(
                  children.map((child) =>
                    h.li
                      .key(child.threadId)
                      .class("flex items-center gap-(--space-2)")
                      .children(
                        StatusBadge(h, runStatus(child.thread)),
                        threadLink(
                          h,
                          child.threadId,
                          titleOr(child.thread.title, child.threadId)
                        )
                      )
                  )
                ),
        ];
      },
    });

    const workflows = AsyncResult.match(h.queries.steps, {
      onInitial: () => [h.p.class("text-ink-3").children("Loading")],
      onFailure: () => [
        h.p
          .attr("role", "alert")
          .class("text-tone-failed")
          .children("The workflows could not be read."),
      ],
      onSuccess: ({ value }) => {
        const steps = Option.match(value.state, {
          onNone: (): ReadonlyArray<WorkflowStep> => [],
          onSome: (state) => state.workflows,
        });

        return steps.length === 0
          ? [h.p.class("text-ink-3", TYPE.small).children("No workflows.")]
          : [
              h.ul
                .attr("aria-label", "Workflows")
                .class("flex flex-col gap-(--space-2)")
                .children(
                  steps.map((step) => workflowCard(h, model, step, busy))
                ),
            ];
      },
    });

    return h.div
      .attr("data-slot", "work-panel")
      .class("flex flex-col gap-(--space-4)")
      .children(
        section(h, "This thread", lineage),
        section(h, "Workflows", workflows),
        Option.isSome(model.error) &&
          h.p
            .attr("role", "alert")
            .class("text-tone-failed")
            .children(model.error.value)
      );
  },
});
