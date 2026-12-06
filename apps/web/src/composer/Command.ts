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

export const MintHomeDraft = Command.make(
  "cairn/composer/MintHomeDraft",
  {},
  () =>
    Effect.map(mintThreadId, (draftId) => Message.MintedHomeDraft({ draftId }))
);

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

const searchAndHash = (location: Router.Location): string => {
  const at = location.url.indexOf("?");

  return `${at === -1 ? "" : location.url.slice(at)}${location.hash}`;
};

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

export const PATH_SEARCH_LIMIT = 80;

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

const ThreadControlDraft = Schema.Option(Schema.String);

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

export const PrepareSend = Command.make(
  "cairn/composer/PrepareSend",
  {
    args: {
      threadId: ThreadId,
      whenBusy: WhenBusy,
      content: TurnContent,
      attachments: Schema.Array(AttachmentRef),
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
  draftKey: Schema.String,
  draft: Draft,
  attachments: Schema.Array(AttachmentRef),
});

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
