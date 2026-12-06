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

import { durableRunner } from "../brain/Durable.ts";
import type { CairnExtension } from "../brain/Extensions.ts";
import { ModelSource } from "../brain/ModelSource.ts";
import { ModelSpecs } from "../models/ModelSpecs.ts";
import { SpendLedger } from "../usage/SpendLedger.ts";
import { goalsExtension } from "./GoalTools.ts";
import { NO_JUDGE_FAULTS } from "./JudgeRun.ts";
import type { JudgeFaults, JudgeModels } from "./JudgeRun.ts";
import { modelText } from "./ModelJudge.ts";

export const MODEL_JUDGE_TIMEOUT = Duration.seconds(120);

export const JUDGE_SPEND_SOURCE = "judge-run";

class JudgeModelFailed extends Schema.TaggedError<JudgeModelFailed>()(
  "JudgeModelFailed",
  { message: Schema.String }
) {}

export const judgeSessionId = (call: Parameters<JudgeModels["ask"]>[3]) =>
  Option.match(call.threadId, {
    onNone: () => `cairn-${call.runId}`,
    onSome: (threadId) => `cairn-${threadId}-${call.runId}`,
  });

const replyText = (message: AssistantMessage): string =>
  message.content
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("")
    .trim();

const judgeModels = Effect.gen(function* () {
  const specs = yield* ModelSpecs;
  const source = yield* ModelSource;
  const ledger = yield* Effect.serviceOption(SpendLedger);
  const run = Effect.runPromiseWith(yield* Effect.context());

  const resolve: JudgeModels["resolve"] = async (spec) =>
    await run(
      specs.resolve(spec).pipe(
        Effect.map((resolved): ModelRef => resolved.model),
        Effect.mapError((error) => error.message),
        Effect.result
      )
    );

  const askOnce = Effect.fn("Goals.askJudge")(function* (
    model: ModelRef,
    system: string,
    prompt: string,
    call: Parameters<JudgeModels["ask"]>[3]
  ) {
    const timestamp = yield* Clock.currentTimeMillis;

    const message = yield* source
      .completeSimple(
        model,
        {
          systemPrompt: system,
          messages: [{ role: "user", content: prompt, timestamp }],
        },
        { sessionId: judgeSessionId(call) }
      )
      .pipe(
        Effect.timeoutOrElse({
          duration: MODEL_JUDGE_TIMEOUT,
          orElse: () =>
            Effect.fail(
              new JudgeModelFailed({
                message: `${modelText(model)} did not answer within ${Duration.format(MODEL_JUDGE_TIMEOUT)}.`,
              })
            ),
        })
      );

    if (Option.isSome(ledger)) {
      yield* ledger.value
        .recordCall(
          {
            source: JUDGE_SPEND_SOURCE,
            key: call.runId,
            threadId: call.threadId,
          },
          message
        )
        .pipe(
          Effect.catchTag("SpendLedgerError", (failure) =>
            Effect.logWarning("judge model spend not recorded").pipe(
              Effect.annotateLogs({
                event: "judge_spend_failed",
                runId: call.runId,
                error: failure.message,
              })
            )
          )
        );
    }

    if (message.stopReason === "error" || message.stopReason === "aborted") {
      return yield* new JudgeModelFailed({
        message: `${modelText(model)} failed to answer: ${message.errorMessage ?? message.stopReason}.`,
      });
    }

    const text = replyText(message);

    if (text === "") {
      return yield* new JudgeModelFailed({
        message: `${modelText(model)} answered with no text.`,
      });
    }

    return text;
  });

  const ask: JudgeModels["ask"] = async (model, system, prompt, call) =>
    await run(
      askOnce(model, system, prompt, call).pipe(
        Effect.mapError((error) => error.message),
        Effect.result
      )
    );

  return { resolve, ask } satisfies JudgeModels;
});

export class Goals extends Context.Service<
  Goals,
  { readonly extension: CairnExtension }
>()("cairn/server/verdicts/Goals") {
  static readonly layer = Layer.effect(
    Goals,
    Effect.gen(function* () {
      const models = yield* judgeModels;

      return Goals.of({
        extension: goalsExtension(
          models,
          NO_JUDGE_FAULTS,
          yield* durableRunner
        ),
      });
    })
  );

  static readonly layerWith = (faults: JudgeFaults) =>
    Layer.effect(
      Goals,
      Effect.gen(function* () {
        const models = yield* judgeModels;

        return Goals.of({
          extension: goalsExtension(models, faults, yield* durableRunner),
        });
      })
    );
}
