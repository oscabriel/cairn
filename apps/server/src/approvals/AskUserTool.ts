import type { ToolExecutionApi } from "@earendil-works/pi-durable";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { Effect, Option, Result } from "effect";
import { Type } from "typebox";

import { Approvals } from "../brain/CairnDocs.ts";
import { durable, durableRunner } from "../brain/Durable.ts";
import type { DurableRunner } from "../brain/Durable.ts";
import { ExtensionOrder } from "../brain/Extensions.ts";
import type { CairnExtension } from "../brain/Extensions.ts";
import { approvalLedger } from "./ApprovalLedger.ts";
import {
  ASK_USER_DESCRIPTION,
  ASK_USER_TOOL,
  askUserResult,
  MAX_HEADER,
  MAX_LABEL,
  MAX_OPTIONS,
  MAX_QUESTIONS,
  MAX_TEXT,
  QUESTION_TTL_MILLIS,
  questionAskOf,
} from "./AskUser.ts";
import type { QuestionAsk } from "./AskUser.ts";

export const ASK_USER_EXTENSION = "cairn.ask-user";

const parameters = Type.Object({
  questions: Type.Array(
    Type.Object({
      header: Type.String({ minLength: 1, maxLength: MAX_HEADER }),
      question: Type.String({ minLength: 1, maxLength: MAX_TEXT }),
      options: Type.Optional(
        Type.Array(
          Type.Object({
            label: Type.String({ minLength: 1, maxLength: MAX_LABEL }),
            description: Type.Optional(Type.String({ maxLength: MAX_TEXT })),
            recommended: Type.Optional(Type.Boolean()),
          }),
          { maxItems: MAX_OPTIONS }
        )
      ),
      multiSelect: Type.Optional(Type.Boolean()),
      allowCustomAnswer: Type.Optional(Type.Boolean()),
    }),
    { minItems: 1, maxItems: MAX_QUESTIONS }
  ),
});

const refusal = (text: string) => ({
  output: [{ type: "text" as const, text }],
  isError: true,
});

const askAndWait = (api: ToolExecutionApi, ask: QuestionAsk) =>
  Effect.gen(function* () {
    const ledger = approvalLedger(api);

    yield* ledger.ask({
      tool: ASK_USER_TOOL,
      kind: "user-input",
      summary: ask.summary,
      ttlMillis: QUESTION_TTL_MILLIS,
      payload: Option.some(ask.payload),
      acceptedBy: Option.none(),
    });

    yield* ledger.awaitSettlement;

    const doc = yield* durable(
      "approvals.read",
      async (context) =>
        await api.snapshot(Approvals, api.conversationId, context)
    );

    const record = Option.fromUndefinedOr(doc?.items[ledger.approvalId]);

    const result = Option.match(record, {
      onNone: () => ({
        text: "The questions have no record any more. Nothing was answered.",
        isError: true,
      }),
      onSome: (found) => askUserResult(found, ask.questions),
    });

    return {
      output: [{ type: "text" as const, text: result.text }],
      isError: result.isError,
    };
  }).pipe(
    Effect.catchTags({
      ApprovalLedgerError: (failure) =>
        Effect.succeed(refusal(failure.message)),
      DurableCallError: (failure) =>
        Effect.succeed(
          refusal(
            `Reading the answers failed: ${failure.message}. Nothing was answered.`
          )
        ),
    })
  );

export const askUserTool = (run: DurableRunner) =>
  defineTool({
    name: ASK_USER_TOOL,
    description: ASK_USER_DESCRIPTION,
    parameters,
    replay: "safe",
    callers: ["model"],
    execute: async (args, api, context) => {
      const ask = questionAskOf(args);

      if (Result.isFailure(ask)) {
        return refusal(ask.failure);
      }

      return await run.promise(askAndWait(api, ask.success), {
        signal: context.abortSignal,
      });
    },
  });

export const askUserExtension = (
  order: number,
  run: DurableRunner
): CairnExtension => ({
  order,
  extension: defineExtension({
    name: ASK_USER_EXTENSION,
    tools: [askUserTool(run)],
  }),
});

export const askUserSource: Effect.Effect<CairnExtension> = Effect.map(
  durableRunner,
  (run) => askUserExtension(ExtensionOrder.askUser, run)
);
