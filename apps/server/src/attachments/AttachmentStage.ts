import {
  attachmentPathLine,
  attachmentText,
  MAX_INLINE_CHARS_PER_ATTACHMENT,
  MAX_INLINE_CHARS_PER_TURN,
} from "@cairn/protocol/Attachments";
import type { AttachmentRef } from "@cairn/protocol/Attachments";
import type { AttachmentId } from "@cairn/protocol/Ids";
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import { Effect, Option } from "effect";

import { TurnContentError } from "../threads/TurnContent.ts";
import type { TurnContentStage, TurnDraft } from "../threads/TurnContent.ts";
import { AttachmentStore } from "./AttachmentStore.ts";
import type {
  AttachmentStoreError,
  AttachmentVariant,
  StoredAttachment,
} from "./AttachmentStore.ts";

const STAGE = "attachments";

const utf8 = new TextDecoder("utf-8");

interface Built {
  readonly content: ReadonlyArray<TextContent | ImageContent>;
  readonly inlineChars: number;
}

const unavailable = (failure: AttachmentStoreError) =>
  new TurnContentError({
    message: `The attachments could not be read: ${failure.message}`,
    stage: STAGE,
    reason: "unavailable",
    field: Option.some("attachments"),
    cause: failure,
  });

const notReady = (what: string) =>
  new TurnContentError({
    message: `${what} Attach the file again, then send.`,
    stage: STAGE,
    reason: "attachment",
    field: Option.some("attachments"),
  });

const text = (value: string): TextContent => ({ type: "text", text: value });

const pathHint = (ref: AttachmentRef, path: string, note: string) =>
  text(
    attachmentPathLine({
      kind: ref.kind === "image" ? "image" : "file",
      name: ref.name,
      mimeType: ref.mimeType,
      sizeBytes: ref.sizeBytes,
      path,
      note,
    })
  );

export const inlineText = (
  full: string,
  budget: number,
  path: string,
  extractionCut: boolean
) => {
  const shown = full.slice(0, Math.max(0, budget));
  const notes: Array<string> = [];

  if (shown.length < full.length) {
    notes.push(
      shown.length === 0
        ? `[Not shown inline: this turn's attachments already fill ${MAX_INLINE_CHARS_PER_TURN.toLocaleString("en-US")} characters. The full text (${full.length.toLocaleString("en-US")} characters) is at ${path}.]`
        : `[Truncated after ${shown.length.toLocaleString("en-US")} of ${full.length.toLocaleString("en-US")} characters. The full text is at ${path}.]`
    );
  }

  if (extractionCut) {
    notes.push(
      "[The extracted text stops at 500 pages or 2,000,000 characters; the original has more.]"
    );
  }

  return {
    text: notes.length === 0 ? shown : `${shown}\n\n${notes.join("\n")}`,
    inlineChars: shown.length,
  };
};

const buildOne = Effect.fnUntraced(function* (
  store: AttachmentStore["Service"],
  stored: StoredAttachment,
  budget: number
) {
  const { ref } = stored;
  const original = store.path(ref.id, "original");

  const readFile = (variant: AttachmentVariant) =>
    store.read(ref.id, variant).pipe(
      Effect.mapError(unavailable),
      Effect.flatMap(Effect.fromOption),
      Effect.catchTag("NoSuchElementError", () =>
        Effect.fail(notReady(`The ${variant} file of ${ref.name} is missing.`))
      )
    );

  const block = (full: string, path: string, extractionCut: boolean) => {
    const inline = inlineText(
      full,
      Math.min(MAX_INLINE_CHARS_PER_ATTACHMENT, budget),
      path,
      extractionCut
    );

    return {
      content: [
        text(
          attachmentText({
            name: ref.name,
            mimeType: ref.mimeType,
            path,
            text: inline.text,
          })
        ),
      ],
      inlineChars: inline.inlineChars,
    } satisfies Built;
  };

  const note = (message: string): Built => ({
    content: [
      text(
        attachmentText({
          name: ref.name,
          mimeType: ref.mimeType,
          path: original,
          text: message,
        })
      ),
    ],
    inlineChars: 0,
  });

  if (ref.kind === "image") {
    const bytes = yield* readFile("prepared");

    return {
      content: [
        {
          type: "image",
          data: Buffer.from(bytes).toString("base64"),
          mimeType: Option.getOrElse(
            stored.preparedMimeType,
            () => ref.mimeType
          ),
        },
        pathHint(ref, original, ""),
      ],
      inlineChars: 0,
    } satisfies Built;
  }

  if (ref.kind === "text") {
    return block(utf8.decode(yield* readFile("original")), original, false);
  }

  if (ref.kind === "file") {
    return {
      content: [
        pathHint(
          ref,
          original,
          ". Its contents are not shown inline; open it with a tool"
        ),
      ],
      inlineChars: 0,
    } satisfies Built;
  }

  if (Option.isNone(stored.textChars)) {
    return note(
      `[Cairn could not read this document's text. The original is at ${original}; open it with a tool.]`
    );
  }

  if (stored.textChars.value === 0) {
    return note(
      `[This PDF has no text layer (it may be a scan). The original is at ${original}; open it with a tool to read it.]`
    );
  }

  const path = store.path(ref.id, "text");

  return block(
    utf8.decode(yield* readFile("text")),
    path,
    stored.textTruncated
  );
});

export const attachmentStage: TurnContentStage<AttachmentStore> = {
  name: STAGE,
  run: Effect.fn("AttachmentStage.run")(function* (draft: TurnDraft) {
    const store = yield* AttachmentStore;
    const ids = draft.input.attachments;

    if (new Set(ids).size !== ids.length) {
      return yield* new TurnContentError({
        message:
          "The turn names the same attachment twice. Remove the duplicate, then send.",
        stage: STAGE,
        reason: "invalid_input",
        field: Option.some("attachments"),
      });
    }

    const found = yield* Effect.forEach(ids, (id: AttachmentId) =>
      store.get(id).pipe(
        Effect.mapError(unavailable),
        Effect.flatMap(Effect.fromOption),
        Effect.catchTag("NoSuchElementError", () =>
          Effect.fail(
            notReady(
              `Attachment ${id} is not on the server: its upload did not finish, or it was discarded.`
            )
          )
        )
      )
    );

    const refs = found.map((stored) => stored.ref);

    if (draft.check) {
      return { ...draft, attachments: [...draft.attachments, ...refs] };
    }

    const content: Array<TextContent | ImageContent> = [];
    let budget = MAX_INLINE_CHARS_PER_TURN;

    for (const stored of found) {
      const built = yield* buildOne(store, stored, budget);

      content.push(...built.content);
      budget -= built.inlineChars;
    }

    yield* store
      .claim(ids, draft.threadId, draft.input.requestId)
      .pipe(Effect.mapError(unavailable));

    return {
      ...draft,
      content: [...draft.content, ...content],
      attachments: [...draft.attachments, ...refs],
    };
  }),
};
