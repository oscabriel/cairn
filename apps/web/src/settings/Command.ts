import { ProjectId } from "@cairn/protocol/Ids";
import { SettingsPatch } from "@cairn/protocol/Settings";
import { Effect, Layer, Schema } from "effect";
import { KeyValueStore } from "effect/persistence";
import { Command } from "effect/ui";

import { CairnConnection, withBoundary } from "../connection/Connection.ts";
import { failureMessage } from "../connection/Failure.ts";
import {
  applyClientSettings,
  ClientSettings,
  loadClientSettingsFrom,
  saveClientSettingsTo,
} from "./ClientSettings.ts";
import { Message, OwnerMessage } from "./Message.ts";

export class LoadClientSettings extends Command.Service<LoadClientSettings>()(
  "cairn/settings/LoadClientSettings",
  { success: OwnerMessage }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const store = yield* KeyValueStore.KeyValueStore;

      return () =>
        Effect.map(loadClientSettingsFrom(store), (settings) =>
          OwnerMessage.LoadedClientSettings({ settings })
        );
    })
  );
}

export class SaveClientSettings extends Command.Service<SaveClientSettings>()(
  "cairn/settings/SaveClientSettings",
  { args: { settings: ClientSettings }, success: OwnerMessage }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const store = yield* KeyValueStore.KeyValueStore;

      return ({ settings }) =>
        Effect.map(saveClientSettingsTo(store, settings), (saved) =>
          OwnerMessage.SavedClientSettings({ saved })
        );
    })
  );
}

export const ApplyClientSettings = Command.make(
  "ApplyClientSettings",
  { args: { settings: ClientSettings } },
  ({ settings }) =>
    Effect.as(
      applyClientSettings(settings),
      OwnerMessage.AppliedClientSettings()
    )
);

export const ownerCommandLayers: Layer.Layer<
  LoadClientSettings | SaveClientSettings,
  never,
  KeyValueStore.KeyValueStore
> = Layer.mergeAll(LoadClientSettings.layer, SaveClientSettings.layer);

export class FetchServerSettings extends Command.Service<FetchServerSettings>()(
  "cairn/settings/FetchServerSettings",
  { args: { epoch: Schema.Int, request: Schema.Int }, success: Message }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const connection = yield* CairnConnection;

      return ({ epoch, request }) =>
        withBoundary(
          Effect.gen(function* () {
            const client = yield* connection.get;

            return yield* client["settings.get"]();
          })
        ).pipe(
          Effect.match({
            onSuccess: (settings) =>
              Message.ReceivedServerSettings({ epoch, request, settings }),
            onFailure: (failure) =>
              Message.FailedLoad({
                epoch,
                section: "server",
                message: failureMessage(
                  failure,
                  "The settings could not be read."
                ),
              }),
          })
        );
    })
  );
}

export class FetchCatalog extends Command.Service<FetchCatalog>()(
  "cairn/settings/FetchCatalog",
  { args: { epoch: Schema.Int }, success: Message }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const connection = yield* CairnConnection;

      return ({ epoch }) =>
        withBoundary(
          Effect.gen(function* () {
            const client = yield* connection.get;

            return yield* client["models.list"]();
          })
        ).pipe(
          Effect.match({
            onSuccess: (catalog) => Message.ReceivedCatalog({ epoch, catalog }),
            onFailure: (failure) =>
              Message.FailedLoad({
                epoch,
                section: "catalog",
                message: failureMessage(
                  failure,
                  "The models could not be listed."
                ),
              }),
          })
        );
    })
  );
}

export class FetchProviders extends Command.Service<FetchProviders>()(
  "cairn/settings/FetchProviders",
  { args: { epoch: Schema.Int }, success: Message }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const connection = yield* CairnConnection;

      return ({ epoch }) =>
        withBoundary(
          Effect.gen(function* () {
            const client = yield* connection.get;

            return yield* client["providers.status"]();
          })
        ).pipe(
          Effect.match({
            onSuccess: (providers) =>
              Message.ReceivedProviders({ epoch, providers }),
            onFailure: (failure) =>
              Message.FailedLoad({
                epoch,
                section: "providers",
                message: failureMessage(
                  failure,
                  "The providers could not be read."
                ),
              }),
          })
        );
    })
  );
}

export class FetchExecutorStatus extends Command.Service<FetchExecutorStatus>()(
  "cairn/settings/FetchExecutorStatus",
  { args: { epoch: Schema.Int }, success: Message }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const connection = yield* CairnConnection;

      return ({ epoch }) =>
        withBoundary(
          Effect.gen(function* () {
            const client = yield* connection.get;

            return yield* client["executor.status"]();
          })
        ).pipe(
          Effect.match({
            onSuccess: (status) =>
              Message.ReceivedExecutorStatus({ epoch, status }),
            onFailure: (failure) =>
              Message.FailedLoad({
                epoch,
                section: "executor",
                message: failureMessage(
                  failure,
                  "Executor's status could not be read."
                ),
              }),
          })
        );
    })
  );
}

export class FetchSkills extends Command.Service<FetchSkills>()(
  "cairn/settings/FetchSkills",
  {
    args: { epoch: Schema.Int, projectId: ProjectId, reload: Schema.Boolean },
    success: Message,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const connection = yield* CairnConnection;

      return ({ epoch, projectId, reload }) =>
        withBoundary(
          Effect.gen(function* () {
            const client = yield* connection.get;

            return reload
              ? yield* client["skills.reload"]({ projectId })
              : yield* client["skills.list"]({ projectId });
          })
        ).pipe(
          Effect.match({
            onSuccess: (skills) =>
              Message.ReceivedSkills({ epoch, projectId, skills }),
            onFailure: (failure) =>
              Message.FailedSkills({
                epoch,
                projectId,
                message: failureMessage(
                  failure,
                  "The skills could not be read."
                ),
              }),
          })
        );
    })
  );
}

export class UpdateServerSettings extends Command.Service<UpdateServerSettings>()(
  "cairn/settings/UpdateServerSettings",
  { args: { request: Schema.Int, patch: SettingsPatch }, success: Message }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const connection = yield* CairnConnection;

      return ({ patch, request }) =>
        withBoundary(
          Effect.gen(function* () {
            const client = yield* connection.get;

            return yield* client["settings.update"](patch);
          })
        ).pipe(
          Effect.match({
            onSuccess: (settings) =>
              Message.SucceededServerUpdate({ request, settings }),
            onFailure: (failure) =>
              Message.FailedServerUpdate({
                message: failureMessage(
                  failure,
                  "The setting was not changed. Try again."
                ),
              }),
          })
        );
    })
  );
}

export class SignInExecutor extends Command.Service<SignInExecutor>()(
  "cairn/settings/SignInExecutor",
  { success: Message }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const connection = yield* CairnConnection;

      return () =>
        withBoundary(
          Effect.gen(function* () {
            const client = yield* connection.get;
            const signIn = yield* client["executor.signIn"]();

            yield* Effect.sync(() => {
              window.location.assign(signIn.authorizeUrl);
            });
          })
        ).pipe(
          Effect.match({
            onSuccess: () => Message.OpenedSignIn(),
            onFailure: (failure) =>
              Message.FailedSignIn({
                message: failureMessage(
                  failure,
                  "Executor's sign-in could not be started. Try again."
                ),
              }),
          })
        );
    })
  );
}

export type PageCommands =
  | FetchServerSettings
  | FetchCatalog
  | FetchProviders
  | FetchExecutorStatus
  | FetchSkills
  | UpdateServerSettings
  | SignInExecutor;

export const settingsCommandLayers: Layer.Layer<
  PageCommands,
  never,
  CairnConnection
> = Layer.mergeAll(
  FetchServerSettings.layer,
  FetchCatalog.layer,
  FetchProviders.layer,
  FetchExecutorStatus.layer,
  FetchSkills.layer,
  UpdateServerSettings.layer,
  SignInExecutor.layer
);
