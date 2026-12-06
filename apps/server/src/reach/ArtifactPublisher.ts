import { createHash } from "node:crypto";
import path from "node:path";

import type { ThreadId } from "@cairn/protocol/Ids";
import { ArtifactRow, MAX_ARTIFACT_BYTES } from "@cairn/protocol/Reach";
import type { ArtifactKind } from "@cairn/protocol/Reach";
import { NodeServices } from "@effect/platform-node";
import {
  Clock,
  Context,
  DateTime,
  Effect,
  FileSystem,
  Layer,
  Option,
  Predicate,
  Schema,
} from "effect";
import { SqlClient } from "effect/sql";

import { ArtifactFaults } from "./ArtifactFaults.ts";
import { checkPublish, PorchClient } from "./PorchClient.ts";
import type { PorchError } from "./PorchClient.ts";

export interface PublishInput {
  readonly threadId: ThreadId;
  readonly source: string;
  readonly project: string;
}

export interface Published {
  readonly row: ArtifactRow;
  readonly changed: boolean;
}

export class ArtifactPublishError extends Schema.TaggedError<ArtifactPublishError>()(
  "ArtifactPublishError",
  {
    message: Schema.String,
    reason: Schema.Literals([
      "taken",
      "unmanaged",
      "too-large",
      "source",
      "store",
    ]),
    project: Schema.String,
    artifactName: Schema.String,
    retryable: Schema.Boolean,
    cause: Schema.optional(Schema.Defect()),
  }
) {}

const StoredRow = Schema.Struct({
  id: Schema.String,
  thread_id: Schema.String,
  project_slug: Schema.String,
  name: Schema.String,
  kind: Schema.NullOr(Schema.Literals(["file", "folder"])),
  url: Schema.NullOr(Schema.String),
  hash: Schema.NullOr(Schema.String),
  bytes: Schema.NullOr(Schema.Int),
  claimed_at: Schema.Int,
  published_at: Schema.NullOr(Schema.Int),
  updated_at: Schema.Int,
  revoked_at: Schema.NullOr(Schema.Int),
});

type StoredRow = typeof StoredRow.Type;

const decodeStoredRows = Schema.decodeUnknownEffect(Schema.Array(StoredRow));

const decodeRow = Schema.decodeUnknownEffect(Schema.toType(ArtifactRow));

export const artifactIdOf = (project: string, name: string) =>
  `art_${createHash("sha256").update(`${project}/${name}`).digest("hex").slice(0, 32)}`;

const rowOf = (stored: StoredRow) =>
  decodeRow({
    id: stored.id,
    threadId: stored.thread_id,
    projectSlug: stored.project_slug,
    name: stored.name,
    kind: stored.kind,
    url: stored.url,
    hash: stored.hash,
    bytes: stored.bytes,
    publishedAt: DateTime.makeUnsafe(stored.published_at ?? stored.claimed_at),
    updatedAt: DateTime.makeUnsafe(stored.updated_at),
    revokedAt: Option.map(Option.fromNullOr(stored.revoked_at), (at) =>
      DateTime.makeUnsafe(at)
    ),
  });

const releasesClaim = (error: PorchError) =>
  Option.isSome(error.porchCode) || error.reason === "bad-input";

const measure = (fs: FileSystem.FileSystem, source: string) =>
  Effect.gen(function* () {
    const info = yield* fs.stat(source);

    if (info.type !== "Directory") {
      const kind: ArtifactKind = "file";

      return { kind, bytes: Number(info.size) };
    }

    let bytes = 0;

    for (const entry of yield* fs.readDirectory(source, { recursive: true })) {
      const child = yield* fs.stat(path.join(source, entry));

      if (child.type === "File") {
        bytes += Number(child.size);
      }
    }

    const kind: ArtifactKind = "folder";

    return { kind, bytes };
  });

const contentsOf = (fs: FileSystem.FileSystem, root: string) =>
  Effect.gen(function* () {
    const info = yield* fs.stat(root);
    const files = new Map<string, string>();

    const digest = (file: string) =>
      Effect.map(fs.readFile(file), (bytes) =>
        createHash("sha256").update(bytes).digest("hex")
      );

    if (info.type !== "Directory") {
      files.set("", yield* digest(root));

      return files;
    }

    for (const entry of yield* fs.readDirectory(root, { recursive: true })) {
      const child = path.join(root, entry);

      if ((yield* fs.stat(child)).type === "File") {
        files.set(entry, yield* digest(child));
      }
    }

    return files;
  });

const isCopyOf = (fs: FileSystem.FileSystem, source: string, target: string) =>
  Effect.gen(function* () {
    const want = yield* contentsOf(fs, source);
    const have = yield* contentsOf(fs, target);

    return (
      want.size === have.size &&
      [...want].every(([file, hash]) => have.get(file) === hash)
    );
  }).pipe(Effect.orElseSucceed(() => false));

export class ArtifactPublisher extends Context.Service<
  ArtifactPublisher,
  {
    publish(
      input: PublishInput
    ): Effect.Effect<Published, ArtifactPublishError | PorchError>;
  }
>()("cairn/server/reach/ArtifactPublisher") {
  static readonly layerNoDeps = Layer.effect(
    ArtifactPublisher,
    Effect.gen(function* () {
      const porch = yield* PorchClient;
      const sql = yield* SqlClient.SqlClient;
      const fs = yield* FileSystem.FileSystem;
      const faults = yield* ArtifactFaults;

      const publish = Effect.fn("ArtifactPublisher.publish")(function* (
        input: PublishInput
      ) {
        const name = path.basename(input.source);
        const { project } = input;

        const refuse = (
          reason: ArtifactPublishError["reason"],
          message: string,
          cause: Option.Option<Error>
        ) =>
          new ArtifactPublishError({
            message,
            reason,
            project,
            artifactName: name,
            retryable: reason === "store",
            cause: Option.getOrUndefined(cause),
          });

        const storeFailure = (cause: Error) =>
          refuse(
            "store",
            `ArtifactPublisher could not read or write the artifacts row for ${project}/${name}: ${cause.message}. The publish is safe to retry.`,
            Option.some(cause)
          );

        const badInput = checkPublish(input.source, project);

        if (Option.isSome(badInput)) {
          return yield* badInput.value;
        }

        const measured = yield* measure(fs, input.source).pipe(
          Effect.mapError((cause) =>
            refuse(
              "source",
              `ArtifactPublisher could not read ${input.source}: ${cause.message}. Check the path and publish again.`,
              Option.some(cause)
            )
          )
        );

        if (measured.bytes > MAX_ARTIFACT_BYTES) {
          return yield* refuse(
            "too-large",
            `${input.source} is ${String(measured.bytes)} bytes, over the ${String(MAX_ARTIFACT_BYTES)}-byte artifact limit. Publish something smaller.`,
            Option.none()
          );
        }

        const machine = yield* porch.machine;
        const target = path.join(machine.artifacts, project, name);
        const id = artifactIdOf(project, name);

        const readRow =
          sql`SELECT * FROM artifacts WHERE project_slug = ${project} AND name = ${name}`.pipe(
            Effect.flatMap(decodeStoredRows),
            Effect.map((rows) => Option.fromNullishOr(rows[0]))
          );

        const held = yield* readRow.pipe(
          Effect.catchTags({
            SqlError: (cause) => Effect.fail(storeFailure(cause)),
            SchemaError: (cause) => Effect.fail(storeFailure(cause)),
          })
        );

        if (Option.isSome(held) && held.value.thread_id !== input.threadId) {
          return yield* refuse(
            "taken",
            `Another thread already published ${project}/${name}. Publish under another name.`,
            Option.none()
          );
        }

        const unmanaged = refuse(
          "unmanaged",
          `${project}/${name} already exists in the artifacts folder and Cairn did not publish it, so publishing would overwrite it. Publish under another name.`,
          Option.none()
        );

        const exists = yield* fs
          .exists(target)
          .pipe(Effect.orElseSucceed(() => true));

        if (exists) {
          const published = Option.isSome(held) && held.value.hash !== null;

          const ours = Option.isSome(held) && held.value.revoked_at === null;

          if (
            !ours ||
            (!published && !(yield* isCopyOf(fs, input.source, target)))
          ) {
            return yield* unmanaged;
          }
        }

        const now = yield* Clock.currentTimeMillis;
        let fresh = Option.isNone(held);

        if (fresh) {
          const raced = yield* sql`
            INSERT INTO artifacts (id, thread_id, project_slug, name, claimed_at, updated_at)
            VALUES (${id}, ${input.threadId}, ${project}, ${name}, ${now}, ${now})
          `.pipe(
            Effect.as(false),
            Effect.catchTag("SqlError", (cause) =>
              Predicate.isTagged(cause.reason, "UniqueViolation")
                ? Effect.succeed(true)
                : Effect.fail(storeFailure(cause))
            )
          );

          if (raced) {
            const winner = yield* readRow.pipe(
              Effect.catchTags({
                SqlError: (cause) => Effect.fail(storeFailure(cause)),
                SchemaError: (cause) => Effect.fail(storeFailure(cause)),
              })
            );

            if (
              Option.isNone(winner) ||
              winner.value.thread_id !== input.threadId
            ) {
              return yield* refuse(
                "taken",
                `${project}/${name} was claimed at the same moment by another publish. Publish under another name.`,
                Option.none()
              );
            }

            fresh = false;
          }
        }

        yield* faults.after("claim");

        const receipt = yield* porch.publish(input.source, project).pipe(
          Effect.tapError((error) =>
            fresh && releasesClaim(error)
              ? sql`DELETE FROM artifacts WHERE id = ${id} AND hash IS NULL`.pipe(
                  Effect.catchTag("SqlError", (cause) =>
                    Effect.logWarning("artifact claim not released").pipe(
                      Effect.annotateLogs({
                        event: "artifact_claim_release_failed",
                        artifact: id,
                        cause: cause.message,
                      })
                    )
                  )
                )
              : Effect.void
          )
        );

        yield* faults.after("porch");

        const publishedAt = yield* Clock.currentTimeMillis;

        yield* sql`
          UPDATE artifacts SET
            kind = ${measured.kind},
            url = ${receipt.url},
            hash = ${receipt.hash},
            bytes = ${measured.bytes},
            published_at = COALESCE(published_at, ${publishedAt}),
            updated_at = ${publishedAt},
            revoked_at = NULL
          WHERE id = ${id}
        `.pipe(
          Effect.catchTag("SqlError", (cause) =>
            Effect.fail(storeFailure(cause))
          )
        );

        const stored = yield* readRow.pipe(
          Effect.catchTags({
            SqlError: (cause) => Effect.fail(storeFailure(cause)),
            SchemaError: (cause) => Effect.fail(storeFailure(cause)),
          })
        );

        if (Option.isNone(stored)) {
          return yield* refuse(
            "store",
            `The artifacts row for ${project}/${name} vanished while it was published. The page is live at ${receipt.url}; publish again to record it.`,
            Option.none()
          );
        }

        const row = yield* rowOf(stored.value).pipe(
          Effect.catchTag("SchemaError", (cause) =>
            Effect.fail(storeFailure(cause))
          )
        );

        return { row, changed: receipt.changed };
      });

      return ArtifactPublisher.of({ publish });
    })
  );

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(NodeServices.layer)
  );
}
