import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import type { BrainId } from "@cairn/domain/Ids";
import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import { Option, Schema } from "effect";
import { Command, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Dismissal } from "effect/ui/kit";

import { ToolVisibility } from "../../domain/ClientSettings.ts";
import { StatusBadge } from "../../kit/Badge.ts";
import { Button, buttonDefaults, IconButton } from "../../kit/Button.ts";
import { ToggleChip } from "../../kit/Chip.ts";
import {
  classNames,
  FOCUS_RING,
  TOUCH_INPUT_TEXT,
  TYPE,
  WEIGHT_STRONG,
} from "../../kit/Classes.ts";
import { Icon, ProviderMark } from "../../kit/Icons.ts";
import { ActionMenu } from "../../kit/Menu.ts";
import type { MenuAction } from "../../kit/Menu.ts";
import { CairnUi } from "../../queries/CairnUi.ts";
import { SaveClientSettings } from "../../queries/ClientCommands.ts";
import type { ContextUsage } from "../../queries/TranscriptState.ts";
import { commandFailureText, moneyOf, titleOr, tokensOf } from "../Describe.ts";
import { parseModelSpec } from "../models/ModelSpecDisplay.ts";
import type { GoalChip } from "./GoalPanel.ts";
import { PanelRequest, PanelTab, RequestPanel } from "./PanelRequests.ts";
import { TerminalToggle } from "./terminal/TerminalDrawer.ts";
import { canDeleteThread, DeleteConfirmNoDeps } from "./ThreadDelete.ts";
import { detailsToggle } from "./ThreadDetails.ts";
import { FocusInput } from "./ThreadFindBar.ts";
import { ThreadToolsSheetNoDeps } from "./ThreadToolsSheet.ts";
import { runStatus } from "./WorkPanel.ts";

export type ThreadPanelName = "none" | "work" | "goal";

export const HeaderAction = {
  rename: "rename",
  regenerateTitle: "regenerate-title",
  copyId: "copy-id",
  find: "find",
  showAll: "showAll",
  hideSuccessful: "hideSuccessful",
  hideAll: "hideAll",
  zen: "zen",
  archive: "archive",
  delete: "delete",
  markUnread: "mark-unread",
  tools: "tools",
} as const;

export interface HeaderInput<Msg> {
  readonly thread: Option.Option<ThreadRecord>;
  readonly untitled: string;
  readonly namesProject: boolean;
  readonly panel: ThreadPanelName;
  readonly goal: Option.Option<GoalChip>;
  readonly context: Option.Option<ContextUsage>;
  readonly canRefresh: boolean;
  readonly confirmingRefresh: boolean;
  readonly refreshing: boolean;
  readonly renaming: Option.Option<string>;
  readonly canRename: boolean;
  readonly renameBusy: boolean;
  readonly brainId: BrainId;
  readonly threadId: ThreadId;
  readonly confirmingArchive: boolean;
  readonly onArchiveClosed: Msg;
  readonly confirmingDelete: boolean;
  readonly onDeleteClosed: Msg;
  readonly toolsOpen: boolean;
  readonly onToolsClosed: Msg;
  readonly menuOpen: boolean;
  readonly visibility: ToolVisibility;
  readonly onOpenThread: (threadId: ThreadId) => Msg;
  readonly onPanel: (panel: ThreadPanelName) => Msg;
  readonly onAskRefresh: Msg;
  readonly onCancelRefresh: Msg;
  readonly onConfirmRefresh: Msg;
  readonly onStartRename: Msg;
  readonly onChangeRename: (title: string) => Msg;
  readonly onSubmitRename: Msg;
  readonly onCancelRename: Msg;
  readonly onMenuOpen: (open: boolean) => Msg;
  readonly onMenuPick: (value: string) => Msg;
  readonly onFind: Msg;
  readonly onDetails: Msg;
  readonly terminal: boolean;
}

const VISIBILITY_LABEL: Readonly<Record<ToolVisibility, string>> = {
  showAll: "Show all tool calls",
  hideSuccessful: "Hide successful tool calls",
  hideAll: "Hide all tool calls",
  zen: "Show answers only",
};

export const TOOL_VISIBILITIES: ReadonlyArray<ToolVisibility> =
  ToolVisibility.literals;

const decodeVisibility = Schema.decodeUnknownOption(ToolVisibility);

export const pickedVisibility = (
  value: string
): Option.Option<ToolVisibility> => decodeVisibility(value);

export const saveToolVisibility = <Msg>(
  toolVisibility: ToolVisibility,
  onFailed: (reason: string) => Msg,
  onDone: Msg
) =>
  SaveClientSettings.make({ patch: { toolVisibility } }).pipe(
    Command.match({
      onSuccess: () => onDone,
      onFailure: () =>
        onFailed(
          "This browser could not save the tool call setting. The thread keeps showing what it showed."
        ),
    })
  );

export const canArchiveThread = (
  thread: Option.Option<ThreadRecord>
): boolean =>
  Option.exists(
    thread,
    (shown) =>
      !shown.archived &&
      Option.exists(shown.lineage, (lineage) => lineage.relation === "subagent")
  );

export const canMarkThreadUnread = (
  thread: Option.Option<ThreadRecord>
): boolean =>
  Option.exists(
    thread,
    (shown) =>
      !shown.archived &&
      Option.isNone(shown.lineage) &&
      Option.isSome(shown.run.endedAt) &&
      (shown.run.activity === "idle" || shown.run.activity === "failed")
  );

export const markThreadUnread = <Msg>(
  threadId: ThreadId,
  onFailed: (reason: string) => Msg,
  onDone: Msg
) =>
  CairnUi.MarkThreadUnread.make({ input: { threadId } }).pipe(
    Command.match({
      onSuccess: () => onDone,
      onFailure: (failure) => onFailed(commandFailureText(failure)),
    })
  );

export const regenerateThreadTitle = <Msg>(
  threadId: ThreadId,
  onFailed: (reason: string) => Msg,
  onDone: Msg
) =>
  CairnUi.RegenerateTitle.make({ input: { threadId } }).pipe(
    Command.match({
      onSuccess: () => onDone,
      onFailure: (failure) => onFailed(commandFailureText(failure)),
    })
  );

export const canSwitchThreadTools = (
  thread: Option.Option<ThreadRecord>
): boolean =>
  Option.exists(
    thread,
    (shown) => shown.launched && !shown.archived && !shown.deleted
  );

const toolsAction: MenuAction = {
  value: HeaderAction.tools,
  label: "Tools",
  icon: Option.some("Wrench"),
  isDestructive: false,
  isDisabled: false,
};

const markUnreadAction: MenuAction = {
  value: HeaderAction.markUnread,
  label: "Mark unread",
  icon: Option.some("CircleDot"),
  isDestructive: false,
  isDisabled: false,
};

export const headerActions = (
  visibility: ToolVisibility,
  canRename: boolean,
  canArchive: boolean,
  canMarkUnread = false,
  canDelete = false,
  canSwitchTools = false
): ReadonlyArray<MenuAction> => [
  ...(canRename
    ? [
        {
          value: HeaderAction.rename,
          label: "Rename thread",
          icon: Option.some<"Pencil">("Pencil"),
          isDestructive: false,
          isDisabled: false,
        },
        {
          value: HeaderAction.regenerateTitle,
          label: "Regenerate title",
          icon: Option.some<"Sparkles">("Sparkles"),
          isDestructive: false,
          isDisabled: false,
        },
      ]
    : []),
  ...(canMarkUnread ? [markUnreadAction] : []),
  ...(canSwitchTools ? [toolsAction] : []),
  {
    value: HeaderAction.find,
    label: "Find in thread",
    icon: Option.some("Search"),
    isDestructive: false,
    isDisabled: false,
  },
  {
    value: HeaderAction.copyId,
    label: "Copy thread ID",
    icon: Option.some("Copy"),
    isDestructive: false,
    isDisabled: false,
  },
  ...TOOL_VISIBILITIES.map((value): MenuAction => ({
    value,
    label: VISIBILITY_LABEL[value],
    icon: Option.some(value === visibility ? "Check" : "Eye"),
    isDestructive: false,
    isDisabled: value === visibility,
  })),
  ...(canArchive
    ? [
        {
          value: HeaderAction.archive,
          label: "Archive thread",
          icon: Option.some<"Lock">("Lock"),
          isDestructive: true,
          isDisabled: false,
        },
      ]
    : []),
  ...(canDelete
    ? [
        {
          value: HeaderAction.delete,
          label: "Delete thread",
          icon: Option.some<"Trash2">("Trash2"),
          isDestructive: true,
          isDisabled: false,
        },
      ]
    : []),
];

export const ArchiveConfirmMessage = UiSchema.TaggedEnum({
  ClickedCancel: {},
  ClickedArchive: {},
  SucceededArchive: {},
  FailedArchive: { reason: Schema.String },
});

export type ArchiveConfirmMessage = typeof ArchiveConfirmMessage.Type;

export const ArchiveConfirmEvents = UiSchema.TaggedEnum({ Closed: {} });

export const ArchiveConfirmProps = Schema.Struct({
  projectId: ProjectId,
  threadId: ThreadId,
  working: Schema.Boolean,
});

export const ArchiveConfirmModel = Schema.Struct({
  error: Schema.Option(Schema.String),
});

const ArchiveConfirmDef = Html.component({
  name: "ArchiveConfirm",
  props: ArchiveConfirmProps,
  model: ArchiveConfirmModel,
  message: ArchiveConfirmMessage,
  events: ArchiveConfirmEvents,
});

export const archiveConfirmText = (working: boolean): string =>
  working
    ? "Archive this subagent? It is working, and archiving stops it. It becomes read only and leaves the sidebar."
    : "Archive this subagent? It becomes read only and leaves the sidebar.";

export const ArchiveConfirmNoDeps = ArchiveConfirmDef.make({
  init: () => ({ error: Option.none() }),
  update: {
    ClickedCancel: ($) => $.emit(ArchiveConfirmEvents.Closed()),
    ClickedArchive: ($) =>
      $.evolve({ error: Option.none() }).run(
        CairnUi.ArchiveProjectThread.make({
          input: { projectId: $.props.projectId, threadId: $.props.threadId },
        }).pipe(
          Command.match({
            onSuccess: () => ArchiveConfirmMessage.SucceededArchive(),
            onFailure: (failure) =>
              ArchiveConfirmMessage.FailedArchive({
                reason: commandFailureText(failure),
              }),
          })
        )
      ),
    SucceededArchive: ($) => $.emit(ArchiveConfirmEvents.Closed()),
    FailedArchive: ($, { reason }) => $.evolve({ error: Option.some(reason) }),
  },
  view: (h, model) =>
    h.div
      .attrs({
        "data-slot": "archive-confirm",
        role: "group",
        "aria-label": "Archive this thread?",
      })
      .class(
        "flex shrink-0 flex-wrap items-center gap-(--space-2) border-b border-stroke-1 bg-surface-sunken px-(--space-4) py-(--space-2)"
      )
      .children(
        h.p
          .class("min-w-0 flex-1 basis-60 text-ink-2", TYPE.small)
          .children(archiveConfirmText(h.props.working)),
        h.span
          .class("ms-auto inline-flex items-center gap-(--space-1)")
          .children(
            Button(
              h,
              {
                ...buttonDefaults<ArchiveConfirmMessage>(),
                variant: "ghost",
                size: "small",
                onPress: Option.some(ArchiveConfirmMessage.ClickedCancel()),
              },
              ["Cancel"]
            ),
            Button(
              h,
              {
                ...buttonDefaults<ArchiveConfirmMessage>(),
                variant: "danger",
                size: "small",
                isBusy: h.isRunning(CairnUi.ArchiveProjectThread),
                onPress: Option.some(ArchiveConfirmMessage.ClickedArchive()),
              },
              ["Archive"]
            )
          ),
        Option.isSome(model.error) &&
          h.p
            .attr("role", "alert")
            .class("basis-full text-tone-failed", TYPE.small)
            .children(model.error.value)
      ),
});

const spendLabel = (thread: ThreadRecord): Option.Option<string> => {
  const { spent } = thread;

  if (spent.tokens === 0 && spent.listMicros === 0) {
    return Option.none();
  }

  return Option.some(
    spent.listMicros > 0 ? moneyOf(spent.listMicros) : tokensOf(spent.tokens)
  );
};

const titleView = <Msg>(h: Html.H<Msg>, input: HeaderInput<Msg>) =>
  Option.match(input.renaming, {
    onSome: (draft) =>
      h.form
        .attrs({ "aria-label": "Rename thread", "data-slot": "rename-form" })
        .class("flex min-w-0 flex-1 items-center gap-(--space-1)")
        .on("submit", input.onSubmitRename, { preventDefault: true })
        .onMount(
          Dismissal.TrackDismissal({ reasons: ["escape-key"] }).pipe(
            Mount.map(() => input.onCancelRename)
          )
        )
        .children(
          h.input
            .attrs({
              type: "text",
              "aria-label": "Thread title",
              value: draft,
              maxlength: "200",
              "data-slot": "rename-input",
              autocomplete: "off",
            })
            .class(
              classNames(
                "min-w-0 flex-1 rounded-(--radius-small) border border-stroke-2 bg-surface-sunken px-2 py-1 text-ink-1",
                FOCUS_RING
              ),
              TYPE.ui,
              TOUCH_INPUT_TEXT
            )
            .onMount(FocusInput({ focusToken: 0 }))
            .on("input", ({ value }) => input.onChangeRename(value)),
          Button(
            h,
            {
              ...buttonDefaults<Msg>(),
              variant: "primary",
              size: "small",
              isBusy: input.renameBusy,
              element: Option.some(h.button.attr("type", "submit")),
            },
            ["Save"]
          ),
          Button(
            h,
            {
              ...buttonDefaults<Msg>(),
              variant: "ghost",
              size: "small",
              onPress: Option.some(input.onCancelRename),
            },
            ["Cancel"]
          )
        ),
    onNone: () =>
      (input.canRename
        ? h.h1
            .attrs({ title: "Double-click to rename" })
            .on("dblclick", input.onStartRename)
        : h.h1
      )
        .class(
          "min-w-16 truncate tracking-[-0.01em] text-ink-1",
          TYPE.title,
          WEIGHT_STRONG
        )
        .children(
          Option.match(input.thread, {
            onNone: () => "Loading thread",
            onSome: (shown) =>
              input.namesProject
                ? input.untitled
                : titleOr(shown.title, input.untitled),
          })
        ),
  });

const refreshControl = <Msg>(h: Html.H<Msg>, input: HeaderInput<Msg>) =>
  input.confirmingRefresh
    ? h.span
        .attrs({ role: "group", "aria-label": "Refresh this thread?" })
        .class("inline-flex items-center gap-(--space-1)")
        .children(
          h.span
            .class("hidden text-ink-2 md:inline", TYPE.small)
            .children("Start a fresh project thread?"),
          Button(
            h,
            {
              ...buttonDefaults<Msg>(),
              variant: "ghost",
              size: "small",
              onPress: Option.some(input.onCancelRefresh),
            },
            ["Cancel"]
          ),
          Button(
            h,
            {
              ...buttonDefaults<Msg>(),
              variant: "primary",
              size: "small",
              onPress: Option.some(input.onConfirmRefresh),
            },
            ["Refresh"]
          )
        )
    : IconButton(
        h,
        {
          ...buttonDefaults<Msg>(),
          variant: "ghost",
          size: "small",
          isBusy: input.refreshing,
          onPress: Option.some(input.onAskRefresh),
        },
        "Refresh thread",
        Icon(h, "RefreshCw", "small")
      );

const metaChips = <Msg>(
  h: Html.H<Msg>,
  thread: ThreadRecord,
  isChild: boolean
) => {
  const parsed = Option.map(thread.model, parseModelSpec);
  const spend = spendLabel(thread);

  return [
    isChild &&
      Option.isSome(parsed) &&
      h.span
        .class(
          "hidden items-center gap-1.5 px-1.5 text-ink-3 @3xl/header:inline-flex",
          TYPE.small
        )
        .children(
          ProviderMark(h, parsed.value.spec, "small"),
          h.span.children(parsed.value.shortName)
        ),
    Option.isSome(spend) &&
      h.span
        .attrs({ "data-slot": "spend-chip", title: "Spent in this thread" })
        .class(
          "hidden items-center rounded-full bg-select-1 px-2 py-0.5 text-ink-2 tabular-nums @3xl/header:inline-flex",
          TYPE.micro
        )
        .children(spend.value),
  ];
};

const narrowHidden = <Msg>(h: Html.H<Msg>, word: string) =>
  h.span.class("@max-2xl/header:sr-only").children(word);

export const ChangesToggleMessage = UiSchema.TaggedEnum({ Clicked: {} });

export const ChangesToggle = Html.component({
  name: "ChangesToggle",
  props: Schema.Struct({ threadId: ThreadId }),
  model: Schema.Struct({}),
  message: ChangesToggleMessage,
}).make({
  init: () => ({}),
  update: {
    Clicked: ($) =>
      $.run(
        RequestPanel.make({
          threadId: $.props.threadId,
          request: PanelRequest.Toggle({
            tab: PanelTab.Changes({
              focus: Option.none(),
              owner: Option.none(),
            }),
          }),
        })
      ),
  },
  view: (h) =>
    Button(
      h,
      {
        ...buttonDefaults<typeof ChangesToggleMessage.Type>(),
        variant: "ghost",
        size: "small",
        onPress: Option.some(ChangesToggleMessage.Clicked()),
      },
      [Icon(h, "FileDiff", "small"), narrowHidden(h, "Changes")]
    ),
});

export const showsChanges = (thread: Option.Option<ThreadRecord>): boolean =>
  Option.exists(thread, (shown) => shown.workspace._tag !== "ScratchDir");

export const threadHeader = <Msg>(h: Html.H<Msg>, input: HeaderInput<Msg>) => {
  const parentId = Option.flatMap(input.thread, (shown) =>
    Option.map(shown.lineage, (lineage) => lineage.parentThreadId)
  );

  const header = h.header
    .attr("data-slot", "thread-header")
    .class(
      "@container/header flex h-12 shrink-0 items-center gap-(--space-2) border-b border-stroke-1 px-(--space-4)"
    )
    .children(
      Option.isSome(parentId) &&
        Option.isNone(input.renaming) &&
        Button(
          h,
          {
            ...buttonDefaults<Msg>(),
            variant: "ghost",
            size: "small",
            onPress: Option.some(input.onOpenThread(parentId.value)),
          },
          [Icon(h, "CornerUpLeft", "small"), narrowHidden(h, "Parent")]
        ),
      titleView(h, input),
      Option.isNone(input.renaming) &&
        Option.isSome(input.thread) &&
        h.span
          .class(
            "contents @max-2xl/header:[&_[data-slot=status-badge]>span:last-child]:sr-only"
          )
          .children(
            StatusBadge(h, runStatus(input.threadId, input.thread.value))
          ),
      h.div
        .class(
          "ms-auto flex shrink-0 items-center gap-1.5",
          Option.isSome(input.renaming) && "max-sm:hidden"
        )
        .children(
          detailsToggle(h, input.context, input.onDetails),
          Option.match(input.thread, {
            onNone: () => null,
            onSome: (shown) => metaChips(h, shown, Option.isSome(parentId)),
          }),
          h.span.class("contents @max-md/header:hidden").children(
            IconButton(
              h,
              {
                ...buttonDefaults<Msg>(),
                variant: "ghost",
                size: "small",
                onPress: Option.some(input.onFind),
              },
              "Find in thread",
              Icon(h, "Search", "small")
            )
          ),
          Option.isSome(input.goal) &&
            h.span
              .attr("data-slot", "goal-chip")
              .class(
                "contents @max-2xl/header:[&_[data-slot=chip]>span.truncate]:sr-only"
              )
              .children(
                ToggleChip(
                  h,
                  {
                    isPressed: input.panel === "goal",
                    onPress: Option.some(input.onPanel("goal")),
                  },
                  {
                    glyph: Option.some(
                      h.span
                        .class("contents")
                        .children(
                          Icon(h, "Target", "small"),
                          h.span
                            .attr("aria-hidden", "true")
                            .attr("data-slot", "goal-chip-compact")
                            .class("hidden tabular-nums @max-2xl/header:inline")
                            .children(input.goal.value.compact)
                        )
                    ),
                    label: input.goal.value.label,
                    count: Option.none(),
                  }
                ).attrs({
                  "aria-label": `Goal: ${input.goal.value.label}`,
                  title: `Goal: ${input.goal.value.label}`,
                })
              ),
          showsChanges(input.thread) &&
            ChangesToggle(h, {
              key: `changes-${input.threadId}`,
              props: { threadId: input.threadId },
            }),
          input.terminal &&
            TerminalToggle(h, {
              key: `terminal-${input.threadId}`,
              props: { threadId: input.threadId },
            }),
          Button(
            h,
            {
              ...buttonDefaults<Msg>(),
              variant: "ghost",
              size: "small",
              isPressed: Option.some(input.panel === "work"),
              onPress: Option.some(input.onPanel("work")),
            },
            [Icon(h, "PanelRight", "small"), narrowHidden(h, "Work")]
          ),
          input.canRefresh && refreshControl(h, input),
          ActionMenu(h, {
            key: "thread-menu",
            label: "Thread options",
            open: input.menuOpen,
            actions: headerActions(
              input.visibility,
              input.canRename,
              canArchiveThread(input.thread),
              canMarkThreadUnread(input.thread),
              canDeleteThread(input.thread, input.namesProject),
              canSwitchThreadTools(input.thread)
            ),
            trigger: { variant: "ghost", size: "small", icon: "Ellipsis" },
            onOpenChange: input.onMenuOpen,
            onPick: input.onMenuPick,
          })
        )
    );
  const archiving = Option.filter(
    input.thread,
    () => input.confirmingArchive && canArchiveThread(input.thread)
  );
  const deleting = Option.filter(
    input.thread,
    () =>
      input.confirmingDelete &&
      canDeleteThread(input.thread, input.namesProject)
  );

  return [
    header,
    input.toolsOpen &&
      canSwitchThreadTools(input.thread) &&
      ThreadToolsSheetNoDeps(h, {
        key: `tools-${input.threadId}`,
        props: { brainId: input.brainId, threadId: input.threadId },
        onEmit: { Closed: () => input.onToolsClosed },
      }),
    Option.isSome(archiving) &&
      ArchiveConfirmNoDeps(h, {
        key: `archive-${input.threadId}`,
        props: {
          projectId: archiving.value.projectId,
          threadId: input.threadId,
          working:
            archiving.value.run.activity === "working" ||
            archiving.value.run.activity === "preparing",
        },
        onEmit: { Closed: () => input.onArchiveClosed },
      }),
    Option.isSome(deleting) &&
      DeleteConfirmNoDeps(h, {
        key: `delete-${input.threadId}`,
        props: {
          brainId: input.brainId,
          projectId: deleting.value.projectId,
          threadId: input.threadId,
          parentId: Option.map(
            deleting.value.lineage,
            (lineage) => lineage.parentThreadId
          ),
          working:
            !deleting.value.archived &&
            (deleting.value.run.activity === "working" ||
              deleting.value.run.activity === "preparing"),
        },
        onEmit: { Closed: () => input.onDeleteClosed },
      }),
  ];
};
