import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import { BrainId, ThreadId } from "@cairn/domain/Ids";
import type { ApprovalLine } from "@cairn/domain/views/ThreadDetailView";
import { Match, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { SendShortcut } from "../../domain/ClientSettings.ts";
import { StatusBadge } from "../../kit/Badge.ts";
import { Banner } from "../../kit/Banner.ts";
import { Button, buttonDefaults, IconButton } from "../../kit/Button.ts";
import { ToggleChip } from "../../kit/Chip.ts";
import { TYPE, WEIGHT_MEDIUM, WEIGHT_STRONG } from "../../kit/Classes.ts";
import { Icon, ProviderMark } from "../../kit/Icons.ts";
import { SCRIM_CLASS } from "../../kit/Sheet.ts";
import { LoadEarlierTranscript } from "../../queries/BrainCommands.ts";
import { CairnUi } from "../../queries/CairnUi.ts";
import { MintId } from "../../queries/ClientCommands.ts";
import { TranscriptQuery } from "../../queries/TranscriptQuery.ts";
import { hasEarlier } from "../../queries/TranscriptState.ts";
import type { LiveText } from "../../queries/TranscriptState.ts";
import type { TranscriptItem } from "../../queries/TranscriptWire.ts";
import { Message as ListMessage } from "../../timeline/list/Message.ts";
import {
  Model as ListModel,
  init as listInit,
} from "../../timeline/list/Model.ts";
import { update as listUpdate } from "../../timeline/list/Update.ts";
import { measuredList } from "../../timeline/list/View.ts";
import { commandFailureText, runFailureText, titleOr } from "../Describe.ts";
import { parseModelSpec } from "../models/ModelSpecDisplay.ts";
import { ApprovalCardNoDeps, approvalTitle } from "./ApprovalCard.ts";
import { ComposerNoDeps, ComposerTarget } from "./Composer.ts";
import { GoalPanelNoDeps } from "./GoalPanel.ts";
import { estimatedHeightOf, partsOf, plainTextOf } from "./TranscriptRows.ts";
import { runStatus, WorkPanelNoDeps } from "./WorkPanel.ts";

export const ThreadPanel = Schema.Literals(["none", "work", "goal"]);

export type ThreadPanel = typeof ThreadPanel.Type;

export const ThreadViewMessage = UiSchema.TaggedEnum({
  GotList: { message: ListMessage },
  ClickedLoadEarlier: {},
  AskedRefresh: {},
  CancelledRefresh: {},
  ConfirmedRefresh: {},
  MintedRefresh: { threadId: Schema.String },
  Refreshed: { threadId: ThreadId },
  FailedRefresh: { reason: Schema.String },
  ClickedPanel: { panel: ThreadPanel },
  OpenedThread: { threadId: ThreadId },
  Ignored: {},
});

export type ThreadViewMessage = typeof ThreadViewMessage.Type;

export const ThreadViewEvents = UiSchema.TaggedEnum({
  OpenedThread: { threadId: ThreadId },
  ToggledPanel: { panel: ThreadPanel },
  Replaced: { threadId: ThreadId },
});

export const ThreadViewProps = Schema.Struct({
  brainId: BrainId,
  threadId: ThreadId,
  sendShortcut: SendShortcut,
  panel: ThreadPanel,
});

export type ThreadViewProps = typeof ThreadViewProps.Type;

export const ThreadViewModel = Schema.Struct({
  list: ListModel,
  confirmingRefresh: Schema.Boolean,
  error: Schema.Option(Schema.String),
});

export type ThreadViewModel = typeof ThreadViewModel.Type;

type Row =
  | { readonly _tag: "Entry"; readonly item: TranscriptItem }
  | { readonly _tag: "Live"; readonly live: LiveText }
  | { readonly _tag: "Approval"; readonly line: ApprovalLine };

const ThreadViewDef = Html.component({
  name: "ThreadView",
  props: ThreadViewProps,
  model: ThreadViewModel,
  message: ThreadViewMessage,
  events: ThreadViewEvents,
  queries: {
    detail: {
      query: CairnUi.ThreadDetailView,
      args: ({ props }) => ({ key: props.threadId }),
    },
    goal: {
      query: CairnUi.GoalPanelView,
      args: ({ props }) => ({ key: props.threadId }),
    },
    transcript: {
      query: TranscriptQuery,
      args: ({ props }) => ({
        brainId: props.brainId,
        threadId: props.threadId,
      }),
    },
  },
});

const threadOf = (
  result: AsyncResult.AsyncResult<
    {
      readonly state: Option.Option<{
        readonly thread: ThreadRecord | { readonly _tag: "Absent" };
      }>;
    },
    unknown
  >
): Option.Option<ThreadRecord> =>
  AsyncResult.isSuccess(result)
    ? Option.flatMap(result.value.state, ({ thread }) =>
        thread._tag === "Thread" ? Option.some(thread) : Option.none()
      )
    : Option.none();

const handleConfirmedRefresh = ThreadViewDef.update("ConfirmedRefresh", ($) =>
  $.evolve({ confirmingRefresh: false, error: Option.none() }).run(
    MintId.make({ prefix: "thread" }).pipe(
      Command.map((threadId) => ThreadViewMessage.MintedRefresh({ threadId }))
    )
  )
);

const handleMintedRefresh = ThreadViewDef.update(
  "MintedRefresh",
  ($, { threadId }) => {
    const thread = threadOf($.queries.detail);

    if (Option.isNone(thread)) {
      return $.evolve({
        error: Option.some("This thread is not loaded yet. Try again."),
      });
    }

    const current = thread.value;
    const fresh = ThreadId.make(threadId);

    return $.run(
      CairnUi.RefreshProjectThread.make({
        input: {
          projectId: current.projectId,
          replaces: $.props.threadId,
          threadId: fresh,
          launch: {
            title: Option.none(),
            model: current.model,
            workspace: current.workspace,
            modeCeiling: current.modeCeiling,
            permissions: current.permissions,
            budget: {
              maxListMicros: current.budget.maxListMicros,
              maxTokens: current.budget.maxTokens,
              warnPercent: current.budget.warnPercent,
            },
          },
        },
      }).pipe(
        Command.match({
          onSuccess: () => ThreadViewMessage.Refreshed({ threadId: fresh }),
          onFailure: (failure) =>
            ThreadViewMessage.FailedRefresh({
              reason: commandFailureText(failure),
            }),
        })
      )
    );
  }
);

const keyOf = (row: Row): string =>
  Match.valueTags(row, {
    Entry: ({ item }) => `entry:${String(item.entryId)}`,
    Live: () => "live",
    Approval: ({ line }) => `approval:${line.approvalId}`,
  });

export const toolOutputRevision = (
  output: Readonly<Record<string, string>>
): string => {
  const chunks = Object.values(output);

  return `${String(chunks.length)}:${String(chunks.reduce((total, chunk) => total + chunk.length, 0))}`;
};

const revisionOf = (row: Row): string =>
  Match.valueTags(row, {
    Entry: ({ item }) =>
      `${String(item.offset)}:${item.truncated ? "cut" : "whole"}`,
    Live: ({ live }) =>
      `${String(live.text.length)}:${String(live.thinking.length)}:${toolOutputRevision(live.toolOutput)}`,
    Approval: ({ line }) => line.approval.status,
  });

const estimateOf = (row: Row): number =>
  Match.valueTags(row, {
    Entry: ({ item }) => estimatedHeightOf(plainTextOf(item)),
    Live: ({ live }) => estimatedHeightOf(live.text),
    Approval: () => 260,
  });

const ROLE_LABEL: Readonly<Record<TranscriptItem["role"], string>> = {
  user: "You",
  brain_input: "Brain",
  notice: "Notice",
  note: "Note",
  assistant: "Assistant",
  tool_result: "Tool result",
  compaction: "Compacted",
  reset: "Reset",
  other: "Entry",
};

const ROW_CLASS: Readonly<Record<TranscriptItem["role"], string>> = {
  user: "ms-auto max-w-[82%] rounded-[14px_14px_4px_14px] bg-select-2 px-3.5 py-2.5 text-ink-1",
  brain_input: "rounded-(--radius-medium) bg-select-1 px-3 py-2 text-ink-2",
  notice:
    "rounded-(--radius-small) bg-tone-waiting-wash px-3 py-1.5 text-ink-2",
  note: "px-3 py-1 text-ink-3",
  assistant: "px-0.5 py-1.5 text-ink-1",
  tool_result:
    "rounded-(--radius-small) bg-surface-sunken px-3 py-1.5 font-(family-name:--font-code) text-ink-2",
  compaction: "px-3 py-1 text-ink-3",
  reset: "px-3 py-1 text-ink-3",
  other: "px-3 py-1 text-ink-3",
};

const entryView = (h: Html.H<ThreadViewMessage>, item: TranscriptItem) =>
  h.article
    .attrs({
      "data-slot": "transcript-row",
      "data-role": item.role,
      "aria-label": ROLE_LABEL[item.role],
    })
    .class("flex flex-col gap-(--space-1) pb-(--space-3)", TYPE.body)
    .children(
      h.div
        .class(
          "flex flex-col gap-(--space-1) whitespace-pre-wrap break-words",
          ROW_CLASS[item.role]
        )
        .children(
          (item.role === "brain_input" ||
            item.role === "notice" ||
            item.role === "tool_result") &&
            h.span
              .class("text-ink-3", TYPE.micro, WEIGHT_MEDIUM)
              .children(ROLE_LABEL[item.role]),
          partsOf(item).map((part) =>
            Match.valueTags(part, {
              Text: ({ text }) => h.p.children(text),
              Thinking: ({ text }) =>
                h.details
                  .class("text-ink-3", TYPE.small)
                  .children(h.summary.children("Thinking"), h.p.children(text)),
              ToolCall: ({ name, input }) =>
                h.div
                  .attrs({ "data-slot": "tool-call", "data-tool": name })
                  .class(
                    "flex min-w-0 items-center gap-(--space-1) rounded-(--radius-small) bg-surface-sunken px-(--space-2) py-(--space-1) text-ink-2",
                    TYPE.small
                  )
                  .children(
                    Icon(h, "Wrench", "small"),
                    h.span.class(WEIGHT_MEDIUM).children(name),
                    h.code.class("min-w-0 truncate text-ink-3").children(input)
                  ),
            })
          ),
          item.truncated &&
            h.span
              .class("text-ink-3", TYPE.micro)
              .children("Shortened for the screen.")
        )
    );

const liveView = (h: Html.H<ThreadViewMessage>, live: LiveText) =>
  h.article
    .attrs({
      "data-slot": "live-row",
      "aria-live": "polite",
      "aria-label": "Assistant is writing",
    })
    .class(
      "flex flex-col gap-(--space-1) whitespace-pre-wrap break-words px-(--space-1) pb-(--space-3) text-ink-1",
      TYPE.body
    )
    .children(
      live.thinking !== "" &&
        h.p.class("text-ink-3", TYPE.small).children(live.thinking),
      live.text !== "" && h.p.children(live.text),
      Object.entries(live.toolOutput).map(([callId, chunk]) =>
        h.pre
          .key(callId)
          .class(
            "max-h-40 overflow-auto rounded-(--radius-small) bg-surface-sunken p-(--space-2) text-ink-2",
            TYPE.small
          )
          .children(chunk)
      )
    );

const approvalPlaceholder = (
  h: Html.H<ThreadViewMessage>,
  line: ApprovalLine
) =>
  h.div
    .class("rounded-(--radius-medium) border border-stroke-1 p-(--space-4)")
    .children(approvalTitle(line.approval));

const approvalRow = (h: Html.H<ThreadViewMessage>, line: ApprovalLine) =>
  h.div.class("pb-(--space-3)").children(
    ApprovalCardNoDeps(h, {
      key: line.approvalId,
      props: {
        threadId: line.approval.threadId,
        approvalId: line.approvalId,
        approval: line.approval,
      },
      onEmit: { Answered: () => ThreadViewMessage.Ignored() },
    })
  );

const rowView = (h: Html.H<ThreadViewMessage>, row: Row) =>
  Match.valueTags(row, {
    Entry: ({ item }) => entryView(h, item),
    Live: ({ live }) => liveView(h, live),
    Approval: ({ line }) => approvalRow(h, line),
  });

const rowsOf = (
  items: ReadonlyArray<TranscriptItem>,
  live: LiveText,
  approvals: ReadonlyArray<ApprovalLine>
): ReadonlyArray<Row> => [
  ...items.map((item): Row => ({ _tag: "Entry", item })),
  ...(live.text === "" &&
  live.thinking === "" &&
  Object.keys(live.toolOutput).length === 0
    ? []
    : [{ _tag: "Live", live } satisfies Row]),
  ...approvals
    .filter(
      (line) =>
        line.approval.status === "pending" && line.approval.route === "user"
    )
    .map((line): Row => ({ _tag: "Approval", line })),
];

const workspaceLabel = (thread: ThreadRecord): string =>
  Match.valueTags(thread.workspace, {
    ProjectCheckout: ({ branch }) => titleOr(branch, "Project checkout"),
    GitWorktree: ({ branch, baseRef }) =>
      titleOr(branch, `Worktree from ${baseRef}`),
    ScratchDir: () => "Scratch",
  });

const panelBody = (h: Html.H<ThreadViewMessage>, props: ThreadViewProps) => {
  if (props.panel === "none") {
    return null;
  }

  const title = props.panel === "work" ? "Work" : "Goal";

  return [
    h.div
      .key("panel-scrim")
      .class(SCRIM_CLASS, "lg:hidden")
      .attr("aria-hidden", "true")
      .on("click", ThreadViewMessage.ClickedPanel({ panel: "none" })),
    h.aside
      .key("panel")
      .attrs({
        "data-slot": "thread-panel",
        "data-panel": props.panel,
        "aria-label": title,
      })
      .class(
        "fixed inset-x-0 bottom-0 z-(--layer-sheet) flex max-h-[85%] flex-col gap-(--space-3) overflow-y-auto rounded-t-(--radius-large) bg-surface-overlay p-(--space-4) shadow-(--elevation-3)",
        "lg:static lg:z-auto lg:max-h-none lg:w-[20rem] lg:shrink-0 lg:rounded-none lg:border-l lg:border-stroke-1 lg:bg-surface-panel lg:shadow-none"
      )
      .children(
        h.div.class("flex items-center justify-between").children(
          h.h2.class("text-ink-1", WEIGHT_STRONG).children(title),
          IconButton(
            h,
            {
              ...buttonDefaults<ThreadViewMessage>(),
              variant: "ghost",
              size: "small",
              onPress: Option.some(
                ThreadViewMessage.ClickedPanel({ panel: "none" })
              ),
            },
            `Close ${title.toLowerCase()} panel`,
            Icon(h, "X")
          )
        ),
        props.panel === "work"
          ? WorkPanelNoDeps(h, {
              key: props.threadId,
              props: { threadId: props.threadId },
              onEmit: {
                OpenedThread: ({ threadId }) =>
                  ThreadViewMessage.OpenedThread({ threadId }),
              },
            })
          : GoalPanelNoDeps(h, {
              key: props.threadId,
              props: { threadId: props.threadId },
            })
      ),
  ];
};

export const ThreadViewNoDeps = ThreadViewDef.make({
  init: ({ props }) => ({
    list: listInit(`transcript-${props.threadId}`),
    confirmingRefresh: false,
    error: Option.none(),
  }),
  update: {
    GotList: ($, { message }) =>
      $.evolve({ list: listUpdate($.model.list, message) }),
    ClickedLoadEarlier: ($) =>
      $.run(
        LoadEarlierTranscript.make({
          brainId: $.props.brainId,
          threadId: $.props.threadId,
        })
      ),
    AskedRefresh: ($) => $.evolve({ confirmingRefresh: true }),
    CancelledRefresh: ($) => $.evolve({ confirmingRefresh: false }),
    ConfirmedRefresh: handleConfirmedRefresh,
    MintedRefresh: handleMintedRefresh,
    Refreshed: ($, { threadId }) =>
      $.emit(ThreadViewEvents.Replaced({ threadId })),
    FailedRefresh: ($, { reason }) => $.evolve({ error: Option.some(reason) }),
    ClickedPanel: ($, { panel }) =>
      $.emit(
        ThreadViewEvents.ToggledPanel({
          panel: panel === $.props.panel ? "none" : panel,
        })
      ),
    OpenedThread: ($, { threadId }) =>
      $.emit(ThreadViewEvents.OpenedThread({ threadId })),
    Ignored: ($) => $.model,
  },
  view: (h, model) => {
    const { props } = h;
    const thread = threadOf(h.queries.detail);
    const detail = AsyncResult.isSuccess(h.queries.detail)
      ? h.queries.detail.value.state
      : Option.none();
    const approvals = Option.match(detail, {
      onNone: (): ReadonlyArray<ApprovalLine> => [],
      onSome: (state) => state.approvals,
    });
    const descendantAsks = Option.match(detail, {
      onNone: (): ReadonlyArray<ApprovalLine> => [],
      onSome: (state) =>
        state.descendantRequests.filter(
          (line) =>
            line.approval.status === "pending" &&
            line.approval.route === "user" &&
            line.approval.threadId !== props.threadId
        ),
    });
    const goal = AsyncResult.isSuccess(h.queries.goal)
      ? Option.flatMap(h.queries.goal.value.state, (panel) =>
          panel.goal._tag === "Bound" ? Option.some(panel.tally) : Option.none()
        )
      : Option.none();
    const refreshing =
      h.isRunning(MintId) || h.isRunning(CairnUi.RefreshProjectThread);
    const canRefresh = Option.exists(
      thread,
      (shown) =>
        Option.isNone(shown.lineage) &&
        !shown.archived &&
        shown.workspace._tag !== "ScratchDir"
    );

    const parsedModel = Option.flatMap(thread, (shown) =>
      Option.map(shown.model, parseModelSpec)
    );
    const parentId = Option.flatMap(thread, (shown) =>
      Option.map(shown.lineage, (lineage) => lineage.parentThreadId)
    );

    const header = h.header
      .class(
        "flex h-12 shrink-0 items-center gap-(--space-2) border-b border-stroke-1 px-(--space-4)"
      )
      .children(
        Option.isSome(parentId) &&
          Button(
            h,
            {
              ...buttonDefaults<ThreadViewMessage>(),
              variant: "ghost",
              size: "small",
              onPress: Option.some(
                ThreadViewMessage.OpenedThread({ threadId: parentId.value })
              ),
            },
            [Icon(h, "CornerUpLeft", "small"), "Parent"]
          ),
        h.h1
          .class(
            "min-w-0 truncate tracking-[-0.01em] text-ink-1",
            TYPE.title,
            WEIGHT_STRONG
          )
          .children(
            Option.match(thread, {
              onNone: () => "Loading thread",
              onSome: (shown) => titleOr(shown.title, "Untitled thread"),
            })
          ),
        Option.isSome(thread) && StatusBadge(h, runStatus(thread.value)),
        h.div.class("ms-auto flex shrink-0 items-center gap-1.5").children(
          Option.isSome(parentId) &&
            Option.isSome(parsedModel) &&
            h.span
              .class(
                "hidden items-center gap-1.5 px-1.5 text-ink-3 sm:inline-flex",
                TYPE.small
              )
              .children(
                ProviderMark(h, parsedModel.value.spec, "small"),
                h.span.children(parsedModel.value.shortName)
              ),
          Option.isSome(goal) &&
            ToggleChip(
              h,
              {
                isPressed: props.panel === "goal",
                onPress: Option.some(
                  ThreadViewMessage.ClickedPanel({ panel: "goal" })
                ),
              },
              {
                glyph: Option.some(Icon(h, "Target", "small")),
                label: "Goal",
                count: Option.some(goal.value.met),
              }
            ),
          Button(
            h,
            {
              ...buttonDefaults<ThreadViewMessage>(),
              variant: "ghost",
              size: "small",
              isPressed: Option.some(props.panel === "work"),
              onPress: Option.some(
                ThreadViewMessage.ClickedPanel({ panel: "work" })
              ),
            },
            [Icon(h, "PanelRight", "small"), "Work"]
          ),
          canRefresh &&
            (model.confirmingRefresh
              ? h.span
                  .attrs({
                    role: "group",
                    "aria-label": "Refresh this thread?",
                  })
                  .class("inline-flex items-center gap-(--space-1)")
                  .children(
                    h.span
                      .class("text-ink-2", TYPE.small)
                      .children("Start a fresh project thread?"),
                    Button(
                      h,
                      {
                        ...buttonDefaults<ThreadViewMessage>(),
                        variant: "ghost",
                        size: "small",
                        onPress: Option.some(
                          ThreadViewMessage.CancelledRefresh()
                        ),
                      },
                      ["Cancel"]
                    ),
                    Button(
                      h,
                      {
                        ...buttonDefaults<ThreadViewMessage>(),
                        variant: "primary",
                        size: "small",
                        onPress: Option.some(
                          ThreadViewMessage.ConfirmedRefresh()
                        ),
                      },
                      ["Refresh"]
                    )
                  )
              : IconButton(
                  h,
                  {
                    ...buttonDefaults<ThreadViewMessage>(),
                    variant: "ghost",
                    size: "small",
                    isBusy: refreshing,
                    onPress: Option.some(ThreadViewMessage.AskedRefresh()),
                  },
                  "Refresh thread",
                  Icon(h, "RefreshCw", "small")
                ))
        )
      );

    const parentBanner = Banner(h, {
      tone: "waiting",
      mark: Option.some("needs"),
      title:
        descendantAsks.length === 1
          ? "A subagent is asking you"
          : `${String(descendantAsks.length)} subagents are asking you`,
      detail: Option.none(),
      actions: descendantAsks.map((line) =>
        Button(
          h,
          {
            ...buttonDefaults<ThreadViewMessage>(),
            variant: "secondary",
            size: "small",
            onPress: Option.some(
              ThreadViewMessage.OpenedThread({
                threadId: line.approval.threadId,
              })
            ),
          },
          [approvalTitle(line.approval)]
        )
      ),
    });

    const runFailure = Option.flatMap(thread, (shown) =>
      shown.run.activity === "failed" ? shown.run.errorClass : Option.none()
    );

    const transcript = AsyncResult.match(h.queries.transcript, {
      onInitial: () =>
        h.p
          .class("flex-1 px-(--space-4) py-(--space-6) text-ink-3")
          .children("Opening the transcript"),
      onFailure: () =>
        h.p
          .attr("role", "alert")
          .class("flex-1 px-(--space-4) py-(--space-6) text-tone-failed")
          .children("The transcript could not be opened."),
      onSuccess: ({ value }) => {
        const rows = rowsOf(value.items, value.live, approvals);

        return h.div.class("flex min-h-0 flex-1 flex-col").children(
          hasEarlier(value) &&
            h.div.class("flex justify-center py-(--space-2)").children(
              Button(
                h,
                {
                  ...buttonDefaults<ThreadViewMessage>(),
                  variant: "ghost",
                  size: "small",
                  isBusy: h.isRunning(LoadEarlierTranscript),
                  onPress: Option.some(ThreadViewMessage.ClickedLoadEarlier()),
                },
                ["Load earlier"]
              )
            ),
          rows.length === 0
            ? h.p
                .class("flex-1 px-(--space-4) py-(--space-6) text-ink-3")
                .children("Nothing here yet.")
            : measuredList(h, model.list, {
                items: rows,
                itemToKey: keyOf,
                itemToRevision: revisionOf,
                itemToView: (row) => rowView(h, row),
                itemToOffScreenView: (row) =>
                  Match.valueTags(row, {
                    Entry: ({ item }) => entryView(h, item),
                    Live: ({ live }) => liveView(h, live),
                    Approval: ({ line }) => approvalPlaceholder(h, line),
                  }),
                itemToEstimatedHeightPx: estimateOf,
                className:
                  "min-h-0 flex-1 px-(--space-5) py-(--space-4) max-w-(--chat-content-max-width) mx-auto w-full",
                attributes: { "aria-label": "Transcript" },
                toMessage: (message) => ThreadViewMessage.GotList({ message }),
              })
        );
      },
    });

    const footer = Option.match(thread, {
      onNone: () => null,
      onSome: (shown) =>
        shown.archived
          ? h.div
              .attrs({ "data-slot": "read-only-bar", role: "status" })
              .class(
                "flex items-center gap-(--space-2) border-t border-stroke-1 bg-surface-sunken px-(--space-4) py-(--space-3) text-ink-2",
                TYPE.ui
              )
              .children(
                Icon(h, "Lock", "small"),
                "This earlier project thread is read only. A fresh thread replaced it."
              )
          : h.div
              .class(
                "px-(--space-5) pb-(--space-4) max-w-(--chat-content-max-width) mx-auto w-full"
              )
              .children(
                ComposerNoDeps(h, {
                  key: props.threadId,
                  props: {
                    brainId: props.brainId,
                    target: ComposerTarget.Thread({
                      threadId: props.threadId,
                      permissions: shown.permissions,
                      modeCeiling: shown.modeCeiling,
                      working:
                        shown.run.activity === "working" ||
                        shown.run.activity === "preparing",
                      stopRequested: shown.stopRequested,
                    }),
                    sendShortcut: props.sendShortcut,
                    modelLabel: titleOr(shown.model, "Default model"),
                    workspaceLabel: workspaceLabel(shown),
                    placeholder: "Write to this thread",
                  },
                })
              ),
    });

    return h.div
      .attrs({ "data-slot": "thread-view", "data-thread": props.threadId })
      .class("flex min-h-0 flex-1")
      .children(
        h.section
          .key("thread-main")
          .attr("aria-label", "Thread")
          .class("flex min-h-0 min-w-0 flex-1 flex-col")
          .children(
            h.div.key("thread-header").class("contents").children(header),
            h.div
              .key("thread-parent-banner")
              .class("contents")
              .children(
                descendantAsks.length > 0 &&
                  h.div
                    .class("px-(--space-4) pt-(--space-2)")
                    .children(parentBanner)
              ),
            h.div
              .key("thread-transcript")
              .class("contents")
              .children(transcript),
            h.div
              .key("thread-run-failure")
              .class("contents")
              .children(
                Option.isSome(runFailure) &&
                  h.div.class("px-(--space-4) pb-(--space-2)").children(
                    Banner(h, {
                      tone: "failed",
                      mark: Option.none(),
                      title: "This thread's last run failed.",
                      detail: Option.some(runFailureText(runFailure.value)),
                      actions: [],
                    })
                  )
              ),
            h.div
              .key("thread-error")
              .class("contents")
              .children(
                Option.isSome(model.error) &&
                  h.p
                    .attr("role", "alert")
                    .class("px-(--space-4) text-tone-failed", TYPE.small)
                    .children(model.error.value)
              ),
            h.div.key("thread-footer").class("contents").children(footer)
          ),
        h.div
          .key("thread-panel")
          .class("contents")
          .children(panelBody(h, props))
      );
  },
});
