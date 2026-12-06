import path from "node:path";

import { CommandId, ProjectId } from "@cairn/protocol/Ids";
import type { ThreadId } from "@cairn/protocol/Ids";
import type { ProjectShell } from "@cairn/protocol/Shell";
import {
  Context,
  DateTime,
  Effect,
  FileSystem,
  Layer,
  Option,
  Predicate,
  Random,
  Schema,
} from "effect";

import { ServerConfig } from "../Config.ts";
import { EventSink } from "../shell/EventSink.ts";
import { ProjectRegister } from "../shell/ShellCommands.ts";
import { ThreadRows } from "../shell/ThreadRows.ts";
import { Projects } from "./Projects.ts";

export const SCRATCH_PROJECT_TITLE = "No project";

export const SCRATCH_COMMAND_ID = CommandId.make(
  "019a0000-0000-7000-8000-000005c7a7c0"
);

export const SCRATCH_PROJECT_ID = ProjectId.make("prj_scratch");

export class ScratchError extends Schema.TaggedError<ScratchError>()(
  "ScratchError",
  {
    message: Schema.String,
    reason: Schema.Literals(["folder", "store"]),
    path: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  }
) {}

export const folderWords = (text: string) =>
  text
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter((word) => word.length > 0)
    .slice(0, 5)
    .join("-")
    .slice(0, 48)
    .replace(/-+$/u, "");

const idPartOf = (threadId: ThreadId) =>
  threadId.toLowerCase().replaceAll(/[^a-z0-9]/gu, "");

const FULL_ID = /^[0-9a-f]{32}$/u;

const SHORT_ID = /^[0-9a-f]{8}$/u;

const COLLISION_SUFFIX = /^[0-9a-f]{6}$/u;

export const folderClaimant = (
  name: string
): Option.Option<{ readonly kind: "full" | "short"; readonly id: string }> => {
  const segments = name.split("-");
  const last = segments.at(-1) ?? "";
  const before = segments.at(-2) ?? "";

  if (FULL_ID.test(last)) {
    return Option.some({ kind: "full", id: last });
  }

  if (COLLISION_SUFFIX.test(last) && FULL_ID.test(before)) {
    return Option.some({ kind: "full", id: before });
  }

  if (SHORT_ID.test(last)) {
    return Option.some({ kind: "short", id: last });
  }

  return Option.none();
};

const claims = (
  idPart: string,
  claimant: { readonly kind: "full" | "short"; readonly id: string }
) =>
  claimant.kind === "full"
    ? idPart === claimant.id
    : idPart.endsWith(claimant.id);

const keptBy =
  (kept: ReadonlySet<string>) =>
  (claimant: { readonly kind: "full" | "short"; readonly id: string }) =>
    [...kept].some((idPart) => claims(idPart, claimant));

const folderFailure = (folder: string) => (cause: unknown) =>
  new ScratchError({
    message: `ScratchProject could not create the folder ${folder}. Check the data folder's permissions and free space, then retry.`,
    reason: "folder",
    path: folder,
    cause,
  });

export class ScratchProject extends Context.Service<
  ScratchProject,
  {
    readonly root: string;
    readonly ensure: Effect.Effect<ProjectShell, ScratchError>;
    folderForThread(
      threadId: ThreadId,
      text: string
    ): Effect.Effect<string, ScratchError>;
    releaseFolder(folder: string): Effect.Effect<void, ScratchError>;
    releaseThread(
      threadId: ThreadId
    ): Effect.Effect<ReadonlyArray<string>, ScratchError>;
    readonly repair: Effect.Effect<ReadonlyArray<string>, ScratchError>;
  }
>()("cairn/server/projects/ScratchProject") {
  static readonly layerNoDeps = Layer.effect(
    ScratchProject,
    Effect.gen(function* () {
      const config = yield* ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const projects = yield* Projects;
      const threadRows = yield* ThreadRows;
      const sink = yield* EventSink;
      const root = path.join(config.dataDir, "scratch");

      const storeFailure = (cause: unknown) =>
        new ScratchError({
          message:
            "ScratchProject could not read or register the scratch project in cairn.sqlite. Retry; if it keeps failing, check the brain's log.",
          reason: "store",
          path: root,
          cause,
        });

      const makeRoot = fs
        .makeDirectory(root, { recursive: true })
        .pipe(Effect.mapError(folderFailure(root)));

      const active = projects
        .activeByWorkspaceRoot(root)
        .pipe(Effect.mapError(storeFailure));

      const register = Effect.fnUntraced(function* (first: boolean) {
        const commandId = first
          ? SCRATCH_COMMAND_ID
          : yield* sink.mintCommandId;

        const projectId = first
          ? SCRATCH_PROJECT_ID
          : ProjectId.make(`prj_scratch_${commandId.replaceAll("-", "")}`);

        yield* sink
          .commitCommand(
            ProjectRegister.make({
              commandId,
              projectId,
              kind: "scratch",
              title: SCRATCH_PROJECT_TITLE,
              workspaceRoot: root,
              repository: Option.none(),
            })
          )
          .pipe(
            Effect.catchTags({
              // oxlint-disable-next-line automation/no-silent-error-swallow
              ProjectWorkspaceConflictError: () => Effect.void,
              // oxlint-disable-next-line automation/no-silent-error-swallow
              ShellCommandConflict: () => Effect.void,
              ShellCommandInvalid: (failure) =>
                Effect.fail(storeFailure(failure)),
              ShellTargetNotFound: (failure) =>
                Effect.fail(storeFailure(failure)),
              ShellStoreError: (failure) => Effect.fail(storeFailure(failure)),
            })
          );
      });

      const ensure = Effect.gen(function* () {
        yield* makeRoot;

        for (const first of [true, false, false]) {
          const found = yield* active;

          if (Option.isSome(found)) {
            return found.value.shell;
          }

          yield* register(first);
        }

        const found = yield* active;

        if (Option.isSome(found)) {
          return found.value.shell;
        }

        return yield* storeFailure(
          "no live scratch project after three registrations"
        );
      }).pipe(Effect.withSpan("ScratchProject.ensure"));

      const claim = (folder: string) =>
        fs.makeDirectory(folder).pipe(
          Effect.as(true),
          Effect.catchIf(
            (error) => Predicate.isTagged(error.reason, "AlreadyExists"),
            () => Effect.succeed(false)
          ),
          Effect.mapError(folderFailure(folder))
        );

      const folderForThread = Effect.fn("ScratchProject.folderForThread")(
        function* (threadId: ThreadId, text: string) {
          yield* makeRoot;

          const date = DateTime.formatIso(yield* DateTime.now).slice(0, 10);
          const words = folderWords(text);
          const id = idPartOf(threadId);

          const folderFor = (idPart: string) =>
            path.join(
              root,
              [date, words, idPart].filter((part) => part !== "").join("-")
            );

          const fullFolder = folderFor(id);

          for (const candidate of [folderFor(id.slice(-8)), fullFolder]) {
            if (yield* claim(candidate)) {
              return candidate;
            }
          }

          for (let attempt = 0; attempt < 100; attempt += 1) {
            const suffix = (yield* Random.nextIntBetween(0, 0xff_ff_ff))
              .toString(16)
              .padStart(6, "0");

            const candidate = `${fullFolder}-${suffix}`;

            if (yield* claim(candidate)) {
              return candidate;
            }
          }

          return yield* folderFailure(fullFolder)(
            "every candidate folder name was taken"
          );
        }
      );

      const releaseFolder = Effect.fn("ScratchProject.releaseFolder")(
        function* (folder: string) {
          const resolved = path.resolve(folder);

          if (path.dirname(resolved) !== path.resolve(root)) {
            return;
          }

          yield* fs
            .remove(resolved, { recursive: true, force: true })
            .pipe(Effect.mapError(folderFailure(resolved)));
        }
      );

      const keptIdParts = Effect.gen(function* () {
        const project = yield* active;

        if (Option.isNone(project)) {
          return new Set<string>();
        }

        const rows = yield* threadRows
          .listByProject(project.value.shell.id)
          .pipe(Effect.mapError(storeFailure));

        return new Set(rows.map((row) => idPartOf(row.shell.id)));
      });

      const removeFolders = Effect.fnUntraced(function* (
        remove: (claimant: {
          readonly kind: "full" | "short";
          readonly id: string;
        }) => boolean
      ) {
        if (
          !(yield* fs.exists(root).pipe(Effect.mapError(folderFailure(root))))
        ) {
          return [];
        }

        const names = yield* fs
          .readDirectory(root)
          .pipe(Effect.mapError(folderFailure(root)));

        const removed: Array<string> = [];

        for (const name of names.toSorted()) {
          const claimant = folderClaimant(name);

          if (Option.isNone(claimant) || !remove(claimant.value)) {
            continue;
          }

          const folder = path.join(root, name);

          const info = yield* fs
            .stat(folder)
            .pipe(Effect.mapError(folderFailure(folder)));

          if (info.type !== "Directory") {
            continue;
          }

          yield* fs
            .remove(folder, { recursive: true, force: true })
            .pipe(Effect.mapError(folderFailure(folder)));
          removed.push(folder);
        }

        return removed;
      });

      const releaseThread = Effect.fn("ScratchProject.releaseThread")(
        function* (threadId: ThreadId) {
          const idPart = idPartOf(threadId);
          const kept = yield* keptIdParts;

          kept.delete(idPart);

          const keep = keptBy(kept);

          return yield* removeFolders(
            (claimant) => claims(idPart, claimant) && !keep(claimant)
          );
        }
      );

      const repair = Effect.gen(function* () {
        const keep = keptBy(yield* keptIdParts);

        return yield* removeFolders((claimant) => !keep(claimant));
      }).pipe(Effect.withSpan("ScratchProject.repair"));

      return ScratchProject.of({
        root,
        ensure,
        folderForThread,
        releaseFolder,
        releaseThread,
        repair,
      });
    })
  );
}

export const repairScratchFoldersAtBoot = Effect.gen(function* () {
  const removed = yield* (yield* ScratchProject).repair;

  yield* Effect.logInfo("scratch folders repaired").pipe(
    Effect.annotateLogs({
      event: "scratch_folders_repaired",
      removed: removed.length,
    })
  );
}).pipe(Effect.withSpan("ScratchProject.repairAtBoot"));
