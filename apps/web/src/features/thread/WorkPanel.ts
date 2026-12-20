import { couldNotStart } from "@cairn/domain/aggregates/Thread";
import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import type { WorkflowNode } from "@cairn/domain/aggregates/Workflow";
import {
  BRAIN_KEY,
  BrainId,
  NodeId,
  ProjectId,
  ThreadId,
  WorkflowId,
} from "@cairn/domain/Ids";
import type { RelationToParent } from "@cairn/domain/Types";
import type { Machines } from "@cairn/domain/views/MachinesView";
import { isLiveChild } from "@cairn/domain/views/ThreadDetailView";
import type { ChildLine } from "@cairn/domain/views/ThreadDetailView";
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
import {
  commandFailureText,
  describeThreadState,
  moneyOf,
  spentText,
  threadStandingOf,
  titleOr,
  tokensOf,
} from "../Describe.ts";
import {
  activityStatus,
  asSubagentStatus,
  standingStatus,
  stopAskedThere,
} from "../HandStanding.ts";
import { childPlace } from "../machines/MachineParts.ts";
import { machinesOf, placeOfWorkspace } from "../machines/MachinePlace.ts";
import { BackgroundCommandsPanelNoDeps } from "./BackgroundCommandsPanel.ts";
import { OpenBeside } from "./OpenBeside.ts";
import { canDeleteChild, deleteThreadCommand } from "./ThreadDelete.ts";
import { detailOf, usesHand } from "./ThreadDetailResult.ts";
import { TodoStepsPanelNoDeps } from "./TodoStepsPanel.ts";

export const StopTarget = UiSchema.TaggedEnum({
  Thread: {},
  Workflow: { workflowId: WorkflowId },
  Node: { workflowId: WorkflowId, nodeId: NodeId },
});

export type StopTarget = typeof StopTarget.Type;

export const ArchiveTarget = Schema.Struct({
  projectId: ProjectId,
  threadId: ThreadId,
});

export type ArchiveTarget = typeof ArchiveTarget.Type;

export const WorkPanelMessage = UiSchema.TaggedEnum({
  AskedStop: { target: StopTarget },
  CancelledStop: {},
  ConfirmedStop: {},
  SucceededStop: {},
  FailedStop: { reason: Schema.String },
  AskedArchive: { target: ArchiveTarget },
  CancelledArchive: {},
  ConfirmedArchive: {},
  SucceededArchive: {},
  FailedArchive: { reason: Schema.String },
  AskedDelete: { target: ArchiveTarget },
  CancelledDelete: {},
  ConfirmedDelete: {},
  SucceededDelete: {},
  FailedDelete: { reason: Schema.String },
  ClickedThread: { threadId: ThreadId },
});

export type WorkPanelMessage = typeof WorkPanelMessage.Type;

export const WorkPanelEvents = UiSchema.TaggedEnum({
  OpenedThread: { threadId: ThreadId },
});

export const WorkPanelProps = Schema.Struct({
  brainId: BrainId,
  threadId: ThreadId,
});

export const WorkPanelModel = Schema.Struct({
  confirming: Schema.Option(StopTarget),
  archiving: Schema.Option(ArchiveTarget),
  deleting: Schema.Option(ArchiveTarget),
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
    machines: {
      query: CairnUi.MachinesView,
      args: ({ queries }) =>
        usesHand(detailOf(queries.detail)) ? { key: BRAIN_KEY } : undefined,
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

const handleConfirmedArchive = WorkPanelDef.update("ConfirmedArchive", ($) =>
  Option.match($.model.archiving, {
    onNone: () => $.model,
    onSome: (input) =>
      $.evolve({ error: Option.none() }).run(
        CairnUi.ArchiveProjectThread.make({ input }).pipe(
          Command.match({
            onSuccess: () => WorkPanelMessage.SucceededArchive(),
            onFailure: (failure) =>
              WorkPanelMessage.FailedArchive({
                reason: commandFailureText(failure),
              }),
          })
        )
      ),
  })
);

const handleConfirmedDelete = WorkPanelDef.update("ConfirmedDelete", ($) =>
  Option.match($.model.deleting, {
    onNone: () => $.model,
    onSome: (target) =>
      $.evolve({ error: Option.none() }).run(
        deleteThreadCommand<WorkPanelMessage>(
          target,
          WorkPanelMessage.SucceededDelete(),
          (reason) => WorkPanelMessage.FailedDelete({ reason })
        )
      ),
  })
);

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

export const runStatus = (threadId: ThreadId, thread: ThreadRecord): Status => {
  const standing = threadStandingOf(threadId, thread);

  if (Option.isSome(standing)) {
    return standingStatus(standing.value);
  }

  return couldNotStart(threadId, thread.run)
    ? {
        ...activityStatus("failed"),
        word: describeThreadState({
          standing: Option.none(),
          activity: thread.run.activity,
          failure: thread.run.errorClass,
          couldNotStart: true,
          requestKinds: [],
          liveChildren: 0,
          unseen: false,
        }).word,
      }
    : activityStatus(thread.run.activity);
};

export const childStatus = ({ thread, threadId }: ChildLine): Status => {
  const status = runStatus(threadId, thread);

  return Option.exists(
    thread.lineage,
    ({ relation }) => relation === "subagent"
  )
    ? asSubagentStatus(status, thread.run.activity)
    : status;
};

const stopControl = (
  h: Html.H<WorkPanelMessage>,
  model: WorkPanelModel,
  target: StopTarget,
  label: string,
  busy: boolean,
  text: string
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
      [text]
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

const isStopping = ({ run, stopRequested }: ThreadRecord): boolean =>
  stopRequested || stopAskedThere(run);

const isStoppableChild = (child: ChildLine): boolean =>
  isLiveChild(child) && !isStopping(child.thread);

const threadStop = (
  h: Html.H<WorkPanelMessage>,
  model: WorkPanelModel,
  thread: ThreadRecord,
  children: ReadonlyArray<ChildLine>,
  busy: boolean
) => {
  const working =
    (thread.run.activity === "working" ||
      thread.run.activity === "preparing") &&
    !isStopping(thread);

  if (children.some(isStoppableChild)) {
    return stopControl(
      h,
      model,
      StopTarget.Thread(),
      "Stop all",
      busy,
      "Stop all"
    );
  }

  return (
    working &&
    stopControl(h, model, StopTarget.Thread(), "Stop this thread", busy, "Stop")
  );
};

export const canArchiveChild = (child: ChildLine): boolean =>
  !child.thread.archived &&
  !isLiveChild(child) &&
  Option.exists(
    child.thread.lineage,
    (lineage) => lineage.relation === "subagent"
  );

const ARCHIVED_STATUS: Status = {
  tone: "neutral",
  mark: "idle",
  word: "Archived",
};

const archiveControl = (
  h: Html.H<WorkPanelMessage>,
  model: WorkPanelModel,
  target: ArchiveTarget,
  label: string,
  busy: boolean
) => {
  const confirming = Option.exists(
    model.archiving,
    (shown) => shown.threadId === target.threadId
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
        onPress: Option.some(WorkPanelMessage.AskedArchive({ target })),
      },
      ["Archive"]
    );
  }

  return h.span
    .attr("role", "group")
    .attr("aria-label", `${label}?`)
    .class("inline-flex items-center gap-(--space-1)")
    .children(
      h.span.class("text-ink-2", TYPE.small).children("Archive?"),
      Button(
        h,
        {
          ...buttonDefaults<WorkPanelMessage>(),
          size: "small",
          variant: "ghost",
          onPress: Option.some(WorkPanelMessage.CancelledArchive()),
        },
        ["Keep"]
      ),
      Button(
        h,
        {
          ...buttonDefaults<WorkPanelMessage>(),
          size: "small",
          variant: "danger",
          isBusy: busy,
          onPress: Option.some(WorkPanelMessage.ConfirmedArchive()),
        },
        ["Archive now"]
      )
    );
};

const deleteControl = (
  h: Html.H<WorkPanelMessage>,
  model: WorkPanelModel,
  target: ArchiveTarget,
  label: string,
  busy: boolean
) => {
  const confirming = Option.exists(
    model.deleting,
    (shown) => shown.threadId === target.threadId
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
        onPress: Option.some(WorkPanelMessage.AskedDelete({ target })),
      },
      ["Delete"]
    );
  }

  return h.span
    .attr("role", "group")
    .attr("aria-label", `${label}?`)
    .class("inline-flex flex-wrap items-center gap-(--space-1)")
    .children(
      h.span.class("text-ink-2", TYPE.small).children("Delete for good?"),
      Button(
        h,
        {
          ...buttonDefaults<WorkPanelMessage>(),
          size: "small",
          variant: "ghost",
          onPress: Option.some(WorkPanelMessage.CancelledDelete()),
        },
        ["Keep"]
      ),
      Button(
        h,
        {
          ...buttonDefaults<WorkPanelMessage>(),
          size: "small",
          variant: "danger",
          isBusy: busy,
          onPress: Option.some(WorkPanelMessage.ConfirmedDelete()),
        },
        ["Delete now"]
      )
    );
};

const childRow = (
  h: Html.H<WorkPanelMessage>,
  model: WorkPanelModel,
  parentId: ThreadId,
  child: ChildLine,
  machines: Option.Option<Machines>,
  busy: boolean
) => {
  const title = titleOr(child.thread.title, child.threadId);
  const place = placeOfWorkspace(machines, child.thread.workspace);

  return h.li
    .key(child.threadId)
    .class("flex flex-wrap items-center gap-x-(--space-2) gap-y-(--space-1)")
    .children(
      StatusBadge(
        h,
        child.thread.archived ? ARCHIVED_STATUS : childStatus(child)
      ),
      threadLink(h, child.threadId, title),
      OpenBeside(h, {
        key: `open-beside:${child.threadId}`,
        props: { threadId: parentId, child: child.threadId, title },
      }),
      (canArchiveChild(child) || canDeleteChild(child.thread)) &&
        h.span
          .class("ms-auto inline-flex flex-wrap items-center gap-(--space-1)")
          .children(
            canArchiveChild(child) &&
              !confirmingDeleteOf(model, child.threadId) &&
              archiveControl(
                h,
                model,
                { projectId: child.thread.projectId, threadId: child.threadId },
                `Archive ${title}`,
                busy
              ),
            canDeleteChild(child.thread) &&
              !confirmingArchiveOf(model, child.threadId) &&
              deleteControl(
                h,
                model,
                { projectId: child.thread.projectId, threadId: child.threadId },
                `Delete ${title}`,
                busy
              )
          ),
      Option.isSome(place) &&
        h.span.class("flex basis-full min-w-0").children(childPlace(h, place))
    );
};

const confirmingArchiveOf = (
  model: WorkPanelModel,
  threadId: ThreadId
): boolean =>
  Option.exists(model.archiving, (shown) => shown.threadId === threadId);

const confirmingDeleteOf = (
  model: WorkPanelModel,
  threadId: ThreadId
): boolean =>
  Option.exists(model.deleting, (shown) => shown.threadId === threadId);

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
          busy,
          "Stop"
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
      "flex flex-col gap-(--space-2) rounded-(--radius-medium) bg-select-1 p-(--space-3)"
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
              busy,
              "Stop"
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

export type BudgetTone = "done" | "waiting" | "failed";

export const budgetTone = (
  percent: number,
  warnPercent: number
): BudgetTone => {
  if (percent >= 100) {
    return "failed";
  }

  return percent >= warnPercent ? "waiting" : "done";
};

const BUDGET_FILL: Readonly<Record<BudgetTone, string>> = {
  done: "bg-tone-done",
  waiting: "bg-tone-waiting",
  failed: "bg-tone-failed",
};

export const budgetPercent = (spent: number, limit: number): number =>
  limit <= 0 ? 100 : Math.min(100, Math.round((spent / limit) * 100));

const budgetBar = (
  h: Html.H<WorkPanelMessage>,
  label: string,
  spentLabel: string,
  percent: number,
  warnPercent: number
) => {
  const tone = budgetTone(percent, warnPercent);

  return h.div
    .attrs({ "data-slot": "budget-bar", "data-tone": tone })
    .class("flex flex-col gap-1")
    .children(
      h.div
        .class(
          "flex items-baseline justify-between gap-2 text-ink-2",
          TYPE.small
        )
        .children(
          h.span.children(label),
          h.span.class("text-ink-3 tabular-nums").children(spentLabel)
        ),
      h.div
        .attrs({
          role: "meter",
          "aria-label": label,
          "aria-valuemin": "0",
          "aria-valuemax": "100",
          "aria-valuenow": String(percent),
        })
        .class("h-1.5 overflow-hidden rounded-full bg-select-2")
        .children(
          h.span
            .class("block h-full rounded-full", BUDGET_FILL[tone])
            .style({ width: `${String(percent)}%` })
        )
    );
};

const usageRow = (h: Html.H<WorkPanelMessage>, label: string, value: string) =>
  h.div
    .class("flex items-baseline justify-between gap-2", TYPE.small)
    .children(
      h.dt.class("text-ink-3").children(label),
      h.dd.class("text-ink-1 tabular-nums").children(value)
    );

const usageSection = (h: Html.H<WorkPanelMessage>, thread: ThreadRecord) => {
  const { budget, spent } = thread;

  return [
    h.dl
      .attr("data-slot", "usage")
      .class("flex flex-col gap-1")
      .children(
        usageRow(h, "Spent", moneyOf(spent.listMicros)),
        usageRow(h, "Tokens", tokensOf(spent.tokens)),
        spent.unpricedTokens > 0 &&
          usageRow(h, "Unpriced", tokensOf(spent.unpricedTokens))
      ),
    Option.match(budget.maxListMicros, {
      onNone: () => null,
      onSome: (limit) =>
        budgetBar(
          h,
          "Spend budget",
          `${moneyOf(spent.listMicros)} of ${moneyOf(limit)}`,
          budgetPercent(spent.listMicros, limit),
          budget.warnPercent
        ),
    }),
    Option.match(budget.maxTokens, {
      onNone: () => null,
      onSome: (limit) =>
        budgetBar(
          h,
          "Token budget",
          `${tokensOf(spent.tokens)} of ${tokensOf(limit)}`,
          budgetPercent(spent.tokens, limit),
          budget.warnPercent
        ),
    }),
    Option.isNone(budget.maxListMicros) &&
      Option.isNone(budget.maxTokens) &&
      h.p.class("text-ink-3", TYPE.small).children("No budget limit."),
  ];
};

export const WorkPanelNoDeps = WorkPanelDef.make({
  init: () => ({
    confirming: Option.none(),
    archiving: Option.none(),
    deleting: Option.none(),
    error: Option.none(),
  }),
  update: {
    AskedStop: ($, { target }) =>
      $.evolve({ confirming: Option.some(target), error: Option.none() }),
    CancelledStop: ($) => $.evolve({ confirming: Option.none() }),
    ConfirmedStop: handleConfirmed,
    SucceededStop: ($) => $.model,
    FailedStop: ($, { reason }) => $.evolve({ error: Option.some(reason) }),
    AskedArchive: ($, { target }) =>
      $.evolve({
        archiving: Option.some(target),
        deleting: Option.none(),
        error: Option.none(),
      }),
    CancelledArchive: ($) => $.evolve({ archiving: Option.none() }),
    ConfirmedArchive: handleConfirmedArchive,
    SucceededArchive: ($) => $.evolve({ archiving: Option.none() }),
    FailedArchive: ($, { reason }) => $.evolve({ error: Option.some(reason) }),
    AskedDelete: ($, { target }) =>
      $.evolve({
        deleting: Option.some(target),
        archiving: Option.none(),
        error: Option.none(),
      }),
    CancelledDelete: ($) => $.evolve({ deleting: Option.none() }),
    ConfirmedDelete: handleConfirmedDelete,
    SucceededDelete: ($) => $.evolve({ deleting: Option.none() }),
    FailedDelete: ($, { reason }) => $.evolve({ error: Option.some(reason) }),
    ClickedThread: ($, { threadId }) =>
      $.emit(WorkPanelEvents.OpenedThread({ threadId })),
  },
  view: (h, model) => {
    const busy =
      h.isRunning(CairnUi.RequestStop) ||
      h.isRunning(CairnUi.StopWorkflow) ||
      h.isRunning(CairnUi.StopNode) ||
      h.isRunning(CairnUi.ArchiveProjectThread) ||
      h.isRunning(CairnUi.DeleteThread);

    const machines = machinesOf(h.queries.machines);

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

        return [
          h.div
            .class("flex flex-wrap items-center gap-(--space-2)")
            .children(
              StatusBadge(h, runStatus(h.props.threadId, thread)),
              h.span
                .class("text-ink-3 tabular-nums", TYPE.small)
                .children(spentText(thread.spent)),
              threadStop(h, model, thread, children, busy)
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
                    childRow(h, model, h.props.threadId, child, machines, busy)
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

    const usage = AsyncResult.isSuccess(h.queries.detail)
      ? Option.flatMap(h.queries.detail.value.state, (state) =>
          state.thread._tag === "Thread"
            ? Option.some(state.thread)
            : Option.none()
        )
      : Option.none();

    return h.div
      .attr("data-slot", "work-panel")
      .class("flex flex-col gap-(--space-4)")
      .children(
        section(h, "This thread", lineage),
        TodoStepsPanelNoDeps(h, {
          key: `todos:${h.props.threadId}`,
          props: { brainId: h.props.brainId, threadId: h.props.threadId },
        }),
        BackgroundCommandsPanelNoDeps(h, {
          key: `background:${h.props.threadId}`,
          props: { brainId: h.props.brainId, threadId: h.props.threadId },
        }),
        Option.isSome(usage) &&
          section(h, "Context and usage", usageSection(h, usage.value)),
        section(h, "Workflows", workflows),
        Option.isSome(model.error) &&
          h.p
            .attr("role", "alert")
            .class("text-tone-failed")
            .children(model.error.value)
      );
  },
});
