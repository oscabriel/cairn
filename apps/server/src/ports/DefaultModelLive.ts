import { BRAIN_KEY } from "@cairn/domain/Ids";
import type { ModelSpec } from "@cairn/domain/Types";
import { SettingsView } from "@cairn/domain/views/SettingsView";
import { DefaultModel } from "@cairn/harness/pi/PiHarness";
import { Effect, Layer, Option } from "effect";

import { DomainAccess } from "../model/DomainAccess.ts";

const storedDefault = (access: DomainAccess["Service"]) =>
  access
    .run(
      Effect.gen(function* () {
        const view = yield* SettingsView;

        return yield* view.get(BRAIN_KEY);
      })
    )
    .pipe(
      Effect.map(Option.flatMap((found) => found.settings.defaultModel)),
      Effect.catchCause((cause) =>
        Effect.logWarning("could not read the default model", cause).pipe(
          Effect.as(Option.none<ModelSpec>())
        )
      )
    );

export const DefaultModelLive = Layer.effect(
  DefaultModel,
  Effect.gen(function* () {
    const ambient = yield* DefaultModel;

    return yield* DomainAccess.useSync((access) =>
      storedDefault(access).pipe(
        Effect.filterOrElse(Option.isSome, () => ambient)
      )
    );
  })
);
