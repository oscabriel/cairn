import type { ModelRef } from "@cairn/protocol/Models";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import {
  Clock,
  Context,
  Duration,
  Effect,
  Layer,
  Option,
  Schema,
} from "effect";

import { ModelSource } from "../brain/ModelSource.ts";
import { SettingsStore } from "../models/SettingsStore.ts";
import { SpendLedger } from "../usage/SpendLedger.ts";
import type { MeteredCall } from "../usage/SpendLedger.ts";

export const TITLE_MODEL_TIMEOUT = Duration.seconds(20);

const BRIDGE_PROVIDER = "claude-bridge";

const answerText = (message: AssistantMessage) =>
  message.content
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("")
    .trim();

export const decodeJsonAnswer = <S extends Schema.Codec<unknown, unknown>>(
  schema: S,
  text: string
): Option.Option<S["Type"]> => {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");

  if (start === -1 || end <= start) {
    return Option.none();
  }

  return Schema.decodeOption(Schema.fromJsonString(schema))(
    text.slice(start, end + 1)
  );
};

const meter = (
  ledger: Option.Option<SpendLedger["Service"]>,
  call: MeteredCall,
  message: AssistantMessage
) =>
  Option.match(ledger, {
    onNone: () => Effect.void,
    onSome: (found) =>
      found.recordCall(call, message).pipe(
        Effect.catchTag("SpendLedgerError", (failure) =>
          Effect.logWarning("title model spend not recorded").pipe(
            Effect.annotateLogs({
              event: "title_model_spend_failed",
              source: call.source,
              error: failure.message,
            })
          )
        )
      ),
  });

const completeOn = Effect.fn("TitleModel.complete")(function* (
  models: (typeof ModelSource)["Service"],
  ledger: Option.Option<SpendLedger["Service"]>,
  model: ModelRef,
  prompt: string,
  call: MeteredCall
) {
  if (model.provider === BRIDGE_PROVIDER) {
    return Option.none<string>();
  }

  const timestamp = yield* Clock.currentTimeMillis;

  const answer = yield* models
    .completeSimple(
      model,
      { messages: [{ role: "user", content: prompt, timestamp }] },
      { sessionId: `cairn-${call.source}-${call.key}` }
    )
    .pipe(
      Effect.timeout(TITLE_MODEL_TIMEOUT),
      Effect.tapError((cause) =>
        Effect.logWarning("title model request failed").pipe(
          Effect.annotateLogs({
            event: "title_model_failed",
            provider: model.provider,
            modelId: model.modelId,
            cause: cause.message,
          })
        )
      ),
      Effect.option
    );

  if (Option.isSome(answer)) {
    yield* meter(ledger, call, answer.value);
  }

  return Option.filter(
    Option.map(
      Option.filter(
        answer,
        (message) =>
          message.stopReason !== "error" && message.stopReason !== "aborted"
      ),
      answerText
    ),
    (text) => text !== ""
  );
});

export class TitleModel extends Context.Service<
  TitleModel,
  {
    complete(
      prompt: string,
      call: MeteredCall
    ): Effect.Effect<Option.Option<string>>;
  }
>()("cairn/server/threads/TitleModel") {
  static readonly layerNone = Layer.succeed(
    TitleModel,
    TitleModel.of({ complete: () => Effect.succeedNone })
  );

  static readonly layerFixed = (model: ModelRef) =>
    Layer.effect(
      TitleModel,
      Effect.gen(function* () {
        const models = yield* ModelSource;
        const ledger = yield* Effect.serviceOption(SpendLedger);

        return TitleModel.of({
          complete: (prompt, call) =>
            completeOn(models, ledger, model, prompt, call),
        });
      })
    );

  static readonly layerFromSettings = Layer.effect(
    TitleModel,
    Effect.gen(function* () {
      const models = yield* ModelSource;
      const settings = yield* SettingsStore;
      const ledger = yield* Effect.serviceOption(SpendLedger);

      const complete = Effect.fn("TitleModel.completeFromSettings")(function* (
        prompt: string,
        call: MeteredCall
      ) {
        const chosen = yield* settings.get.pipe(
          Effect.map((current) => current.titleModel),
          Effect.catchTag("SettingsStoreError", () => Effect.succeedNone)
        );

        if (Option.isNone(chosen)) {
          return Option.none<string>();
        }

        return yield* completeOn(models, ledger, chosen.value, prompt, call);
      });

      return TitleModel.of({ complete });
    })
  );
}
