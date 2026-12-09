import { Worker } from "node:worker_threads";

import {
  Context,
  Duration,
  Effect,
  flow,
  Layer,
  Predicate,
  Schema,
} from "effect";

import { ExtractAnswer } from "./ExtractJob.ts";
import type { Extracted, ExtractJob } from "./ExtractJob.ts";
import {
  MAX_DOCX_UNCOMPRESSED_BYTES,
  MAX_EXTRACT_CHARS,
  MAX_EXTRACT_PAGES,
} from "./Limits.ts";

export class ExtractTimeout extends Context.Reference<Duration.Duration>(
  "cairn/harness/attachments/TextExtract/ExtractTimeout",
  { defaultValue: () => Duration.seconds(15) }
) {}

const WORKER_HEAP_MB = 512;

const WORKER_URL = new URL("ExtractWorker.ts", import.meta.url);

export class ExtractError extends Schema.TaggedError<ExtractError>()(
  "ExtractError",
  {
    message: Schema.String,
    reason: Schema.Literals(["timeout", "too_large", "unreadable", "crashed"]),
    cause: Schema.optional(Schema.Defect()),
  }
) {}

const decodeAnswer = Schema.decodeUnknownEffect(ExtractAnswer);

const garbled = (cause: Schema.SchemaError) =>
  new ExtractError({
    message:
      "TextExtract's worker answered something it does not understand. Report this; attach the document again meanwhile.",
    reason: "crashed",
    cause,
  });

const runWorker = (job: ExtractJob) =>
  Effect.acquireUseRelease(
    Effect.sync(
      () =>
        new Worker(WORKER_URL, {
          workerData: job,
          resourceLimits: { maxOldGenerationSizeMb: WORKER_HEAP_MB },
        })
    ),
    (worker) =>
      Effect.callback<ExtractAnswer, ExtractError>((resume) => {
        worker.once(
          "message",
          flow(decodeAnswer, Effect.mapError(garbled), resume)
        );
        worker.once("error", (cause) => {
          resume(
            Effect.fail(
              new ExtractError({
                message:
                  "TextExtract's worker failed while reading the document; it may be too large or damaged. Attach a smaller file or a PDF of it.",
                reason: "crashed",
                cause,
              })
            )
          );
        });
        worker.once("exit", (code) => {
          resume(
            Effect.fail(
              new ExtractError({
                message: `TextExtract's worker exited (code ${String(code)}) without an answer. Attach the document again, or a smaller one.`,
                reason: "crashed",
              })
            )
          );
        });
      }),
    (worker) => Effect.promise(async () => await worker.terminate())
  );

export class TextExtract extends Context.Service<
  TextExtract,
  {
    extract(
      kind: "pdf" | "docx",
      bytes: Uint8Array
    ): Effect.Effect<Extracted, ExtractError>;
  }
>()("cairn/harness/attachments/TextExtract") {
  static readonly layer = Layer.succeed(
    TextExtract,
    TextExtract.of({
      extract: Effect.fn("TextExtract.extract")(function* (
        kind: "pdf" | "docx",
        bytes: Uint8Array
      ) {
        const timeout = yield* ExtractTimeout;

        const answer = yield* runWorker({
          kind,
          bytes,
          maxPages: MAX_EXTRACT_PAGES,
          maxChars: MAX_EXTRACT_CHARS,
          maxDocxBytes: MAX_DOCX_UNCOMPRESSED_BYTES,
        }).pipe(
          Effect.timeoutOrElse({
            duration: timeout,
            orElse: () =>
              Effect.fail(
                new ExtractError({
                  message: `TextExtract stopped reading the document after ${Duration.format(timeout)}. Attach a smaller document, or a PDF with fewer pages.`,
                  reason: "timeout",
                })
              ),
          })
        );

        if (Predicate.isTagged(answer, "ExtractRefused")) {
          return yield* new ExtractError({
            message: answer.message,
            reason: answer.reason,
          });
        }

        return answer;
      }),
    })
  );
}
