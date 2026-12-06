// The work panel (plan wave 6, 6E; surfaces notes S5 and S7): for a thread in a tree, its lineage
// and its steps, beside the transcript at 1,024 px and up and as a bottom sheet below that, opened
// from the chat header's work button.
//
// - Lineage: the way up (the parent, then its parent, each a link) and the thread's children, the
//   live ones first with Stop beside each and the resting ones under "Previous", folded, six rows
//   then twelve more per "Show more" (t3code's lineage panel, `ThreadRelationshipsControl.tsx`).
//   A child's state is the one thread-state function's (client-logic `ThreadLineage.ts`), drawn in
//   the one state table's word and mark (`STATE_LOOKS`, U-14). A row's Stop says "Stop" beside the
//   composer's Stop glyph; nothing undoes it, so its first press asks "Stop?" in place (U-3).
// - Steps: on a subagent's own page, its steps from Go to its answer (`SubagentSteps.ts`), which the
//   header's button counts ("2/4 steps").
// - Workflows: each workflow of the thread's dispatch ledger as the steps panel reads it
//   (`WorkflowSteps.ts`): its heading, tally and what it spent, its phases with their nodes, each
//   node with its model and outcome (`WorkflowPanel.ts`, 6F). Stop workflow while it may run
//   nodes (`workflow.stop`), and Stop on each live node of a running one (`workflow.stopNode`; the
//   script reads it as `null`); Stopping until the stop answers.
//
// The Stone look: colour only on the status marks; every word is ink. The panel is the
// sheet (`ui/Sheet.ts`): drawn beside the chat column, never over it, from `lg`; under `lg` a
// modal sheet over a scrim (a dialog: focus moves in and back, Escape closes it, the page behind is
// inert), at most 85% of the viewport tall, its body scrolling on its own. Nothing in it moves the
// transcript: on a wide screen it is its own column, on a phone it floats.

import type {
  ChildStep,
  ChildStepState,
} from "@cairn/client-logic/SubagentSteps";
import { doneStepCount } from "@cairn/client-logic/SubagentSteps";
import type {
  Lineage,
  LineageAncestor,
  LineageChild,
} from "@cairn/client-logic/ThreadLineage";
import {
  isStoppableChildStatus,
  lineageWindow,
  showMoreCount,
} from "@cairn/client-logic/ThreadLineage";
import { STATE_LOOKS } from "@cairn/client-logic/ThreadState";
import type { StateLook } from "@cairn/client-logic/ThreadState";
import {
  isStoppableNode,
  isStoppableWorkflow,
  nodeDetailText,
  spentText,
} from "@cairn/client-logic/WorkflowPanel";
import type {
  NodeStatus,
  PhaseLabel,
  StepsNode,
  WorkflowGroup,
} from "@cairn/client-logic/WorkflowSteps";
import {
  isLiveNodeStatus,
  phaseLabel,
  workflowHeadline,
} from "@cairn/client-logic/WorkflowSteps";
import type { ThreadId } from "@cairn/protocol/Ids";
import type { WorkflowRecord } from "@cairn/protocol/Workflows";
import { Option, Predicate, Schema } from "effect";
import { Html } from "effect/ui/html";

import { threadHref } from "../Route.ts";
import { button, buttonClass, buttonDefaults } from "../ui/Button.ts";
import type { Child } from "../ui/Child.ts";
import {
  FOCUS_RING_INSET,
  HIT_HEIGHT,
  TYPE,
  WEIGHT_MEDIUM,
  WEIGHT_STRONG,
} from "../ui/Classes.ts";
import { classNames } from "../ui/ClassNames.ts";
import { disclosure } from "../ui/Disclosure.ts";
import { glyph, stopGlyph } from "../ui/Glyph.ts";
import { CornerLeftUp } from "../ui/Phosphor.ts";
import { modalSheet, sheetDefaults, sideColumn } from "../ui/Sheet.ts";
import type { SheetConfig } from "../ui/Sheet.ts";
import { toneOfThreadTone } from "../ui/Tone.ts";
import { Message } from "./Message.ts";
import { stopKeyOf, WorkState } from "./Model.ts";
import { mark, WORK_PANEL_ID } from "./Work.ts";
import type { WorkInputs, WorkViewInputs } from "./Work.ts";

type H = Html.H<Message>;

// ---------------------------------------------------------------------------------------------
// Pieces

/** A state's mark, from the one state table (U-14). */
const lookMark = (h: H, look: StateLook) =>
  mark(h, toneOfThreadTone(look.tone), look.mark);

/** A subagent's steps in the table's words, sentence case like every row's (U-14). */
const STEP_LOOK: Readonly<Record<ChildStepState, StateLook>> = {
  done: STATE_LOOKS.done,
  now: STATE_LOOKS.now,
  todo: STATE_LOOKS.todo,
  failed: STATE_LOOKS.failed,
  stopped: STATE_LOOKS.stopped,
};

const sectionHeading = (
  h: H,
  title: string,
  aside: ReadonlyArray<Child<Message>> = []
) =>
  h.div
    .class(
      "flex min-h-8 items-center gap-(--space-2) px-(--space-2) pt-(--space-2)"
    )
    .children(
      h.h3
        .class(
          classNames(
            "min-w-0 flex-1 truncate text-ink-3",
            TYPE.small,
            WEIGHT_MEDIUM
          )
        )
        .children(title),
      ...aside
    );

const ROW = classNames(
  "flex min-h-10 w-full min-w-0 items-center gap-(--space-2) rounded-(--radius-small) px-(--space-2) py-(--space-1) text-start text-ink-1",
  HIT_HEIGHT,
  TYPE.ui
);

const LINK_ROW = classNames(
  ROW,
  "cursor-pointer hover:bg-select-1",
  FOCUS_RING_INSET
);

const word = (h: H, text: string, slot: string) =>
  h.span
    .attr("data-slot", slot)
    .class(classNames("shrink-0 whitespace-nowrap text-ink-2", TYPE.small))
    .children(text);

const title = (h: H, text: string) =>
  h.span
    .class(classNames("min-w-0 flex-1 truncate", WEIGHT_MEDIUM))
    .children(text);

// ---------------------------------------------------------------------------------------------
// Lineage

const ancestorRow = (h: H, ancestor: LineageAncestor, index: number) => {
  const relation = index === 0 ? "Parent" : "Above it";

  return h.li
    .attr("data-testid", "work-ancestor")
    .attr("data-thread-id", ancestor.threadId)
    .children(
      Option.match(ancestor.thread, {
        onNone: () =>
          h.div
            .class(classNames(ROW, "text-ink-3"))
            .children(
              h.span
                .class("inline-flex shrink-0 text-ink-3")
                .children(glyph(h, CornerLeftUp, "corner-left-up", "regular")),
              title(h, "A thread no longer here"),
              word(h, relation, "work-relation")
            ),
        onSome: (thread) =>
          h.a
            .attr("href", threadHref(thread.id))
            .class(LINK_ROW)
            .children(
              h.span
                .class("inline-flex shrink-0 text-ink-3")
                .children(glyph(h, CornerLeftUp, "corner-left-up", "regular")),
              title(h, thread.title),
              word(h, relation, "work-relation")
            ),
      })
    );
};

/**
 * A row's Stop (U-3): the word and the one Stop glyph, never a bare square. Nothing undoes a stop,
 * so the first press asks "Stop?" in place and the second stops; leaving the control, any other
 * press in the panel, or a pause of `STOP_ASK_MS` lets it go.
 */
const rowStop = (
  h: H,
  config: {
    readonly title: string;
    readonly testId: string;
    readonly isArmed: boolean;
    readonly message: Message;
  }
) =>
  button(
    h,
    {
      ...buttonDefaults<Message>(),
      variant: config.isArmed ? "danger" : "ghost",
      size: "small",
      onClick: Option.some(config.message),
      ariaLabel: Option.some(
        config.isArmed
          ? `Stop ${config.title}? Press again to stop it`
          : `Stop ${config.title}`
      ),
      attributes: {
        "data-testid": config.testId,
        "data-armed": config.isArmed ? "true" : undefined,
      },
    },
    [stopGlyph(h), config.isArmed ? "Stop?" : "Stop"]
  ).on("blur", Message.BlurredStop());

const childRow = (h: H, child: LineageChild, work: WorkState) => {
  const { thread, status, label } = child;
  const isStopping = work.stopping.includes(thread.id);
  const isStoppable = isStoppableChildStatus(status);
  const look = isStopping ? STATE_LOOKS.stopping : label;

  return h.li
    .attr("data-testid", "work-child")
    .attr("data-thread-id", thread.id)
    .attr("data-state", status)
    .attr("data-stopping", isStopping ? "true" : undefined)
    .class("flex min-w-0 items-center gap-(--space-1)")
    .children(
      h.a
        .attr("data-slot", "work-child-open")
        .attr("href", threadHref(thread.id))
        .class(LINK_ROW)
        .children(
          lookMark(h, look),
          title(h, thread.title),
          word(h, look.word, "work-child-state")
        ),
      isStoppable && !isStopping
        ? rowStop(h, {
            title: thread.title,
            testId: "work-child-stop",
            isArmed: Option.contains(work.armedStop, thread.id),
            message: Message.ClickedStopChild({ threadId: thread.id }),
          })
        : null
    );
};

const moreButton = (h: H, hidden: number, group: "active" | "previous") =>
  hidden <= 0
    ? null
    : h.button
        .attr("type", "button")
        .attr("data-testid", "work-children-more")
        .attr("data-group", group)
        .on("click", Message.ClickedMoreChildren({ group }))
        .class(classNames(LINK_ROW, "text-ink-2"))
        .children(`Show ${String(showMoreCount(hidden))} more`);

/** The way up: the parent first, each a link to its thread. */
const ancestorsList = (h: H, lineage: Lineage) =>
  lineage.ancestors.length === 0
    ? null
    : h.ul
        .attr("data-testid", "work-ancestors")
        .attr("aria-label", "Parents")
        .class("flex min-w-0 flex-col")
        .children(
          lineage.ancestors.map((ancestor, index) =>
            ancestorRow(h, ancestor, index)
          )
        );

/** The thread's children: the live ones, then "Previous", folded; nothing when it has none. */
const lineageSection = (h: H, lineage: Lineage, work: WorkState) => {
  const active = lineageWindow(lineage.active, work.shownActive);
  const previous = lineageWindow(lineage.previous, work.shownPrevious);

  if (lineage.active.length + lineage.previous.length === 0) {
    return null;
  }

  return h.section
    .attr("data-testid", "work-lineage")
    .attr("aria-label", "Subagents")
    .class("flex min-w-0 flex-col gap-(--space-1)")
    .children(
      sectionHeading(h, "Subagents", [
        word(h, `${String(lineage.active.length)} live`, "work-children-count"),
      ]),
      lineage.active.length === 0
        ? null
        : h.ul
            .attr("data-testid", "work-children")
            .class("flex min-w-0 flex-col")
            .children(
              active.visibleRows.map((child) => childRow(h, child, work))
            ),
      moreButton(h, active.hiddenCount, "active"),
      lineage.previous.length === 0
        ? null
        : disclosure(
            h,
            {
              id: "work-previous",
              isOpen: work.isPreviousOpen,
              onToggle: () => Message.ClickedPreviousChildren(),
              isDisabled: false,
              attributes: { "data-testid": "work-previous-toggle" },
            },
            {
              glyph: Option.none(),
              title: `Previous (${String(lineage.previous.length)})`,
              tally: Option.none(),
              body: [
                h.ul
                  .attr("data-testid", "work-previous")
                  .class("flex min-w-0 flex-col")
                  .children(
                    previous.visibleRows.map((child) =>
                      childRow(h, child, work)
                    )
                  ),
                moreButton(h, previous.hiddenCount, "previous"),
              ],
            }
          )
    );
};

// ---------------------------------------------------------------------------------------------
// Steps

const stepsSection = (h: H, steps: ReadonlyArray<ChildStep>) =>
  h.section
    .attr("data-testid", "work-steps")
    .attr("aria-label", "Steps")
    .class("flex min-w-0 flex-col")
    .children(
      sectionHeading(h, "Steps", [
        word(
          h,
          `${String(doneStepCount(steps))} of ${String(steps.length)}`,
          "work-steps-count"
        ),
      ]),
      h.ol.class("flex min-w-0 flex-col").children(
        steps.map((step) => {
          const look = STEP_LOOK[step.state];

          return h.li
            .attr("data-testid", "work-step")
            .attr("data-step", step.kind)
            .attr("data-step-state", step.state)
            .attr("aria-current", step.state === "now" ? "step" : undefined)
            .class(classNames(ROW, "min-h-9 pointer-coarse:min-h-9"))
            .children(
              lookMark(h, look),
              title(h, step.title),
              Option.match(step.meta, {
                onNone: () => null,
                onSome: (meta) => word(h, meta, "work-step-meta"),
              }),
              word(h, look.word, "work-step-word")
            );
        })
      )
    );

// ---------------------------------------------------------------------------------------------
// Workflows

/** A node's state in the table's words: a running node is a working child, "Working" (U-14). */
const NODE_LOOK: Readonly<Record<NodeStatus, StateLook>> = {
  queued: STATE_LOOKS.queued,
  running: STATE_LOOKS.working,
  held: STATE_LOOKS.held,
  unknown: STATE_LOOKS.unknown,
  done: STATE_LOOKS.done,
  failed: STATE_LOOKS.failed,
  stopped: STATE_LOOKS.stopped,
  refused: STATE_LOOKS.refused,
};

/** A phase's state in the table's words; one not started yet is "To do", as a step is. */
const PHASE_LOOK: Readonly<Record<PhaseLabel, StateLook>> = {
  running: STATE_LOOKS.working,
  failed: STATE_LOOKS.failed,
  stopped: STATE_LOOKS.stopped,
  done: STATE_LOOKS.done,
  "not started": STATE_LOOKS.todo,
};

/** Where a workflow is drawn: its thread, and the panel's Stopping keys. */
interface WorkflowPlace {
  readonly threadId: ThreadId;
  readonly work: WorkState;
}

const nodeRow = (
  h: H,
  member: StepsNode,
  workflow: WorkflowRecord,
  place: WorkflowPlace
) => {
  const { node } = member;
  const key = stopKeyOf(workflow.id, Option.some(node.id));

  // Stopping the node or its whole workflow: the node's own word waits for the ledger.
  const isStopping =
    isLiveNodeStatus(member.status) &&
    (place.work.stoppingWork.includes(key) ||
      place.work.stoppingWork.includes(workflow.id));

  const look = isStopping ? STATE_LOOKS.stopping : NODE_LOOK[member.status];

  return h.li
    .attr("data-testid", "work-node")
    .attr("data-node-id", node.id)
    .attr("data-status", member.status)
    .attr("data-stopping", isStopping ? "true" : undefined)
    .class("flex min-w-0 items-center gap-(--space-1) ps-(--space-4)")
    .children(
      h.div
        .class(
          classNames(
            ROW,
            "min-h-9 flex-1 items-start py-(--space-1) pointer-coarse:min-h-9"
          )
        )
        .children(
          h.span
            .class("mt-0.5 inline-flex shrink-0")
            .children(lookMark(h, look)),
          h.span
            .class("flex min-w-0 flex-1 flex-col")
            .children(
              title(h, node.label),
              h.span
                .attr("data-slot", "work-node-detail")
                .class(classNames("min-w-0 truncate text-ink-3", TYPE.small))
                .children(nodeDetailText(member))
            ),
          word(h, look.word, "work-node-status")
        ),
      isStoppableNode(member, workflow) && !isStopping
        ? rowStop(h, {
            title: node.label,
            testId: "work-node-stop",
            isArmed: Option.contains(place.work.armedStop, key),
            message: Message.ClickedStopWorkflow({
              threadId: place.threadId,
              workflowId: workflow.id,
              nodeId: Option.some(node.id),
            }),
          })
        : null
    );
};

const workflowBlock = (h: H, group: WorkflowGroup, place: WorkflowPlace) => {
  const headline = workflowHeadline(group);
  const { workflow } = group;
  const isStopping = place.work.stoppingWork.includes(workflow.id);

  return h.div
    .attr("data-testid", "work-workflow")
    .attr("data-workflow-id", workflow.id)
    .attr("data-state", workflow.state)
    .attr("data-stopping", isStopping ? "true" : undefined)
    .class("flex min-w-0 flex-col")
    .children(
      h.div
        .class(
          "flex min-w-0 items-start gap-(--space-2) px-(--space-2) py-(--space-1)"
        )
        .children(
          h.div.class("flex min-w-0 flex-1 flex-col").children(
            h.span
              .class(
                classNames(
                  "min-w-0 truncate text-ink-1",
                  TYPE.ui,
                  WEIGHT_STRONG
                )
              )
              .children(headline.title),
            Option.match(headline.nodes, {
              onNone: () => null,
              onSome: (tally) =>
                h.span
                  .attr("data-slot", "work-workflow-tally")
                  .class(classNames("min-w-0 truncate text-ink-2", TYPE.small))
                  .children(tally),
            }),
            h.span
              .attr("data-slot", "work-workflow-spent")
              .class(
                classNames(
                  "min-w-0 truncate tabular-nums text-ink-3",
                  TYPE.small
                )
              )
              .children(spentText(group))
          ),
          isStoppableWorkflow(workflow)
            ? button(
                h,
                {
                  ...buttonDefaults<Message>(),
                  variant: "secondary",
                  size: "small",
                  isBusy: isStopping,
                  isDisabled: isStopping,
                  onClick: Option.some(
                    Message.ClickedStopWorkflow({
                      threadId: place.threadId,
                      workflowId: workflow.id,
                      nodeId: Option.none(),
                    })
                  ),
                  attributes: {
                    "data-testid": "work-workflow-stop",
                    "aria-label": `Stop workflow ${workflow.name}`,
                  },
                },
                [isStopping ? "Stopping" : "Stop workflow"]
              )
            : null
        ),
      h.ol.class("flex min-w-0 flex-col").children(
        ...group.unphasedNodes.map((member) =>
          nodeRow(h, member, workflow, place)
        ),
        ...group.phases.flatMap((phase) => {
          const label = phaseLabel(phase);
          const look = PHASE_LOOK[label];

          return [
            h.li
              .attr("data-testid", "work-phase")
              .attr("data-phase-state", phase.state)
              .class(classNames(ROW, "min-h-9 pointer-coarse:min-h-9"))
              .children(
                lookMark(h, look),
                title(h, phase.title),
                h.span
                  .class(
                    classNames("shrink-0 tabular-nums text-ink-3", TYPE.small)
                  )
                  .children(
                    `${String(phase.settledCount)}/${String(phase.members.length)}`
                  ),
                word(h, look.word, "work-phase-label")
              ),
            ...phase.members.map((member) =>
              nodeRow(h, member, workflow, place)
            ),
          ];
        })
      )
    );
};

const workflowsSection = (
  h: H,
  workflows: ReadonlyArray<WorkflowGroup>,
  place: WorkflowPlace
) =>
  h.section
    .attr("data-testid", "work-workflows")
    .attr("aria-label", "Workflows")
    .class("flex min-w-0 flex-col gap-(--space-1)")
    .children(
      sectionHeading(h, "Workflows"),
      ...workflows.map((group) => workflowBlock(h, group, place))
    );

const failureLine = (h: H, failure: string) =>
  h.div
    .attr("data-testid", "work-failure")
    .attr("role", "alert")
    .class(
      classNames(
        "flex min-w-0 items-start gap-(--space-2) rounded-(--radius-small) border border-stroke-1 px-(--space-2) py-(--space-1-5) text-ink-1",
        TYPE.small
      )
    )
    .children(
      mark(h, "failed"),
      h.span.class("min-w-0 flex-1").children(failure),
      h.button
        .attr("type", "button")
        .on("click", Message.ClickedDismissWorkFailure())
        .class(buttonClass("ghost", "small"))
        .children("Dismiss")
    );

/**
 * The work panel for `shown`, on the sheet: under `lg` a modal sheet (a dialog over a scrim,
 * bottom sheet on the phone), from `lg` a column beside the chat that leaves the page in use.
 */
export const workPanel = (
  h: H,
  work: WorkState,
  shown: WorkInputs,
  isWide: boolean
) => {
  const config: SheetConfig<Message> = {
    ...sheetDefaults<Message>(WORK_PANEL_ID, "Work"),
    layout: "list",
    closeLabel: "Close the work panel",
    attributes: { "data-testid": "work-panel" },
    scrimAttributes: { "data-testid": "work-scrim" },
    closeAttributes: { "data-testid": "work-close" },
  };

  const body = [
    Option.match(work.failure, {
      onNone: () => null,
      onSome: (failure) => failureLine(h, failure),
    }),
    ancestorsList(h, shown.lineage),
    Option.match(shown.steps, {
      onNone: () => null,
      onSome: (steps) => stepsSection(h, steps),
    }),
    lineageSection(h, shown.lineage, work),
    shown.workflows.length === 0
      ? null
      : workflowsSection(h, shown.workflows, {
          threadId: shown.threadId,
          work,
        }),
  ];

  return isWide
    ? sideColumn(
        h,
        { ...config, onClose: Option.some(Message.ClickedCloseWork()) },
        body,
        []
      )
    : modalSheet(
        h,
        { ...config, role: "dialog", onClose: Message.ClickedCloseWork() },
        body,
        []
      );
};

/**
 * The work panel while it is open; nothing while closed, or off a thread with something to show.
 */
export const workPanelView = (
  h: H,
  work: WorkState,
  { inputs, isWide }: WorkViewInputs
) =>
  work.isOpen && Option.isSome(inputs)
    ? workPanel(h, work, inputs.value, isWide)
    : null;

const WorkInputsSchema = Schema.declare(
  (input): input is WorkInputs =>
    Predicate.isObject(input) && Predicate.hasProperty(input, "lineage")
);

/** What the shell gives the panel: its state, the open thread's work, and the window's width. */
export const WorkPanelProps = Schema.Struct({
  work: WorkState,
  inputs: WorkInputsSchema,
  isWide: Schema.Boolean,
});

export type WorkPanelProps = typeof WorkPanelProps.Type;

/** The panel, as its own chunk; every Message it sends goes back to the shell. */
export const WorkPanel = Html.component({
  name: "WorkPanel",
  props: WorkPanelProps,
  model: Schema.Struct({}),
  message: Message,
  events: Message,
}).make({
  init: () => ({}),
  update: ($, message) => $.emit(message),
  view: (h) => workPanel(h, h.props.work, h.props.inputs, h.props.isWide),
});
