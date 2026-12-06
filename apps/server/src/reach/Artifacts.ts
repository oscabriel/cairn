import path from "node:path";

import type { ProjectId, ThreadId } from "@cairn/protocol/Ids";
import { ArtifactRow, MAX_ARTIFACT_BYTES } from "@cairn/protocol/Reach";
import type { ArtifactId } from "@cairn/protocol/Reach";
import { NodeServices } from "@effect/platform-node";
import {
  Clock,
  Context,
  DateTime,
  Effect,
  FileSystem,
  Layer,
  Option,
  Schema,
} from "effect";
import { SqlClient } from "effect/sql";

import { ServerConfig } from "../Config.ts";
import { Projects } from "../projects/Projects.ts";
import { ArtifactFaults } from "./ArtifactFaults.ts";
import { ArtifactPublisher } from "./ArtifactPublisher.ts";
import type { ArtifactPublishError, Published } from "./ArtifactPublisher.ts";
import type { PorchError } from "./PorchClient.ts";
import { checkPublish, PorchClient } from "./PorchClient.ts";

export class ArtifactRefused extends Schema.TaggedError<ArtifactRefused>()(
  "ArtifactRefused",
  {
    message: Schema.String,
    reason: Schema.Literals([
      "outside",
      "secret",
      "symlink",
      "missing",
      "too-large",
      "name",
      "project",
      "no-cwd",
    ]),
    path: Schema.String,
  }
) {}

export class ArtifactNotFound extends Schema.TaggedError<ArtifactNotFound>()(
  "ArtifactNotFound",
  {
    message: Schema.String,
    artifactId: Schema.String,
  }
) {}

export class ArtifactsError extends Schema.TaggedError<ArtifactsError>()(
  "ArtifactsError",
  {
    message: Schema.String,
    operation: Schema.String,
    reason: Schema.Literals(["store", "files"]),
    cause: Schema.optional(Schema.Defect()),
  }
) {}

export interface PublishRequest {
  readonly threadId: ThreadId;
  readonly projectId: Option.Option<ProjectId>;
  readonly cwd: string;
  readonly path: string;
  readonly name: Option.Option<string>;
  readonly project: Option.Option<string>;
}

export type PublishOutcome = "published" | "updated" | "unchanged";

export const outcomeOf = (published: Published): PublishOutcome => {
  if (!published.changed) {
    return "unchanged";
  }

  return DateTime.Equivalence(
    published.row.publishedAt,
    published.row.updatedAt
  )
    ? "published"
    : "updated";
};

const PAGE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;

const isSecretSegment = (segment: string) =>
  segment.startsWith(".env") ||
  segment === ".git" ||
  segment === "node_modules";

export const SCRATCH_SLUG = "scratch";

export const projectSlugOf = (project: {
  readonly kind: "folder" | "scratch";
  readonly workspaceRoot: string;
}) => {
  if (project.kind === "scratch") {
    return SCRATCH_SLUG;
  }

  const slug = path
    .basename(project.workspaceRoot)
    .toLowerCase()
    .replaceAll(/[^a-z0-9._-]+/gu, "-")
    .replace(/^[^a-z0-9]+/u, "")
    .replaceAll("..", ".")
    .slice(0, 64);

  return slug === "" ? SCRATCH_SLUG : slug;
};

const isInside = (parent: string, child: string) => {
  const relative = path.relative(parent, child);

  return (
    relative === "" ||
    (!relative.startsWith("..") && !path.isAbsolute(relative))
  );
};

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

const filesFailure = (operation: string, what: string) => (cause: Error) =>
  new ArtifactsError({
    message: `${operation} could not ${what}: ${cause.message}. Nothing was published; the call is safe to repeat.`,
    operation,
    reason: "files",
    cause,
  });

const storeFailure = (operation: string) => (cause: Error) =>
  new ArtifactsError({
    message: `${operation} could not read or write the artifacts table: ${cause.message}. Retry; check the brain's log if it repeats.`,
    operation,
    reason: "store",
    cause,
  });

const revokedRowOf = (stored: StoredRow) =>
  rowOf(stored).pipe(
    Effect.catchTag("SchemaError", (cause) =>
      Effect.fail(storeFailure("artifact.revoke")(cause))
    )
  );

const refuse = (
  reason: ArtifactRefused["reason"],
  at: string,
  message: string
) => new ArtifactRefused({ message, reason, path: at });

export class Artifacts extends Context.Service<
  Artifacts,
  {
    publish(
      request: PublishRequest
    ): Effect.Effect<
      Published,
      ArtifactRefused | ArtifactPublishError | PorchError | ArtifactsError
    >;
    list(
      threadId: Option.Option<ThreadId>
    ): Effect.Effect<ReadonlyArray<ArtifactRow>, ArtifactsError>;
    revoke(
      artifactId: ArtifactId,
      owner: Option.Option<ThreadId>
    ): Effect.Effect<
      ArtifactRow,
      ArtifactNotFound | ArtifactsError | PorchError
    >;
  }
>()("cairn/server/reach/Artifacts") {
  static readonly layerNoDeps = Layer.effect(
    Artifacts,
    Effect.gen(function* () {
      const publisher = yield* ArtifactPublisher;
      const porch = yield* PorchClient;
      const projects = yield* Projects;
      const sql = yield* SqlClient.SqlClient;
      const fs = yield* FileSystem.FileSystem;
      const config = yield* ServerConfig;
      const stagingRoot = path.join(config.dataDir, "artifacts");
      const faults = yield* ArtifactFaults;

      const inspect = Effect.fnUntraced(function* (
        root: string,
        shown: string
      ) {
        const info = yield* fs.stat(root);

        if (info.type !== "Directory") {
          return { bytes: Number(info.size) };
        }

        let bytes = 0;
        const pending = [""];

        for (
          let folder = pending.pop();
          folder !== undefined;
          folder = pending.pop()
        ) {
          for (const entry of (yield* fs.readDirectory(
            path.join(root, folder)
          )).toSorted()) {
            const relative = path.join(folder, entry);
            const at = path.join(root, relative);

            if (isSecretSegment(entry)) {
              return yield* refuse(
                "secret",
                path.join(shown, relative),
                `${path.join(shown, relative)} looks like a secret or a dependency folder (.env*, .git or node_modules), and publishing would put it at a URL. Publish a folder without it.`
              );
            }

            if ((yield* fs.realPath(at)) !== at) {
              return yield* refuse(
                "symlink",
                path.join(shown, relative),
                `${path.join(shown, relative)} is a symbolic link. A published folder holds only real files; copy what it points to instead.`
              );
            }

            const child = yield* fs.stat(at);

            if (child.type === "Directory") {
              pending.push(relative);
            } else if (child.type === "File") {
              bytes += Number(child.size);

              if (bytes > MAX_ARTIFACT_BYTES) {
                return { bytes };
              }
            }
          }
        }

        return { bytes };
      });

      const projectNamed = Effect.fnUntraced(function* (
        request: PublishRequest
      ) {
        if (Option.isSome(request.project)) {
          return request.project.value;
        }

        const row = Option.isSome(request.projectId)
          ? yield* projects.get(request.projectId.value).pipe(
              Effect.mapError(
                (cause) =>
                  new ArtifactsError({
                    message: `artifact_publish could not read the thread's project: ${cause.message}. Retry, or pass project.`,
                    operation: "artifact_publish",
                    reason: "store",
                    cause,
                  })
              )
            )
          : Option.none();

        if (Option.isNone(row)) {
          return yield* refuse(
            "project",
            request.path,
            "This thread has no project to publish under. Pass project, a slug such as my-site."
          );
        }

        return projectSlugOf(row.value.shell);
      });

      const projectFor = Effect.fnUntraced(function* (
        request: PublishRequest,
        source: string
      ) {
        const project = yield* projectNamed(request);

        if (Option.isSome(checkPublish(source, project))) {
          return yield* refuse(
            "project",
            project,
            `${project} is not a project slug: use lowercase letters, digits, ".", "_" and "-", starting with a letter or digit, up to 64 characters, and no "..".`
          );
        }

        return project;
      });

      const publish = Effect.fn("Artifacts.publish")(function* (
        request: PublishRequest
      ) {
        if (!path.isAbsolute(request.cwd)) {
          return yield* refuse(
            "no-cwd",
            request.path,
            "This thread has no working folder, so there is nothing to publish from."
          );
        }

        const cwd = yield* fs
          .realPath(request.cwd)
          .pipe(
            Effect.mapError(() =>
              refuse(
                "no-cwd",
                request.cwd,
                `The thread's folder ${request.cwd} does not exist, so there is nothing to publish from.`
              )
            )
          );

        const asked = path.resolve(request.cwd, request.path);

        const source = yield* fs
          .realPath(asked)
          .pipe(
            Effect.mapError(() =>
              refuse(
                "missing",
                request.path,
                `${request.path} does not exist. Write the page first, then publish it.`
              )
            )
          );

        if (!isInside(cwd, source)) {
          return yield* refuse(
            "outside",
            request.path,
            `${request.path} resolves to ${source}, outside this thread's folder ${cwd}. Only files inside the thread's folder can be published; copy the page there first.`
          );
        }

        const name = Option.getOrElse(request.name, () =>
          path.basename(source)
        );

        if (!PAGE_NAME.test(name) || isSecretSegment(name)) {
          return yield* refuse(
            "name",
            name,
            `${name} is not a page name: use letters, digits, ".", "_" and "-", starting with a letter or digit, up to 128 characters, and not .env*, .git or node_modules.`
          );
        }

        const segments = path.relative(cwd, source).split(path.sep);

        if (
          isSecretSegment(path.basename(source)) ||
          segments.some(isSecretSegment) ||
          segments.slice(0, -1).some((segment) => segment.startsWith("."))
        ) {
          return yield* refuse(
            "secret",
            request.path,
            `${request.path} is or sits in a secret, dependency or hidden folder (.env*, .git, node_modules or a dot folder), and publishing would put it at a URL. Copy the page somewhere plain in the thread's folder first.`
          );
        }

        const project = yield* projectFor(request, source);

        const tooLarge = (bytes: number) =>
          refuse(
            "too-large",
            request.path,
            `${request.path} is ${String(bytes)} bytes or more, over the ${String(MAX_ARTIFACT_BYTES)}-byte artifact limit. Publish something smaller.`
          );

        const measured = yield* inspect(source, request.path).pipe(
          Effect.catchTag(
            "PlatformError",
            filesFailure("artifact_publish", `read ${request.path}`)
          )
        );

        if (measured.bytes > MAX_ARTIFACT_BYTES) {
          return yield* tooLarge(measured.bytes);
        }

        const threadFolder = path.join(stagingRoot, request.threadId);
        const folder = path.join(threadFolder, project);
        const staged = path.join(folder, name);

        if (path.dirname(path.dirname(staged)) !== threadFolder) {
          return yield* refuse(
            "project",
            project,
            `${project}/${name} does not name a folder inside this thread's staging folder.`
          );
        }

        yield* Effect.gen(function* () {
          for (const owned of [stagingRoot, threadFolder]) {
            yield* fs.makeDirectory(owned, { recursive: true, mode: 0o700 });
            yield* fs.chmod(owned, 0o700);
          }

          yield* fs.makeDirectory(folder, { recursive: true, mode: 0o700 });
          yield* fs.remove(staged, { recursive: true, force: true });
          yield* fs.copy(source, staged);
        }).pipe(
          Effect.catchTag(
            "PlatformError",
            filesFailure("artifact_publish", `stage ${request.path}`)
          )
        );

        const copied = yield* Effect.gen(function* () {
          const real = yield* fs.realPath(staged);

          if (real !== path.join(yield* fs.realPath(folder), name)) {
            return yield* refuse(
              "symlink",
              request.path,
              `${request.path} became a symbolic link while it was copied. Publish a real file or folder.`
            );
          }

          return yield* inspect(real, request.path);
        }).pipe(
          Effect.catchTag(
            "PlatformError",
            filesFailure("artifact_publish", `read the staged ${name}`)
          )
        );

        if (copied.bytes > MAX_ARTIFACT_BYTES) {
          return yield* tooLarge(copied.bytes);
        }

        yield* faults.after("stage");

        const published = yield* publisher.publish({
          threadId: request.threadId,
          source: staged,
          project,
        });

        yield* faults.after("publish");

        if (published.changed) {
          return published;
        }

        const machine = yield* porch.machine;
        const target = path.join(machine.artifacts, project, name);

        const restored = yield* Effect.gen(function* () {
          if (yield* fs.exists(target)) {
            return false;
          }

          yield* fs.makeDirectory(path.dirname(target), { recursive: true });
          yield* fs.copy(staged, target);

          return true;
        }).pipe(
          Effect.catchTag(
            "PlatformError",
            filesFailure("artifact_publish", `restore ${target}`)
          )
        );

        return restored ? { ...published, changed: true } : published;
      });

      const readAll = (threadId: Option.Option<ThreadId>) =>
        Option.match(threadId, {
          onNone: () => sql`
            SELECT * FROM artifacts WHERE hash IS NOT NULL
            ORDER BY updated_at DESC, id
          `,
          onSome: (thread) => sql`
            SELECT * FROM artifacts WHERE hash IS NOT NULL AND thread_id = ${thread}
            ORDER BY updated_at DESC, id
          `,
        });

      const list = Effect.fn("Artifacts.list")(
        function* (threadId: Option.Option<ThreadId>) {
          const stored = yield* decodeStoredRows(yield* readAll(threadId));

          return yield* Effect.forEach(stored, rowOf);
        },
        Effect.catchTags({
          SqlError: (cause) => Effect.fail(storeFailure("reach.list")(cause)),
          SchemaError: (cause) =>
            Effect.fail(storeFailure("reach.list")(cause)),
        })
      );

      const readOne = (artifactId: ArtifactId) =>
        sql`SELECT * FROM artifacts WHERE id = ${artifactId} AND hash IS NOT NULL`.pipe(
          Effect.flatMap(decodeStoredRows),
          Effect.map((rows) => Option.fromNullishOr(rows[0])),
          Effect.catchTags({
            SqlError: (cause) =>
              Effect.fail(storeFailure("artifact.revoke")(cause)),
            SchemaError: (cause) =>
              Effect.fail(storeFailure("artifact.revoke")(cause)),
          })
        );

      const revoke = Effect.fn("Artifacts.revoke")(function* (
        artifactId: ArtifactId,
        owner: Option.Option<ThreadId>
      ) {
        const held = yield* readOne(artifactId);

        const notFound = new ArtifactNotFound({
          message: `No published artifact ${artifactId}${Option.isSome(owner) ? " in this thread" : ""}. List the artifacts to see their names.`,
          artifactId,
        });

        if (
          Option.isNone(held) ||
          (Option.isSome(owner) && held.value.thread_id !== owner.value)
        ) {
          return yield* notFound;
        }

        if (held.value.revoked_at !== null) {
          return yield* revokedRowOf(held.value);
        }

        const machine = yield* porch.machine;

        const target = path.join(
          machine.artifacts,
          held.value.project_slug,
          held.value.name
        );

        const staged = path.join(
          stagingRoot,
          held.value.thread_id,
          held.value.project_slug,
          held.value.name
        );

        for (const file of [target, staged]) {
          yield* fs
            .remove(file, { recursive: true, force: true })
            .pipe(
              Effect.catchTag(
                "PlatformError",
                filesFailure("artifact.revoke", `remove ${file}`)
              )
            );
        }

        yield* faults.after("remove");

        const now = yield* Clock.currentTimeMillis;

        yield* sql`
          UPDATE artifacts SET revoked_at = ${now}, updated_at = ${now}
          WHERE id = ${artifactId} AND revoked_at IS NULL
        `.pipe(
          Effect.catchTag("SqlError", (cause) =>
            Effect.fail(storeFailure("artifact.revoke")(cause))
          )
        );

        const stored = yield* readOne(artifactId);

        if (Option.isNone(stored)) {
          return yield* notFound;
        }

        return yield* revokedRowOf(stored.value);
      });

      return Artifacts.of({ publish, list, revoke });
    })
  );

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(Projects.layerNoDeps),
    Layer.provide(NodeServices.layer)
  );
}
