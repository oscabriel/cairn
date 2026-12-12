import { BRAIN_KEY, ProjectId, ThreadId } from "@cairn/domain/Ids";
import type { ShellSidebar } from "@cairn/domain/views/ShellSidebarView";
import { Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Button, buttonDefaults } from "../../kit/Button.ts";
import { TYPE } from "../../kit/Classes.ts";
import { CairnUi } from "../../queries/CairnUi.ts";
import { deleteInTurn } from "../thread/ThreadDelete.ts";

export const DeletePreviousMessage = UiSchema.TaggedEnum({
  Asked: {},
  Cancelled: {},
  Confirmed: {},
  Deleted: { remaining: Schema.Array(ThreadId) },
  Failed: { reason: Schema.String },
});

export type DeletePreviousMessage = typeof DeletePreviousMessage.Type;

export const DeletePreviousProps = Schema.Struct({ projectId: ProjectId });

export const DeletePreviousModel = Schema.Struct({
  confirming: Schema.Boolean,
  deleting: Schema.Boolean,
  error: Schema.Option(Schema.String),
});

const DeletePreviousDef = Html.component({
  name: "DeletePrevious",
  props: DeletePreviousProps,
  model: DeletePreviousModel,
  message: DeletePreviousMessage,
  queries: {
    sidebar: {
      query: CairnUi.ShellSidebarView,
      args: () => ({ key: BRAIN_KEY }),
    },
  },
});

export const previousThreadIdsOf = (
  sidebar: Option.Option<ShellSidebar>,
  projectId: ProjectId
): ReadonlyArray<ThreadId> =>
  Option.match(sidebar, {
    onNone: () => [],
    onSome: (shown) =>
      shown.projects.find((project) => project.projectId === projectId)
        ?.earlierThreadIds ?? [],
  });

export const deletePreviousText = (count: number): string =>
  count === 1
    ? "Delete the previous thread and its subagents? This cannot be undone."
    : `Delete all ${String(count)} previous threads and their subagents? This cannot be undone.`;

const deleteNext = (projectId: ProjectId, remaining: ReadonlyArray<ThreadId>) =>
  deleteInTurn<DeletePreviousMessage>(
    projectId,
    remaining,
    (rest) => DeletePreviousMessage.Deleted({ remaining: rest }),
    (reason) => DeletePreviousMessage.Failed({ reason })
  );

const sidebarOf = (
  result: AsyncResult.AsyncResult<
    { readonly state: Option.Option<ShellSidebar> },
    unknown
  >
): Option.Option<ShellSidebar> =>
  AsyncResult.isSuccess(result) ? result.value.state : Option.none();

const handleConfirmed = DeletePreviousDef.update("Confirmed", ($) => {
  const started = deleteNext(
    $.props.projectId,
    previousThreadIdsOf(sidebarOf($.queries.sidebar), $.props.projectId)
  );

  return Option.match(started, {
    onNone: () => $.evolve({ confirming: false }),
    onSome: (command) =>
      $.evolve({ deleting: true, error: Option.none() }).run(command),
  });
});

const handleDeleted = DeletePreviousDef.update("Deleted", ($, { remaining }) =>
  Option.match(deleteNext($.props.projectId, remaining), {
    onNone: () => $.evolve({ deleting: false, confirming: false }),
    onSome: (command) => $.run(command),
  })
);

const small = (
  h: Html.H<DeletePreviousMessage>,
  label: string,
  message: DeletePreviousMessage,
  variant: "ghost" | "danger",
  busy: boolean
) =>
  Button(
    h,
    {
      ...buttonDefaults<DeletePreviousMessage>(),
      size: "small",
      variant,
      isBusy: busy,
      onPress: Option.some(message),
    },
    [label]
  );

export const DeletePreviousNoDeps = DeletePreviousDef.make({
  init: () => ({ confirming: false, deleting: false, error: Option.none() }),
  update: {
    Asked: ($) => $.evolve({ confirming: true, error: Option.none() }),
    Cancelled: ($) => $.evolve({ confirming: false }),
    Confirmed: handleConfirmed,
    Deleted: handleDeleted,
    Failed: ($, { reason }) =>
      $.evolve({ deleting: false, error: Option.some(reason) }),
  },
  view: (h, model) => {
    const count = previousThreadIdsOf(
      sidebarOf(h.queries.sidebar),
      h.props.projectId
    ).length;

    if (count === 0 && !model.deleting) {
      return h.div.class("contents");
    }

    return h.div
      .attr("data-slot", "delete-previous")
      .class("flex flex-col gap-(--space-1) px-2")
      .children(
        model.confirming
          ? h.div
              .attrs({
                role: "group",
                "aria-label": "Delete all previous threads?",
              })
              .class("flex flex-wrap items-center gap-(--space-1)")
              .children(
                h.p
                  .class("min-w-0 basis-full text-ink-2", TYPE.small)
                  .children(deletePreviousText(count)),
                small(
                  h,
                  "Keep",
                  DeletePreviousMessage.Cancelled(),
                  "ghost",
                  false
                ),
                small(
                  h,
                  "Delete all",
                  DeletePreviousMessage.Confirmed(),
                  "danger",
                  model.deleting
                )
              )
          : h.div.children(
              small(
                h,
                "Delete all previous",
                DeletePreviousMessage.Asked(),
                "ghost",
                false
              )
            ),
        Option.isSome(model.error) &&
          h.p
            .attr("role", "alert")
            .class("text-tone-failed", TYPE.small)
            .children(model.error.value)
      );
  },
});
