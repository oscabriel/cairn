import type { PreparedAttachment } from "@cairn/domain/Types";
import type { AttachmentVariant } from "@cairn/domain/wire/Attachments";
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import { Context, Effect, Layer, Option } from "effect";
import { Base64 } from "effect/encoding";

import {
  attachmentBlock,
  attachmentPathLine,
  inlineText,
  sizeLabel,
} from "./AttachmentFormat.ts";
import { AttachmentStore } from "./AttachmentStore.ts";
import {
  MAX_INLINE_CHARS_PER_ATTACHMENT,
  MAX_INLINE_CHARS_PER_TURN,
  MAX_INLINE_IMAGE_BYTES_PER_TURN,
} from "./Limits.ts";

export type StagedContent = TextContent | ImageContent;

interface Budget {
  chars: number;
  imageBytes: number;
}

const utf8 = new TextDecoder("utf-8");

const text = (value: string): TextContent => ({ type: "text", text: value });

const block = (attachment: PreparedAttachment, path: string, body: string) =>
  text(
    attachmentBlock({
      name: attachment.ref.name,
      mimeType: attachment.ref.mimeType,
      path,
      text: body,
    })
  );

const inlined = (
  attachment: PreparedAttachment,
  full: string,
  path: string,
  extractionCut: boolean,
  budget: Budget
) => {
  const shown = inlineText(
    full,
    Math.min(MAX_INLINE_CHARS_PER_ATTACHMENT, budget.chars),
    path,
    extractionCut
  );

  budget.chars -= shown.inlineChars;

  return [block(attachment, path, shown.text)];
};

const OPEN_WITH_TOOL =
  ". Its contents are not shown inline; open it with a tool";

export class AttachmentStage extends Context.Service<
  AttachmentStage,
  {
    build(
      attachments: ReadonlyArray<PreparedAttachment>
    ): Effect.Effect<ReadonlyArray<StagedContent>>;
  }
>()("cairn/harness/attachments/AttachmentStage") {
  static readonly layerNoDeps = Layer.effect(
    AttachmentStage,
    Effect.gen(function* () {
      const store = yield* AttachmentStore;

      const readVariant = (
        attachment: PreparedAttachment,
        variant: AttachmentVariant
      ) =>
        store.read(attachment.ref.id, variant).pipe(
          Effect.catchTag("AttachmentStoreError", (failure) =>
            Effect.logWarning("attachment file not read").pipe(
              Effect.annotateLogs({
                event: "attachment.stage_read_failed",
                attachmentId: attachment.ref.id,
                variant,
                operation: failure.operation,
              }),
              Effect.as(Option.none<Uint8Array>())
            )
          )
        );

      const pathLine = (
        attachment: PreparedAttachment,
        kind: "image" | "file",
        note: string
      ) =>
        text(
          attachmentPathLine({
            kind,
            name: attachment.ref.name,
            mimeType: attachment.ref.mimeType,
            sizeBytes: attachment.ref.sizeBytes,
            path: store.pathOf(attachment.ref.id, "original"),
            note,
          })
        );

      const missing = (attachment: PreparedAttachment) => [
        block(
          attachment,
          store.pathOf(attachment.ref.id, "original"),
          "[Cairn could not read this attachment's file; it may have been removed. Ask the user to attach it again.]"
        ),
      ];

      const image = Effect.fnUntraced(function* (
        attachment: PreparedAttachment,
        budget: Budget
      ) {
        const bytes = yield* readVariant(attachment, "prepared");

        if (Option.isNone(bytes)) {
          return missing(attachment);
        }

        if (bytes.value.length > budget.imageBytes) {
          return [
            pathLine(
              attachment,
              "image",
              `. It is not shown inline: this message's images already fill ${sizeLabel(MAX_INLINE_IMAGE_BYTES_PER_TURN)}; open it with a tool`
            ),
          ];
        }

        budget.imageBytes -= bytes.value.length;

        return [
          {
            type: "image",
            data: Base64.encode(bytes.value),
            mimeType: Option.getOrElse(
              attachment.preparation.preparedMimeType,
              () => attachment.ref.mimeType
            ),
          } satisfies ImageContent,
          pathLine(attachment, "image", ""),
        ];
      });

      const textFile = Effect.fnUntraced(function* (
        attachment: PreparedAttachment,
        budget: Budget
      ) {
        const bytes = yield* readVariant(attachment, "original");

        return Option.match(bytes, {
          onNone: () => missing(attachment),
          onSome: (found) =>
            inlined(
              attachment,
              utf8.decode(found),
              store.pathOf(attachment.ref.id, "original"),
              false,
              budget
            ),
        });
      });

      const document = Effect.fnUntraced(function* (
        attachment: PreparedAttachment,
        budget: Budget
      ) {
        const original = store.pathOf(attachment.ref.id, "original");
        const chars = attachment.preparation.textChars;

        if (Option.isNone(chars)) {
          return [
            block(
              attachment,
              original,
              `[Cairn could not read this document's text. The original is at ${original}; open it with a tool.]`
            ),
          ];
        }

        if (chars.value === 0) {
          return [
            block(
              attachment,
              original,
              `[This document has no text layer (it may be a scan). The original is at ${original}; open it with a tool to read it.]`
            ),
          ];
        }

        const extracted = yield* readVariant(attachment, "text");

        return Option.match(extracted, {
          onNone: () => missing(attachment),
          onSome: (found) =>
            inlined(
              attachment,
              utf8.decode(found),
              store.pathOf(attachment.ref.id, "text"),
              attachment.preparation.textTruncated,
              budget
            ),
        });
      });

      const stageOne = (attachment: PreparedAttachment, budget: Budget) => {
        const { kind } = attachment.ref;

        if (kind === "image") {
          return image(attachment, budget);
        }

        if (kind === "text") {
          return textFile(attachment, budget);
        }

        if (kind === "pdf" || kind === "docx") {
          return document(attachment, budget);
        }

        return Effect.succeed([pathLine(attachment, "file", OPEN_WITH_TOOL)]);
      };

      const build = Effect.fn("AttachmentStage.build")(function* (
        attachments: ReadonlyArray<PreparedAttachment>
      ) {
        const budget: Budget = {
          chars: MAX_INLINE_CHARS_PER_TURN,
          imageBytes: MAX_INLINE_IMAGE_BYTES_PER_TURN,
        };
        const content: Array<StagedContent> = [];

        for (const attachment of attachments) {
          content.push(...(yield* stageOne(attachment, budget)));
        }

        return content;
      });

      return AttachmentStage.of({ build });
    })
  );
}
