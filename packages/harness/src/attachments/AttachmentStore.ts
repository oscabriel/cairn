import { createHash } from "node:crypto";
import path from "node:path";

import type { AttachmentId } from "@cairn/domain/Ids";
import {
  Context,
  Effect,
  FileSystem,
  Layer,
  Option,
  Predicate,
  Random,
  Schema,
  Stream,
} from "effect";

import { PARTIAL_TTL_MILLIS } from "./Limits.ts";

export const AttachmentVariant = Schema.Literals([
  "original",
  "prepared",
  "text",
]);

export type AttachmentVariant = typeof AttachmentVariant.Type;

export interface ReceivedUpload {
  readonly bytes: Uint8Array;
  readonly sha256: string;
  readonly sizeBytes: number;
}

export class AttachmentStoreError extends Schema.TaggedError<AttachmentStoreError>()(
  "AttachmentStoreError",
  {
    message: Schema.String,
    operation: Schema.String,
    cause: Schema.Defect(),
  }
) {}

export class UploadBodyMismatch extends Schema.TaggedError<UploadBodyMismatch>()(
  "UploadBodyMismatch",
  {
    message: Schema.String,
    reason: Schema.Literals(["short", "long", "interrupted"]),
  }
) {}

export class UploadAlreadyReceived extends Schema.TaggedError<UploadAlreadyReceived>()(
  "UploadAlreadyReceived",
  {
    message: Schema.String,
    attachmentId: Schema.String,
  }
) {}

export const FILE_MODE = 0o600;

export const DIRECTORY_MODE = 0o700;

export const PARTS_DIRECTORY = ".tmp";

const SUFFIX: Readonly<Record<AttachmentVariant, string>> = {
  original: "",
  prepared: ".prepared",
  text: ".txt",
};

const scratchSuffix = Effect.map(
  Random.nextIntBetween(0, Number.MAX_SAFE_INTEGER),
  (value) => value.toString(36)
);

const storeFailure =
  (operation: string, what: string) =>
  (cause: unknown): AttachmentStoreError =>
    new AttachmentStoreError({
      message: `AttachmentStore could not ${what}. Retry; nothing half-written was kept.`,
      operation,
      cause,
    });

const modifiedBefore = (info: FileSystem.File.Info, cutoffMillis: number) =>
  Option.exists(info.mtime, (mtime) => mtime.getTime() < cutoffMillis);

const isAlreadyExists = (error: {
  readonly reason: { readonly _tag: string };
}) => Predicate.isTagged(error.reason, "AlreadyExists");

const alreadyReceived = (id: AttachmentId) =>
  new UploadAlreadyReceived({
    message: `AttachmentStore already received attachment ${id}; an upload URL works once. Ask for a new upload URL to send the file again.`,
    attachmentId: id,
  });

export class AttachmentStore extends Context.Service<
  AttachmentStore,
  {
    readonly directory: string;
    pathOf(id: AttachmentId, variant: AttachmentVariant): string;
    receive<E>(
      id: AttachmentId,
      sizeBytes: number,
      body: Stream.Stream<Uint8Array, E>
    ): Effect.Effect<
      ReceivedUpload,
      UploadAlreadyReceived | UploadBodyMismatch | AttachmentStoreError
    >;
    write(
      id: AttachmentId,
      variant: "prepared" | "text",
      bytes: Uint8Array
    ): Effect.Effect<void, AttachmentStoreError>;
    read(
      id: AttachmentId,
      variant: AttachmentVariant
    ): Effect.Effect<Option.Option<Uint8Array>, AttachmentStoreError>;
    has(
      id: AttachmentId,
      variant: AttachmentVariant
    ): Effect.Effect<boolean, AttachmentStoreError>;
    remove(id: AttachmentId): Effect.Effect<void>;
    sweepPartials(
      nowMillis: number
    ): Effect.Effect<number, AttachmentStoreError>;
    storedBefore(
      cutoffMillis: number
    ): Effect.Effect<ReadonlyArray<string>, AttachmentStoreError>;
  }
>()("cairn/harness/attachments/AttachmentStore") {
  static readonly layerAt = (directory: string) =>
    Layer.effect(
      AttachmentStore,
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const parts = path.join(directory, PARTS_DIRECTORY);
        const inFlight = new Set<string>();

        yield* fs
          .makeDirectory(parts, { recursive: true, mode: DIRECTORY_MODE })
          .pipe(
            Effect.mapError(
              storeFailure(
                "AttachmentStore.open",
                `create its folder ${directory}; check that the brain may write there`
              )
            )
          );

        const pathOf = (id: AttachmentId, variant: AttachmentVariant) =>
          path.join(directory, `${id}${SUFFIX[variant]}`);

        const removeQuietly = (file: string) =>
          fs.remove(file, { force: true }).pipe(Effect.ignore);

        const writeBody = Effect.fnUntraced(function* (
          id: AttachmentId,
          sizeBytes: number,
          body: Stream.Stream<Uint8Array, UploadBodyMismatch>
        ) {
          const part = path.join(parts, `${id}.${yield* scratchSuffix}.part`);
          const hash = createHash("sha256");
          const chunks: Array<Uint8Array> = [];
          let received = 0;

          const counted = body.pipe(
            Stream.mapEffect((chunk) => {
              received += chunk.length;

              if (received > sizeBytes) {
                return Effect.fail(
                  new UploadBodyMismatch({
                    message: `AttachmentStore refused attachment ${id}: the body is longer than the ${String(sizeBytes)} bytes its upload URL was signed for. Ask for a URL with the file's real size.`,
                    reason: "long",
                  })
                );
              }

              hash.update(chunk);
              chunks.push(chunk);

              return Effect.succeed(chunk);
            })
          );

          return yield* Effect.gen(function* () {
            yield* Stream.run(
              counted,
              fs.sink(part, { flag: "wx", mode: FILE_MODE })
            ).pipe(
              Effect.catchTag("PlatformError", (cause) =>
                Effect.fail(
                  storeFailure(
                    "AttachmentStore.receive",
                    `write attachment ${id}`
                  )(cause)
                )
              )
            );

            if (received !== sizeBytes) {
              return yield* new UploadBodyMismatch({
                message: `AttachmentStore refused attachment ${id}: the body is ${String(received)} bytes, not the ${String(sizeBytes)} its upload URL was signed for. Ask for a new URL and send the whole file.`,
                reason: "short",
              });
            }

            yield* fs
              .link(part, pathOf(id, "original"))
              .pipe(
                Effect.mapError(
                  (cause): UploadAlreadyReceived | AttachmentStoreError =>
                    isAlreadyExists(cause)
                      ? alreadyReceived(id)
                      : storeFailure(
                          "AttachmentStore.receive",
                          `place attachment ${id}`
                        )(cause)
                )
              );

            return {
              bytes: Buffer.concat(chunks, received),
              sha256: hash.digest("hex"),
              sizeBytes: received,
            } satisfies ReceivedUpload;
          }).pipe(Effect.ensuring(removeQuietly(part)));
        });

        const receive = Effect.fn("AttachmentStore.receive")(function* <E>(
          id: AttachmentId,
          sizeBytes: number,
          body: Stream.Stream<Uint8Array, E>
        ) {
          const placed = yield* fs
            .exists(pathOf(id, "original"))
            .pipe(
              Effect.mapError(
                storeFailure(
                  "AttachmentStore.receive",
                  `look up attachment ${id}`
                )
              )
            );

          if (placed || inFlight.has(id)) {
            return yield* alreadyReceived(id);
          }

          inFlight.add(id);

          const interrupted = new UploadBodyMismatch({
            message: `AttachmentStore stopped receiving attachment ${id}: the upload broke off. Ask for a new upload URL and send the file again.`,
            reason: "interrupted",
          });

          return yield* writeBody(
            id,
            sizeBytes,
            Stream.mapError(body, () => interrupted)
          ).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                inFlight.delete(id);
              })
            )
          );
        });

        const write = Effect.fn("AttachmentStore.write")(function* (
          id: AttachmentId,
          variant: "prepared" | "text",
          bytes: Uint8Array
        ) {
          const scratch = path.join(
            parts,
            `${id}.${yield* scratchSuffix}${SUFFIX[variant]}`
          );

          yield* Effect.gen(function* () {
            yield* fs.writeFile(scratch, bytes, { mode: FILE_MODE });
            yield* fs.rename(scratch, pathOf(id, variant));
          }).pipe(
            Effect.ensuring(removeQuietly(scratch)),
            Effect.mapError(
              storeFailure(
                "AttachmentStore.write",
                `write the ${variant} file of attachment ${id}`
              )
            )
          );
        });

        const has = Effect.fn("AttachmentStore.has")(function* (
          id: AttachmentId,
          variant: AttachmentVariant
        ) {
          return yield* fs
            .exists(pathOf(id, variant))
            .pipe(
              Effect.mapError(
                storeFailure(
                  "AttachmentStore.has",
                  `look up the ${variant} file of attachment ${id}`
                )
              )
            );
        });

        const read = Effect.fn("AttachmentStore.read")(function* (
          id: AttachmentId,
          variant: AttachmentVariant
        ) {
          if (!(yield* has(id, variant))) {
            return Option.none<Uint8Array>();
          }

          return Option.some(
            yield* fs
              .readFile(pathOf(id, variant))
              .pipe(
                Effect.mapError(
                  storeFailure(
                    "AttachmentStore.read",
                    `read the ${variant} file of attachment ${id}`
                  )
                )
              )
          );
        });

        const remove = Effect.fn("AttachmentStore.remove")(function* (
          id: AttachmentId
        ) {
          yield* Effect.forEach(
            AttachmentVariant.literals,
            (variant) => removeQuietly(pathOf(id, variant)),
            { discard: true }
          );
        });

        const sweepPartials = Effect.fn("AttachmentStore.sweepPartials")(
          function* (nowMillis: number) {
            const cutoff = nowMillis - PARTIAL_TTL_MILLIS;
            let removed = 0;

            for (const entry of yield* fs.readDirectory(parts)) {
              const file = path.join(parts, entry);
              const info = yield* fs.stat(file);

              if (modifiedBefore(info, cutoff)) {
                yield* removeQuietly(file);
                removed += 1;
              }
            }

            return removed;
          },
          Effect.mapError(
            storeFailure(
              "AttachmentStore.sweepPartials",
              "sweep partial uploads"
            )
          )
        );

        const storedBefore = Effect.fn("AttachmentStore.storedBefore")(
          function* (cutoffMillis: number) {
            const found: Array<string> = [];

            for (const entry of yield* fs.readDirectory(directory)) {
              if (entry.startsWith(".") || entry.includes(".")) {
                continue;
              }

              const info = yield* fs.stat(path.join(directory, entry));

              if (info.type === "File" && modifiedBefore(info, cutoffMillis)) {
                found.push(entry);
              }
            }

            return found;
          },
          Effect.mapError(
            storeFailure(
              "AttachmentStore.storedBefore",
              "list stored attachments"
            )
          )
        );

        return AttachmentStore.of({
          directory,
          pathOf,
          receive,
          write,
          read,
          has,
          remove,
          sweepPartials,
          storedBefore,
        });
      })
    );
}
