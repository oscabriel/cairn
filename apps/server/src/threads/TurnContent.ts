import type { AttachmentRef } from "@cairn/protocol/Attachments";
import type { ThreadId } from "@cairn/protocol/Ids";
import type { TurnInput } from "@cairn/protocol/Thread";
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import { Context, Effect, Layer, Option, Schema } from "effect";

import type { InputEntry, SubmissionRef } from "../brain/HarnessSeam.ts";

export const CAIRN_USER_ENTRY = "cairn.user";

export interface TurnDraft {
  readonly threadId: ThreadId;
  readonly from: string;
  readonly input: TurnInput;
  readonly check: boolean;
  readonly content: ReadonlyArray<TextContent | ImageContent>;
  readonly attachments: ReadonlyArray<AttachmentRef>;
}

export interface BuiltTurn {
  readonly content: ReadonlyArray<TextContent | ImageContent>;
  readonly entry: Option.Option<InputEntry>;
}

export class TurnContentError extends Schema.TaggedError<TurnContentError>()(
  "TurnContentError",
  {
    message: Schema.String,
    stage: Schema.String,
    reason: Schema.Literals([
      "empty",
      "invalid_input",
      "attachment",
      "unavailable",
    ]),
    field: Schema.OptionFromNullOr(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  }
) {}

export interface TurnContentStage<R> {
  readonly name: string;
  run(draft: TurnDraft): Effect.Effect<TurnDraft, TurnContentError, R>;
}

export const textStage: TurnContentStage<never> = {
  name: "text",
  run: (draft) =>
    Effect.succeed(
      draft.input.text.trim() === ""
        ? draft
        : {
            ...draft,
            content: [
              ...draft.content,
              { type: "text", text: draft.input.text },
            ],
          }
    ),
};

export const logTurnSubmitted = Effect.fn("TurnContent.logTurnSubmitted")(
  function* (
    threadId: ThreadId,
    input: TurnInput,
    built: BuiltTurn,
    submission: SubmissionRef
  ) {
    yield* Effect.logInfo("turn submitted").pipe(
      Effect.annotateLogs({
        event: "turn.submitted",
        threadId,
        requestId: input.requestId,
        submissionId: submission.submissionId,
        attachments: input.attachments.length,
        images: built.content.filter((part) => part.type === "image").length,
      })
    );
  }
);

export class TurnContent extends Context.Service<
  TurnContent,
  {
    build(
      threadId: ThreadId,
      from: string,
      input: TurnInput
    ): Effect.Effect<BuiltTurn, TurnContentError>;
    check(
      threadId: ThreadId,
      from: string,
      input: TurnInput
    ): Effect.Effect<void, TurnContentError>;
  }
>()("cairn/server/threads/TurnContent") {
  static readonly layerFrom = <R>(stages: ReadonlyArray<TurnContentStage<R>>) =>
    Layer.effect(
      TurnContent,
      Effect.gen(function* () {
        const context = yield* Effect.context<R>();

        const draftOf = Effect.fnUntraced(function* (
          threadId: ThreadId,
          from: string,
          input: TurnInput,
          check: boolean
        ) {
          let draft: TurnDraft = {
            threadId,
            from,
            input,
            check,
            content: [],
            attachments: [],
          };

          for (const stage of stages) {
            draft = yield* stage.run(draft).pipe(
              Effect.provideContext(context),
              Effect.withSpan("TurnContent.stage", {
                attributes: { stage: stage.name },
              })
            );
          }

          if (draft.content.length === 0 && draft.attachments.length === 0) {
            return yield* new TurnContentError({
              message:
                "The turn has no text and no attachments, so there is nothing to send. Type a message or attach a file.",
              stage: "build",
              reason: "empty",
              field: Option.some("text"),
            });
          }

          return draft;
        });

        const build = Effect.fn("TurnContent.build")(function* (
          threadId: ThreadId,
          from: string,
          input: TurnInput
        ) {
          const draft = yield* draftOf(threadId, from, input, false);

          return {
            content: draft.content,
            entry: Option.some({
              kind: CAIRN_USER_ENTRY,
              data: {
                from: draft.from,
                attachments: draft.attachments.map((ref) => ({ ...ref })),
              },
            }),
          };
        });

        const check = Effect.fn("TurnContent.check")(function* (
          threadId: ThreadId,
          from: string,
          input: TurnInput
        ) {
          yield* draftOf(threadId, from, input, true);
        });

        return TurnContent.of({ build, check });
      })
    );
}
