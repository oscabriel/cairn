import { Unavailable } from "@cairn/protocol/Errors";
import { CairnRpcs } from "@cairn/protocol/Rpc";
import { Effect, Layer, Option } from "effect";

import { FALLBACK_DEFAULTS, SessionHello } from "../rpc/SessionHandlers.ts";
import type { ModelRuntimeError } from "./PiModelSource.ts";
import { PiModelSource } from "./PiModelSource.ts";
import type { SettingsStoreError } from "./SettingsStore.ts";
import { SettingsStore } from "./SettingsStore.ts";

const unavailable =
  (requestId: string) => (failure: ModelRuntimeError | SettingsStoreError) =>
    new Unavailable({
      message: failure.message,
      requestId: Option.some(requestId),
    });

export const ModelsListHandler = CairnRpcs.toLayerHandler(
  "models.list",
  Effect.gen(function* () {
    const models = yield* PiModelSource;
    const settings = yield* SettingsStore;

    return (_input, { requestId }) =>
      Effect.gen(function* () {
        const current = yield* settings.get;

        return yield* models.catalog({ bridgeEnabled: current.bridgeEnabled });
      }).pipe(Effect.mapError(unavailable(String(requestId))));
  })
);

export const ProvidersStatusHandler = CairnRpcs.toLayerHandler(
  "providers.status",
  Effect.gen(function* () {
    const models = yield* PiModelSource;

    return (_input, { requestId }) =>
      models.providers.pipe(Effect.mapError(unavailable(String(requestId))));
  })
);

export const SettingsGetHandler = CairnRpcs.toLayerHandler(
  "settings.get",
  Effect.gen(function* () {
    const settings = yield* SettingsStore;

    return (_input, { requestId }) =>
      settings.get.pipe(Effect.mapError(unavailable(String(requestId))));
  })
);

export const SettingsUpdateHandler = CairnRpcs.toLayerHandler(
  "settings.update",
  Effect.gen(function* () {
    const settings = yield* SettingsStore;

    return (patch, { requestId }) =>
      settings
        .update(patch)
        .pipe(Effect.mapError(unavailable(String(requestId))));
  })
);

export const ModelHandlers = Layer.mergeAll(
  ModelsListHandler,
  ProvidersStatusHandler,
  SettingsGetHandler,
  SettingsUpdateHandler
);

export const SessionHelloWithModels = Layer.effect(
  SessionHello,
  Effect.gen(function* () {
    const base = yield* SessionHello;
    const models = yield* PiModelSource;
    const settings = yield* SettingsStore;

    return SessionHello.of({
      ...base,
      defaults: Effect.gen(function* () {
        const current = yield* settings.get;

        const catalog = yield* models.catalog({
          bridgeEnabled: current.bridgeEnabled,
        });

        return catalog.defaults;
      }).pipe(
        Effect.catchTags({
          ModelRuntimeError: () => Effect.succeed(FALLBACK_DEFAULTS),
          SettingsStoreError: () => Effect.succeed(FALLBACK_DEFAULTS),
        })
      ),
    });
  })
);
