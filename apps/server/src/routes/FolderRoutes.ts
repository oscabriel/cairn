import { homedir } from "node:os";
import path from "node:path";

import { folderNameOf } from "@cairn/domain/FolderName";
import { parseGitHubRepo } from "@cairn/domain/GitHubRepo";
import { Title, WorkspacePath } from "@cairn/domain/Types";
import { Duration, Effect, FileSystem, Option, Result, Schema } from "effect";
import type { ChildProcessSpawner } from "effect/process";

import { AuthGate } from "../auth/AuthGate.ts";
import { failureLine, gitAsUser, gitOk } from "../ports/Git.ts";
import { actorOf } from "./Guard.ts";
import { firstRoute, json, queryOf, readBody, refuse, route } from "./Http.ts";
import type { Response, Route } from "./Http.ts";

export const FOLDERS_PATH = "/api/folders";

export const CLONE_PATH = "/api/folders/clone";

export const CREATE_PATH = "/api/folders/create";

export const CLONE_LIMIT = Duration.minutes(15);

export const FIRST_COMMIT_LIMIT = Duration.seconds(20);

export const FIRST_COMMIT_MESSAGE = "Initial commit";

export const CloneRequest = Schema.Struct({
  address: Schema.String.check(Schema.isMaxLength(2048)),
  parent: WorkspacePath,
});

export const CreateRequest = Schema.Struct({
  title: Title,
  parent: WorkspacePath,
});

export interface NewFolder {
  readonly path: string;
}

type Placed = Result.Result<string, Response>;

export const FOLDER_PROBE_CONCURRENCY = 16;

export interface FolderEntry {
  readonly name: string;
  readonly path: string;
  readonly isRepo: boolean;
}

export interface FolderListing {
  readonly path: string;
  readonly parent: string | null;
  readonly folders: ReadonlyArray<FolderEntry>;
}

const isHidden = (name: string): boolean => name.startsWith(".");

const parentOf = (folder: string): string | null => {
  const parent = path.dirname(folder);

  return parent === folder ? null : parent;
};

const firstCommit = (repo: string) =>
  gitAsUser(repo, [
    "commit",
    "--allow-empty",
    "--message",
    FIRST_COMMIT_MESSAGE,
  ]).pipe(
    Effect.timeoutOption(FIRST_COMMIT_LIMIT),
    Effect.flatMap((committed) =>
      Option.exists(committed, gitOk)
        ? Effect.void
        : Effect.logInfo("a new repo was left without a first commit").pipe(
            Effect.annotateLogs({
              repo,
              reason: Option.match(committed, {
                onNone: () => "timed out",
                onSome: failureLine,
              }),
            })
          )
    )
  );

const gitUnavailable = () =>
  Effect.succeed(
    refuse(500, "git_unavailable", "The brain could not run git.")
  );

export const makeFolderRoutes = Effect.gen(function* () {
  const gate = yield* AuthGate;
  const fs = yield* FileSystem.FileSystem;
  const services =
    yield* Effect.context<ChildProcessSpawner.ChildProcessSpawner>();

  const isFolder = (candidate: string) =>
    fs.stat(candidate).pipe(
      Effect.map((info) => info.type === "Directory"),
      Effect.orElseSucceed(() => false)
    );

  const nearestFolder = (candidate: string): Effect.Effect<string> =>
    Effect.gen(function* () {
      const parent = parentOf(candidate);

      if (parent === null || (yield* isFolder(candidate))) {
        return candidate;
      }

      return yield* nearestFolder(parent);
    });

  const entryOf = Effect.fnUntraced(function* (
    folder: string,
    entry: FileSystem.DirectoryEntry
  ) {
    const child = path.join(folder, entry.name);
    const listed =
      !isHidden(entry.name) &&
      (entry.type === "Directory" ||
        (entry.type === "SymbolicLink" && (yield* isFolder(child))));

    if (!listed) {
      return Option.none<FolderEntry>();
    }

    const isRepo = yield* fs
      .exists(path.join(child, ".git"))
      .pipe(Effect.orElseSucceed(() => false));

    return Option.some<FolderEntry>({ name: entry.name, path: child, isRepo });
  });

  const listingOf = Effect.fnUntraced(function* (folder: string) {
    const entries = yield* fs.readDirectoryEntries(folder);
    const found = yield* Effect.forEach(
      entries,
      (entry) => entryOf(folder, entry),
      { concurrency: FOLDER_PROBE_CONCURRENCY }
    );

    return {
      path: folder,
      parent: parentOf(folder),
      folders: found
        .flatMap((entry) => Option.toArray(entry))
        .toSorted((left, right) => left.name.localeCompare(right.name)),
    } satisfies FolderListing;
  });

  const list = route("GET", FOLDERS_PATH, (request) =>
    Effect.gen(function* () {
      const actor = yield* actorOf(gate, request, "device");

      if (Result.isFailure(actor)) {
        return actor.failure;
      }

      const asked = Option.getOrElse(queryOf(request, "path"), homedir);

      if (!path.isAbsolute(asked) || asked.includes("\0")) {
        return refuse(
          400,
          "bad_request",
          "Send an absolute path, or none for the home folder."
        );
      }

      const folder = yield* nearestFolder(path.resolve(asked));

      return yield* listingOf(folder).pipe(
        Effect.map((listing) => json(listing)),
        Effect.catchTag("PlatformError", () =>
          Effect.succeed(
            refuse(409, "folder_unreadable", `The brain cannot read ${folder}.`)
          )
        )
      );
    })
  );

  const destinationOf = Effect.fnUntraced(function* (
    parent: string,
    name: string
  ): Effect.fn.Return<Placed> {
    if (!path.isAbsolute(parent) || parent.includes("\0")) {
      return Result.fail(
        refuse(
          400,
          "bad_request",
          "Name the parent folder by its absolute path."
        )
      );
    }

    const folder = path.resolve(parent);

    if (!(yield* isFolder(folder))) {
      return Result.fail(
        refuse(404, "folder_not_found", `The brain has no folder at ${folder}.`)
      );
    }

    const destination = path.join(folder, name);
    const taken = yield* fs
      .exists(destination)
      .pipe(Effect.orElseSucceed(() => true));

    return taken
      ? Result.fail(
          refuse(409, "folder_exists", `${destination} already exists.`)
        )
      : Result.succeed(destination);
  });

  const discard = (destination: string) =>
    fs
      .remove(destination, { recursive: true, force: true })
      .pipe(Effect.ignore);

  const cloneFrom = Effect.fnUntraced(function* (
    urls: ReadonlyArray<string>,
    destination: string
  ) {
    const reasons: Array<string> = [];

    for (const url of urls) {
      const cloned = yield* gitAsUser(path.dirname(destination), [
        "clone",
        "--",
        url,
        destination,
      ]);

      if (gitOk(cloned)) {
        return Option.none<string>();
      }

      reasons.push(failureLine(cloned));
      yield* discard(destination);
    }

    return Option.some(reasons[0] ?? "git gave no reason");
  });

  const clone = route("POST", CLONE_PATH, (request) =>
    Effect.gen(function* () {
      const actor = yield* actorOf(gate, request, "device");

      if (Result.isFailure(actor)) {
        return actor.failure;
      }

      const body = yield* readBody(request, CloneRequest);
      const repo = Option.flatMap(body, (sent) =>
        parseGitHubRepo(sent.address)
      );

      if (Option.isNone(body) || Option.isNone(repo)) {
        return refuse(
          400,
          "bad_request",
          "Send { address, parent }: a GitHub repo's address and the absolute path of the folder to clone it into."
        );
      }

      const placed = yield* destinationOf(body.value.parent, repo.value.name);

      if (Result.isFailure(placed)) {
        return placed.failure;
      }

      const destination = placed.success;
      const failed = yield* cloneFrom(repo.value.cloneUrls, destination).pipe(
        Effect.onInterrupt(() => discard(destination)),
        Effect.timeoutOption(CLONE_LIMIT)
      );

      if (Option.isNone(failed)) {
        return refuse(
          504,
          "clone_timed_out",
          `Cloning ${repo.value.owner}/${repo.value.name} took too long and was stopped.`
        );
      }

      return Option.match(failed.value, {
        onNone: () => json({ path: destination } satisfies NewFolder),
        onSome: (reason) =>
          refuse(
            422,
            "clone_failed",
            `git could not clone ${repo.value.owner}/${repo.value.name}: ${reason}`
          ),
      });
    }).pipe(
      Effect.provideContext(services),
      Effect.catchTag("PlatformError", gitUnavailable)
    )
  );

  const create = route("POST", CREATE_PATH, (request) =>
    Effect.gen(function* () {
      const actor = yield* actorOf(gate, request, "device");

      if (Result.isFailure(actor)) {
        return actor.failure;
      }

      const body = yield* readBody(request, CreateRequest);
      const name = Option.flatMap(body, (sent) => folderNameOf(sent.title));

      if (Option.isNone(body) || Option.isNone(name)) {
        return refuse(
          400,
          "bad_request",
          "Send { title, parent }: the project's name and the absolute path of the folder to create it in."
        );
      }

      const placed = yield* destinationOf(body.value.parent, name.value);

      if (Result.isFailure(placed)) {
        return placed.failure;
      }

      const destination = placed.success;
      const started = yield* gitAsUser(path.dirname(destination), [
        "init",
        "--",
        destination,
      ]);

      if (!gitOk(started)) {
        yield* discard(destination);

        return refuse(
          422,
          "create_failed",
          `git could not start a repo at ${destination}: ${failureLine(started)}`
        );
      }

      yield* firstCommit(destination);

      return json({ path: destination } satisfies NewFolder);
    }).pipe(
      Effect.provideContext(services),
      Effect.catchTag("PlatformError", gitUnavailable)
    )
  );

  return firstRoute([list, clone, create]) satisfies Route;
});
