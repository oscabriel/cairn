// The composer's Commands: device storage (drafts, settings), the brain's queries (models, skills,
// file search, branches, the scratch project), the thread controls that are not turn input (stop,
// withdraw, configure), the two moves of the URL, and the two that turn a draft into a turn: each
// mints the ids the brain dedupes on, so a resend after a reconnect lands once. Turn input itself
// goes through the parent's outbox, never straight to the socket. A draft in a project with a live
// project thread is not launched: it opens that thread (ADR 0048).
//
// What reaches a service is a `Command.Service` whose Layer captures it (`composerCommandLayers`),
// so the composer requires only its Commands; every read of the client goes through `withBoundary`
// (T19). The rest are `Command.make`.

import { AttachmentRef } from "@cairn/protocol/Attachments";
import { ProjectId, SubmissionId, ThreadId } from "@cairn/protocol/Ids";
import type { ThreadLaunchInput } from "@cairn/protocol/Launch";
import { ThreadLaunchInput as ThreadLaunchInputSchema } from "@cairn/protocol/Launch";
import { ModelRef, ThinkingLevel } from "@cairn/protocol/Models";
import { RuntimeMode } from "@cairn/protocol/Policy";
import { SendInput, TurnInput, WhenBusy } from "@cairn/protocol/Thread";
import { Effect, Layer, Option, Schema } from "effect";
import { KeyValueStore } from "effect/persistence";
import { Command, Component, Router } from "effect/ui";

import { CairnConnection, withBoundary } from "../connection/Connection.ts";
import { callFailureText, failureMessageOrTag } from "../connection/Failure.ts";
import { OutboxItem } from "../connection/Outbox.ts";
import { EnvMode, workspaceStrategy } from "../hero/ContextStrip.ts";
import { draftHref, threadHref } from "../Route.ts";
import { LastRead } from "../storage/TabChanges.ts";
import {
  loadSettingsFrom,
  readDraftsFrom,
  saveDraftsTo,
  saveSettingsTo,
} from "./Drafts.ts";
import {
  draftIdAsThreadId,
  mintCommandId,
  mintRequestId,
  mintThreadId,
} from "./Ids.ts";
import { Message } from "./Message.ts";
import { ComposerSettings, defaultSettings, Draft } from "./Model.ts";

const rpcFailureText = (failure: { readonly _tag: string }): string =>
  callFailureText(failure, {
    reconnecting: "Cairn is reconnecting. Try again once it is back.",
    cutOff:
      "The connection dropped before Cairn answered. Try again once it is back.",
    fallback: failureMessageOrTag(failure),
  });

const failed =
  (draftKey: Option.Option<string>) => (failure: { readonly _tag: string }) =>
    Message.FailedRequest({ draftKey, message: rpcFailureText(failure) });

/** Reads whether this device is a Mac, for the platform's modifier key. */
export const DetectPlatform = Command.make(
  "cairn/composer/DetectPlatform",
  {},
  () =>
    Effect.sync(() =>
      Message.DetectedPlatform({
        isMac: /mac|iphone|ipad/iu.test(
          navigator.platform || navigator.userAgent
        ),
      })
    )
);

/** Mints the id of the home hero's draft, which becomes its thread's id. */
export const MintHomeDraft = Command.make(
  "cairn/composer/MintHomeDraft",
  {},
  () =>
    Effect.map(mintThreadId, (draftId) => Message.MintedHomeDraft({ draftId }))
);

/** Reads the drafts saved on this device. */
export class LoadDrafts extends Command.Service<LoadDrafts>()(
  "cairn/composer/LoadDrafts",
  { success: Message }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const store = yield* KeyValueStore.KeyValueStore;

      return () =>
        readDraftsFrom(store).pipe(
          Effect.map(({ read, tell, value }) =>
            Message.LoadedDrafts({ drafts: value, tell, read })
          )
        );
    })
  );
}

/**
 * Writes the drafts this tab changed since `base`, the drafts as it last read or wrote them (it
 * last read storage at `read`).
 */
export class SaveDrafts extends Command.Service<SaveDrafts>()(
  "cairn/composer/SaveDrafts",
  {
    args: {
      version: Schema.Int,
      base: Schema.Record(Schema.String, Draft),
      read: Schema.Option(LastRead),
      drafts: Schema.Record(Schema.String, Draft),
    },
    success: Message,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const store = yield* KeyValueStore.KeyValueStore;

      return ({ base, drafts, read, version }) =>
        saveDraftsTo(store, base, read, drafts).pipe(
          Effect.map((synced) =>
            Message.CompletedSaveDrafts({
              version,
              written: drafts,
              stored: Option.map(synced, ({ value }) => value),
              read: Option.map(synced, (answer) => answer.read),
            })
          )
        );
    })
  );
}

/** Reads the composer's settings on this device. */
export class LoadSettings extends Command.Service<LoadSettings>()(
  "cairn/composer/LoadSettings",
  { success: Message }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const store = yield* KeyValueStore.KeyValueStore;

      return () =>
        loadSettingsFrom(store, defaultSettings).pipe(
          Effect.map((settings) => Message.LoadedSettings({ settings }))
        );
    })
  );
}

/** Writes the composer's settings; a refusal leaves the ones in memory. */
export class SaveSettings extends Command.Service<SaveSettings>()(
  "cairn/composer/SaveSettings",
  { args: { settings: ComposerSettings } }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const store = yield* KeyValueStore.KeyValueStore;

      return ({ settings }) =>
        saveSettingsTo(store, settings).pipe(Effect.as(Component.noop));
    })
  );
}

/** The search and hash of a Router location's URL, which a move of the path keeps. */
const searchAndHash = (location: Router.Location): string => {
  const at = location.url.indexOf("?");

  return `${at === -1 ? "" : location.url.slice(at)}${location.hash}`;
};

/**
 * Replaces `/` with the hero draft's own URL, `/new/<draftId>`, as t3code's index route does, so
 * a reload of the page restores the draft instead of minting a fresh one. The query and hash carry
 * over, so a switch such as `?busy=` outlives the move.
 */
export class MoveHeroToDraftUrl extends Command.Service<MoveHeroToDraftUrl>()(
  "cairn/composer/MoveHeroToDraftUrl",
  { args: { draftId: Schema.String } }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const router = yield* Router.Router;

      return ({ draftId }) =>
        Effect.suspend(() =>
          router.navigate(
            `${draftHref(draftId)}${searchAndHash(router.location())}`,
            { replace: true }
          )
        ).pipe(Effect.as(Component.noop));
    })
  );
}

/**
 * Opens the project thread a draft's send went to instead of launching (ADR 0048), as a launch
 * opens its new thread: the draft's words and attachments are already in its composer, unsent.
 */
export class OpenProjectThread extends Command.Service<OpenProjectThread>()(
  "cairn/composer/OpenProjectThread",
  { args: { threadId: ThreadId } }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const router = yield* Router.Router;

      return ({ threadId }) =>
        Effect.as(router.navigate(threadHref(threadId)), Component.noop);
    })
  );
}

/** Loads the models the picker offers and the server's defaults. */
export class FetchModels extends Command.Service<FetchModels>()(
  "cairn/composer/FetchModels",
  { args: { epoch: Schema.Int }, success: Message }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const connection = yield* CairnConnection;

      return ({ epoch }) =>
        withBoundary(
          Effect.flatMap(connection.get, (client) => client["models.list"]())
        ).pipe(
          Effect.match({
            onSuccess: (catalog) => Message.SucceededModels({ epoch, catalog }),
            onFailure: (failure) =>
              Message.FailedLoad({
                what: "models",
                projectId: Option.none(),
                message: rpcFailureText(failure),
              }),
          })
        );
    })
  );
}

/** Loads the skills `$` and `/` complete for a project. */
export class FetchSkills extends Command.Service<FetchSkills>()(
  "cairn/composer/FetchSkills",
  { args: { projectId: ProjectId }, success: Message }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const connection = yield* CairnConnection;

      return ({ projectId }) =>
        withBoundary(
          Effect.flatMap(connection.get, (client) =>
            client["skills.list"]({ projectId })
          )
        ).pipe(
          Effect.match({
            onSuccess: (list) => Message.SucceededSkills({ projectId, list }),
            onFailure: (failure) =>
              Message.FailedLoad({
                what: "skills",
                projectId: Option.some(projectId),
                message: rpcFailureText(failure),
              }),
          })
        );
    })
  );
}

/** Loads the branches a new worktree can start from. */
export class FetchBranches extends Command.Service<FetchBranches>()(
  "cairn/composer/FetchBranches",
  { args: { projectId: ProjectId }, success: Message }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const connection = yield* CairnConnection;

      return ({ projectId }) =>
        withBoundary(
          Effect.flatMap(connection.get, (client) =>
            client["git.branches"]({ projectId })
          )
        ).pipe(
          Effect.match({
            onSuccess: (result) =>
              Message.SucceededBranches({ projectId, result }),
            onFailure: (failure) =>
              Message.FailedLoad({
                what: "branches",
                projectId: Option.some(projectId),
                message: rpcFailureText(failure),
              }),
          })
        );
    })
  );
}

/** How many matches the `@` menu asks for. */
export const PATH_SEARCH_LIMIT = 80;

/** Searches a project's files and folders for the `@` menu. */
export class SearchEntries extends Command.Service<SearchEntries>()(
  "cairn/composer/SearchEntries",
  { args: { projectId: ProjectId, query: Schema.String }, success: Message }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const connection = yield* CairnConnection;

      return ({ projectId, query }) =>
        withBoundary(
          Effect.flatMap(connection.get, (client) =>
            client["projects.searchEntries"]({
              projectId,
              query,
              limit: PATH_SEARCH_LIMIT,
            })
          )
        ).pipe(
          Effect.match({
            onSuccess: (result) =>
              Message.SucceededPathSearch({ projectId, query, result }),
            onFailure: (failure) =>
              Message.FailedPathSearch({
                projectId,
                query,
                message: rpcFailureText(failure),
              }),
          })
        );
    })
  );
}

/** Makes (or finds) the scratch project behind "start without a project". */
export class EnsureScratch extends Command.Service<EnsureScratch>()(
  "cairn/composer/EnsureScratch",
  { args: { draftKey: Schema.Option(Schema.String) }, success: Message }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const connection = yield* CairnConnection;

      return ({ draftKey }) =>
        withBoundary(
          Effect.flatMap(connection.get, (client) =>
            client["projects.ensureScratch"]()
          )
        ).pipe(
          Effect.match({
            onSuccess: (project) => Message.SucceededScratch({ project }),
            onFailure: failed(draftKey),
          })
        );
    })
  );
}

/**
 * The draft a thread control was used from, whose composer shows why it failed: the thread's own
 * on its page, the scratch overlay's while it serves the scratch thread.
 */
const ThreadControlDraft = Schema.Option(Schema.String);

/** Stops the thread's run; with `clearQueue`, its queued inputs go too. */
export class StopThread extends Command.Service<StopThread>()(
  "cairn/composer/StopThread",
  {
    args: {
      threadId: ThreadId,
      clearQueue: Schema.Boolean,
      draftKey: ThreadControlDraft,
    },
    success: Message,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const connection = yield* CairnConnection;

      return ({ clearQueue, draftKey, threadId }) =>
        withBoundary(
          Effect.flatMap(connection.get, (client) =>
            client["thread.stop"]({
              threadId,
              clearQueue,
              subagents: Option.none(),
            })
          )
        ).pipe(
          Effect.match({
            onSuccess: () => Message.CompletedRequest(),
            onFailure: failed(draftKey),
          })
        );
    })
  );
}

/** Takes back one queued input. */
export class WithdrawQueued extends Command.Service<WithdrawQueued>()(
  "cairn/composer/WithdrawQueued",
  {
    args: {
      threadId: ThreadId,
      submissionId: SubmissionId,
      draftKey: ThreadControlDraft,
    },
    success: Message,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const connection = yield* CairnConnection;

      return ({ draftKey, submissionId, threadId }) =>
        withBoundary(
          Effect.flatMap(connection.get, (client) =>
            client["thread.withdraw"]({ threadId, submissionId })
          )
        ).pipe(
          Effect.match({
            onSuccess: () => Message.CompletedRequest(),
            onFailure: failed(draftKey),
          })
        );
    })
  );
}

/** Changes an open thread's model or thinking level. */
export class ConfigureThread extends Command.Service<ConfigureThread>()(
  "cairn/composer/ConfigureThread",
  {
    args: {
      threadId: ThreadId,
      model: Schema.Option(ModelRef),
      thinkingLevel: Schema.Option(ThinkingLevel),
      draftKey: ThreadControlDraft,
    },
    success: Message,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const connection = yield* CairnConnection;

      return ({ draftKey, model, thinkingLevel, threadId }) =>
        withBoundary(
          Effect.flatMap(connection.get, (client) =>
            client["thread.configure"]({
              threadId,
              model,
              thinkingLevel,
              runtimeMode: Option.none(),
            })
          )
        ).pipe(
          Effect.match({
            onSuccess: () => Message.CompletedRequest(),
            onFailure: failed(draftKey),
          })
        );
    })
  );
}

const TurnContent = Schema.Struct({
  text: Schema.String,
  attachments: TurnInput.fields.attachments,
  skillRefs: TurnInput.fields.skillRefs,
});

/** Mints a request id and hands back the `thread.send` for the outbox. */
export const PrepareSend = Command.make(
  "cairn/composer/PrepareSend",
  {
    args: {
      threadId: ThreadId,
      whenBusy: WhenBusy,
      content: TurnContent,
      attachments: Schema.Array(AttachmentRef),
      /** The draft it was sent from. */
      draftKey: Schema.String,
    },
  },
  ({ attachments, content, draftKey, threadId, whenBusy }) =>
    Effect.map(mintRequestId, (requestId) =>
      Message.PreparedTurn({
        draftKey,
        item: OutboxItem.Send({
          input: SendInput.make({
            threadId,
            input: { requestId, ...content },
            whenBusy,
          }),
        }),
        navigateTo: Option.none(),
        attachments,
      })
    )
);

/** What a launch is prepared from. */
const PrepareLaunchArgs = Schema.Struct({
  draftId: Schema.Option(Schema.String),
  projectId: Schema.Option(ProjectId),
  model: ModelRef,
  thinkingLevel: ThinkingLevel,
  runtimeMode: RuntimeMode,
  envMode: EnvMode,
  baseBranch: Schema.Option(Schema.String),
  currentBranch: Schema.Option(Schema.String),
  content: TurnContent,
  stay: Schema.Boolean,
  /** The draft as it was sent and its attachments, handed back when the launch cannot start. */
  draftKey: Schema.String,
  draft: Draft,
  attachments: Schema.Array(AttachmentRef),
});

/**
 * Mints the launch's ids and hands back the `thread.launch` for the outbox. A draft without a
 * project launches in the scratch project, made here first. A draft id that is a UUIDv7 becomes the
 * thread's id, so the draft's URL turns into the thread's.
 */
export class PrepareLaunch extends Command.Service<PrepareLaunch>()(
  "cairn/composer/PrepareLaunch",
  { args: PrepareLaunchArgs, success: Message }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const connection = yield* CairnConnection;

      return (plan) =>
        Effect.gen(function* () {
          const projectId = yield* Option.match(plan.projectId, {
            onNone: () =>
              withBoundary(
                Effect.flatMap(connection.get, (client) =>
                  client["projects.ensureScratch"]()
                )
              ).pipe(Effect.map((project) => project.id)),
            onSome: Effect.succeed,
          });

          const threadId = yield* Option.match(
            Option.flatMap(plan.draftId, draftIdAsThreadId),
            {
              onNone: () => mintThreadId,
              onSome: Effect.succeed,
            }
          );

          const commandId = yield* mintCommandId;
          const requestId = yield* mintRequestId;

          const input: ThreadLaunchInput = ThreadLaunchInputSchema.make({
            commandId,
            threadId,
            projectId,
            title: Option.none(),
            model: plan.model,
            thinkingLevel: plan.thinkingLevel,
            runtimeMode: plan.runtimeMode,
            workspace: workspaceStrategy(
              plan.envMode,
              plan.baseBranch,
              plan.currentBranch
            ),
            initialMessage: { requestId, ...plan.content },
          });

          return Message.PreparedTurn({
            draftKey: plan.draftKey,
            item: OutboxItem.Launch({ input }),
            navigateTo: plan.stay
              ? Option.none()
              : Option.some(threadHref(threadId)),
            attachments: plan.attachments,
          });
        }).pipe(
          Effect.match({
            onSuccess: (prepared) => prepared,
            onFailure: (failure) =>
              Message.FailedPrepareTurn({
                draftKey: plan.draftKey,
                draft: plan.draft,
                attachments: plan.attachments,
                message: `The thread did not start: ${rpcFailureText(failure)} Your message is back in the composer.`,
              }),
          })
        );
    })
  );
}

/** Every composer Command that needs a service. */
export type ComposerCommands =
  | LoadDrafts
  | SaveDrafts
  | LoadSettings
  | SaveSettings
  | MoveHeroToDraftUrl
  | OpenProjectThread
  | FetchModels
  | FetchSkills
  | FetchBranches
  | SearchEntries
  | EnsureScratch
  | StopThread
  | WithdrawQueued
  | ConfigureThread
  | PrepareLaunch;

/** The composer's Command Layers over the live connection, this device's store and the Router. */
export const composerCommandLayers: Layer.Layer<
  ComposerCommands,
  never,
  CairnConnection | KeyValueStore.KeyValueStore | Router.Router
> = Layer.mergeAll(
  LoadDrafts.layer,
  SaveDrafts.layer,
  LoadSettings.layer,
  SaveSettings.layer,
  MoveHeroToDraftUrl.layer,
  OpenProjectThread.layer,
  FetchModels.layer,
  FetchSkills.layer,
  FetchBranches.layer,
  SearchEntries.layer,
  EnsureScratch.layer,
  StopThread.layer,
  WithdrawQueued.layer,
  ConfigureThread.layer,
  PrepareLaunch.layer
);
