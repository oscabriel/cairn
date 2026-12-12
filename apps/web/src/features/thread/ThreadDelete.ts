import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import { BrainId, ProjectId, ThreadId } from "@cairn/domain/Ids";
import { Option, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { formatRoute, Route } from "../../domain/Route.ts";
import { Button, buttonDefaults } from "../../kit/Button.ts";
import { TYPE } from "../../kit/Classes.ts";
import { CairnUi } from "../../queries/CairnUi.ts";
import { NavigateTo } from "../../queries/ClientCommands.ts";
import { commandFailureText } from "../Describe.ts";

export const DeleteTarget = Schema.Struct({
  projectId: ProjectId,
  threadId: ThreadId,
});

export type DeleteTarget = typeof DeleteTarget.Type;

export const deleteThreadCommand = <Msg>(
  target: DeleteTarget,
  onDone: Msg,
  onFailed: (reason: string) => Msg
) =>
  CairnUi.DeleteThread.make({ input: target }).pipe(
    Command.match({
      onSuccess: () => onDone,
      onFailure: (failure) => onFailed(commandFailureText(failure)),
    })
  );

export const deleteInTurn = <Msg>(
  projectId: ProjectId,
  threadIds: ReadonlyArray<ThreadId>,
  onDeleted: (remaining: ReadonlyArray<ThreadId>) => Msg,
  onFailed: (reason: string) => Msg
) => {
  const [first, ...rest] = threadIds;

  return Option.map(Option.fromUndefinedOr(first), (threadId) =>
    deleteThreadCommand({ projectId, threadId }, onDeleted(rest), onFailed)
  );
};

const isScratchRoot = (thread: ThreadRecord): boolean =>
  Option.isNone(thread.lineage) && thread.workspace._tag === "ScratchDir";

const isWorkflowNode = (thread: ThreadRecord): boolean =>
  Option.exists(
    thread.lineage,
    (lineage) => lineage.relation === "workflow_node"
  );

export const canDeleteThread = (
  thread: Option.Option<ThreadRecord>,
  isProjectThread: boolean
): boolean =>
  !isProjectThread &&
  Option.exists(
    thread,
    (shown) => !isScratchRoot(shown) && !isWorkflowNode(shown)
  );

export const canDeleteChild = (thread: ThreadRecord): boolean =>
  !isWorkflowNode(thread) &&
  (thread.archived ||
    (thread.run.activity !== "preparing" && thread.run.activity !== "working"));

export const deleteConfirmText = (working: boolean): string =>
  working
    ? "Delete this thread? It is working, and deleting stops it. Its subagents are deleted with it and its folder is removed. This cannot be undone."
    : "Delete this thread? Its subagents are deleted with it and its folder is removed. This cannot be undone.";

export const afterDeletePath = (
  brainId: BrainId,
  parent: Option.Option<ThreadId>
): string =>
  formatRoute(
    Option.match(parent, {
      onNone: () => Route.BrainHome({ brainId }),
      onSome: (threadId) => Route.Thread({ brainId, threadId }),
    })
  );

export const DeleteConfirmMessage = UiSchema.TaggedEnum({
  ClickedCancel: {},
  ClickedDelete: {},
  SucceededDelete: {},
  FailedDelete: { reason: Schema.String },
});

export type DeleteConfirmMessage = typeof DeleteConfirmMessage.Type;

export const DeleteConfirmEvents = UiSchema.TaggedEnum({ Closed: {} });

export const DeleteConfirmProps = Schema.Struct({
  brainId: BrainId,
  projectId: ProjectId,
  threadId: ThreadId,
  parentId: Schema.Option(ThreadId),
  working: Schema.Boolean,
});

export const DeleteConfirmModel = Schema.Struct({
  error: Schema.Option(Schema.String),
});

const DeleteConfirmDef = Html.component({
  name: "DeleteConfirm",
  props: DeleteConfirmProps,
  model: DeleteConfirmModel,
  message: DeleteConfirmMessage,
  events: DeleteConfirmEvents,
});

export const DeleteConfirmNoDeps = DeleteConfirmDef.make({
  init: () => ({ error: Option.none() }),
  update: {
    ClickedCancel: ($) => $.emit(DeleteConfirmEvents.Closed()),
    ClickedDelete: ($) =>
      $.evolve({ error: Option.none() }).run(
        deleteThreadCommand<DeleteConfirmMessage>(
          { projectId: $.props.projectId, threadId: $.props.threadId },
          DeleteConfirmMessage.SucceededDelete(),
          (reason) => DeleteConfirmMessage.FailedDelete({ reason })
        )
      ),
    SucceededDelete: ($) =>
      $.emit(DeleteConfirmEvents.Closed()).run(
        NavigateTo.make({
          path: afterDeletePath($.props.brainId, $.props.parentId),
        })
      ),
    FailedDelete: ($, { reason }) => $.evolve({ error: Option.some(reason) }),
  },
  view: (h, model) =>
    h.div
      .attrs({
        "data-slot": "delete-confirm",
        role: "group",
        "aria-label": "Delete this thread?",
      })
      .class(
        "flex shrink-0 flex-wrap items-center gap-(--space-2) border-b border-stroke-1 bg-surface-sunken px-(--space-4) py-(--space-2)"
      )
      .children(
        h.p
          .class("min-w-0 flex-1 basis-60 text-ink-2", TYPE.small)
          .children(deleteConfirmText(h.props.working)),
        h.span
          .class("ms-auto inline-flex items-center gap-(--space-1)")
          .children(
            Button(
              h,
              {
                ...buttonDefaults<DeleteConfirmMessage>(),
                variant: "ghost",
                size: "small",
                onPress: Option.some(DeleteConfirmMessage.ClickedCancel()),
              },
              ["Cancel"]
            ),
            Button(
              h,
              {
                ...buttonDefaults<DeleteConfirmMessage>(),
                variant: "danger",
                size: "small",
                isBusy: h.isRunning(CairnUi.DeleteThread),
                onPress: Option.some(DeleteConfirmMessage.ClickedDelete()),
              },
              ["Delete"]
            )
          ),
        Option.isSome(model.error) &&
          h.p
            .attr("role", "alert")
            .class("basis-full text-tone-failed", TYPE.small)
            .children(model.error.value)
      ),
});
