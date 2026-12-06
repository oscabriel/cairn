// The shell's Commands: reading the clock and the platform, the favicon badge, minting a
// visit's command id, a new draft (with or without its project), a refresh's launch, a scratch
// thread's clear, and saving which scratch thread this device holds, stopping a child, a workflow
// or one of its nodes from the work panel, and the user's mark on a goal's criterion from the goal
// panel. Each answers with one Message. A refresh is `thread.launch` with `replaces` (5H): the new
// project thread, the old one's archive and the moved mark land in one shell commit. The scratch
// thread's turns are the composer's, which serves the overlay (U-16). The add-project picker lists
// folders on the Beelink (`projects.browse`) and adds one with
// `shell.dispatch` (`ProjectCreate`), so a refused folder answers in the picker itself. The
// "Previous" fold reads a project's earlier project threads a page at a time
// (`shell.previousThreads`, ADR 0048), a page opened directly on a thread the shell does not hold
// asks whether it is one (`shell.earlierThread`), and the menus' renames and removes go straight to
// `shell.dispatch` too, so a refusal answers in the dialog that asked.
//
// Minting, the clock, the platform and the badge need nothing beyond the runtime (`Command.make`).
// The calls to the brain and the device's storage are `Command.Service`s whose Layers capture the
// live connection or the key-value store (`shellCommandLayers`), so the shell requires only these
// Commands and a test fakes each one; every call to the brain goes through `withBoundary` (T19).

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

/** The localStorage key the scratch thread's id is saved under. */
export const SCRATCH_STORAGE_KEY = "cairn:next:scratch-thread:v1";

/** A turn's words, with no attachments or skills. */
const turnOf = (
  requestId: Effect.Success<typeof mintRequestId>,
  text: string
) => ({
  requestId,
  text,
  attachments: [],
  skillRefs: [],
});

/**
 * Mints the draft a project's first thread is written in. The root gives it the project, so the
 * launch goes there and not to the draft hero's fallback (the most recently updated project, whose
 * project thread a top-level launch would archive).
 */
export const PrepareProjectDraft = Command.make(
  "cairn/shell/PrepareProjectDraft",
  { args: { projectId: ProjectId } },
  ({ projectId }) =>
    Effect.map(mintThreadId, (draftId) =>
      Message.PreparedProjectDraft({ projectId, draftId })
    )
);

/** Mints a new draft with no project picked, for New thread where no project thread opens. */
export const PrepareDraft = Command.make("cairn/shell/PrepareDraft", {}, () =>
  Effect.map(mintThreadId, (draftId) => Message.PreparedDraft({ draftId }))
);

/**
 * Reads the clock once at start (T29): the clock Subscription drops its first tick, so without this
 * the shell reads 0 for up to 15 s and ages say "now".
 */
export const ReadClock = Command.make("cairn/shell/ReadClock", {}, () =>
  Effect.map(Clock.currentTimeMillis, (nowMs) => Message.Ticked({ nowMs }))
);

/** Reads whether this is an Apple platform, where `mod` is Command. */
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

/** Shows `count` on the favicon. */
export const SetBadge = Command.make(
  "cairn/shell/SetBadge",
  { args: { count: Schema.Int } },
  ({ count }) =>
    Effect.sync(() => {
      applyFaviconBadge(count);

      return Message.CompletedSetBadge();
    })
);

/** Mints the command id of the open thread's visit (`thread.visit`), for the outbox. */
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

/** Hands the added folder's project back as a Message, so the rail selects it as a click would. */
export const SelectAddedProject = Command.make(
  "cairn/shell/SelectAddedProject",
  { args: { projectId: ProjectId } },
  ({ projectId }) => Effect.succeed(Message.FoundAddedProject({ projectId }))
);

/** Mints the refresh's launch: a new project thread replacing `replaces`, on its model. */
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

/** Mints the clear of a scratch thread: its run and its subagents stop, and its folder goes. */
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

/** Reads the scratch thread this device held; nothing saved, or unreadable, is none. */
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

/** Saves the scratch thread this device holds, or that it holds none. */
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

/** Lists the folders in `path` (the home folder when none) for the add-project picker. */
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

/** Makes `folder` a project; the brain checks the folder and refuses one already a project. */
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

/** What a call cut off or refused says, for a stop: try again once Cairn is back. */
const stopFailureWords = {
  reconnecting: "Cairn is reconnecting. Stop again once it is back.",
  cutOff:
    "The connection dropped before Cairn answered. Stop again once it is back.",
  fallback: "The stop did not reach Cairn.",
} as const;

/**
 * Stops one child's run from the work panel (`thread.stop` on the child): its queued inputs stay,
 * and so do its own children. A call cut off by a dropped connection answers as a failure rather
 * than ending the page (`withBoundary`).
 */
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

/**
 * The work panel's Stop on a workflow (6F; ADR 0012 as amended): `workflow.stop` for the whole of
 * it, `workflow.stopNode` for one node, which the script then reads as `null`. Either answers once
 * the stop is marked; settled results stay. A call cut off by a dropped connection answers as a
 * failure rather than ending the page (`withBoundary`).
 */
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

/**
 * The user's own verdict on one criterion a user judge decides (`goal.mark`, plan 6H): the verdict
 * writer records it, and the goal document the thread stream carries says where the criterion
 * stands. A call cut off by a dropped connection answers as a failure, as `StopChild`'s does.
 */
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

/** Reads one page of a project's earlier project threads for the "Previous" fold (ADR 0048). */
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

/**
 * Asks the brain whether a thread a page was opened on directly (a reload, a link, Back) is an
 * earlier project thread (`shell.earlierThread`, ADR 0048). Any failure, its `NotFound` for a
 * thread that is not one included, answers none: the page then stays as it was.
 */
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

/**
 * Sends a menu's rename or remove (`ProjectUpdate`, `ProjectDelete`, `ThreadRename`) straight to the
 * brain, so the dialog that asked shows a refusal. Removing a project stops its threads' runs and
 * takes them out of Cairn; its folder and their transcripts stay.
 */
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

/** Every shell Command that needs a service: the brain's calls and the device's storage. */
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

/** A Command the shell's update issues: it never interrupts one. */
export type ShellCommand = Exclude<
  Command.Command<Message, ShellServiceCommands>,
  Command.Interrupt
>;

/** The shell's Command Layers over the live connection and the device's key-value store. */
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
