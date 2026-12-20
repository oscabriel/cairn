import { couldNotStart } from "@cairn/domain/aggregates/Thread";
import { BRAIN_KEY, BrainId, ProjectId, ThreadId } from "@cairn/domain/Ids";
import { Title } from "@cairn/domain/Types";
import type { ThreadRow } from "@cairn/domain/views/ShellSidebarView";
import { ProjectRow } from "@cairn/domain/views/ShellSidebarView";
import { Duration, Effect, Match, Option, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Subscription, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { Tooltip } from "effect/ui/kit";

import {
  PutInComposer,
  threadComposerScope,
} from "../../domain/ComposerInbox.ts";
import { CountBadge } from "../../kit/Badge.ts";
import { Button, IconButton, buttonDefaults } from "../../kit/Button.ts";
import {
  FEEDBACK_MOTION,
  FOCUS_RING_INSET,
  PRESS_FEEDBACK,
  TYPE,
  WEIGHT_MEDIUM,
  WEIGHT_STRONG,
  classNames,
} from "../../kit/Classes.ts";
import { fieldDefaults, TextField } from "../../kit/Field.ts";
import { Icon, ProviderMark, StatusGlyph } from "../../kit/Icons.ts";
import { MENU_POSITIONER_CLASS, PlacedActionMenu } from "../../kit/Menu.ts";
import type { Tone } from "../../kit/Tone.ts";
import { TONE_TEXT } from "../../kit/Tone.ts";
import { brainClockTicks } from "../../queries/BrainClock.ts";
import { CairnUi } from "../../queries/CairnUi.ts";
import { CopyText } from "../../queries/ClientCommands.ts";
import type { CommandFailure } from "../Describe.ts";
import {
  commandFailureText,
  describeThreadRow,
  relationWord,
  shortRowWord,
  titleOr,
} from "../Describe.ts";
import { machinesOf, placesOfThreads } from "../machines/MachinePlace.ts";
import type { MachinePlace } from "../machines/MachinePlace.ts";
import { parseModelSpec } from "../models/ModelSpecDisplay.ts";
import { threadDragData } from "../thread/ComposerTrigger.ts";
import {
  deleteConfirmText,
  deleteThreadCommand,
} from "../thread/ThreadDelete.ts";
import { DeletePreviousNoDeps } from "./DeletePrevious.ts";
import type { RowPlace } from "./RowActions.ts";
import {
  ArchivedRow,
  archivedRowOf,
  archiveRowText,
  canArchiveRow,
  canDeleteRow,
  canRenameRow,
  movedRowOf,
  pickedRowAction,
  ReadThreadLink,
  rowActionsOf,
  RowConfirmKind,
  rowConfirm,
  RowMove,
  rowMoveOfKey,
  rowRenameForm,
  rowTriggerId,
  tabStopOf,
  threadOfTrigger,
} from "./RowActions.ts";
import {
  HOVER_CARD_CLASS,
  HOVER_CARD_DELAY_MS,
  rowAge,
  rowBranch,
  threadHoverCardContent,
} from "./ThreadHoverCard.ts";
import { INTENT_DELAY, PrefetchThread } from "./ThreadPrefetch.ts";

export const ProjectThreadsMessage = UiSchema.TaggedEnum({
  ClickedThread: { threadId: ThreadId },
  PointedAtThread: { threadId: ThreadId },
  LeftThread: {},
  HeldOnThread: { threadId: ThreadId },
  DroppedFiles: {
    threadId: ThreadId,
    files: Schema.Array(Schema.instanceOf(File)),
  },
  OpenedHoverCard: { threadId: ThreadId },
  ClosedHoverCard: { threadId: ThreadId },
  Ticked: { nowMs: Schema.Finite },
  ClickedRename: {},
  UpdatedTitle: { text: Schema.String },
  CancelledRename: {},
  ClickedSaveTitle: {},
  AskedRemove: {},
  CancelledRemove: {},
  ConfirmedRemove: {},
  ToggledResting: {},
  ToggledPrevious: {},
  ClickedLoadMore: {},
  OpenedRowMenu: { triggerId: Schema.Option(Schema.String) },
  ClosedRowMenu: {},
  PickedRowAction: { value: Schema.String },
  MovedRowFocus: { threadId: ThreadId, move: RowMove },
  FocusedRow: { threadId: ThreadId },
  StartedRowRename: { threadId: ThreadId },
  ChangedRowRename: { text: Schema.String },
  SubmittedRowRename: {},
  CancelledRowRename: {},
  CancelledRowConfirm: {},
  ConfirmedRow: {},
  ArchivedRow: ArchivedRow.fields,
  DeletedRow: { threadId: ThreadId },
  ReadRowLink: { link: Schema.Option(Schema.String) },
  Done: {},
  Removed: {},
  Failed: { reason: Schema.String },
});

export type ProjectThreadsMessage = typeof ProjectThreadsMessage.Type;

export const ProjectThreadsEvents = UiSchema.TaggedEnum({
  OpenedThread: { threadId: ThreadId },
  Removed: { projectId: ProjectId },
  Archived: ArchivedRow.fields,
});

export const ProjectThreadsProps = Schema.Struct({
  brainId: BrainId,
  row: ProjectRow,
  activeThreadId: Schema.Option(ThreadId),
});

export type ProjectThreadsProps = typeof ProjectThreadsProps.Type;

export const ProjectThreadsModel = Schema.Struct({
  renaming: Schema.Option(Schema.String),
  removing: Schema.Boolean,
  restingOpen: Schema.Boolean,
  previousOpen: Schema.Boolean,
  prefetched: Schema.Array(ThreadId),
  hoverCard: Schema.Option(ThreadId),
  nowMs: Schema.Finite,
  menuOpen: Schema.Boolean,
  menuRow: Schema.Option(ThreadId),
  focusedRow: Schema.Option(ThreadId),
  rowRename: Schema.Option(
    Schema.Struct({ threadId: ThreadId, draft: Schema.String })
  ),
  rowConfirm: Schema.Option(
    Schema.Struct({ threadId: ThreadId, kind: RowConfirmKind })
  ),
  error: Schema.Option(Schema.String),
});

export type ProjectThreadsModel = typeof ProjectThreadsModel.Type;

const isSubagentRow = ({ relation }: ThreadRow): boolean =>
  Option.contains(relation, "subagent");

const ProjectThreadsDef = Html.component({
  name: "ProjectThreads",
  props: ProjectThreadsProps,
  model: ProjectThreadsModel,
  message: ProjectThreadsMessage,
  events: ProjectThreadsEvents,
  queries: {
    earlier: {
      query: CairnUi.EarlierThreadsQuery,
      args: ({ props, model }) =>
        model.previousOpen
          ? { input: { projectId: props.row.projectId } }
          : undefined,
    },
    machines: {
      query: CairnUi.MachinesView,
      args: ({ props }) =>
        props.row.managed.some(isSubagentRow) ? { key: BRAIN_KEY } : undefined,
    },
  },
});

export const AwaitThreadIntent = Command.make(
  "AwaitThreadIntent",
  { args: { threadId: ThreadId }, mode: "switch" },
  ({ threadId }) =>
    Effect.sleep(INTENT_DELAY).pipe(
      Effect.as(ProjectThreadsMessage.HeldOnThread({ threadId }))
    )
);

const handleHeldOnThread = ProjectThreadsDef.update(
  "HeldOnThread",
  ($, { threadId }) =>
    $.model.prefetched.includes(threadId)
      ? $.model
      : $.evolve({
          prefetched: (prefetched) => [...prefetched, threadId],
        }).run(PrefetchThread.make({ threadId }))
);

export const ROW_CLOCK_INTERVAL_MS = 30_000;

export const rowClockTicks = (brainId: BrainId, millis: number) =>
  brainClockTicks(brainId, Duration.millis(millis)).pipe(
    Stream.map((nowMs) => ProjectThreadsMessage.Ticked({ nowMs }))
  );

const rowClock = (brainId: BrainId) =>
  Subscription.make("clock", ROW_CLOCK_INTERVAL_MS, (millis) =>
    rowClockTicks(brainId, millis)
  );

type RowButton = ReturnType<Html.H<ProjectThreadsMessage>["button"]["attr"]>;

interface RowCard {
  readonly open: boolean;
  readonly nowMs: number;
  readonly place: Option.Option<MachinePlace>;
}

const withHoverCard = (
  h: Html.H<ProjectThreadsMessage>,
  row: ThreadRow,
  card: RowCard,
  fallbackTitle: string,
  drawRow: (trigger: RowButton) => RowButton
) =>
  Tooltip(h, {
    key: `hover-card:${row.threadId}`,
    props: {
      open: card.open,
      delay: HOVER_CARD_DELAY_MS,
      side: "inline-end",
      align: "start",
      sideOffset: 8,
      describesTrigger: true,
    },
    onEmit: {
      RequestedOpen: () =>
        ProjectThreadsMessage.OpenedHoverCard({ threadId: row.threadId }),
      RequestedClose: () =>
        ProjectThreadsMessage.ClosedHoverCard({ threadId: row.threadId }),
    },
    view: (tooltip) =>
      h.div.class("contents").children(
        drawRow(tooltip.trigger(h.button)),
        tooltip
          .positioner(h.div)
          .class(MENU_POSITIONER_CLASS)
          .children(
            tooltip
              .popup(h.div)
              .attr("data-slot", "thread-hover-card")
              .class(HOVER_CARD_CLASS)
              .children(
                threadHoverCardContent(h, row, fallbackTitle, card.place)
              )
          )
      ),
  });

const prefetches = (row: ThreadRow, active: boolean): boolean =>
  !active && !couldNotStart(row.threadId, row.run);

const pointedAt =
  (row: ThreadRow, active: boolean) =>
  (pointer: { readonly pointerType: string }) =>
    pointer.pointerType === "mouse" && prefetches(row, active)
      ? ProjectThreadsMessage.PointedAtThread({ threadId: row.threadId })
      : undefined;

const asDragAndDrop = (
  trigger: RowButton,
  threadId: ThreadId,
  label: string
): RowButton =>
  trigger
    .draggable(threadDragData({ threadId, label }), { effectAllowed: "copy" })
    .dropTarget({ accepts: ["Files"], dropEffect: "copy" })
    .on("drop", ({ files }) =>
      files.length > 0
        ? ProjectThreadsMessage.DroppedFiles({ threadId, files })
        : undefined
    );

const handleDroppedFiles = ProjectThreadsDef.update(
  "DroppedFiles",
  ($, { files, threadId }) =>
    $.evolve({ hoverCard: Option.none() })
      .emit(ProjectThreadsEvents.OpenedThread({ threadId }))
      .run(
        PutInComposer.make({
          scope: threadComposerScope(threadId),
          insert: { text: "", attachments: [], files, placement: "append" },
        }).pipe(Command.map(() => ProjectThreadsMessage.Done()))
      )
);

const isTitle = Schema.is(Title);

const handleSaveTitle = ProjectThreadsDef.update("ClickedSaveTitle", ($) => {
  const title = Option.getOrElse($.model.renaming, () => "").trim();

  if (!isTitle(title)) {
    return $.evolve({ error: Option.some("Name the project.") });
  }

  return $.evolve({ renaming: Option.none(), error: Option.none() }).run(
    CairnUi.RenameProject.make({
      input: { projectId: $.props.row.projectId, title },
    }).pipe(
      Command.match({
        onSuccess: () => ProjectThreadsMessage.Done(),
        onFailure: (failure) =>
          ProjectThreadsMessage.Failed({ reason: commandFailureText(failure) }),
      })
    )
  );
});

const handleRemove = ProjectThreadsDef.update("ConfirmedRemove", ($) =>
  $.evolve({ removing: false, error: Option.none() }).run(
    CairnUi.RemoveProject.make({
      input: { projectId: $.props.row.projectId },
    }).pipe(
      Command.match({
        onSuccess: () => ProjectThreadsMessage.Removed(),
        onFailure: (failure) =>
          ProjectThreadsMessage.Failed({ reason: commandFailureText(failure) }),
      })
    )
  )
);

const isLive = (row: ThreadRow): boolean =>
  row.run.activity === "working" || row.run.activity === "preparing";

const rank = (row: ThreadRow): number => {
  if (row.pendingRequests > 0) {
    return 0;
  }

  if (isLive(row)) {
    return 1;
  }

  return row.run.activity === "failed" ? 2 : 3;
};

export const orderedManaged = (
  rows: ReadonlyArray<ThreadRow>
): {
  readonly awake: ReadonlyArray<ThreadRow>;
  readonly resting: ReadonlyArray<ThreadRow>;
} => {
  const sorted = rows.toSorted((left, right) => rank(left) - rank(right));

  return {
    awake: sorted.filter(
      (row) =>
        !row.resting || row.pendingRequests > 0 || row.run.activity === "failed"
    ),
    resting: sorted.filter(
      (row) =>
        row.resting &&
        row.pendingRequests === 0 &&
        row.run.activity !== "failed"
    ),
  };
};

interface PlacedRow {
  readonly row: ThreadRow;
  readonly place: RowPlace;
}

const placedRowOf = (
  project: ProjectRow,
  threadId: ThreadId
): Option.Option<PlacedRow> =>
  Option.orElse(
    Option.map(
      Option.filter(project.projectThread, (row) => row.threadId === threadId),
      (row) => ({ row, place: { isProjectThread: true } })
    ),
    () =>
      Option.map(
        Option.fromUndefinedOr(
          project.managed.find((row) => row.threadId === threadId)
        ),
        (row) => ({ row, place: { isProjectThread: false } })
      )
  );

export const rowWalkOf = (
  project: ProjectRow,
  restingOpen: boolean
): ReadonlyArray<ThreadId> => {
  const { awake, resting } = orderedManaged(project.managed);

  return [
    ...Option.toArray(Option.map(project.projectThread, (row) => row.threadId)),
    ...awake.map((row) => row.threadId),
    ...(restingOpen ? resting.map((row) => row.threadId) : []),
  ];
};

const FocusedRowButton = Html.ref("ProjectThreads.focusedRow", "button");

const focusRow = HtmlCommand.focus(FocusedRowButton, () =>
  ProjectThreadsMessage.Done()
);

const failedWith = (reason: string) => ProjectThreadsMessage.Failed({ reason });

const COPY_FAILED = "This browser could not copy to the clipboard.";

const copied = (text: string) =>
  CopyText.make({ text }).pipe(
    Command.match({
      onSuccess: () => ProjectThreadsMessage.Done(),
      onFailure: () => failedWith(COPY_FAILED),
    })
  );

const doneOrFailed = Command.match({
  onSuccess: () => ProjectThreadsMessage.Done(),
  onFailure: (failure: CommandFailure) =>
    failedWith(commandFailureText(failure)),
});

const handlePickedRowAction = ProjectThreadsDef.update(
  "PickedRowAction",
  ($, { value }) => {
    const closed = $.evolve({ menuOpen: false, error: Option.none() });
    const picked = Option.flatMap($.model.menuRow, (threadId) =>
      placedRowOf($.props.row, threadId)
    );

    if (Option.isNone(picked)) {
      return closed;
    }

    const { row, place } = picked.value;
    const { threadId } = row;

    const confirm = (kind: RowConfirmKind) =>
      closed.evolve({
        rowConfirm: Option.some({ threadId, kind }),
        rowRename: Option.none(),
      });

    return Option.match(pickedRowAction(value), {
      onNone: () => closed,
      onSome: (action) =>
        Match.value(action).pipe(
          Match.when("rename", () =>
            canRenameRow(place)
              ? closed.evolve({
                  rowRename: Option.some({
                    threadId,
                    draft: Option.getOrElse(row.title, () => ""),
                  }),
                  rowConfirm: Option.none(),
                })
              : closed
          ),
          Match.when("regenerate-title", () =>
            closed.run(
              CairnUi.RegenerateTitle.make({ input: { threadId } }).pipe(
                doneOrFailed
              )
            )
          ),
          Match.when("mark-unread", () =>
            closed.run(
              CairnUi.MarkThreadUnread.make({ input: { threadId } }).pipe(
                doneOrFailed
              )
            )
          ),
          Match.when("copy-id", () => closed.run(copied(threadId))),
          Match.when("copy-link", () =>
            closed.run(
              ReadThreadLink.make({ threadId }).pipe(
                Command.map((link) =>
                  ProjectThreadsMessage.ReadRowLink({ link })
                )
              )
            )
          ),
          Match.when("copy-branch", () =>
            Option.match(row.branch, {
              onNone: () => closed,
              onSome: (branch) => closed.run(copied(branch)),
            })
          ),
          Match.when("archive", () =>
            canArchiveRow(row, place) && !isLive(row)
              ? confirm("archive")
              : closed
          ),
          Match.when("delete", () =>
            canDeleteRow(row, place) ? confirm("delete") : closed
          ),
          Match.exhaustive
        ),
    });
  }
);

const handleConfirmedRow = ProjectThreadsDef.update("ConfirmedRow", ($) => {
  const confirming = Option.flatMap($.model.rowConfirm, (confirm) =>
    Option.map(placedRowOf($.props.row, confirm.threadId), (placed) => ({
      ...placed,
      kind: confirm.kind,
    }))
  );

  if (Option.isNone(confirming)) {
    return $.evolve({ rowConfirm: Option.none() });
  }

  const { row, kind } = confirming.value;
  const { projectId } = $.props.row;
  const cleared = $.evolve({ error: Option.none() });

  if (kind === "delete") {
    return cleared.run(
      deleteThreadCommand<ProjectThreadsMessage>(
        { projectId, threadId: row.threadId },
        ProjectThreadsMessage.DeletedRow({ threadId: row.threadId }),
        failedWith
      )
    );
  }

  return cleared.run(
    CairnUi.ArchiveProjectThread.make({
      input: { projectId, threadId: row.threadId },
    }).pipe(
      Command.match({
        onSuccess: () =>
          ProjectThreadsMessage.ArchivedRow(archivedRowOf(projectId, row)),
        onFailure: (failure) => failedWith(commandFailureText(failure)),
      })
    )
  );
});

const handleDeletedRow = ProjectThreadsDef.update(
  "DeletedRow",
  ($, { threadId }) => {
    const cleared = $.evolve({ rowConfirm: Option.none() });
    const leaving = Option.exists(
      $.props.activeThreadId,
      (id) => id === threadId
    );

    return Option.match(
      Option.filter($.props.row.projectThread, () => leaving),
      {
        onNone: () => cleared,
        onSome: (projectThread) =>
          cleared.emit(
            ProjectThreadsEvents.OpenedThread({
              threadId: projectThread.threadId,
            })
          ),
      }
    );
  }
);

const decodeTitle = Schema.decodeUnknownOption(Title);

const handleSubmittedRowRename = ProjectThreadsDef.update(
  "SubmittedRowRename",
  ($) =>
    Option.match($.model.rowRename, {
      onNone: () => $.model,
      onSome: ({ threadId, draft }) =>
        Option.match(decodeTitle(draft.trim()), {
          onNone: () =>
            $.evolve({
              error: Option.some("A title needs 1 to 200 characters."),
            }),
          onSome: (title) =>
            $.evolve({
              rowRename: Option.none(),
              focusedRow: Option.some(threadId),
              error: Option.none(),
            }).run(
              CairnUi.RenameThread.make({ input: { threadId, title } }).pipe(
                doneOrFailed
              ),
              focusRow
            ),
        }),
    })
);

const handleStartedRowRename = ProjectThreadsDef.update(
  "StartedRowRename",
  ($, { threadId }) =>
    Option.match(placedRowOf($.props.row, threadId), {
      onNone: () => $.model,
      onSome: ({ row, place }) =>
        canRenameRow(place)
          ? $.evolve({
              rowRename: Option.some({
                threadId,
                draft: Option.getOrElse(row.title, () => ""),
              }),
              rowConfirm: Option.none(),
              hoverCard: Option.none(),
            })
          : $.model,
    })
);

const handleMovedRowFocus = ProjectThreadsDef.update(
  "MovedRowFocus",
  ($, { threadId, move }) =>
    Option.match(
      movedRowOf(rowWalkOf($.props.row, $.model.restingOpen), threadId, move),
      {
        onNone: () => $.model,
        onSome: (next) =>
          $.evolve({
            focusedRow: Option.some(next),
            hoverCard: Option.none(),
          }).run(focusRow),
      }
    )
);

const rowKeyOf =
  (threadId: ThreadId, place: RowPlace) =>
  (key: Html.KeyPayload): ProjectThreadsMessage | undefined => {
    if (key.composing || key.editable || key.alt || key.ctrl || key.meta) {
      return undefined;
    }

    if (key.key === "F2" && !key.shift) {
      return canRenameRow(place)
        ? ProjectThreadsMessage.StartedRowRename({ threadId })
        : undefined;
    }

    return key.shift
      ? undefined
      : Option.getOrUndefined(
          Option.map(rowMoveOfKey(key.key), (move) =>
            ProjectThreadsMessage.MovedRowFocus({ threadId, move })
          )
        );
  };

interface RowNav {
  readonly tabStop: boolean;
  readonly focused: boolean;
}

const withRowNav = (
  trigger: RowButton,
  threadId: ThreadId,
  nav: RowNav
): RowButton => {
  const stopped = trigger
    .attr("tabindex", nav.tabStop ? "0" : "-1")
    .on("focus", ProjectThreadsMessage.FocusedRow({ threadId }));

  return nav.focused ? stopped.ref(FocusedRowButton) : stopped;
};

const stateOf = describeThreadRow;

const toneOf = (row: ThreadRow): Tone => stateOf(row).tone;

const stateWordOf = (row: ThreadRow): string => stateOf(row).word;

export const UNREAD_LABEL = "Unread";

export const unreadMark = <Msg>(h: Html.H<Msg>) =>
  h.span
    .attrs({
      "data-slot": "unread-mark",
      role: "img",
      "aria-label": UNREAD_LABEL,
    })
    .class(
      "inline-block size-2 shrink-0 rounded-(--radius-round) bg-accent-fill"
    );

const stateGlyph = (
  h: Html.H<ProjectThreadsMessage>,
  tone: Tone,
  resting: boolean
) => {
  if (tone === "waiting") {
    return h.span
      .attr("aria-hidden", "true")
      .class("inline-flex size-4 shrink-0 items-center justify-center")
      .children(
        h.span.class(
          "inline-block size-[7px] rounded-(--radius-round) bg-tone-waiting cairn-pulse-dot"
        )
      );
  }

  if (tone === "working") {
    return h.span
      .class(
        "inline-flex size-4 shrink-0 items-center justify-center",
        TONE_TEXT.working
      )
      .children(StatusGlyph(h, "busy", "small"));
  }

  if (tone === "failed" || tone === "done") {
    return h.span
      .class(
        "inline-flex size-4 shrink-0 items-center justify-center",
        TONE_TEXT[tone]
      )
      .children(StatusGlyph(h, tone, "small"));
  }

  return h.span
    .class("inline-flex size-4 shrink-0 items-center justify-center text-ink-3")
    .children(StatusGlyph(h, resting ? "done" : "idle", "small"));
};

const projectThreadCard = (
  h: Html.H<ProjectThreadsMessage>,
  thread: ThreadRow,
  projectTitle: string,
  active: boolean,
  card: RowCard,
  awakeCount: number,
  restingCount: number,
  nav: RowNav
) => {
  const tone = toneOf(thread);
  const parsedModel = Option.map(thread.model, parseModelSpec);
  const word = stateWordOf(thread);
  const counts =
    awakeCount > 0 || restingCount > 0
      ? Option.some(
          `${String(awakeCount)} active · ${String(restingCount)} settled`
        )
      : Option.none();
  const summary =
    tone === "neutral"
      ? Option.getOrElse(counts, () => word)
      : [word, ...Option.toArray(counts)].join(" · ");

  return withHoverCard(h, thread, card, "Project thread", (trigger) =>
    withRowNav(
      asDragAndDrop(trigger, thread.threadId, projectTitle),
      thread.threadId,
      nav
    )
      .attrs({
        type: "button",
        "data-slot": "thread-row",
        "data-thread": thread.threadId,
        "data-state": word.toLowerCase(),
        "data-unseen": thread.unseen ? "true" : undefined,
        "aria-current": active ? "page" : undefined,
      })
      .class(
        classNames(
          "flex w-full min-w-0 flex-col gap-(--space-1) rounded-[9px] px-2.5 py-2 text-start",
          FOCUS_RING_INSET,
          FEEDBACK_MOTION,
          PRESS_FEEDBACK,
          active
            ? "bg-select-3 text-ink-1"
            : "bg-select-1 text-ink-1 hover:bg-select-2"
        )
      )
      .on(
        "click",
        ProjectThreadsMessage.ClickedThread({ threadId: thread.threadId })
      )
      .on("pointerenter", pointedAt(thread, active))
      .on("pointerleave", ProjectThreadsMessage.LeftThread())
      .children(
        h.div
          .class("flex min-w-0 items-center gap-(--space-1-5)")
          .children(
            stateGlyph(h, tone, thread.resting),
            h.span
              .class(
                "min-w-0 flex-1 truncate text-ink-1",
                TYPE.ui,
                WEIGHT_STRONG
              )
              .children("Project thread"),
            thread.unseen && unreadMark(h),
            rowAge(h, thread, card.nowMs),
            Option.isSome(thread.goal) &&
              h.span
                .class(
                  "shrink-0 font-(family-name:--font-code) tabular-nums text-ink-3",
                  TYPE.micro
                )
                .children(
                  `${String(thread.goal.value.met)}/${String(thread.goal.value.total)}`
                ),
            thread.pendingRequests > 0 &&
              CountBadge(h, "waiting", thread.pendingRequests)
          ),
        h.div
          .class(
            "flex items-center justify-between gap-(--space-2) ps-[22px] text-ink-3",
            TYPE.micro
          )
          .children(
            h.span.class("min-w-0 truncate").children(summary),
            h.span
              .class("inline-flex min-w-0 shrink items-center gap-1")
              .children(
                rowBranch(h, thread),
                Option.isSome(parsedModel) &&
                  h.span
                    .class("inline-flex shrink-0")
                    .children(ProviderMark(h, parsedModel.value.spec, "small"))
              )
          )
      )
  );
};

const stateToneClass = (tone: Tone): string => {
  if (tone === "waiting") {
    return TONE_TEXT.waiting;
  }

  if (tone === "failed") {
    return TONE_TEXT.failed;
  }

  if (tone === "working" || tone === "done") {
    return TONE_TEXT[tone];
  }

  return "text-ink-3";
};

const managedThreadButton = (
  h: Html.H<ProjectThreadsMessage>,
  row: ThreadRow,
  active: boolean,
  card: RowCard,
  nav: RowNav
) => {
  const { tone, word } = describeThreadRow(row, Option.isSome(card.place));
  const parsedModel = Option.map(row.model, parseModelSpec);
  const settled = tone === "neutral";
  const relation = Option.match(row.relation, {
    onSome: relationWord,
    onNone: () => "Thread",
  });
  const subtitle = Option.match(card.place, {
    onSome: ({ title }) => `${relation} · on ${title}`,
    onNone: () =>
      Option.match(parsedModel, {
        onSome: (parsed) => parsed.shortName,
        onNone: () => relation,
      }),
  });
  const titleWeight = row.unseen
    ? classNames("text-ink-1", WEIGHT_STRONG)
    : classNames("text-ink-1", WEIGHT_MEDIUM);

  return withHoverCard(h, row, card, "Untitled thread", (trigger) =>
    withRowNav(
      asDragAndDrop(
        trigger,
        row.threadId,
        titleOr(row.title, "Untitled thread")
      ),
      row.threadId,
      nav
    )
      .attrs({
        type: "button",
        "data-slot": "thread-row",
        "data-thread": row.threadId,
        "data-state": word.toLowerCase(),
        "data-unseen": row.unseen ? "true" : undefined,
        "aria-current": active ? "page" : undefined,
      })
      .class(
        classNames(
          "flex w-full min-w-0 flex-col gap-0.5 rounded-[8px] px-2 py-1.5 text-start",
          FOCUS_RING_INSET,
          FEEDBACK_MOTION,
          PRESS_FEEDBACK,
          active ? "bg-select-3 text-ink-1" : "hover:bg-sidebar-row-hover"
        )
      )
      .on(
        "click",
        ProjectThreadsMessage.ClickedThread({ threadId: row.threadId })
      )
      .on("pointerenter", pointedAt(row, active))
      .on("pointerleave", ProjectThreadsMessage.LeftThread())
      .children(
        h.div
          .class("flex min-w-0 items-center gap-(--space-1-5)")
          .children(
            stateGlyph(h, tone, row.resting),
            h.span
              .class(
                "min-w-0 flex-1 truncate",
                TYPE.small,
                settled && !row.unseen ? "text-ink-2" : titleWeight
              )
              .children(titleOr(row.title, "Untitled thread")),
            row.unseen && unreadMark(h),
            row.pendingRequests > 0 &&
              CountBadge(h, "waiting", row.pendingRequests),
            rowAge(h, row, card.nowMs)
          ),
        h.div
          .attr("data-slot", "row-meta")
          .class(
            "flex items-center justify-between gap-x-(--space-2) ps-[22px] text-ink-3",
            TYPE.micro
          )
          .children(
            h.span
              .class("inline-flex min-w-0 items-center gap-1 truncate")
              .children(
                Option.isNone(card.place) &&
                  Option.isSome(parsedModel) &&
                  ProviderMark(h, parsedModel.value.spec, "small"),
                Option.isSome(card.place) &&
                  h.span
                    .attr("aria-hidden", "true")
                    .class("inline-flex shrink-0")
                    .children(Icon(h, "Desktop", "small")),
                h.span
                  .attrs({ "data-slot": "row-subtitle", title: subtitle })
                  .class(
                    Option.isNone(card.place)
                      ? "shrink-0 truncate"
                      : "min-w-0 truncate"
                  )
                  .children(
                    Option.match(card.place, {
                      onNone: () => subtitle,
                      onSome: ({ title }) => title,
                    })
                  ),
                rowBranch(h, row)
              ),
            h.span
              .attrs({ "data-slot": "row-state", title: word })
              .class("shrink-0", stateToneClass(tone))
              .children(shortRowWord(row, Option.isSome(card.place)))
          )
      )
  );
};

const earlierThreadButton = (
  h: Html.H<ProjectThreadsMessage>,
  threadId: ThreadId,
  label: string,
  active: boolean
) =>
  h.button
    .attrs({
      type: "button",
      "data-slot": "thread-row",
      "data-thread": threadId,
      "aria-current": active ? "page" : undefined,
    })
    .class(
      classNames(
        "flex w-full min-w-0 items-center gap-(--space-2) rounded-[7px] px-2 py-1.5 text-start",
        TYPE.small,
        FOCUS_RING_INSET,
        FEEDBACK_MOTION,
        active
          ? "bg-select-3 text-ink-1"
          : "text-ink-2 hover:bg-sidebar-row-hover hover:text-ink-1"
      )
    )
    .on("click", ProjectThreadsMessage.ClickedThread({ threadId }))
    .children(
      Icon(h, "ListTree", "small"),
      h.span.class("min-w-0 flex-1 truncate").children(label)
    );

const foldButton = (
  h: Html.H<ProjectThreadsMessage>,
  label: string,
  open: boolean,
  message: ProjectThreadsMessage
) =>
  h.button
    .attrs({
      type: "button",
      "aria-expanded": open ? "true" : "false",
      "data-slot": "fold",
    })
    .class(
      "flex w-full items-center gap-(--space-1) rounded-[7px] px-2 py-1 text-ink-3 hover:bg-select-1 hover:text-ink-2",
      TYPE.micro,
      WEIGHT_MEDIUM,
      FOCUS_RING_INSET,
      FEEDBACK_MOTION
    )
    .on("click", message)
    .children(Icon(h, open ? "ChevronDown" : "ChevronRight", "small"), label);

const small = (
  h: Html.H<ProjectThreadsMessage>,
  label: string,
  message: ProjectThreadsMessage,
  variant: "ghost" | "primary" | "danger"
) =>
  Button(
    h,
    {
      ...buttonDefaults<ProjectThreadsMessage>(),
      size: "small",
      variant,
      onPress: Option.some(message),
    },
    [label]
  );

export const ProjectThreadsNoDeps = ProjectThreadsDef.make({
  init: () => ({
    renaming: Option.none(),
    removing: false,
    restingOpen: false,
    previousOpen: false,
    prefetched: [],
    hoverCard: Option.none(),
    nowMs: 0,
    menuOpen: false,
    menuRow: Option.none(),
    focusedRow: Option.none(),
    rowRename: Option.none(),
    rowConfirm: Option.none(),
    error: Option.none(),
  }),
  update: {
    ClickedThread: ($, { threadId }) =>
      $.evolve({ hoverCard: Option.none() }).emit(
        ProjectThreadsEvents.OpenedThread({ threadId })
      ),
    OpenedHoverCard: ($, { threadId }) =>
      $.evolve({ hoverCard: Option.some(threadId) }),
    ClosedHoverCard: ($, { threadId }) =>
      Option.exists($.model.hoverCard, (id) => id === threadId)
        ? $.evolve({ hoverCard: Option.none() })
        : $.model,
    Ticked: ($, { nowMs }) => $.evolve({ nowMs }),
    PointedAtThread: ($, { threadId }) =>
      $.model.prefetched.includes(threadId)
        ? $.model
        : $.run(AwaitThreadIntent.make({ threadId })),
    LeftThread: ($) => $.run(Command.interrupt(AwaitThreadIntent)),
    HeldOnThread: handleHeldOnThread,
    DroppedFiles: handleDroppedFiles,
    ClickedRename: ($) =>
      $.evolve({ renaming: Option.some($.props.row.title), removing: false }),
    UpdatedTitle: ($, { text }) => $.evolve({ renaming: Option.some(text) }),
    CancelledRename: ($) => $.evolve({ renaming: Option.none() }),
    ClickedSaveTitle: handleSaveTitle,
    AskedRemove: ($) => $.evolve({ removing: true, renaming: Option.none() }),
    CancelledRemove: ($) => $.evolve({ removing: false }),
    ConfirmedRemove: handleRemove,
    ToggledResting: ($) => $.evolve({ restingOpen: (open) => !open }),
    ToggledPrevious: ($) => $.evolve({ previousOpen: (open) => !open }),
    ClickedLoadMore: ($) => $.loadMore("earlier"),
    OpenedRowMenu: ($, { triggerId }) =>
      Option.match(threadOfTrigger(triggerId), {
        onNone: () => $.model,
        onSome: (threadId) =>
          $.evolve({
            menuOpen: true,
            menuRow: Option.some(threadId),
            hoverCard: Option.none(),
          }),
      }),
    ClosedRowMenu: ($) => $.evolve({ menuOpen: false }),
    PickedRowAction: handlePickedRowAction,
    MovedRowFocus: handleMovedRowFocus,
    FocusedRow: ($, { threadId }) =>
      Option.exists($.model.focusedRow, (id) => id === threadId)
        ? $.model
        : $.evolve({ focusedRow: Option.some(threadId) }),
    StartedRowRename: handleStartedRowRename,
    ChangedRowRename: ($, { text }) =>
      $.evolve({
        rowRename: Option.map($.model.rowRename, (rename) => ({
          ...rename,
          draft: text,
        })),
      }),
    SubmittedRowRename: handleSubmittedRowRename,
    CancelledRowRename: ($) =>
      Option.match($.model.rowRename, {
        onNone: () => $.model,
        onSome: ({ threadId }) =>
          $.evolve({
            rowRename: Option.none(),
            focusedRow: Option.some(threadId),
            error: Option.none(),
          }).run(focusRow),
      }),
    CancelledRowConfirm: ($) => $.evolve({ rowConfirm: Option.none() }),
    ConfirmedRow: handleConfirmedRow,
    ArchivedRow: ($, { projectId, threadId, title }) =>
      $.evolve({ rowConfirm: Option.none() }).emit(
        ProjectThreadsEvents.Archived({ projectId, threadId, title })
      ),
    DeletedRow: handleDeletedRow,
    ReadRowLink: ($, { link }) =>
      Option.match(link, {
        onNone: () => $.evolve({ error: Option.some(COPY_FAILED) }),
        onSome: (text) => $.run(copied(text)),
      }),
    Done: ($) => $.model,
    Removed: ($) =>
      $.emit(
        ProjectThreadsEvents.Removed({ projectId: $.props.row.projectId })
      ),
    Failed: ($, { reason }) => $.evolve({ error: Option.some(reason) }),
  },
  subscriptions: ($) => [rowClock($.props.brainId)],
  view: (h, model) => {
    const { row, activeThreadId } = h.props;
    const { awake, resting } = orderedManaged(row.managed);
    const places = placesOfThreads(machinesOf(h.queries.machines));
    const cardOf = (thread: ThreadRow): RowCard => ({
      open: Option.exists(model.hoverCard, (id) => id === thread.threadId),
      nowMs: model.nowMs,
      place: Option.fromUndefinedOr(places.get(thread.threadId)),
    });

    const header = Option.match(model.renaming, {
      onSome: (title) =>
        h.form
          .attrs({ role: "group", "aria-label": "Rename project" })
          .class("flex flex-col gap-(--space-2) px-1")
          .on("submit", ProjectThreadsMessage.ClickedSaveTitle())
          .children(
            TextField(h, {
              ...fieldDefaults(
                "rename-project",
                "Project name",
                title,
                (text) => ProjectThreadsMessage.UpdatedTitle({ text })
              ),
            }),
            h.input.attrs({ type: "submit", hidden: "", tabindex: "-1" }),
            h.div
              .class("flex justify-end gap-(--space-1)")
              .children(
                small(
                  h,
                  "Cancel",
                  ProjectThreadsMessage.CancelledRename(),
                  "ghost"
                ),
                small(
                  h,
                  "Save",
                  ProjectThreadsMessage.ClickedSaveTitle(),
                  "primary"
                )
              )
          ),
      onNone: () =>
        h.div.class("group flex items-center gap-(--space-1) px-1.5").children(
          h.h2
            .class(
              "min-w-0 flex-1 truncate text-ink-1 tracking-[-0.01em]",
              TYPE.body,
              WEIGHT_STRONG
            )
            .children(row.title),
          h.div
            .class(
              "flex items-center gap-0.5 opacity-60 transition-opacity group-hover:opacity-100 focus-within:opacity-100"
            )
            .children(
              IconButton(
                h,
                {
                  ...buttonDefaults<ProjectThreadsMessage>(),
                  variant: "ghost",
                  size: "small",
                  onPress: Option.some(ProjectThreadsMessage.ClickedRename()),
                },
                "Rename project",
                Icon(h, "Pencil", "small")
              ),
              IconButton(
                h,
                {
                  ...buttonDefaults<ProjectThreadsMessage>(),
                  variant: "ghost",
                  size: "small",
                  isBusy: h.isRunning(CairnUi.RemoveProject),
                  onPress: Option.some(ProjectThreadsMessage.AskedRemove()),
                },
                "Remove project",
                Icon(h, "X", "small")
              )
            )
        ),
    });

    const removeConfirm =
      model.removing &&
      h.div
        .attrs({ role: "group", "aria-label": `Remove ${row.title}?` })
        .class(
          "flex flex-col gap-(--space-2) rounded-(--radius-medium) bg-tone-failed-wash p-(--space-2-5,0.625rem)",
          TYPE.small
        )
        .children(
          h.p
            .class("text-ink-1")
            .children(
              `Remove ${row.title}? Its threads stay on the brain, but the project leaves this list.`
            ),
          h.div
            .class("flex justify-end gap-(--space-1)")
            .children(
              small(
                h,
                "Keep",
                ProjectThreadsMessage.CancelledRemove(),
                "ghost"
              ),
              small(
                h,
                "Remove",
                ProjectThreadsMessage.ConfirmedRemove(),
                "danger"
              )
            )
        );

    const { earlier } = h.queries;

    const previous = row.earlierCount > 0 && [
      foldButton(
        h,
        `Previous (${String(row.earlierCount)})`,
        model.previousOpen,
        ProjectThreadsMessage.ToggledPrevious()
      ),
      model.previousOpen &&
        AsyncResult.match(earlier, {
          onInitial: () =>
            h.p.class("px-2 text-ink-3", TYPE.small).children("Loading"),
          onFailure: () =>
            h.p
              .attr("role", "alert")
              .class("px-2 text-tone-failed", TYPE.small)
              .children("Earlier threads could not be read."),
          onSuccess: ({ value }) =>
            h.div.class("flex flex-col gap-1").children(
              h.ul
                .attr("aria-label", "Previous project threads")
                .class(
                  "ml-2.5 flex flex-col gap-0.5 border-l border-stroke-1 pl-2.5"
                )
                .children(
                  value.items.map((thread) =>
                    h.li.key(thread.threadId).children(
                      earlierThreadButton(
                        h,
                        thread.threadId,
                        titleOr(thread.title, "Earlier thread"),
                        Option.exists(
                          activeThreadId,
                          (id) => id === thread.threadId
                        )
                      )
                    )
                  )
                ),
              (value.more._tag === "Available" ||
                value.more._tag === "Loading") &&
                h.div.class("px-2").children(
                  Button(
                    h,
                    {
                      ...buttonDefaults<ProjectThreadsMessage>(),
                      size: "small",
                      variant: "ghost",
                      isBusy: value.more._tag === "Loading",
                      onPress: Option.some(
                        ProjectThreadsMessage.ClickedLoadMore()
                      ),
                    },
                    ["Load more"]
                  )
                ),
              DeletePreviousNoDeps(h, {
                key: `delete-previous:${row.projectId}`,
                props: { projectId: row.projectId },
              })
            ),
        }),
    ];

    const walk = rowWalkOf(row, model.restingOpen);
    const tabStop = tabStopOf(walk, model.focusedRow, activeThreadId);
    const navOf = (threadId: ThreadId): RowNav => ({
      tabStop: Option.exists(tabStop, (id) => id === threadId),
      focused: Option.exists(model.focusedRow, (id) => id === threadId),
    });
    const isActive = (threadId: ThreadId): boolean =>
      Option.exists(activeThreadId, (id) => id === threadId);
    const menuActions = Option.match(
      Option.flatMap(model.menuRow, (threadId) => placedRowOf(row, threadId)),
      {
        onNone: () => [],
        onSome: (placed) => rowActionsOf(placed.row, placed.place),
      }
    );

    return PlacedActionMenu(h, {
      key: "row-menu",
      label: "Thread actions",
      open: model.menuOpen,
      actions: menuActions,
      onOpen: (triggerId) => ProjectThreadsMessage.OpenedRowMenu({ triggerId }),
      onClose: ProjectThreadsMessage.ClosedRowMenu(),
      onPick: (value) => ProjectThreadsMessage.PickedRowAction({ value }),
      view: (menuArea) => {
        const managedItems = (thread: ThreadRow) => {
          const place: RowPlace = { isProjectThread: false };
          const renaming = Option.filter(
            model.rowRename,
            (rename) => rename.threadId === thread.threadId
          );
          const confirming = Option.filter(
            model.rowConfirm,
            (confirm) => confirm.threadId === thread.threadId
          );

          return [
            h.li.key(thread.threadId).children(
              menuArea(
                h.div
                  .attrs({
                    id: rowTriggerId(thread.threadId),
                    tabindex: "-1",
                  })
                  .on("keydown", rowKeyOf(thread.threadId, place), {
                    preventDefault: true,
                  })
              ).children(
                Option.match(renaming, {
                  onNone: () =>
                    managedThreadButton(
                      h,
                      thread,
                      isActive(thread.threadId),
                      cardOf(thread),
                      navOf(thread.threadId)
                    ),
                  onSome: ({ draft }) =>
                    rowRenameForm(h, {
                      draft,
                      busy: h.isRunning(CairnUi.RenameThread),
                      onChange: (text) =>
                        ProjectThreadsMessage.ChangedRowRename({ text }),
                      onSubmit: ProjectThreadsMessage.SubmittedRowRename(),
                      onCancel: ProjectThreadsMessage.CancelledRowRename(),
                    }),
                })
              )
            ),
            Option.isSome(confirming) &&
              h.li.key(`confirm:${thread.threadId}`).children(
                rowConfirm(h, {
                  kind: confirming.value.kind,
                  text:
                    confirming.value.kind === "archive"
                      ? archiveRowText
                      : deleteConfirmText(isLive(thread)),
                  busy:
                    h.isRunning(CairnUi.ArchiveProjectThread) ||
                    h.isRunning(CairnUi.DeleteThread),
                  onCancel: ProjectThreadsMessage.CancelledRowConfirm(),
                  onConfirm: ProjectThreadsMessage.ConfirmedRow(),
                })
              ),
          ];
        };

        return h.div
          .attrs({
            "data-slot": "project-threads",
            "data-project": row.projectId,
          })
          .class("flex flex-col gap-(--space-2-5,0.625rem)")
          .children(
            header,
            removeConfirm,
            Option.match(row.projectThread, {
              onNone: () =>
                h.p
                  .class("px-2 text-ink-3", TYPE.small)
                  .children(
                    "Send a first message to start this project thread."
                  ),
              onSome: (thread) =>
                menuArea(
                  h.div
                    .key(`project:${thread.threadId}`)
                    .attrs({
                      "data-slot": "project-thread",
                      id: rowTriggerId(thread.threadId),
                      tabindex: "-1",
                    })
                    .on(
                      "keydown",
                      rowKeyOf(thread.threadId, { isProjectThread: true }),
                      { preventDefault: true }
                    )
                ).children(
                  projectThreadCard(
                    h,
                    thread,
                    row.title,
                    isActive(thread.threadId),
                    cardOf(thread),
                    awake.length,
                    resting.length,
                    navOf(thread.threadId)
                  )
                ),
            }),
            awake.length > 0 &&
              h.div
                .class("flex flex-col gap-1")
                .children(
                  h.div
                    .class(
                      "flex items-center justify-between px-2 text-ink-3",
                      TYPE.micro,
                      WEIGHT_MEDIUM
                    )
                    .children(
                      h.span("Orchestrated"),
                      h.span
                        .class("tabular-nums")
                        .children(String(awake.length))
                    ),
                  h.ul
                    .attr("aria-label", `${row.title} threads`)
                    .class(
                      "ml-2.5 flex flex-col gap-0.5 border-l border-stroke-1 pl-2.5"
                    )
                    .children(awake.flatMap(managedItems))
                ),
            resting.length > 0 &&
              h.div
                .class("flex flex-col gap-1")
                .children(
                  foldButton(
                    h,
                    `Resting (${String(resting.length)})`,
                    model.restingOpen,
                    ProjectThreadsMessage.ToggledResting()
                  ),
                  model.restingOpen &&
                    h.ul
                      .attr("aria-label", "Resting threads")
                      .class(
                        "ml-2.5 flex flex-col gap-0.5 border-l border-stroke-1 pl-2.5"
                      )
                      .children(resting.flatMap(managedItems))
                ),
            previous,
            Option.isSome(model.error) &&
              h.p
                .attr("role", "alert")
                .class("px-2 text-tone-failed", TYPE.small)
                .children(model.error.value)
          );
      },
    });
  },
});
