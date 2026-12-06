import type { ModelRef } from "@cairn/protocol/Models";
import type {
  AssistantMessage,
  Context as ModelContext,
  Models,
  SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import type { HarnessSettings } from "@earendil-works/pi-durable";
import type { Effect } from "effect";
import { Context, Schema } from "effect";

export class ModelCallError extends Schema.TaggedError<ModelCallError>()(
  "ModelCallError",
  {
    message: Schema.String,
    provider: Schema.String,
    modelId: Schema.String,
    reason: Schema.Literals(["unknown_model", "request_failed"]),
  }
) {}

export const BASE_HARNESS_SETTINGS: HarnessSettings = {
  afterFailedRun: "keep",
};

export class ModelSource extends Context.Service<
  ModelSource,
  {
    models(): Models;
    settings(): HarnessSettings;
    completeSimple(
      model: ModelRef,
      context: ModelContext,
      options: SimpleStreamOptions
    ): Effect.Effect<AssistantMessage, ModelCallError>;
  }
>()("cairn/server/brain/ModelSource") {}
