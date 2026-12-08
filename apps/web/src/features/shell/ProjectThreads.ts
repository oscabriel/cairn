import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import { Title } from "@cairn/domain/Types";
import type { ThreadRow } from "@cairn/domain/views/ShellSidebarView";
import { ProjectRow } from "@cairn/domain/views/ShellSidebarView";
import { Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { CountBadge, Dot } from "../../kit/Badge.ts";
import { Button, IconButton, buttonDefaults } from "../../kit/Button.ts";
import {
  FOCUS_RING_INSET,
  TYPE,
  WEIGHT_MEDIUM,
  WEIGHT_STRONG,
  classNames,
} from "../../kit/Classes.ts";
import { fieldDefaults, TextField } from "../../kit/Field.ts";
import { Icon } from "../../kit/Icons.ts";
import type { Tone } from "../../kit/Tone.ts";
import { CairnUi } from "../../queries/CairnUi.ts";
import { commandFailureText, titleOr } from "../Describe.ts";

export const ProjectThreadsMessage = UiSchema.TaggedEnum({
  ClickedThread: { threadId: ThreadId },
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
  Done: {},
  Removed: {},
  Failed: { reason: Schema.String },
});

export type ProjectThreadsMessage = typeof ProjectThreadsMessage.Type;

export const ProjectThreadsEvents = UiSchema.TaggedEnum({
  OpenedThread: { threadId: ThreadId },
  Removed: { projectId: ProjectId },
});

export const ProjectThreadsProps = Schema.Struct({
  row: ProjectRow,
  activeThreadId: Schema.Option(ThreadId),
});

export type ProjectThreadsProps = typeof ProjectThreadsProps.Type;

export const ProjectThreadsModel = Schema.Struct({
  renaming: Schema.Option(Schema.String),
  removing: Schema.Boolean,
  restingOpen: Schema.Boolean,
  previousOpen: Schema.Boolean,
  error: Schema.Option(Schema.String),
});

export type ProjectThreadsModel = typeof ProjectThreadsModel.Type;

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
  },
});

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

  return isLive(row) ? 1 : 2;
};

export const orderedManaged = (
  rows: ReadonlyArray<ThreadRow>
): {
  readonly awake: ReadonlyArray<ThreadRow>;
  readonly resting: ReadonlyArray<ThreadRow>;
} => {
  const sorted = rows.toSorted((left, right) => rank(left) - rank(right));

  return {
    awake: sorted.filter((row) => !row.resting || row.pendingRequests > 0),
    resting: sorted.filter((row) => row.resting && row.pendingRequests === 0),
  };
};

const toneOf = (row: ThreadRow): Tone => {
  if (row.pendingRequests > 0) {
    return "waiting";
  }

  if (row.run.activity === "failed") {
    return "failed";
  }

  return isLive(row) ? "working" : "neutral";
};

const rowClass = (active: boolean): string =>
  classNames(
    "flex w-full min-w-0 items-center gap-(--space-2) rounded-(--radius-small) px-(--space-2) py-(--space-1-5) text-start",
    TYPE.ui,
    FOCUS_RING_INSET,
    active
      ? "bg-sidebar-row-selected text-ink-1"
      : "text-ink-2 hover:bg-sidebar-row-hover"
  );

const threadButton = (
  h: Html.H<ProjectThreadsMessage>,
  threadId: ThreadId,
  label: string,
  active: boolean,
  tone: Tone,
  pending: number
) =>
  h.button
    .attrs({
      type: "button",
      "data-slot": "thread-row",
      "data-thread": threadId,
      "aria-current": active ? "page" : undefined,
    })
    .class(rowClass(active))
    .on("click", ProjectThreadsMessage.ClickedThread({ threadId }))
    .children(
      Dot(h, tone, tone === "working" ? "Working" : "Status"),
      h.span.class("min-w-0 flex-1 truncate").children(label),
      pending > 0 && CountBadge(h, "waiting", pending)
    );

const rowButton = (
  h: Html.H<ProjectThreadsMessage>,
  row: ThreadRow,
  active: Option.Option<ThreadId>
) =>
  h.li.key(row.threadId).children(
    threadButton(
      h,
      row.threadId,
      titleOr(row.title, "Untitled thread"),
      Option.exists(active, (id) => id === row.threadId),
      toneOf(row),
      row.pendingRequests
    )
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
      "flex w-full items-center gap-(--space-1) px-(--space-2) py-(--space-1) text-ink-3 hover:text-ink-2",
      TYPE.small,
      WEIGHT_MEDIUM,
      FOCUS_RING_INSET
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
    error: Option.none(),
  }),
  update: {
    ClickedThread: ($, { threadId }) =>
      $.emit(ProjectThreadsEvents.OpenedThread({ threadId })),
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
    Done: ($) => $.model,
    Removed: ($) =>
      $.emit(
        ProjectThreadsEvents.Removed({ projectId: $.props.row.projectId })
      ),
    Failed: ($, { reason }) => $.evolve({ error: Option.some(reason) }),
  },
  view: (h, model) => {
    const { row, activeThreadId } = h.props;
    const { awake, resting } = orderedManaged(row.managed);

    const header = Option.match(model.renaming, {
      onSome: (title) =>
        h.div
          .attrs({ role: "group", "aria-label": "Rename project" })
          .class("flex flex-col gap-(--space-2) px-(--space-2)")
          .children(
            TextField(h, {
              ...fieldDefaults(
                "rename-project",
                "Project name",
                title,
                (text) => ProjectThreadsMessage.UpdatedTitle({ text })
              ),
            }),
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
        h.div
          .class("flex items-center gap-(--space-1) px-(--space-2)")
          .children(
            h.h2
              .class(
                "min-w-0 flex-1 truncate text-ink-1",
                TYPE.ui,
                WEIGHT_STRONG
              )
              .children(row.title),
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
          ),
    });

    const removeConfirm =
      model.removing &&
      h.div
        .attrs({ role: "group", "aria-label": `Remove ${row.title}?` })
        .class(
          "flex flex-col gap-(--space-2) rounded-(--radius-small) bg-tone-failed-wash p-(--space-2)",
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
            h.p
              .class("px-(--space-2) text-ink-3", TYPE.small)
              .children("Loading"),
          onFailure: () =>
            h.p
              .attr("role", "alert")
              .class("px-(--space-2) text-tone-failed", TYPE.small)
              .children("Earlier threads could not be read."),
          onSuccess: ({ value }) =>
            h.div.class("flex flex-col").children(
              h.ul.attr("aria-label", "Previous project threads").children(
                value.items.map((thread) =>
                  h.li.key(thread.threadId).children(
                    threadButton(
                      h,
                      thread.threadId,
                      titleOr(thread.title, "Earlier thread"),
                      Option.exists(
                        activeThreadId,
                        (id) => id === thread.threadId
                      ),
                      "neutral",
                      0
                    )
                  )
                )
              ),
              (value.more._tag === "Available" ||
                value.more._tag === "Loading") &&
                h.div.class("px-(--space-2)").children(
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
                )
            ),
        }),
    ];

    return h.div
      .attrs({ "data-slot": "project-threads", "data-project": row.projectId })
      .class("flex flex-col gap-(--space-2)")
      .children(
        header,
        removeConfirm,
        h.ul
          .attr("aria-label", `${row.title} threads`)
          .class("flex flex-col")
          .children(
            Option.match(row.projectThread, {
              onNone: () => null,
              onSome: (thread) =>
                h.li
                  .key(`project:${thread.threadId}`)
                  .attr("data-slot", "project-thread")
                  .children(
                    threadButton(
                      h,
                      thread.threadId,
                      titleOr(thread.title, "Project thread"),
                      Option.exists(
                        activeThreadId,
                        (id) => id === thread.threadId
                      ),
                      toneOf(thread),
                      thread.pendingRequests
                    )
                  ),
            }),
            awake.map((thread) => rowButton(h, thread, activeThreadId))
          ),
        resting.length > 0 &&
          foldButton(
            h,
            `Resting (${String(resting.length)})`,
            model.restingOpen,
            ProjectThreadsMessage.ToggledResting()
          ),
        model.restingOpen &&
          resting.length > 0 &&
          h.ul
            .attr("aria-label", "Resting threads")
            .children(
              resting.map((thread) => rowButton(h, thread, activeThreadId))
            ),
        previous,
        Option.isSome(model.error) &&
          h.p
            .attr("role", "alert")
            .class("px-(--space-2) text-tone-failed", TYPE.small)
            .children(model.error.value)
      );
  },
});
