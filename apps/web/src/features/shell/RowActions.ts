import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import { threadPath } from "@cairn/domain/ThreadAddress";
import type { ThreadRow } from "@cairn/domain/views/ShellSidebarView";
import { Effect, Option, Schema } from "effect";
import { Command, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Dismissal } from "effect/ui/kit";

import { brainOfRoute, parseRoute } from "../../domain/Route.ts";
import { Button, buttonDefaults, IconButton } from "../../kit/Button.ts";
import {
  classNames,
  FOCUS_RING,
  TOUCH_INPUT_TEXT,
  TYPE,
} from "../../kit/Classes.ts";
import { Icon } from "../../kit/Icons.ts";
import type { MenuAction } from "../../kit/Menu.ts";
import {
  TOAST_TIMEOUT_MS,
  toastNotice,
  ToastTimeout,
  toastTimeout,
} from "../../kit/Toast.ts";
import { CairnUi } from "../../queries/CairnUi.ts";
import { commandFailureText, titleOr } from "../Describe.ts";
import { FocusInput } from "../thread/ThreadFindBar.ts";

export const RowAction = {
  rename: "rename",
  regenerateTitle: "regenerate-title",
  markUnread: "mark-unread",
  copyId: "copy-id",
  copyLink: "copy-link",
  copyBranch: "copy-branch",
  archive: "archive",
  delete: "delete",
} as const;

export type RowAction = (typeof RowAction)[keyof typeof RowAction];

export interface RowPlace {
  readonly isProjectThread: boolean;
}

const isWorking = (row: ThreadRow): boolean =>
  row.run.activity === "working" || row.run.activity === "preparing";

export const canRenameRow = (place: RowPlace): boolean =>
  !place.isProjectThread;

export const canMarkRowUnread = (row: ThreadRow, place: RowPlace): boolean =>
  place.isProjectThread &&
  !row.unseen &&
  Option.isSome(row.run.endedAt) &&
  (row.run.activity === "idle" || row.run.activity === "failed");

export const canArchiveRow = (row: ThreadRow, place: RowPlace): boolean =>
  !place.isProjectThread &&
  Option.exists(row.relation, (relation) => relation === "subagent");

export const canDeleteRow = (row: ThreadRow, place: RowPlace): boolean =>
  !place.isProjectThread &&
  !Option.exists(row.relation, (relation) => relation === "workflow_node");

const action = (
  value: RowAction,
  label: string,
  icon: MenuAction["icon"],
  fields: Partial<Pick<MenuAction, "isDestructive" | "isDisabled">> = {}
): MenuAction => ({
  value,
  label,
  icon,
  isDestructive: fields.isDestructive ?? false,
  isDisabled: fields.isDisabled ?? false,
});

export const rowActionsOf = (
  row: ThreadRow,
  place: RowPlace
): ReadonlyArray<MenuAction> => [
  ...(canRenameRow(place)
    ? [
        action(RowAction.rename, "Rename thread", Option.some("Pencil")),
        action(
          RowAction.regenerateTitle,
          "Regenerate title",
          Option.some("Sparkles")
        ),
      ]
    : []),
  ...(canMarkRowUnread(row, place)
    ? [action(RowAction.markUnread, "Mark unread", Option.some("CircleDot"))]
    : []),
  action(RowAction.copyId, "Copy thread ID", Option.some("Copy")),
  action(RowAction.copyLink, "Copy link", Option.some("Copy")),
  ...(Option.isSome(row.branch)
    ? [action(RowAction.copyBranch, "Copy branch", Option.some("GitBranch"))]
    : []),
  ...(canArchiveRow(row, place)
    ? [
        action(RowAction.archive, "Archive thread", Option.some("Lock"), {
          isDisabled: isWorking(row),
        }),
      ]
    : []),
  ...(canDeleteRow(row, place)
    ? [
        action(RowAction.delete, "Delete thread", Option.some("Trash2"), {
          isDestructive: true,
        }),
      ]
    : []),
];

const decodeRowAction = Schema.decodeUnknownOption(
  Schema.Literals(Object.values(RowAction))
);

export const pickedRowAction = (value: string): Option.Option<RowAction> =>
  decodeRowAction(value);

const TRIGGER_PREFIX = "thread-row-menu:";

export const rowTriggerId = (threadId: ThreadId): string =>
  `${TRIGGER_PREFIX}${threadId}`;

const decodeThreadId = Schema.decodeUnknownOption(ThreadId);

export const threadOfTrigger = (
  triggerId: Option.Option<string>
): Option.Option<ThreadId> =>
  Option.flatMap(
    Option.filter(triggerId, (id) => id.startsWith(TRIGGER_PREFIX)),
    (id) => decodeThreadId(id.slice(TRIGGER_PREFIX.length))
  );

export const RowMove = Schema.Literals(["next", "previous", "first", "last"]);

export type RowMove = typeof RowMove.Type;

const ROW_MOVE_KEYS: ReadonlyMap<string, RowMove> = new Map([
  ["ArrowDown", "next"],
  ["ArrowUp", "previous"],
  ["Home", "first"],
  ["End", "last"],
]);

export const rowMoveOfKey = (key: string): Option.Option<RowMove> =>
  Option.fromUndefinedOr(ROW_MOVE_KEYS.get(key));

export const movedRowOf = (
  walk: ReadonlyArray<ThreadId>,
  from: ThreadId,
  move: RowMove
): Option.Option<ThreadId> => {
  const at = walk.indexOf(from);
  const index = {
    first: 0,
    last: walk.length - 1,
    next: Math.min(at + 1, walk.length - 1),
    previous: Math.max(at - 1, 0),
  }[move];

  return Option.fromUndefinedOr(walk[index]);
};

export const tabStopOf = (
  walk: ReadonlyArray<ThreadId>,
  focused: Option.Option<ThreadId>,
  active: Option.Option<ThreadId>
): Option.Option<ThreadId> =>
  Option.filter(focused, (id) => walk.includes(id)).pipe(
    Option.orElse(() => Option.filter(active, (id) => walk.includes(id))),
    Option.orElse(() => Option.fromUndefinedOr(walk[0]))
  );

export const threadLinkFrom = (
  pageHref: string,
  threadId: ThreadId
): Option.Option<string> => {
  const page = new URL(pageHref);

  return Option.map(
    brainOfRoute(parseRoute(page.pathname)),
    (brainId) => `${page.origin}${threadPath(brainId, threadId)}`
  );
};

export const ReadThreadLink = Command.make(
  "RowActions.readThreadLink",
  { args: { threadId: ThreadId } },
  ({ threadId }) =>
    Effect.sync(() => threadLinkFrom(globalThis.location.href, threadId))
);

export const archiveRowText =
  "Archive this subagent? It becomes read only and leaves the list.";

export const RowConfirmKind = Schema.Literals(["archive", "delete"]);

export type RowConfirmKind = typeof RowConfirmKind.Type;

export interface RowConfirmInput<Msg> {
  readonly kind: RowConfirmKind;
  readonly text: string;
  readonly busy: boolean;
  readonly onCancel: Msg;
  readonly onConfirm: Msg;
}

export const rowConfirm = <Msg>(h: Html.H<Msg>, input: RowConfirmInput<Msg>) =>
  h.div
    .attrs({
      "data-slot": "row-confirm",
      role: "group",
      "aria-label":
        input.kind === "archive"
          ? "Archive this thread?"
          : "Delete this thread?",
    })
    .class(
      "flex flex-col gap-(--space-2) rounded-(--radius-medium) bg-surface-sunken p-(--space-2)",
      TYPE.small
    )
    .children(
      h.p.class("text-ink-2").children(input.text),
      h.div.class("flex justify-end gap-(--space-1)").children(
        Button(
          h,
          {
            ...buttonDefaults<Msg>(),
            variant: "ghost",
            size: "small",
            onPress: Option.some(input.onCancel),
          },
          ["Cancel"]
        ),
        Button(
          h,
          {
            ...buttonDefaults<Msg>(),
            variant: "danger",
            size: "small",
            isBusy: input.busy,
            onPress: Option.some(input.onConfirm),
          },
          [input.kind === "archive" ? "Archive" : "Delete"]
        )
      )
    );

export interface RowRenameInput<Msg> {
  readonly draft: string;
  readonly busy: boolean;
  readonly onChange: (text: string) => Msg;
  readonly onSubmit: Msg;
  readonly onCancel: Msg;
}

export const rowRenameForm = <Msg>(
  h: Html.H<Msg>,
  input: RowRenameInput<Msg>
) =>
  h.form
    .attrs({ "aria-label": "Rename thread", "data-slot": "row-rename" })
    .class("flex min-w-0 items-center gap-(--space-1) px-1 py-1")
    .on("submit", input.onSubmit, { preventDefault: true })
    .onMount(
      Dismissal.TrackDismissal({ reasons: ["escape-key"] }).pipe(
        Mount.map(() => input.onCancel)
      )
    )
    .children(
      h.input
        .attrs({
          type: "text",
          "aria-label": "Thread title",
          value: input.draft,
          maxlength: "200",
          autocomplete: "off",
        })
        .class(
          classNames(
            "min-w-0 flex-1 rounded-(--radius-small) border border-stroke-2 bg-surface-sunken px-2 py-1 text-ink-1",
            FOCUS_RING
          ),
          TYPE.small,
          TOUCH_INPUT_TEXT
        )
        .onMount(FocusInput({ focusToken: 0 }))
        .on("input", ({ value }) => input.onChange(value)),
      Button(
        h,
        {
          ...buttonDefaults<Msg>(),
          variant: "primary",
          size: "small",
          isBusy: input.busy,
          element: Option.some(h.button.attr("type", "submit")),
        },
        ["Save"]
      ),
      IconButton(
        h,
        {
          ...buttonDefaults<Msg>(),
          variant: "ghost",
          size: "small",
          onPress: Option.some(input.onCancel),
        },
        "Cancel rename",
        Icon(h, "X", "small")
      )
    );

export const ArchivedRow = Schema.Struct({
  projectId: ProjectId,
  threadId: ThreadId,
  title: Schema.String,
});

export type ArchivedRow = typeof ArchivedRow.Type;

export const archivedRowOf = (
  projectId: ProjectId,
  row: ThreadRow
): ArchivedRow => ({
  projectId,
  threadId: row.threadId,
  title: titleOr(row.title, "Untitled thread"),
});

export const ArchiveUndoMessage = UiSchema.TaggedEnum({
  ClickedUndo: {},
  ClickedDismiss: {},
  TimedOut: {},
  Restored: {},
  FailedUndo: { reason: Schema.String },
});

export type ArchiveUndoMessage = typeof ArchiveUndoMessage.Type;

export const ArchiveUndoEvents = UiSchema.TaggedEnum({ Closed: {} });

export const ArchiveUndoModel = Schema.Struct({
  undoing: Schema.Boolean,
  problem: Schema.Option(Schema.String),
});

const ArchiveUndoDef = Html.component({
  name: "ArchiveUndo",
  props: ArchivedRow,
  model: ArchiveUndoModel,
  message: ArchiveUndoMessage,
  events: ArchiveUndoEvents,
});

export const archivedText = (title: string): string => `Archived ${title}`;

export const ArchiveUndoNoDeps = ArchiveUndoDef.make({
  init: ($) =>
    $.set({ undoing: false, problem: Option.none() }).run(
      toastTimeout(TOAST_TIMEOUT_MS, ArchiveUndoMessage.TimedOut())
    ),
  update: {
    ClickedUndo: ($) =>
      $.model.undoing
        ? $.model
        : $.evolve({ undoing: true, problem: Option.none() }).run(
            CairnUi.UnarchiveProjectThread.make({
              input: {
                projectId: $.props.projectId,
                threadId: $.props.threadId,
              },
            }).pipe(
              Command.match({
                onSuccess: () => ArchiveUndoMessage.Restored(),
                onFailure: (failure) =>
                  ArchiveUndoMessage.FailedUndo({
                    reason: commandFailureText(failure),
                  }),
              })
            )
          ),
    ClickedDismiss: ($) =>
      $.emit(ArchiveUndoEvents.Closed()).run(Command.interrupt(ToastTimeout)),
    TimedOut: ($) =>
      $.model.undoing || Option.isSome($.model.problem)
        ? $.model
        : $.emit(ArchiveUndoEvents.Closed()),
    Restored: ($) =>
      $.emit(ArchiveUndoEvents.Closed()).run(Command.interrupt(ToastTimeout)),
    FailedUndo: ($, { reason }) =>
      $.evolve({ undoing: false, problem: Option.some(reason) }),
  },
  view: (h, model) =>
    toastNotice(h, {
      text: archivedText(h.props.title),
      action: {
        label: "Undo",
        onPress: ArchiveUndoMessage.ClickedUndo(),
        isBusy: model.undoing,
      },
      onDismiss: ArchiveUndoMessage.ClickedDismiss(),
      problem: model.problem,
    }),
});
