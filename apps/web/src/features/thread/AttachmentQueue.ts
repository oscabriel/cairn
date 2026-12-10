import { BrainId } from "@cairn/domain/Ids";
import { MimeType, PreparedAttachment } from "@cairn/domain/Types";
import {
  Context,
  Duration,
  Effect,
  Layer,
  Option,
  Queue,
  Schema,
  Semaphore,
  Stream,
} from "effect";
import { Command } from "effect/ui";

import { BrainAccess } from "../../queries/BrainAccess.ts";
import { BrainHttp } from "../../queries/BrainHttp.ts";
import type { BrainRequestFailed } from "../../queries/BrainHttp.ts";
import { Refusal } from "../../queries/BrainWire.ts";
import {
  ConnectionSupervisor,
  isLive,
} from "../../queries/ConnectionSupervisor.ts";
import type { Connections } from "../../queries/ConnectionSupervisor.ts";
import {
  AttachmentRefused,
  fitAttachment,
  formatBytes,
  isImageType,
  OCTET_STREAM,
} from "./ImageFit.ts";

export const UPLOADS_PER_BRAIN = 3;

export const UPLOAD_TIMEOUT = Duration.minutes(5);

export const PROGRESS_STEP = 0.02;

export const StagedFile = Schema.Struct({
  name: Schema.String,
  mimeType: Schema.String,
  sizeBytes: Schema.Finite,
  image: Schema.Boolean,
});

export type StagedFile = typeof StagedFile.Type;

export const UploadStep = Schema.Union([
  Schema.TaggedStruct("Progressed", { fraction: Schema.Finite }),
  Schema.TaggedStruct("Uploaded", { attachment: PreparedAttachment }),
]);

export type UploadStep = typeof UploadStep.Type;

export interface UploadRequest {
  readonly url: string;
  readonly body: Blob;
  readonly onProgress: (fraction: number) => void;
}

export interface UploadReply {
  readonly status: number;
  readonly text: string;
}

export class UploadTransportFailed extends Schema.TaggedError<UploadTransportFailed>()(
  "UploadTransportFailed",
  {}
) {}

const xhrUpload = (request: UploadRequest) =>
  Effect.callback<UploadReply, UploadTransportFailed>((resume) => {
    const xhr = new XMLHttpRequest();

    xhr.open("POST", request.url);
    xhr.setRequestHeader("content-type", OCTET_STREAM);
    xhr.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable && event.total > 0) {
        request.onProgress(event.loaded / event.total);
      }
    });
    xhr.addEventListener("load", () => {
      resume(Effect.succeed({ status: xhr.status, text: xhr.responseText }));
    });
    xhr.addEventListener("error", () => {
      resume(Effect.fail(new UploadTransportFailed()));
    });
    xhr.send(request.body);

    return Effect.sync(() => {
      xhr.abort();
    });
  });

export const UploadTransport = Context.Reference<
  (request: UploadRequest) => Effect.Effect<UploadReply, UploadTransportFailed>
>("cairn/web/features/thread/AttachmentQueue/UploadTransport", {
  defaultValue: () => xhrUpload,
});

const decodePrepared = Schema.decodeUnknownOption(
  Schema.fromJsonString(PreparedAttachment)
);

const decodeRefusal = Schema.decodeUnknownOption(
  Schema.fromJsonString(Refusal)
);

const decodeMimeType = Schema.decodeUnknownOption(MimeType);

const KEPT_REFUSALS: ReadonlySet<string> = new Set([
  "unsupported_type",
  "too_large",
  "bad_request",
]);

const refusedBy = (fileName: string, reply: UploadReply) => {
  const refusal = decodeRefusal(reply.text);
  const code = Option.getOrElse(
    Option.map(refusal, (shown) => shown.code),
    () => ""
  );
  const said = Option.flatMap(refusal, (shown) =>
    Option.fromUndefinedOr(shown.message)
  );

  return new AttachmentRefused({
    fileName,
    message: Option.getOrElse(
      said,
      () =>
        `The brain did not take ${fileName} (status ${String(reply.status)}). Retry it.`
    ),
    retryable: !KEPT_REFUSALS.has(code),
  });
};

const addressRefused = (fileName: string, failed: BrainRequestFailed) =>
  new AttachmentRefused({
    fileName,
    message: Option.getOrElse(failed.detail, () =>
      failed.reason === "unreachable"
        ? `The brain could not be reached to upload ${fileName}. Retry it.`
        : `The brain did not give an upload address for ${fileName} (${failed.reason}). Retry it.`
    ),
    retryable: !Option.exists(failed.status, (status) =>
      [400, 413, 415].includes(status)
    ),
  });

interface Held {
  readonly file: File;
  readonly preview: Option.Option<string>;
}

const liveIn = (connections: Connections, brainId: BrainId): boolean =>
  Option.exists(Option.fromUndefinedOr(connections.get(brainId)), isLive);

const cameBack = (
  was: Option.Option<boolean>,
  live: boolean
): readonly [Option.Option<boolean>, ReadonlyArray<void>] => [
  Option.some(live),
  live && Option.contains(was, false) ? [undefined] : [],
];

export class AttachmentQueue extends Context.Service<
  AttachmentQueue,
  {
    stage(
      localId: string,
      file: File
    ): Effect.Effect<StagedFile, AttachmentRefused>;
    upload(
      brainId: BrainId,
      localId: string
    ): Stream.Stream<UploadStep, AttachmentRefused>;
    previewOf(localId: string): Effect.Effect<Option.Option<string>>;
    release(localIds: ReadonlyArray<string>): Effect.Effect<void>;
    cameLive(brainId: BrainId): Stream.Stream<void>;
  }
>()("cairn/web/features/thread/AttachmentQueue") {
  static readonly layerNoDeps = Layer.effect(
    AttachmentQueue,
    Effect.gen(function* () {
      const access = yield* BrainAccess;
      const http = yield* BrainHttp;
      const supervisor = yield* ConnectionSupervisor;
      const held = new Map<string, Held>();
      const lanes = new Map<BrainId, Semaphore.Semaphore>();

      const forget = (localId: string) => {
        const found = held.get(localId);

        if (found !== undefined && Option.isSome(found.preview)) {
          URL.revokeObjectURL(found.preview.value);
        }

        held.delete(localId);
      };

      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          for (const localId of held.keys()) {
            forget(localId);
          }
        })
      );

      const laneOf = (brainId: BrainId): Semaphore.Semaphore => {
        const known = lanes.get(brainId);

        if (known !== undefined) {
          return known;
        }

        const made = Semaphore.makeUnsafe(UPLOADS_PER_BRAIN);

        lanes.set(brainId, made);

        return made;
      };

      const stage = Effect.fn("AttachmentQueue.stage")(function* (
        localId: string,
        file: File
      ) {
        const fitted = yield* fitAttachment(file);
        const image = isImageType(fitted.type);

        forget(localId);
        held.set(localId, {
          file: fitted,
          preview: image
            ? Option.some(URL.createObjectURL(fitted))
            : Option.none(),
        });

        return {
          name: fitted.name,
          mimeType: Option.getOrElse(
            decodeMimeType(fitted.type),
            () => OCTET_STREAM
          ),
          sizeBytes: fitted.size,
          image,
        };
      });

      const send = Effect.fnUntraced(function* (
        brainId: BrainId,
        file: File,
        onProgress: (fraction: number) => void
      ) {
        const transport = yield* UploadTransport;
        const target = yield* access.targetOf(brainId).pipe(
          Effect.mapError(
            () =>
              new AttachmentRefused({
                fileName: file.name,
                message: `The brain is not connected, so ${file.name} did not upload. Retry it once it is back.`,
                retryable: true,
              })
          )
        );
        const address = yield* http
          .createUploadUrl(target, {
            name: file.name,
            mimeType: Option.getOrElse(
              decodeMimeType(file.type),
              () => OCTET_STREAM
            ),
            sizeBytes: file.size,
          })
          .pipe(Effect.mapError((failed) => addressRefused(file.name, failed)));
        const reply = yield* transport({
          url: `${target.baseUrl}${address.uploadPath}`,
          body: file,
          onProgress,
        }).pipe(
          Effect.mapError(
            () =>
              new AttachmentRefused({
                fileName: file.name,
                message: `The connection dropped while ${file.name} uploaded. Retry it.`,
                retryable: true,
              })
          )
        );

        if (reply.status !== 200) {
          return yield* refusedBy(file.name, reply);
        }

        return yield* Effect.fromOption(decodePrepared(reply.text)).pipe(
          Effect.mapError(
            () =>
              new AttachmentRefused({
                fileName: file.name,
                message: `The brain stored ${file.name} but its answer was not understood. Remove it and attach it again.`,
                retryable: false,
              })
          )
        );
      });

      const upload = (brainId: BrainId, localId: string) =>
        Stream.callback<UploadStep, AttachmentRefused>((queue) =>
          Effect.gen(function* () {
            const found = held.get(localId);

            if (found === undefined) {
              return yield* new AttachmentRefused({
                fileName: localId,
                message:
                  "This file is no longer held by the page. Remove it and attach it again.",
                retryable: false,
              });
            }

            let reported = 0;
            const onProgress = (fraction: number) => {
              if (fraction - reported >= PROGRESS_STEP || fraction >= 1) {
                reported = fraction;
                Queue.offerUnsafe(queue, { _tag: "Progressed", fraction });
              }
            };
            const attachment = yield* laneOf(brainId)
              .withPermit(send(brainId, found.file, onProgress))
              .pipe(
                Effect.timeoutOrElse({
                  duration: UPLOAD_TIMEOUT,
                  orElse: () =>
                    Effect.fail(
                      new AttachmentRefused({
                        fileName: found.file.name,
                        message: `${found.file.name} (${formatBytes(found.file.size)}) took more than five minutes to upload. Retry it.`,
                        retryable: true,
                      })
                    ),
                })
              );

            yield* Queue.offer(queue, { _tag: "Uploaded", attachment });
            return yield* Queue.end(queue);
          })
        );

      const previewOf = (localId: string) =>
        Effect.sync(() =>
          Option.flatMap(
            Option.fromUndefinedOr(held.get(localId)),
            (found) => found.preview
          )
        );

      const release = (localIds: ReadonlyArray<string>) =>
        Effect.sync(() => {
          for (const localId of localIds) {
            forget(localId);
          }
        });

      const cameLive = (brainId: BrainId) =>
        supervisor.changes.pipe(
          Stream.map((connections) => liveIn(connections, brainId)),
          Stream.mapAccum(() => Option.none<boolean>(), cameBack)
        );

      return AttachmentQueue.of({
        stage,
        upload,
        previewOf,
        release,
        cameLive,
      });
    })
  );
}

export class StageAttachment extends Command.Service<StageAttachment>()(
  "cairn/web/StageAttachment",
  {
    args: { localId: Schema.String, file: Schema.instanceOf(File) },
    success: StagedFile,
    error: AttachmentRefused,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const queue = yield* AttachmentQueue;

      return ({ localId, file }) => queue.stage(localId, file);
    })
  );
}

export class UploadAttachment extends Command.Service<UploadAttachment>()(
  "cairn/web/UploadAttachment",
  {
    args: { brainId: BrainId, localId: Schema.String },
    success: UploadStep,
    error: AttachmentRefused,
    stream: true,
    mode: "switch",
    group: ["localId"],
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const queue = yield* AttachmentQueue;

      return ({ brainId, localId }) => queue.upload(brainId, localId);
    })
  );
}

export class ReleaseAttachments extends Command.Service<ReleaseAttachments>()(
  "cairn/web/ReleaseAttachments",
  { args: { localIds: Schema.Array(Schema.String) } }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const queue = yield* AttachmentQueue;

      return ({ localIds }) => queue.release(localIds);
    })
  );
}
