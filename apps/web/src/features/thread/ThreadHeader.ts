import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import type { ThreadId } from "@cairn/domain/Ids";
import { Option } from "effect";
import { Mount } from "effect/ui";
import type { Html } from "effect/ui/html";
import { Dismissal } from "effect/ui/kit";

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
import { moneyOf, titleOr, tokensOf } from "../Describe.ts";
import { parseModelSpec } from "../models/ModelSpecDisplay.ts";
import { FocusInput } from "./ThreadFindBar.ts";
import type { ToolVisibility } from "./TranscriptModel.ts";
import { runStatus } from "./WorkPanel.ts";

export type ThreadPanelName = "none" | "work" | "goal";

export const HeaderAction = {
  rename: "rename",
  copyId: "copy-id",
  find: "find",
  showAll: "showAll",
  hideSuccessful: "hideSuccessful",
  hideAll: "hideAll",
} as const;

export interface HeaderInput<Msg> {
  readonly thread: Option.Option<ThreadRecord>;
  readonly panel: ThreadPanelName;
  readonly goalMet: Option.Option<number>;
  readonly canRefresh: boolean;
  readonly confirmingRefresh: boolean;
  readonly refreshing: boolean;
  readonly renaming: Option.Option<string>;
  readonly canRename: boolean;
  readonly renameBusy: boolean;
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
}

const VISIBILITY_LABEL: Readonly<Record<ToolVisibility, string>> = {
  showAll: "Show all tool calls",
  hideSuccessful: "Hide successful tool calls",
  hideAll: "Hide all tool calls",
};

export const headerActions = (
  visibility: ToolVisibility,
  canRename: boolean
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
      ]
    : []),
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
  ...(["showAll", "hideSuccessful", "hideAll"] as const).map(
    (value): MenuAction => ({
      value,
      label: VISIBILITY_LABEL[value],
      icon: Option.some(value === visibility ? "Check" : "Eye"),
      isDestructive: false,
      isDisabled: value === visibility,
    })
  ),
];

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
          "min-w-0 truncate tracking-[-0.01em] text-ink-1",
          TYPE.title,
          WEIGHT_STRONG
        )
        .children(
          Option.match(input.thread, {
            onNone: () => "Loading thread",
            onSome: (shown) => titleOr(shown.title, "Untitled thread"),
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
          "hidden items-center gap-1.5 px-1.5 text-ink-3 sm:inline-flex",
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
          "hidden items-center rounded-full bg-select-1 px-2 py-0.5 text-ink-2 tabular-nums sm:inline-flex",
          TYPE.micro
        )
        .children(spend.value),
  ];
};

export const threadHeader = <Msg>(h: Html.H<Msg>, input: HeaderInput<Msg>) => {
  const parentId = Option.flatMap(input.thread, (shown) =>
    Option.map(shown.lineage, (lineage) => lineage.parentThreadId)
  );

  return h.header
    .attr("data-slot", "thread-header")
    .class(
      "flex h-12 shrink-0 items-center gap-(--space-2) border-b border-stroke-1 px-(--space-4)"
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
          [Icon(h, "CornerUpLeft", "small"), "Parent"]
        ),
      titleView(h, input),
      Option.isNone(input.renaming) &&
        Option.isSome(input.thread) &&
        StatusBadge(h, runStatus(input.thread.value)),
      h.div
        .class(
          "ms-auto flex shrink-0 items-center gap-1.5",
          Option.isSome(input.renaming) && "max-sm:hidden"
        )
        .children(
          Option.match(input.thread, {
            onNone: () => null,
            onSome: (shown) => metaChips(h, shown, Option.isSome(parentId)),
          }),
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
          ),
          Option.isSome(input.goalMet) &&
            ToggleChip(
              h,
              {
                isPressed: input.panel === "goal",
                onPress: Option.some(input.onPanel("goal")),
              },
              {
                glyph: Option.some(Icon(h, "Target", "small")),
                label: "Goal",
                count: input.goalMet,
              }
            ),
          Button(
            h,
            {
              ...buttonDefaults<Msg>(),
              variant: "ghost",
              size: "small",
              isPressed: Option.some(input.panel === "work"),
              onPress: Option.some(input.onPanel("work")),
            },
            [Icon(h, "PanelRight", "small"), "Work"]
          ),
          input.canRefresh && refreshControl(h, input),
          ActionMenu(h, {
            key: "thread-menu",
            label: "Thread options",
            open: input.menuOpen,
            actions: headerActions(input.visibility, input.canRename),
            trigger: { variant: "ghost", size: "small", icon: "Ellipsis" },
            onOpenChange: input.onMenuOpen,
            onPick: input.onMenuPick,
          })
        )
    );
};
