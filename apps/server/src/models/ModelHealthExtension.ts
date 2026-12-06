import type { Context as ChordContext } from "@earendil-works/chord/context";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { isContextOverflow } from "@earendil-works/pi-ai/utils/overflow";
import { isRetryableAssistantError } from "@earendil-works/pi-ai/utils/retry";
import type { HookApi } from "@earendil-works/pi-durable";
import {
  DEFAULT_RETRY_POLICY,
  defineExtension,
  GenerationTask,
  hook,
  LiveDoc,
} from "@earendil-works/pi-durable";
import { Context, Effect, FiberSet, Layer, Option } from "effect";

import { ExtensionOrder } from "../brain/Extensions.ts";
import type { CairnExtension } from "../brain/Extensions.ts";
import { ModelSource } from "../brain/ModelSource.ts";
import { ModelHealth, outcomeOfResponse } from "./ModelHealth.ts";

export const MODEL_HEALTH_EXTENSION = "cairn.model-health";

export interface RetryRule {
  readonly enabled: boolean;
  readonly maxRetries: number;
}

export const willRetry = (
  message: AssistantMessage,
  attempt: number,
  rule: RetryRule
): boolean =>
  message.stopReason === "error" &&
  !isContextOverflow(message) &&
  isRetryableAssistantError(message) &&
  rule.enabled &&
  attempt <= rule.maxRetries;

const attemptOf = async (
  api: HookApi,
  context: ChordContext
): Promise<Option.Option<number>> => {
  const live = await api.snapshot(LiveDoc, api.conversationId, context);

  return Option.fromUndefinedOr(live?.generation?.attempt);
};

export class ModelHealthFeed extends Context.Service<
  ModelHealthFeed,
  {
    readonly extension: CairnExtension;
  }
>()("cairn/server/models/ModelHealthExtension/ModelHealthFeed") {
  static readonly layer = Layer.effect(
    ModelHealthFeed,
    Effect.gen(function* () {
      const health = yield* ModelHealth;
      const source = yield* ModelSource;
      const run = yield* FiberSet.makeRuntimePromise();

      const recordResponse = Effect.fn("ModelHealthFeed.recordResponse")(
        function* (message: AssistantMessage) {
          for (const [provider, outcome] of Option.toArray(
            outcomeOfResponse(message)
          )) {
            yield* health.record(provider, outcome).pipe(
              Effect.catchTag("ModelHealthError", (failure) =>
                Effect.logWarning("model health not recorded").pipe(
                  Effect.annotateLogs({
                    event: "model_health_record_failed",
                    provider,
                    cause: failure.message,
                  })
                )
              )
            );
          }
        }
      );

      const extension = defineExtension({
        name: MODEL_HEALTH_EXTENSION,
        hooks: [
          hook(GenerationTask, {
            afterResponse: async (message, api, context) => {
              if (message.stopReason === "error") {
                const attempt = await attemptOf(api, context);
                const { retry } = source.settings();

                const rule: RetryRule = {
                  enabled: retry?.enabled ?? DEFAULT_RETRY_POLICY.enabled,
                  maxRetries:
                    retry?.maxRetries ?? DEFAULT_RETRY_POLICY.maxRetries,
                };

                if (
                  Option.isSome(attempt) &&
                  willRetry(message, attempt.value, rule)
                ) {
                  return;
                }
              }

              await run(recordResponse(message));
            },
          }),
        ],
      });

      return ModelHealthFeed.of({
        extension: { order: ExtensionOrder.modelHealth, extension },
      });
    })
  );
}
