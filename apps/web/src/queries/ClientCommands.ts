import { BrainId } from "@cairn/domain/Ids";
import { ThinkingLevel } from "@cairn/domain/Types";
import { Effect, Option, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { Command } from "effect/ui";

import { BrainCatalog, brainUrlOf } from "../domain/BrainCatalog.ts";
import {
  applyClientSettings,
  ClientSettings,
  Settings,
  StoredSettings,
  withRememberedThinking,
} from "../domain/ClientSettings.ts";
import { Draft, DraftStore, EMPTY_DRAFT } from "../domain/DraftStore.ts";
import { Navigation } from "../domain/Navigation.ts";

export const ClientStart = Schema.Struct({
  path: Schema.String,
  activeBrainId: Schema.Option(BrainId),
  pairedBrains: Schema.Int,
  pageAddress: Schema.Option(Schema.String),
  settings: Settings,
});

export type ClientStart = typeof ClientStart.Type;

export class LoadClient extends Command.Service<LoadClient>()(
  "cairn/web/LoadClient",
  { success: ClientStart }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const catalog = yield* BrainCatalog;
      const settings = yield* ClientSettings;
      const navigation = yield* Navigation;

      return () =>
        Effect.gen(function* () {
          const current = yield* settings.get;

          applyClientSettings(globalThis.document.documentElement, current);

          return {
            path: yield* navigation.current,
            activeBrainId: yield* catalog.activeBrainId,
            pairedBrains: (yield* catalog.list).length,
            pageAddress: brainUrlOf(globalThis.location.origin),
            settings: current,
          };
        });
    })
  );
}

export class NavigateTo extends Command.Service<NavigateTo>()(
  "cairn/web/NavigateTo",
  { args: { path: Schema.String } }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const navigation = yield* Navigation;

      return ({ path }) => navigation.push(path);
    })
  );
}

export class RedirectTo extends Command.Service<RedirectTo>()(
  "cairn/web/RedirectTo",
  { args: { path: Schema.String } }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const navigation = yield* Navigation;

      return ({ path }) => navigation.replace(path);
    })
  );
}

export class SettingsNotSaved extends Schema.TaggedError<SettingsNotSaved>()(
  "SettingsNotSaved",
  { reason: Schema.Literals(["storage", "encoding"]) }
) {}

export class SaveClientSettings extends Command.Service<SaveClientSettings>()(
  "cairn/web/SaveClientSettings",
  {
    args: { patch: StoredSettings },
    success: Settings,
    error: SettingsNotSaved,
    mode: "queue",
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const settings = yield* ClientSettings;

      return ({ patch }) =>
        settings.update(patch).pipe(
          Effect.tap((next) =>
            Effect.sync(() => {
              applyClientSettings(globalThis.document.documentElement, next);
            })
          ),
          Effect.mapError(
            (failed) => new SettingsNotSaved({ reason: failed.reason })
          )
        );
    })
  );
}

export class RecallThinking extends Command.Service<RecallThinking>()(
  "cairn/web/RecallThinking",
  {
    args: { baseSpec: Schema.String },
    success: Schema.Option(ThinkingLevel),
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const settings = yield* ClientSettings;

      return ({ baseSpec }) =>
        Effect.map(settings.get, (current) =>
          Option.fromNullishOr(current.thinkingByModel[baseSpec])
        );
    })
  );
}

export class RememberThinking extends Command.Service<RememberThinking>()(
  "cairn/web/RememberThinking",
  {
    args: { baseSpec: Schema.String, level: ThinkingLevel },
    error: SettingsNotSaved,
    mode: "queue",
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const settings = yield* ClientSettings;

      return ({ baseSpec, level }) =>
        Effect.gen(function* () {
          const current = yield* settings.get;

          yield* settings.update({
            thinkingByModel: withRememberedThinking(
              current.thinkingByModel,
              baseSpec,
              level
            ),
          });
        }).pipe(
          Effect.mapError(
            (failed) => new SettingsNotSaved({ reason: failed.reason })
          )
        );
    })
  );
}

export class MintId extends Command.Service<MintId>()("cairn/web/MintId", {
  args: { prefix: Schema.String },
  success: Schema.String,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const random = yield* SecureRandom.SecureRandom;

      return ({ prefix }) =>
        Effect.map(random.uuidV4(), (uuid) => `${prefix}-${uuid}`);
    })
  );
}

export class CopyFailed extends Schema.TaggedError<CopyFailed>()("CopyFailed", {
  reason: Schema.Literals(["unsupported", "refused"]),
}) {}

export class CopyText extends Command.Service<CopyText>()(
  "cairn/web/CopyText",
  {
    args: { text: Schema.String },
    success: Schema.Boolean,
    error: CopyFailed,
  }
) {
  static readonly layer = this.toLayer(({ text }) =>
    "clipboard" in globalThis.navigator
      ? Effect.tryPromise({
          try: async () => {
            await globalThis.navigator.clipboard.writeText(text);
          },
          catch: () => new CopyFailed({ reason: "refused" }),
        }).pipe(Effect.as(true))
      : Effect.fail(new CopyFailed({ reason: "unsupported" }))
  );
}

export class ClearDraft extends Command.Service<ClearDraft>()(
  "cairn/web/ClearDraft",
  { args: { scope: Schema.String } }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const drafts = yield* DraftStore;

      return ({ scope }) => drafts.save(scope, EMPTY_DRAFT);
    })
  );
}

export class CarryDraft extends Command.Service<CarryDraft>()(
  "cairn/web/CarryDraft",
  { args: { from: Schema.String, to: Schema.String, draft: Draft } }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const drafts = yield* DraftStore;

      return ({ from, to, draft }) => drafts.carry(from, to, draft);
    })
  );
}
