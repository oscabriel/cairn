import { MAX_IMAGE_BYTES } from "@cairn/domain/AttachmentLimits";
import type { AttachmentId } from "@cairn/domain/Ids";
import { NOTHING_PREPARED } from "@cairn/domain/Types";
import type { AttachmentRef, PreparedAttachment } from "@cairn/domain/Types";
import { Clock, Context, Effect, Layer, Option, Schema } from "effect";
import type { Stream } from "effect";

import { AttachmentStore } from "./AttachmentStore.ts";
import type {
  AttachmentStoreError,
  ReceivedUpload,
  UploadAlreadyReceived,
  UploadBodyMismatch,
} from "./AttachmentStore.ts";
import { ImagePrepare } from "./ImagePrepare.ts";
import { decodeText, sniff } from "./Sniff.ts";
import type { Sniffed } from "./Sniff.ts";
import { TextExtract } from "./TextExtract.ts";

export interface UploadSpec {
  readonly attachmentId: AttachmentId;
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
}

export class UploadRejected extends Schema.TaggedError<UploadRejected>()(
  "UploadRejected",
  {
    message: Schema.String,
    reason: Schema.Literals(["unsupported_type"]),
  }
) {}

export class IntakeUnavailable extends Schema.TaggedError<IntakeUnavailable>()(
  "IntakeUnavailable",
  {
    message: Schema.String,
  }
) {}

export type IntakeError =
  | UploadAlreadyReceived
  | UploadBodyMismatch
  | UploadRejected
  | IntakeUnavailable
  | AttachmentStoreError;

const utf8 = new TextEncoder();

const refOf = (
  spec: UploadSpec,
  received: ReceivedUpload,
  kind: AttachmentRef["kind"],
  mimeType: string
): AttachmentRef => ({
  id: spec.attachmentId,
  name: spec.name,
  mimeType,
  sizeBytes: received.sizeBytes,
  kind,
  sha256: received.sha256,
});

const asFile = (
  spec: UploadSpec,
  received: ReceivedUpload,
  mimeType: string
): PreparedAttachment => ({
  ref: refOf(spec, received, "file", mimeType),
  preparation: NOTHING_PREPARED,
});

export class AttachmentIntake extends Context.Service<
  AttachmentIntake,
  {
    ingest<E>(
      spec: UploadSpec,
      body: Stream.Stream<Uint8Array, E>
    ): Effect.Effect<PreparedAttachment, IntakeError>;
  }
>()("cairn/harness/attachments/AttachmentIntake") {
  static readonly layerNoDeps = Layer.effect(
    AttachmentIntake,
    Effect.gen(function* () {
      const store = yield* AttachmentStore;
      const images = yield* ImagePrepare;
      const extractor = yield* TextExtract;

      const prepareImage = Effect.fnUntraced(function* (
        spec: UploadSpec,
        received: ReceivedUpload,
        mimeType: Extract<Sniffed, { readonly kind: "image" }>["mimeType"]
      ) {
        if (received.sizeBytes > MAX_IMAGE_BYTES) {
          return asFile(spec, received, mimeType);
        }

        const prepared = yield* images.prepare(received.bytes, mimeType).pipe(
          Effect.asSome,
          Effect.catchTag("ImagePrepareError", (failure) =>
            failure.reason === "unavailable"
              ? Effect.fail(new IntakeUnavailable({ message: failure.message }))
              : Effect.logWarning("attachment image not prepared").pipe(
                  Effect.annotateLogs({
                    event: "attachment.image_unreadable",
                    attachmentId: spec.attachmentId,
                  }),
                  Effect.as(Option.none())
                )
          )
        );

        if (Option.isNone(prepared)) {
          return asFile(spec, received, mimeType);
        }

        yield* store.write(spec.attachmentId, "prepared", prepared.value.bytes);

        return {
          ref: refOf(spec, received, "image", mimeType),
          preparation: {
            ...NOTHING_PREPARED,
            preparedMimeType: Option.some(prepared.value.mimeType),
          },
        } satisfies PreparedAttachment;
      });

      const prepareDocument = Effect.fnUntraced(function* (
        spec: UploadSpec,
        received: ReceivedUpload,
        kind: "pdf" | "docx",
        mimeType: string
      ) {
        const ref = refOf(spec, received, kind, mimeType);
        const started = yield* Clock.currentTimeMillis;
        const extracted = yield* extractor.extract(kind, received.bytes).pipe(
          Effect.asSome,
          Effect.catchTag("ExtractError", (failure) =>
            Effect.logWarning("attachment text not read").pipe(
              Effect.annotateLogs({
                event: "attachment.extract_failed",
                attachmentId: spec.attachmentId,
                reason: failure.reason,
              }),
              Effect.as(Option.none())
            )
          )
        );

        if (Option.isNone(extracted)) {
          return {
            ref,
            preparation: NOTHING_PREPARED,
          } satisfies PreparedAttachment;
        }

        const { pages, text, truncated } = extracted.value;

        yield* store.write(spec.attachmentId, "text", utf8.encode(text));
        yield* Effect.logInfo("attachment text extracted").pipe(
          Effect.annotateLogs({
            event: "attachment.extracted",
            attachmentId: spec.attachmentId,
            kind,
            chars: text.length,
            pages: Option.getOrNull(pages),
            truncated,
            ms: (yield* Clock.currentTimeMillis) - started,
          })
        );

        return {
          ref,
          preparation: {
            ...NOTHING_PREPARED,
            pages,
            textChars: Option.some(text.length),
            textTruncated: truncated,
          },
        } satisfies PreparedAttachment;
      });

      const prepare = Effect.fnUntraced(function* (
        spec: UploadSpec,
        received: ReceivedUpload
      ) {
        const sniffed = sniff(received.bytes, spec.mimeType);

        if (sniffed.kind === "heic") {
          return yield* new UploadRejected({
            message: `${spec.name} is a HEIC photo, which Cairn does not take. Convert it to JPEG or PNG and attach it again.`,
            reason: "unsupported_type",
          });
        }

        if (sniffed.kind === "image") {
          return yield* prepareImage(spec, received, sniffed.mimeType);
        }

        if (sniffed.kind === "pdf" || sniffed.kind === "docx") {
          return yield* prepareDocument(
            spec,
            received,
            sniffed.kind,
            sniffed.mimeType
          );
        }

        if (sniffed.kind === "text") {
          return {
            ref: refOf(spec, received, "text", sniffed.mimeType),
            preparation: {
              ...NOTHING_PREPARED,
              textChars: Option.map(
                decodeText(received.bytes),
                (text) => text.length
              ),
            },
          } satisfies PreparedAttachment;
        }

        return asFile(spec, received, sniffed.mimeType);
      });

      const ingest = Effect.fn("AttachmentIntake.ingest")(function* <E>(
        spec: UploadSpec,
        body: Stream.Stream<Uint8Array, E>
      ) {
        return yield* Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            const received = yield* restore(
              store.receive(spec.attachmentId, spec.sizeBytes, body)
            );
            const prepared = yield* restore(prepare(spec, received)).pipe(
              Effect.onError(() => store.remove(spec.attachmentId))
            );

            yield* Effect.logInfo("attachment stored").pipe(
              Effect.annotateLogs({
                event: "attachment.stored",
                attachmentId: spec.attachmentId,
                kind: prepared.ref.kind,
                sizeBytes: prepared.ref.sizeBytes,
              })
            );

            return prepared;
          })
        );
      });

      return AttachmentIntake.of({ ingest });
    })
  );
}
