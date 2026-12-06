// The transcript's effects: paging in older turns through `thread.history`, preparing a Retry for
// the outbox, the clipboard, and loading a code block's grammar when it mounts, then tokenizing a
// long block a slice at a time.

import { AttachmentId, EntryId, ThreadId } from "@cairn/protocol/Ids";
import { SendInput } from "@cairn/protocol/Thread";
import { Duration, Effect, Layer, Option, Schema, Stream } from "effect";
import { Command, Mount } from "effect/ui";

import { mintRequestId } from "../composer/Ids.ts";
import { CairnConnection, withBoundary } from "../connection/Connection.ts";
import { OutboxItem } from "../connection/Outbox.ts";
import { highlightStages } from "./markdown/Highlight.ts";
import { Message } from "./Message.ts";

/** How many entries one "Load earlier turns" asks for. */
export const HISTORY_PAGE_LIMIT = 200;

/** How long a copy button shows its check. */
const COPIED_FOR = Duration.millis(1500);

const decodeThreadId = Schema.decodeUnknownOption(ThreadId);

/** Pages in the entries before `before`; the answer carries `request`, the request's number. */
export class LoadEarlier extends Command.Service<LoadEarlier>()(
  "cairn/web/timeline/LoadEarlier",
  {
    args: { threadId: Schema.String, request: Schema.Int, before: EntryId },
    success: Message,
  }
) {
  /** Calls `thread.history` on the live connection, through the client boundary. */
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

/** Mints a request id and hands back the failed turn's prompt as a `thread.send`. */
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

/** Writes `text` to the clipboard. */
export class CopyText extends Command.Service<CopyText>()(
  "cairn/web/timeline/CopyText",
  {
    args: { rowId: Schema.String, text: Schema.String, version: Schema.Int },
    success: Message,
  }
) {
  /** The browser's clipboard; a refused write answers `copied: false`. */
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

/** Ends a copy button's check after a moment. */
export const ExpireCopied = Command.make(
  "ExpireCopied",
  { args: { version: Schema.Int } },
  ({ version }) =>
    Effect.sleep(COPIED_FOR).pipe(Effect.as(Message.ExpiredCopied({ version })))
);

/** The transcript's Command services, over the live connection. */
export const timelineCommandLayers: Layer.Layer<
  LoadEarlier | CopyText,
  never,
  CairnConnection
> = Layer.mergeAll(LoadEarlier.layer, CopyText.layer);

const markHighlight = (element: HTMLElement, state: string): void => {
  element.dataset.highlight = state;
};

/**
 * Loads a code block's grammar when the block mounts (already loaded answers at once). `code` is
 * the settled text of a block too long to tokenize while rendering; it is tokenized into the
 * shared cache a slice at a time, each slice answered with `HighlightedCode` so the rows draw the
 * lines done so far. Marks the block `data-highlight` "loading", then "ready" or "failed".
 */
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
