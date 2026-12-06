import { ProjectId, ThreadId } from "@cairn/protocol/Ids";
import { RootWorkspace, ThreadLaunchInput } from "@cairn/protocol/Launch";
import { ModelRef, ThinkingLevel } from "@cairn/protocol/Models";
import { RuntimeMode } from "@cairn/protocol/Policy";
import { PreviousThreadsCursor } from "@cairn/protocol/Shell";
import {
  ProjectCreate,
  ProjectDelete,
  ProjectUpdate,
  ThreadClear,
  ThreadRename,
  ThreadVisit,
} from "@cairn/protocol/ShellCommands";
import { Clock, Effect, Layer, Option, Schema } from "effect";
import { KeyValueStore } from "effect/persistence";
import { Command } from "effect/ui";

import { mintCommandId, mintRequestId, mintThreadId } from "../composer/Ids.ts";
import { CairnConnection, withBoundary } from "../connection/Connection.ts";
import { callFailureText, failureMessage } from "../connection/Failure.ts";
import { OutboxItem } from "../connection/Outbox.ts";
import { Message } from "./Message.ts";
import { ManageAction, PREVIOUS_PAGE } from "./Model.ts";
import { applyFaviconBadge } from "./Notifications.ts";

export const SCRATCH_STORAGE_KEY = "cairn:next:scratch-thread:v1";

const turnOf = (
  requestId: Effect.Success<typeof mintRequestId>,
  text: string
) => ({
  requestId,
  text,
  attachments: [],
  skillRefs: [],
});

export const PrepareProjectDraft = Command.make(
  "cairn/shell/PrepareProjectDraft",
  { args: { projectId: ProjectId } },
  ({ projectId }) =>
    Effect.map(mintThreadId, (draftId) =>
      Message.PreparedProjectDraft({ projectId, draftId })
    )
);

export const PrepareDraft = Command.make("cairn/shell/PrepareDraft", {}, () =>
  Effect.map(mintThreadId, (draftId) => Message.PreparedDraft({ draftId }))
);

export const ReadClock = Command.make("cairn/shell/ReadClock", {}, () =>
  Effect.map(Clock.currentTimeMillis, (nowMs) => Message.Ticked({ nowMs }))
);

export const DetectPlatform = Command.make(
  "cairn/shell/DetectPlatform",
  {},
  () =>
    Effect.sync(() =>
      Message.DetectedPlatform({
        isMac: /mac|iphone|ipad|ipod/iu.test(globalThis.navigator.platform),
      })
    )
);

export const SetBadge = Command.make(
  "cairn/shell/SetBadge",
  { args: { count: Schema.Int } },
  ({ count }) =>
    Effect.sync(() => {
      applyFaviconBadge(count);

      return Message.CompletedSetBadge();
    })
);

export const MintVisit = Command.make(
  "cairn/shell/MintVisit",
  { args: { threadId: ThreadId, at: Schema.DateTimeUtc } },
  ({ threadId, at }) =>
    Effect.map(mintCommandId, (commandId) =>
      Message.MintedVisit({
        command: ThreadVisit.make({ commandId, threadId, at }),
      })
    )
);

export const SelectAddedProject = Command.make(
  "cairn/shell/SelectAddedProject",
  { args: { projectId: ProjectId } },
  ({ projectId }) => Effect.succeed(Message.FoundAddedProject({ projectId }))
);

export const PrepareRefresh = Command.make(
  "cairn/shell/PrepareRefresh",
  {
    args: {
      projectId: ProjectId,
      replaces: ThreadId,
      model: ModelRef,
      thinkingLevel: ThinkingLevel,
      runtimeMode: RuntimeMode,
      text: Schema.String,
    },
  },
  (plan) =>
    Effect.gen(function* () {
      const threadId = yield* mintThreadId;
      const commandId = yield* mintCommandId;
      const requestId = yield* mintRequestId;

      const input = ThreadLaunchInput.make({
        commandId,
        threadId,
        projectId: plan.projectId,
        title: Option.none(),
        model: plan.model,
        thinkingLevel: plan.thinkingLevel,
        runtimeMode: plan.runtimeMode,
        workspace: RootWorkspace.make({ branch: Option.none() }),
        initialMessage: turnOf(requestId, plan.text),
        replaces: plan.replaces,
      });

      return Message.PreparedRefresh({
        item: OutboxItem.Launch({ input }),
        threadId,
      });
    })
);

export const PrepareScratchClear = Command.make(
  "cairn/shell/PrepareScratchClear",
  { args: { threadId: ThreadId } },
  ({ threadId }) =>
    Effect.map(mintCommandId, (commandId) =>
      Message.PreparedScratchClear({
        item: OutboxItem.Dispatch({
          command: ThreadClear.make({ commandId, threadId }),
        }),
      })
    )
);

const ScratchJson = Schema.fromJsonString(Schema.NullOr(ThreadId));

const decodeScratch = Schema.decodeUnknownOption(ScratchJson);

const encodeScratch = Schema.encodeSync(ScratchJson);

export class LoadScratch extends Command.Service<LoadScratch>()(
  "cairn/shell/LoadScratch",
  { success: Message }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const store = yield* KeyValueStore.KeyValueStore;

      return () =>
        Effect.map(store.get(SCRATCH_STORAGE_KEY), (saved) =>
          Message.LoadedScratch({
            threadId: Option.flatMap(
              Option.flatMap(Option.fromUndefinedOr(saved), decodeScratch),
              Option.fromNullOr
            ),
          })
        ).pipe(
          Effect.orElseSucceed(() =>
            Message.LoadedScratch({ threadId: Option.none() })
          )
        );
    })
  );
}

export class SaveScratch extends Command.Service<SaveScratch>()(
  "cairn/shell/SaveScratch",
  { args: { threadId: Schema.Option(ThreadId) }, success: Message }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const store = yield* KeyValueStore.KeyValueStore;

      return ({ threadId }) =>
        store
          .set(SCRATCH_STORAGE_KEY, encodeScratch(Option.getOrNull(threadId)))
          .pipe(
            Effect.as(Message.CompletedSaveScratch()),
            Effect.orElseSucceed(() => Message.CompletedSaveScratch())
          );
    })
  );
}

export class BrowseFolders extends Command.Service<BrowseFolders>()(
  "cairn/shell/BrowseFolders",
  {
    args: { request: Schema.Int, path: Schema.Option(Schema.String) },
    success: Message,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const connection = yield* CairnConnection;

      return ({ path, request }) =>
        withBoundary(
          Effect.flatMap(connection.get, (client) =>
            client["projects.browse"]({ path })
          )
        ).pipe(
          Effect.match({
            onSuccess: (result) => Message.ReceivedFolders({ request, result }),
            onFailure: (failure) =>
              Message.FailedFolders({
                request,
                message: failureMessage(
                  failure,
                  "The folder could not be listed. Try again."
                ),
              }),
          })
        );
    })
  );
}

export class CreateProject extends Command.Service<CreateProject>()(
  "cairn/shell/CreateProject",
  { args: { folder: Schema.String }, success: Message }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const connection = yield* CairnConnection;

      return ({ folder }) =>
        withBoundary(
          Effect.gen(function* () {
            const client = yield* connection.get;
            const commandId = yield* mintCommandId;

            return yield* client["shell.dispatch"](
              ProjectCreate.make({
                commandId,
                workspaceRoot: folder,
                title: Option.none(),
              })
            );
          })
        ).pipe(
          Effect.match({
            onSuccess: () => Message.AddedProject({ folder }),
            onFailure: (failure) =>
              Message.FailedAddProject({
                folder,
                message: failureMessage(
                  failure,
                  "The project could not be added. Try again."
                ),
              }),
          })
        );
    })
  );
}

const stopFailureWords = {
  reconnecting: "Cairn is reconnecting. Stop again once it is back.",
  cutOff:
    "The connection dropped before Cairn answered. Stop again once it is back.",
  fallback: "The stop did not reach Cairn.",
} as const;

export class StopChild extends Command.Service<StopChild>()(
  "cairn/shell/StopChild",
  { args: { threadId: ThreadId }, success: Message }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const connection = yield* CairnConnection;

      return ({ threadId }) =>
        withBoundary(
          Effect.flatMap(connection.get, (client) =>
            client["thread.stop"]({
              threadId,
              clearQueue: false,
              subagents: Option.none(),
            })
          )
        ).pipe(
          Effect.match({
            onSuccess: () => Message.StoppedChild({ threadId }),
            onFailure: (failure) =>
              Message.FailedStopChild({
                threadId,
                message: callFailureText(failure, stopFailureWords),
              }),
          })
        );
    })
  );
}

export class StopWorkflow extends Command.Service<StopWorkflow>()(
  "cairn/shell/StopWorkflow",
  {
    args: {
      key: Schema.String,
      threadId: ThreadId,
      workflowId: Schema.String,
      nodeId: Schema.Option(Schema.String),
    },
    success: Message,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const connection = yield* CairnConnection;

      return ({ key, threadId, workflowId, nodeId }) =>
        withBoundary(
          Effect.flatMap(connection.get, (client) =>
            Option.match(nodeId, {
              onNone: () => client["workflow.stop"]({ threadId, workflowId }),
              onSome: (node) =>
                client["workflow.stopNode"]({
                  threadId,
                  workflowId,
                  nodeId: node,
                }),
            })
          )
        ).pipe(
          Effect.match({
            onSuccess: () => Message.StoppedWorkflow({ key }),
            onFailure: (failure) =>
              Message.FailedStopWorkflow({
                key,
                message: callFailureText(failure, stopFailureWords),
              }),
          })
        );
    })
  );
}

export class MarkCriterion extends Command.Service<MarkCriterion>()(
  "cairn/shell/MarkCriterion",
  {
    args: {
      threadId: ThreadId,
      criterionId: Schema.String,
      ok: Schema.Boolean,
    },
    success: Message,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const connection = yield* CairnConnection;

      return ({ threadId, criterionId, ok }) =>
        withBoundary(
          Effect.flatMap(connection.get, (client) =>
            client["goal.mark"]({
              threadId,
              criterionId,
              ok,
              note: Option.none(),
            })
          )
        ).pipe(
          Effect.match({
            onSuccess: () => Message.MarkedCriterion({ criterionId }),
            onFailure: (failure) =>
              Message.FailedMarkCriterion({
                criterionId,
                message: callFailureText(failure, {
                  reconnecting:
                    "Cairn is reconnecting. Mark it again once it is back.",
                  cutOff:
                    "The connection dropped before Cairn answered. Mark it again once it is back.",
                  fallback: "The mark did not reach Cairn.",
                }),
              }),
          })
        );
    })
  );
}

export class FetchPreviousThreads extends Command.Service<FetchPreviousThreads>()(
  "cairn/shell/FetchPreviousThreads",
  {
    args: {
      request: Schema.Int,
      projectId: ProjectId,
      after: Schema.Option(PreviousThreadsCursor),
    },
    success: Message,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const connection = yield* CairnConnection;

      return ({ after, projectId, request }) =>
        withBoundary(
          Effect.flatMap(connection.get, (client) =>
            client["shell.previousThreads"]({
              projectId,
              after,
              limit: PREVIOUS_PAGE,
            })
          )
        ).pipe(
          Effect.match({
            onSuccess: (page) =>
              Message.ReceivedPreviousThreads({
                request,
                page,
                more: Option.isSome(after),
              }),
            onFailure: (failure) =>
              Message.FailedPreviousThreads({
                request,
                message: callFailureText(failure, {
                  reconnecting:
                    "Cairn is reconnecting. Open it again once it is back.",
                  cutOff:
                    "The connection dropped before Cairn answered. Open it again once it is back.",
                  fallback: "The earlier project threads could not be read.",
                }),
              }),
          })
        );
    })
  );
}

export class LookUpEarlierThread extends Command.Service<LookUpEarlierThread>()(
  "cairn/shell/LookUpEarlierThread",
  { args: { threadId: ThreadId }, success: Message }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const connection = yield* CairnConnection;

      return ({ threadId }) =>
        withBoundary(
          Effect.flatMap(connection.get, (client) =>
            client["shell.earlierThread"]({ threadId })
          )
        ).pipe(
          Effect.match({
            onSuccess: (thread) =>
              Message.LookedUpEarlierThread({
                threadId,
                thread: Option.some(thread),
              }),
            onFailure: () =>
              Message.LookedUpEarlierThread({
                threadId,
                thread: Option.none(),
              }),
          })
        );
    })
  );
}

export class DispatchManage extends Command.Service<DispatchManage>()(
  "cairn/shell/DispatchManage",
  { args: { action: ManageAction, text: Schema.String }, success: Message }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const connection = yield* CairnConnection;

      return ({ action, text }) =>
        withBoundary(
          Effect.gen(function* () {
            const client = yield* connection.get;
            const commandId = yield* mintCommandId;

            return yield* client["shell.dispatch"](
              ManageAction.match(action, {
                RenameProject: ({ projectId }) =>
                  ProjectUpdate.make({
                    commandId,
                    projectId,
                    title: Option.some(text),
                    defaultModel: Option.none(),
                  }),
                RemoveProject: ({ projectId }) =>
                  ProjectDelete.make({ commandId, projectId }),
                RenameThread: ({ threadId }) =>
                  ThreadRename.make({ commandId, threadId, title: text }),
              })
            );
          })
        ).pipe(
          Effect.match({
            onSuccess: () => Message.CompletedManage({ action }),
            onFailure: (failure) =>
              Message.FailedManage({
                message: callFailureText(failure, {
                  reconnecting:
                    "Cairn is reconnecting. Try again once it is back.",
                  cutOff:
                    "The connection dropped before Cairn answered. Try again once it is back.",
                  fallback: "Cairn did not take the change.",
                }),
              }),
          })
        );
    })
  );
}

export type ShellServiceCommands =
  | LoadScratch
  | SaveScratch
  | BrowseFolders
  | CreateProject
  | StopChild
  | StopWorkflow
  | MarkCriterion
  | FetchPreviousThreads
  | LookUpEarlierThread
  | DispatchManage;

export type ShellCommand = Exclude<
  Command.Command<Message, ShellServiceCommands>,
  Command.Interrupt
>;

export const shellCommandLayers: Layer.Layer<
  ShellServiceCommands,
  never,
  CairnConnection | KeyValueStore.KeyValueStore
> = Layer.mergeAll(
  LoadScratch.layer,
  SaveScratch.layer,
  BrowseFolders.layer,
  CreateProject.layer,
  StopChild.layer,
  StopWorkflow.layer,
  MarkCriterion.layer,
  FetchPreviousThreads.layer,
  LookUpEarlierThread.layer,
  DispatchManage.layer
);
