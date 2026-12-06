import { AttachmentId, EntryId, ThreadId } from "@cairn/protocol/Ids";
import { SendInput } from "@cairn/protocol/Thread";
import { Duration, Effect, Layer, Option, Schema, Stream } from "effect";
import { Command, Mount } from "effect/ui";

import { mintRequestId } from "../composer/Ids.ts";
import { CairnConnection, withBoundary } from "../connection/Connection.ts";
import { OutboxItem } from "../connection/Outbox.ts";
import { highlightStages } from "./markdown/Highlight.ts";
import { Message } from "./Message.ts";

export const HISTORY_PAGE_LIMIT = 200;

const COPIED_FOR = Duration.millis(1500);

const decodeThreadId = Schema.decodeUnknownOption(ThreadId);

export class LoadEarlier extends Command.Service<LoadEarlier>()(
  "cairn/web/timeline/LoadEarlier",
  {
    args: { threadId: Schema.String, request: Schema.Int, before: EntryId },
    success: Message,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const connection = yield* CairnConnection;

      return ({ before, request, threadId }) =>
        Option.match(decodeThreadId(threadId), {
          onNone: () =>
            Effect.succeed(Message.FailedEarlier({ threadId, request })),
          onSome: (id) =>
            Effect.flatMap(connection.get, (client) =>
              client["thread.history"]({
                threadId: id,
                before,
                limit: HISTORY_PAGE_LIMIT,
              })
            ).pipe(
              withBoundary,
              Effect.match({
                onSuccess: (page) =>
                  Message.LoadedEarlier({ threadId, request, before, page }),
                onFailure: () => Message.FailedEarlier({ threadId, request }),
              })
            ),
        });
    })
  );
}

export const PrepareRetry = Command.make(
  "PrepareRetry",
  {
    args: {
      threadId: ThreadId,
      text: Schema.String,
      attachments: Schema.Array(AttachmentId),
      skillRefs: Schema.Array(Schema.String),
    },
  },
  ({ attachments, skillRefs, text, threadId }) =>
    Effect.map(mintRequestId, (requestId) =>
      Message.PreparedRetry({
        item: OutboxItem.Send({
          input: SendInput.make({
            threadId,
            input: {
              requestId,
              text,
              attachments,
              skillRefs: skillRefs.filter((skill) => skill.trim() !== ""),
            },
            whenBusy: "followUp",
          }),
        }),
      })
    )
);

export class CopyText extends Command.Service<CopyText>()(
  "cairn/web/timeline/CopyText",
  {
    args: { rowId: Schema.String, text: Schema.String, version: Schema.Int },
    success: Message,
  }
) {
  static readonly layer = this.toLayer(({ rowId, text, version }) =>
    Effect.tryPromise(async () => {
      await navigator.clipboard.writeText(text);
    }).pipe(
      Effect.match({
        onSuccess: () =>
          Message.CompletedCopy({ rowId, version, copied: true }),
        onFailure: () =>
          Message.CompletedCopy({ rowId, version, copied: false }),
      })
    )
  );
}

export const ExpireCopied = Command.make(
  "ExpireCopied",
  { args: { version: Schema.Int } },
  ({ version }) =>
    Effect.sleep(COPIED_FOR).pipe(Effect.as(Message.ExpiredCopied({ version })))
);

export const timelineCommandLayers: Layer.Layer<
  LoadEarlier | CopyText,
  never,
  CairnConnection
> = Layer.mergeAll(LoadEarlier.layer, CopyText.layer);

const markHighlight = (element: HTMLElement, state: string): void => {
  element.dataset.highlight = state;
};

export const LoadHighlighting = Mount.makeStream(
  "LoadHighlighting",
  {
    args: { language: Schema.String, code: Schema.Option(Schema.String) },
  },
  (element: HTMLElement, { code, language }) =>
    highlightStages(language, code).pipe(
      Stream.map((stage) =>
        stage === "loaded"
          ? Message.LoadedLanguage({ language })
          : Message.HighlightedCode({ language })
      ),
      Stream.onStart(
        Effect.sync(() => {
          markHighlight(element, "loading");
        })
      ),
      Stream.onEnd(
        Effect.sync(() => {
          markHighlight(element, "ready");
        })
      ),
      Stream.catchTag("HighlightLoadError", () =>
        Stream.fromEffect(
          Effect.sync(() => {
            markHighlight(element, "failed");

            return Message.FailedLanguage({ language });
          })
        )
      )
    )
);
