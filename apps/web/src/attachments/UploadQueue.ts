import { AttachmentRef } from "@cairn/protocol/Attachments";
import { Effect, Option, Queue, Schema, Stream } from "effect";

import type { CallFailure } from "../connection/Failure.ts";
import { failureMessage, isRetryable } from "../connection/Failure.ts";

export const MAX_CONCURRENT_UPLOADS = 3;

const UPLOAD_TIMEOUT_MS = 5 * 60_000;

export class UploadFailed extends Schema.TaggedError<UploadFailed>()(
  "UploadFailed",
  {
    message: Schema.String,
    retryable: Schema.Boolean,
  }
) {}

export interface UploadProgress {
  readonly localId: string;
  readonly progress: number;
}

type ProgressListener = (report: UploadProgress) => void;

const progressListeners = new Set<ProgressListener>();

const reportProgress = (report: UploadProgress) => {
  for (const listener of progressListeners) {
    listener(report);
  }
};

const offerTo =
  (queue: Queue.Enqueue<UploadProgress>): ProgressListener =>
  (report) => {
    Queue.offerUnsafe(queue, report);
  };

export const uploadProgress: Stream.Stream<UploadProgress> = Stream.callback(
  (queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const listener = offerTo(queue);

        progressListeners.add(listener);

        return listener;
      }),
      (listener) =>
        Effect.sync(() => {
          progressListeners.delete(listener);
        })
    )
);

const RefJson = Schema.fromJsonString(Schema.toCodecJson(AttachmentRef));

const decodeRef = Schema.decodeUnknownEffect(RefJson);

const ErrorBody = Schema.fromJsonString(
  Schema.Struct({
    message: Schema.String,
    reason: Schema.optionalKey(Schema.NullOr(Schema.String)),
  })
);

const decodeErrorBody = Schema.decodeUnknownOption(ErrorBody);

export const isRetryableAnswer = (
  status: number,
  reason: Option.Option<string>
) =>
  (status === 400 && Option.contains(reason, "expired")) ||
  status === 401 ||
  status === 403 ||
  status === 404 ||
  status === 408 ||
  status === 409 ||
  status === 410 ||
  status === 429 ||
  status >= 500;

interface RawAnswer {
  readonly status: number;
  readonly body: string;
}

const post = (input: {
  readonly localId: string;
  readonly uploadPath: string;
  readonly file: Blob;
  readonly mimeType: string;
}): Effect.Effect<RawAnswer, UploadFailed> =>
  Effect.callback<RawAnswer, UploadFailed>((resume) => {
    const xhr = new XMLHttpRequest();
    let lastPercent = -1;

    const fail = (message: string) => {
      resume(Effect.fail(new UploadFailed({ message, retryable: true })));
    };

    xhr.open("POST", input.uploadPath, true);
    xhr.timeout = UPLOAD_TIMEOUT_MS;
    xhr.setRequestHeader("Content-Type", input.mimeType);
    xhr.upload.addEventListener("progress", (event) => {
      if (!event.lengthComputable || event.total <= 0) {
        return;
      }

      const percent = Math.floor((event.loaded / event.total) * 100);

      if (percent !== lastPercent) {
        lastPercent = percent;
        reportProgress({ localId: input.localId, progress: percent / 100 });
      }
    });
    xhr.addEventListener("load", () => {
      resume(Effect.succeed({ status: xhr.status, body: xhr.responseText }));
    });
    xhr.addEventListener("error", () => {
      fail("The upload failed: the connection dropped.");
    });
    xhr.addEventListener("timeout", () => {
      fail("The upload timed out.");
    });
    xhr.send(input.file);

    return Effect.sync(() => {
      xhr.abort();
    });
  });

export const sendBytes = (input: {
  readonly localId: string;
  readonly uploadPath: string;
  readonly file: Blob;
  readonly mimeType: string;
}): Effect.Effect<AttachmentRef, UploadFailed> =>
  Effect.gen(function* () {
    const answer = yield* post(input);

    if (answer.status !== 200) {
      const body = decodeErrorBody(answer.body);

      const message = Option.match(body, {
        onNone: () => `The upload was refused (HTTP ${answer.status}).`,
        onSome: (found) => found.message,
      });

      return yield* new UploadFailed({
        message,
        retryable: isRetryableAnswer(
          answer.status,
          Option.flatMap(body, (found) => Option.fromNullishOr(found.reason))
        ),
      });
    }

    return yield* decodeRef(answer.body).pipe(
      Effect.mapError(
        () =>
          new UploadFailed({
            message: "The brain's answer to the upload could not be read.",
            retryable: true,
          })
      )
    );
  });

export const rpcFailure = (failure: CallFailure): UploadFailed =>
  new UploadFailed({
    message: failureMessage(
      failure,
      `The upload could not start (${failure._tag}).`
    ),
    retryable: isRetryable(failure),
  });
