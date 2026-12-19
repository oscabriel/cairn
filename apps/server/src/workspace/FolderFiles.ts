import { constants } from "node:fs";
import { open } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";

import { MAX_ATTACHMENT_BYTES } from "@cairn/domain/AttachmentLimits";
import { OCTET_STREAM } from "@cairn/harness/attachments/Sniff";
import {
  Context,
  Effect,
  FileSystem,
  Layer,
  Option,
  Predicate,
  Schema,
} from "effect";

export const TEXT_PREVIEW_BYTES = 1024 * 1024;

export const SERVED_FILE_BYTES = MAX_ATTACHMENT_BYTES;

export const LISTING_LIMIT = 2000;

export const PATH_LIMIT = 4096;

export const LISTING_PROBE_CONCURRENCY = 16;

export const TextKind = Schema.Literals([
  "text",
  "markdown",
  "delimited",
  "html",
]);

export type TextKind = typeof TextKind.Type;

export const MediaKind = Schema.Literals(["image", "pdf"]);

export type MediaKind = typeof MediaKind.Type;

export const ServedKind = Schema.Literals(["image", "pdf", "html", "download"]);

export type ServedKind = typeof ServedKind.Type;

export const TextFile = Schema.Struct({
  kind: TextKind,
  path: Schema.String,
  sizeBytes: Schema.Int,
  truncated: Schema.Boolean,
  content: Schema.String,
});

export const MediaFile = Schema.Struct({
  kind: MediaKind,
  path: Schema.String,
  sizeBytes: Schema.Int,
  mimeType: Schema.String,
});

export const BinaryFile = Schema.Struct({
  kind: Schema.Literal("binary"),
  path: Schema.String,
  sizeBytes: Schema.Int,
});

export const DirectoryFile = Schema.Struct({
  kind: Schema.Literal("directory"),
  path: Schema.String,
});

export const FileRead = Schema.Union([
  TextFile,
  MediaFile,
  BinaryFile,
  DirectoryFile,
]);

export type FileRead = typeof FileRead.Type;

export const EntryKind = Schema.Literals(["file", "directory"]);

export type EntryKind = typeof EntryKind.Type;

export const ListingEntry = Schema.Struct({
  name: Schema.String,
  path: Schema.String,
  kind: EntryKind,
  sizeBytes: Schema.OptionFromNullOr(Schema.Int),
});

export type ListingEntry = typeof ListingEntry.Type;

export const DirectoryListing = Schema.Struct({
  path: Schema.String,
  parent: Schema.OptionFromNullOr(Schema.String),
  entries: Schema.Array(ListingEntry),
  truncated: Schema.Boolean,
});

export type DirectoryListing = typeof DirectoryListing.Type;

export const FileRefusal = Schema.Literals([
  "bad_path",
  "outside_folder",
  "not_found",
  "not_a_file",
  "not_a_directory",
  "not_servable",
  "too_large",
  "unreadable",
]);

export type FileRefusal = typeof FileRefusal.Type;

export class FolderFileRefused extends Schema.TaggedError<FolderFileRefused>()(
  "FolderFileRefused",
  {
    message: Schema.String,
    reason: FileRefusal,
    path: Schema.String,
  }
) {}

export interface ConfinedPath {
  readonly real: string;
  readonly relative: string;
}

export interface ServedFile {
  readonly kind: ServedKind;
  readonly name: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
}

export type NameKind = TextKind | MediaKind | "plain";

const MARKDOWN_EXTENSIONS = new Set([".md", ".mdx", ".markdown"]);

const DELIMITED_EXTENSIONS = new Set([".csv", ".tsv"]);

const HTML_EXTENSIONS = new Set([".html", ".htm"]);

export const IMAGE_TYPES: ReadonlyMap<string, string> = new Map([
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".gif", "image/gif"],
  [".webp", "image/webp"],
  [".avif", "image/avif"],
  [".bmp", "image/bmp"],
  [".ico", "image/x-icon"],
  [".svg", "image/svg+xml"],
]);

export const PDF_TYPE = "application/pdf";

export const HTML_TYPE = "text/html; charset=utf-8";

export const kindOfName = (name: string): NameKind => {
  const extension = path.extname(name).toLowerCase();

  if (MARKDOWN_EXTENSIONS.has(extension)) {
    return "markdown";
  }

  if (DELIMITED_EXTENSIONS.has(extension)) {
    return "delimited";
  }

  if (HTML_EXTENSIONS.has(extension)) {
    return "html";
  }

  if (IMAGE_TYPES.has(extension)) {
    return "image";
  }

  return extension === ".pdf" ? "pdf" : "plain";
};

export const mimeTypeOfName = (name: string): Option.Option<string> => {
  const kind = kindOfName(name);

  if (kind === "image") {
    return Option.fromUndefinedOr(
      IMAGE_TYPES.get(path.extname(name).toLowerCase())
    );
  }

  if (kind === "pdf") {
    return Option.some(PDF_TYPE);
  }

  return kind === "html" ? Option.some(HTML_TYPE) : Option.none();
};

interface ServedType {
  readonly kind: ServedKind;
  readonly mimeType: string;
}

const servedTypeOf = (
  name: string,
  download: boolean
): Option.Option<ServedType> => {
  if (download) {
    return Option.some({ kind: "download", mimeType: OCTET_STREAM });
  }

  const kind = kindOfName(name);

  return kind === "image" || kind === "pdf" || kind === "html"
    ? Option.map(mimeTypeOfName(name), (mimeType) => ({ kind, mimeType }))
    : Option.none();
};

export const isWithin = (root: string, candidate: string): boolean => {
  const relative = path.relative(root, candidate);

  return (
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
};

const posixOf = (relative: string): string =>
  relative.split(path.sep).join("/");

const strictUtf8 = new TextDecoder("utf-8", { fatal: true });

const isContinuation = (byte: number): boolean => byte >= 0x80 && byte < 0xc0;

const widthOfLead = (lead: number): number => {
  if (lead >= 0xf0) {
    return 4;
  }

  if (lead >= 0xe0) {
    return 3;
  }

  return lead >= 0xc0 ? 2 : 1;
};

export const wholeCharacters = (bytes: Uint8Array): Uint8Array => {
  let start = bytes.length - 1;

  while (
    start > 0 &&
    bytes.length - start < 4 &&
    isContinuation(bytes[start] ?? 0)
  ) {
    start -= 1;
  }

  return start >= 0 && bytes.length - start < widthOfLead(bytes[start] ?? 0)
    ? bytes.subarray(0, start)
    : bytes;
};

export const textOf = (bytes: Uint8Array): Option.Option<string> =>
  bytes.includes(0)
    ? Option.none()
    : Option.liftThrowable(() => strictUtf8.decode(bytes))();

const refused = (reason: FileRefusal, shown: string, message: string) =>
  new FolderFileRefused({ message, reason, path: shown });

const codeOf = (cause: unknown): string =>
  Predicate.hasProperty(cause, "code") && Predicate.isString(cause.code)
    ? cause.code
    : "";

const openFailure = (shown: string) => (cause: unknown) => {
  const code = codeOf(cause);

  if (code === "ENOENT" || code === "ENOTDIR") {
    return refused("not_found", shown, `There is no file at ${shown}.`);
  }

  return code === "ELOOP"
    ? refused(
        "outside_folder",
        shown,
        `${shown} changed into a link while it was opened. Open it again.`
      )
    : refused(
        "unreadable",
        shown,
        `The brain cannot read ${shown}. Check its permissions.`
      );
};

const NON_BLOCKING_READ =
  constants.O_RDONLY + constants.O_NONBLOCK + constants.O_NOFOLLOW;

const opened = (real: string, shown: string) =>
  Effect.acquireRelease(
    Effect.tryPromise({
      try: async () => await open(real, NON_BLOCKING_READ),
      catch: openFailure(shown),
    }),
    (handle) =>
      Effect.promise(async () => {
        await handle.close();
      })
  );

const chunkInto = (
  handle: FileHandle,
  buffer: Uint8Array,
  filled: number,
  shown: string
) =>
  Effect.tryPromise({
    try: async () =>
      await handle.read(buffer, filled, buffer.length - filled, filled),
    catch: openFailure(shown),
  });

const readFrom = Effect.fnUntraced(function* (
  handle: FileHandle,
  limit: number,
  shown: string
) {
  const buffer = new Uint8Array(limit);
  let filled = 0;

  while (filled < limit) {
    const { bytesRead } = yield* chunkInto(handle, buffer, filled, shown);

    if (bytesRead === 0) {
      break;
    }

    filled += bytesRead;
  }

  return buffer.subarray(0, filled);
});

const statOf = (handle: FileHandle, shown: string) =>
  Effect.tryPromise({
    try: async () => await handle.stat(),
    catch: openFailure(shown),
  });

const kindRank = (kind: EntryKind): number => (kind === "directory" ? 0 : 1);

const shownOf = (relative: string): string =>
  relative === "" ? "the thread's folder" : relative;

export class FolderFiles extends Context.Service<
  FolderFiles,
  {
    confine(
      root: string,
      requested: string
    ): Effect.Effect<ConfinedPath, FolderFileRefused>;
    directory(
      root: string,
      requested: string
    ): Effect.Effect<ConfinedPath, FolderFileRefused>;
    read(
      root: string,
      requested: string
    ): Effect.Effect<FileRead, FolderFileRefused>;
    list(
      root: string,
      requested: string
    ): Effect.Effect<DirectoryListing, FolderFileRefused>;
    servable(
      root: string,
      requested: string,
      download: boolean
    ): Effect.Effect<ConfinedPath, FolderFileRefused>;
    serve(
      root: string,
      requested: string,
      download: boolean
    ): Effect.Effect<ServedFile, FolderFileRefused>;
  }
>()("cairn/server/workspace/FolderFiles") {
  static readonly layer = Layer.effect(
    FolderFiles,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;

      const realOf = (candidate: string, shown: string) =>
        fs.realPath(candidate).pipe(
          Effect.catchTag("PlatformError", () =>
            fs.lstat(candidate).pipe(
              Effect.matchEffect({
                onSuccess: () =>
                  Effect.fail(
                    refused(
                      "not_found",
                      shown,
                      `${shown} is a link to nothing that exists.`
                    )
                  ),
                onFailure: () =>
                  Effect.fail(
                    refused("not_found", shown, `There is no file at ${shown}.`)
                  ),
              })
            )
          )
        );

      const confine = Effect.fn("FolderFiles.confine")(function* (
        root: string,
        requested: string
      ) {
        if (requested.includes("\0") || requested.length > PATH_LIMIT) {
          return yield* refused(
            "bad_path",
            "",
            "Send a path inside the thread's folder, with no NUL byte and under 4,096 characters."
          );
        }

        const realRoot = yield* fs
          .realPath(root)
          .pipe(
            Effect.mapError(() =>
              refused(
                "not_found",
                root,
                `The thread's folder ${root} is gone from the brain's host.`
              )
            )
          );
        const lexical = path.resolve(root, requested === "" ? "." : requested);
        const shown = requested === "" ? "the thread's folder" : requested;

        if (
          !isWithin(path.resolve(root), lexical) &&
          !isWithin(realRoot, lexical)
        ) {
          return yield* refused(
            "outside_folder",
            shown,
            `${shown} is outside the thread's folder, so the brain does not show it.`
          );
        }

        const real = yield* realOf(lexical, shown);

        if (!isWithin(realRoot, real)) {
          return yield* refused(
            "outside_folder",
            shown,
            `${shown} leads outside the thread's folder through a link, so the brain does not show it.`
          );
        }

        return {
          real,
          relative: posixOf(path.relative(realRoot, real)),
        } satisfies ConfinedPath;
      });

      const read = Effect.fn("FolderFiles.read")(function* (
        root: string,
        requested: string
      ) {
        const confined = yield* confine(root, requested);
        const shown = shownOf(confined.relative);
        const handle = yield* opened(confined.real, shown);
        const info = yield* statOf(handle, shown);

        if (info.isDirectory()) {
          return { kind: "directory", path: confined.relative } as const;
        }

        if (!info.isFile()) {
          return yield* refused(
            "not_a_file",
            shown,
            `${shown} is not a regular file, so the brain does not read it.`
          );
        }

        const sizeBytes = info.size;
        const kind = kindOfName(confined.real);

        if (kind === "image" || kind === "pdf") {
          return {
            kind,
            path: confined.relative,
            sizeBytes,
            mimeType: Option.getOrElse(
              mimeTypeOfName(confined.real),
              () => PDF_TYPE
            ),
          } as const;
        }

        const sample = yield* readFrom(handle, TEXT_PREVIEW_BYTES + 1, shown);
        const truncated = sample.length > TEXT_PREVIEW_BYTES;
        const kept = truncated
          ? wholeCharacters(sample.subarray(0, TEXT_PREVIEW_BYTES))
          : sample;

        return Option.match(textOf(kept), {
          onNone: (): FileRead => ({
            kind: "binary",
            path: confined.relative,
            sizeBytes,
          }),
          onSome: (content): FileRead => ({
            kind: kind === "plain" ? "text" : kind,
            path: confined.relative,
            sizeBytes,
            truncated,
            content,
          }),
        });
      }, Effect.scoped);

      const entryOf = Effect.fnUntraced(function* (
        realRoot: string,
        folder: ConfinedPath,
        entry: FileSystem.DirectoryEntry
      ) {
        const child = path.join(folder.real, entry.name);
        const relative =
          folder.relative === ""
            ? entry.name
            : `${folder.relative}/${entry.name}`;
        const target =
          entry.type === "SymbolicLink"
            ? yield* fs.realPath(child).pipe(
                Effect.map((real) =>
                  isWithin(realRoot, real) ? Option.some(real) : Option.none()
                ),
                Effect.orElseSucceed(() => Option.none<string>())
              )
            : Option.some(child);

        if (Option.isNone(target)) {
          return Option.none<ListingEntry>();
        }

        const info = yield* fs.stat(target.value).pipe(Effect.option);

        return Option.flatMap(info, (found): Option.Option<ListingEntry> => {
          if (found.type === "Directory") {
            return Option.some({
              name: entry.name,
              path: relative,
              kind: "directory",
              sizeBytes: Option.none(),
            });
          }

          return found.type === "File"
            ? Option.some({
                name: entry.name,
                path: relative,
                kind: "file",
                sizeBytes: Option.some(Number(found.size)),
              })
            : Option.none();
        });
      });

      const directory = Effect.fn("FolderFiles.directory")(function* (
        root: string,
        requested: string
      ) {
        const folder = yield* confine(root, requested);
        const shown = shownOf(folder.relative);
        const info = yield* fs
          .stat(folder.real)
          .pipe(
            Effect.mapError(() =>
              refused("not_found", shown, `There is nothing at ${shown}.`)
            )
          );

        if (info.type !== "Directory") {
          return yield* refused(
            "not_a_directory",
            shown,
            `${shown} is a file, not a folder.`
          );
        }

        return folder;
      });

      const list = Effect.fn("FolderFiles.list")(function* (
        root: string,
        requested: string
      ) {
        const folder = yield* directory(root, requested);
        const shown = shownOf(folder.relative);
        const realRoot = yield* fs
          .realPath(root)
          .pipe(
            Effect.mapError(() =>
              refused("not_found", root, `The thread's folder ${root} is gone.`)
            )
          );
        const entries = yield* fs
          .readDirectoryEntries(folder.real)
          .pipe(
            Effect.mapError(() =>
              refused(
                "unreadable",
                shown,
                `The brain cannot list ${shown}. Check its permissions.`
              )
            )
          );
        const found = yield* Effect.forEach(
          entries.filter((entry) => entry.name !== ".git"),
          (entry) => entryOf(realRoot, folder, entry),
          { concurrency: LISTING_PROBE_CONCURRENCY }
        );
        const sorted = found
          .flatMap((entry) => Option.toArray(entry))
          .toSorted(
            (left, right) =>
              kindRank(left.kind) - kindRank(right.kind) ||
              left.name.localeCompare(right.name, undefined, {
                numeric: true,
                sensitivity: "base",
              })
          );
        const parent =
          folder.relative === ""
            ? Option.none<string>()
            : Option.some(
                path.posix.dirname(folder.relative) === "."
                  ? ""
                  : path.posix.dirname(folder.relative)
              );

        return {
          path: folder.relative,
          parent,
          entries: sorted.slice(0, LISTING_LIMIT),
          truncated: sorted.length > LISTING_LIMIT,
        } satisfies DirectoryListing;
      });

      const checked = Effect.fnUntraced(function* (
        root: string,
        requested: string,
        download: boolean
      ) {
        const confined = yield* confine(root, requested);
        const shown = shownOf(confined.relative);
        const type = servedTypeOf(confined.real, download);

        if (Option.isNone(type)) {
          return yield* refused(
            "not_servable",
            shown,
            `${shown} is not an image, a PDF or an HTML page, so the brain does not serve it.`
          );
        }

        const handle = yield* opened(confined.real, shown);
        const info = yield* statOf(handle, shown);

        if (!info.isFile()) {
          return yield* refused(
            "not_a_file",
            shown,
            `${shown} is not a regular file, so the brain does not serve it.`
          );
        }

        if (info.size > SERVED_FILE_BYTES) {
          return yield* refused(
            "too_large",
            shown,
            `${shown} is larger than 50 MiB, the most the brain serves.`
          );
        }

        return { confined, shown, type: type.value, handle, size: info.size };
      });

      const servable = Effect.fn("FolderFiles.servable")(function* (
        root: string,
        requested: string,
        download: boolean
      ) {
        const { confined } = yield* checked(root, requested, download);

        return confined;
      }, Effect.scoped);

      const serve = Effect.fn("FolderFiles.serve")(function* (
        root: string,
        requested: string,
        download: boolean
      ) {
        const { confined, shown, type, handle, size } = yield* checked(
          root,
          requested,
          download
        );
        const bytes = yield* readFrom(handle, size, shown);

        return {
          kind: type.kind,
          name: path.basename(confined.real),
          mimeType: type.mimeType,
          bytes,
        } satisfies ServedFile;
      }, Effect.scoped);

      return FolderFiles.of({
        confine,
        directory,
        read,
        list,
        servable,
        serve,
      });
    })
  );
}
