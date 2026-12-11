import type {
  WorkflowDeclineReason,
  WorkflowStatus,
} from "@cairn/domain/aggregates/Workflow";
import { BRAIN_KEY, ThreadId } from "@cairn/domain/Ids";
import type { ApprovalKind } from "@cairn/domain/Types";
import type { ShellSidebar } from "@cairn/domain/views/ShellSidebarView";
import { WORKFLOW_RUNS_KEPT } from "@cairn/domain/views/WorkflowRunsView";
import type {
  WorkflowRunLine,
  WorkflowRuns,
} from "@cairn/domain/views/WorkflowRunsView";
import { DateTime, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { titleOr } from "../features/Describe.ts";
import type { Status } from "../kit/Badge.ts";
import { CountBadge, StatusBadge } from "../kit/Badge.ts";
import { ToggleChip } from "../kit/Chip.ts";
import {
  classNames,
  FEEDBACK_MOTION,
  FOCUS_RING,
  PRESS_FEEDBACK,
  TYPE,
  WEIGHT_STRONG,
} from "../kit/Classes.ts";
import { CairnUi } from "../queries/CairnUi.ts";

export const RunFilter = Schema.Literals([
  "all",
  "needs_you",
  "running",
  "finished",
  "failed",
  "stopped",
  "declined",
]);

export type RunFilter = typeof RunFilter.Type;

export const WorkflowsPageProps = Schema.Struct({
  timeZone: Schema.String,
});

export const WorkflowsPageMessage = UiSchema.TaggedEnum({
  PickedFilter: { filter: RunFilter },
  ClickedRun: { threadId: ThreadId },
});

export type WorkflowsPageMessage = typeof WorkflowsPageMessage.Type;

export const WorkflowsPageEvents = UiSchema.TaggedEnum({
  OpenedRun: { threadId: ThreadId },
});

export const WorkflowsPageModel = Schema.Struct({
  filter: RunFilter,
});

export type WorkflowsPageModel = typeof WorkflowsPageModel.Type;

const WorkflowsPageDef = Html.component({
  name: "WorkflowsPage",
  props: WorkflowsPageProps,
  model: WorkflowsPageModel,
  message: WorkflowsPageMessage,
  events: WorkflowsPageEvents,
  queries: {
    runs: {
      query: CairnUi.WorkflowRunsView,
      args: () => ({ key: BRAIN_KEY }),
    },
    sidebar: {
      query: CairnUi.ShellSidebarView,
      args: () => ({ key: BRAIN_KEY }),
    },
  },
});

type H = Html.H<WorkflowsPageMessage>;

const FILTER_LABEL: Readonly<Record<RunFilter, string>> = {
  all: "All",
  needs_you: "Needs you",
  running: "Running",
  finished: "Finished",
  failed: "Failed",
  stopped: "Stopped",
  declined: "Declined",
};

const FILTERS: ReadonlyArray<RunFilter> = RunFilter.literals;

const STATUS_FILTER: Readonly<Record<WorkflowStatus, RunFilter>> = {
  proposed: "needs_you",
  approved: "running",
  running: "running",
  finished: "finished",
  failed: "failed",
  stopped: "stopped",
  declined: "declined",
};

const RUN_STATUS: Readonly<Record<WorkflowStatus, Status>> = {
  proposed: { tone: "waiting", mark: "needs", word: "Proposed" },
  approved: { tone: "accent", mark: "todo", word: "Approved" },
  running: { tone: "working", mark: "busy", word: "Running" },
  finished: { tone: "done", mark: "done", word: "Finished" },
  failed: { tone: "failed", mark: "failed", word: "Failed" },
  stopped: { tone: "neutral", mark: "idle", word: "Stopped" },
  declined: { tone: "neutral", mark: "idle", word: "Declined" },
};

const REQUEST_WORD: Readonly<Record<ApprovalKind, string>> = {
  tool_gate: "a tool approval",
  subagent_brief: "a brief",
  question: "a question",
  workflow_launch: "its launch card",
  budget_raise: "a budget raise",
  goal_criteria: "goal criteria",
  secret_request: "a secret",
};

export const matchesFilter = (
  run: WorkflowRunLine,
  filter: RunFilter
): boolean => {
  if (filter === "all") {
    return true;
  }

  return filter === "needs_you"
    ? run.needsYou
    : STATUS_FILTER[run.status] === filter;
};

const DECLINED_STATUS: Readonly<Record<WorkflowDeclineReason, Status>> = {
  user_declined: RUN_STATUS.declined,
  sent_back: { tone: "neutral", mark: "idle", word: "Sent back" },
  run_stopped: { tone: "neutral", mark: "idle", word: "Not started" },
};

const statusOf = (run: WorkflowRunLine): Status =>
  run.status === "declined"
    ? Option.match(run.declineReason, {
        onNone: () => RUN_STATUS.declined,
        onSome: (reason) => DECLINED_STATUS[reason],
      })
    : RUN_STATUS[run.status];

const listText = (words: ReadonlyArray<string>): string =>
  words.length <= 1
    ? words.join("")
    : `${words.slice(0, -1).join(", ")} and ${words.at(-1) ?? ""}`;

export const needsYouText = (run: WorkflowRunLine): Option.Option<string> => {
  if (!run.needsYou) {
    return Option.none();
  }

  const asks = run.requestKinds.filter((kind) => kind !== "workflow_launch");
  const launchWaits =
    run.awaitingGo || run.requestKinds.includes("workflow_launch");

  if (run.awaitingGo && asks.length === 0) {
    return Option.some(
      "Only proposed: it waits for your Go on its launch card."
    );
  }

  const words = [
    ...(launchWaits ? [REQUEST_WORD.workflow_launch] : []),
    ...asks.map((kind) => REQUEST_WORD[kind]),
  ];

  return words.length === 0
    ? Option.none()
    : Option.some(`Waiting on you: ${listText(words)}.`);
};

const countText = (count: number, word: string): string =>
  `${String(count)} ${word}`;

const NO_NODES: Readonly<Record<WorkflowStatus, Option.Option<string>>> = {
  proposed: Option.none(),
  approved: Option.some("Starting"),
  running: Option.some("No nodes yet"),
  finished: Option.some("No nodes ran"),
  failed: Option.some("No nodes ran"),
  stopped: Option.some("No nodes ran"),
  declined: Option.none(),
};

const nodeCountsText = (run: WorkflowRunLine): string =>
  [
    `${String(run.doneCount)} of ${countText(run.nodeCount, run.nodeCount === 1 ? "node" : "nodes")} done`,
    ...(run.failedCount > 0 ? [`${String(run.failedCount)} failed`] : []),
    ...(run.liveCount > 0 ? [`${String(run.liveCount)} live`] : []),
  ].join(", ");

export const progressText = (run: WorkflowRunLine): Option.Option<string> =>
  run.nodeCount === 0
    ? NO_NODES[run.status]
    : Option.some(
        Option.match(run.currentPhase, {
          onNone: () => nodeCountsText(run),
          onSome: (phase) => `${nodeCountsText(run)} · ${phase}`,
        })
      );

const MONTHS: ReadonlyArray<string> = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

const twoDigits = (value: number): string => String(value).padStart(2, "0");

const zoneOf = (id: string): DateTime.TimeZone =>
  Option.getOrElse(DateTime.zoneMakeNamed(id), () => DateTime.zoneMakeLocal());

const whenText = (at: DateTime.Utc, zone: DateTime.TimeZone): string => {
  const parts = DateTime.toParts(DateTime.setZone(at, zone));

  return `${MONTHS[parts.month - 1] ?? ""} ${String(parts.day)}, ${String(parts.year)}, ${twoDigits(parts.hour)}:${twoDigits(parts.minute)}`;
};

export const timesText = (
  run: WorkflowRunLine,
  zone: DateTime.TimeZone
): string => {
  const started = Option.match(run.startedAt, {
    onNone: () => `Proposed ${whenText(run.proposedAt, zone)}`,
    onSome: (at) => `Started ${whenText(at, zone)}`,
  });

  return Option.match(run.endedAt, {
    onNone: () => started,
    onSome: (at) => `${started}, ended ${whenText(at, zone)}`,
  });
};

const runsOf = <E>(
  result: AsyncResult.AsyncResult<
    { readonly state: Option.Option<WorkflowRuns> },
    E
  >
): Option.Option<WorkflowRuns> =>
  AsyncResult.isSuccess(result) ? result.value.state : Option.none();

const sidebarOf = <E>(
  result: AsyncResult.AsyncResult<
    { readonly state: Option.Option<ShellSidebar> },
    E
  >
): Option.Option<ShellSidebar> =>
  AsyncResult.isSuccess(result) ? result.value.state : Option.none();

const placeIn = (shown: ShellSidebar, threadId: ThreadId): string =>
  Option.match(
    Option.fromUndefinedOr(
      shown.threads.find((thread) => thread.threadId === threadId)
    ),
    {
      onNone: () => "An archived thread",
      onSome: (thread) => {
        const project = Option.fromUndefinedOr(
          shown.projects.find((line) => line.projectId === thread.projectId)
        );
        const title = titleOr(
          thread.title,
          Option.exists(project, (line) =>
            Option.contains(line.projectThreadId, threadId)
          )
            ? "Project thread"
            : "Untitled thread"
        );

        return Option.match(project, {
          onNone: () => title,
          onSome: (line) => `${title} · ${line.title}`,
        });
      },
    }
  );

export const threadPlaceOf = (
  sidebar: Option.Option<ShellSidebar>,
  threadId: ThreadId
): Option.Option<string> =>
  Option.map(sidebar, (shown) => placeIn(shown, threadId));

const ROW_CLASS = classNames(
  "flex w-full min-w-0 flex-col gap-(--space-1-5) rounded-(--radius-large) bg-surface-raised p-(--space-4) text-start shadow-[inset_0_0_0_1px_var(--stroke-1)] hover:bg-select-1",
  FOCUS_RING,
  FEEDBACK_MOTION,
  PRESS_FEEDBACK
);

const runRow = (
  h: H,
  run: WorkflowRunLine,
  sidebar: Option.Option<ShellSidebar>,
  zone: DateTime.TimeZone
) => {
  const waiting = needsYouText(run);
  const place = threadPlaceOf(sidebar, run.threadId);
  const progress = progressText(run);

  return h.li
    .key(run.workflowId)
    .attrs({
      "data-run": run.workflowId,
      "data-status": run.status,
      "data-needs-you": String(run.needsYou),
    })
    .children(
      h.button
        .attrs({
          type: "button",
          "data-slot": "workflow-run",
          "aria-label": `${run.name}, ${statusOf(run).word}${run.needsYou ? ", needs you" : ""}. Open its thread`,
        })
        .class(ROW_CLASS)
        .on(
          "click",
          WorkflowsPageMessage.ClickedRun({ threadId: run.threadId })
        )
        .children(
          h.span
            .class("flex min-w-0 flex-wrap items-center gap-(--space-2)")
            .children(
              h.span
                .attr("data-slot", "run-name")
                .class(
                  "min-w-0 flex-1 break-words text-ink-1",
                  TYPE.body,
                  WEIGHT_STRONG
                )
                .children(run.name),
              StatusBadge(h, statusOf(run))
            ),
          Option.isSome(place) &&
            h.span
              .attr("data-slot", "run-thread")
              .class("min-w-0 truncate text-ink-2", TYPE.small)
              .children(place.value),
          Option.isSome(waiting) &&
            h.span
              .attr("data-slot", "run-needs-you")
              .class("text-tone-waiting", TYPE.small)
              .children(waiting.value),
          Option.isSome(progress) &&
            h.span
              .attr("data-slot", "run-progress")
              .class("text-ink-2", TYPE.small)
              .children(progress.value),
          h.span
            .attr("data-slot", "run-times")
            .class("text-ink-3 tabular-nums", TYPE.micro)
            .children(timesText(run, zone))
        )
    );
};

const filterBar = (
  h: H,
  runs: ReadonlyArray<WorkflowRunLine>,
  picked: RunFilter
) =>
  h.div
    .attrs({ role: "group", "aria-label": "Show runs" })
    .class("flex flex-wrap gap-(--space-2)")
    .children(
      FILTERS.map((filter) => {
        const count = runs.filter((run) => matchesFilter(run, filter)).length;
        const shown =
          filter === "all" ||
          filter === "needs_you" ||
          filter === picked ||
          count > 0;

        return (
          shown &&
          ToggleChip(
            h,
            {
              isPressed: filter === picked,
              onPress: Option.some(
                WorkflowsPageMessage.PickedFilter({ filter })
              ),
            },
            {
              glyph: Option.none(),
              label: FILTER_LABEL[filter],
              count: Option.some(count),
            }
          )
        );
      })
    );

const emptyText = (filter: RunFilter): string =>
  filter === "all"
    ? "No workflow runs yet. A thread proposes one when it fans work out across nodes, and its launch card waits for your Go."
    : `No ${FILTER_LABEL[filter].toLowerCase()} runs.`;

export const WorkflowsPageNoDeps = WorkflowsPageDef.make({
  init: () => ({ filter: "all" }),
  update: {
    PickedFilter: ($, { filter }) => $.evolve({ filter }),
    ClickedRun: ($, { threadId }) =>
      $.emit(WorkflowsPageEvents.OpenedRun({ threadId })),
  },
  view: (h, model) => {
    const zone = zoneOf(h.props.timeZone);
    const sidebar = sidebarOf(h.queries.sidebar);
    const shown = runsOf(h.queries.runs);
    const runs = Option.match(shown, {
      onNone: (): ReadonlyArray<WorkflowRunLine> => [],
      onSome: (view) => view.runs,
    });
    const needsYou = Option.match(shown, {
      onNone: () => 0,
      onSome: (view) => view.needsYouCount,
    });
    const listed = runs.filter((run) => matchesFilter(run, model.filter));

    return h.main
      .attrs({ "data-slot": "workflows-page", "aria-label": "Workflows" })
      .class(
        "mx-auto flex w-full max-w-3xl flex-col gap-(--space-4) overflow-y-auto px-(--space-4) py-(--space-6)"
      )
      .children(
        h.header.class("flex flex-wrap items-center gap-(--space-3)").children(
          h.h1
            .class("min-w-0 flex-1 text-ink-1", TYPE.title, WEIGHT_STRONG)
            .children("Workflows"),
          needsYou > 0 &&
            h.span.attr("data-slot", "workflows-needs-you").children(
              StatusBadge(h, {
                tone: "waiting",
                mark: "needs",
                word: `${String(needsYou)} ${needsYou === 1 ? "needs" : "need"} you`,
              })
            )
        ),
        h.p
          .class("text-ink-2", TYPE.small)
          .children(
            `Every workflow run this brain's threads launched, newest first, the newest ${String(WORKFLOW_RUNS_KEPT)} kept. Open one to see its thread and work panel. Times show in ${h.props.timeZone}.`
          ),
        AsyncResult.match(h.queries.runs, {
          onInitial: () =>
            h.p.class("text-ink-3").children("Reading workflow runs"),
          onFailure: () =>
            h.p
              .attr("role", "alert")
              .class("text-tone-failed")
              .children("Workflow runs could not be read."),
          onSuccess: () =>
            h.div.class("flex flex-col gap-(--space-4)").children(
              runs.length > 0 && filterBar(h, runs, model.filter),
              listed.length === 0
                ? h.p
                    .attr("data-slot", "workflows-empty")
                    .class("text-ink-3")
                    .children(
                      emptyText(runs.length === 0 ? "all" : model.filter)
                    )
                : h.ul
                    .attr("aria-label", "Workflow runs")
                    .class("flex flex-col gap-(--space-3)")
                    .children(
                      listed.map((run) => runRow(h, run, sidebar, zone))
                    )
            ),
        })
      );
  },
});

const WorkflowsWaitingDef = Html.component({
  name: "WorkflowsWaiting",
  model: Schema.Struct({}),
  message: UiSchema.TaggedEnum({}),
  queries: {
    runs: {
      query: CairnUi.WorkflowRunsView,
      args: () => ({ key: BRAIN_KEY }),
    },
  },
});

export const WorkflowsWaitingNoDeps = WorkflowsWaitingDef.make({
  init: () => ({}),
  update: {},
  view: (h) => {
    const count = Option.match(runsOf(h.queries.runs), {
      onNone: () => 0,
      onSome: (view) => view.needsYouCount,
    });

    return h.span
      .attrs({ "data-slot": "workflows-waiting" })
      .class("inline-flex empty:hidden")
      .children(
        count > 0 &&
          h.span
            .attr("aria-hidden", "true")
            .class("inline-flex")
            .children(CountBadge(h, "waiting", count)),
        count > 0 &&
          h.span
            .attr("data-slot", "workflows-waiting-words")
            .class("sr-only")
            .children(
              `, ${String(count)} ${count === 1 ? "needs" : "need"} you`
            )
      );
  },
});
