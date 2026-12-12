import { BrainId, ThreadId } from "@cairn/domain/Ids";
import { Effect, Option, Schema } from "effect";
import { Query, UiSchema } from "effect/ui";

import { BrainAccess } from "./BrainAccess.ts";
import { BrainCallFailed } from "./BrainCommands.ts";
import { BrainHttp } from "./BrainHttp.ts";
import type { BrainTarget } from "./BrainHttp.ts";
import {
  CommandScope,
  DirectoryListing,
  MediaFileKind,
  PathEntry,
  TextFileKind,
} from "./BrainWire.ts";
import {
  ContentSearchOptions,
  ContentSearchResult,
} from "./ContentSearchWire.ts";

export const FilePreview = UiSchema.TaggedEnum({
  Text: {
    kind: TextFileKind,
    path: Schema.String,
    sizeBytes: Schema.Int,
    truncated: Schema.Boolean,
    content: Schema.String,
    url: Schema.Option(Schema.String),
  },
  Media: {
    kind: MediaFileKind,
    path: Schema.String,
    sizeBytes: Schema.Int,
    mimeType: Schema.String,
    url: Schema.String,
  },
  Binary: { path: Schema.String, sizeBytes: Schema.Int },
  Directory: { listing: DirectoryListing },
});

export type FilePreview = typeof FilePreview.Type;

export const PATH_SEARCH_LIMIT = 40;

export const PathSearch = Schema.Struct({
  query: Schema.String,
  entries: Schema.Array(PathEntry),
  truncated: Schema.Boolean,
});

export type PathSearch = typeof PathSearch.Type;

export class FilePreviewQuery extends Query.Service<FilePreviewQuery>()(
  "cairn/web/FilePreviewQuery",
  {
    args: { brainId: BrainId, threadId: ThreadId, path: Schema.String },
    success: FilePreview,
    error: BrainCallFailed,
    staleTime: "5 seconds",
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const access = yield* BrainAccess;
      const http = yield* BrainHttp;

      const signedUrl = (
        target: BrainTarget,
        threadId: ThreadId,
        path: string
      ) =>
        Effect.map(
          http.mintAssetUrl(target, {
            resource: { _tag: "ThreadFile", threadId, path },
          }),
          (minted) => `${target.baseUrl}${minted.url}`
        );

      const previewOf = Effect.fnUntraced(function* (
        target: BrainTarget,
        threadId: ThreadId,
        path: string
      ) {
        const read = yield* http.readFile(target, threadId, path);

        if (read.kind === "directory") {
          return FilePreview.Directory({
            listing: yield* http.listDirectory(target, threadId, read.path),
          });
        }

        if (read.kind === "binary") {
          return FilePreview.Binary({
            path: read.path,
            sizeBytes: read.sizeBytes,
          });
        }

        if ("mimeType" in read) {
          return FilePreview.Media({
            ...read,
            url: yield* signedUrl(target, threadId, read.path),
          });
        }

        return FilePreview.Text({
          ...read,
          url:
            read.kind === "html"
              ? yield* signedUrl(target, threadId, read.path).pipe(
                  Effect.option
                )
              : Option.none(),
        });
      });

      return ({ brainId, threadId, path }) =>
        Effect.flatMap(access.targetOf(brainId), (target) =>
          previewOf(target, threadId, path)
        );
    })
  );
}

export class PathSearchQuery extends Query.Service<PathSearchQuery>()(
  "cairn/web/PathSearchQuery",
  {
    args: {
      brainId: BrainId,
      scope: CommandScope,
      query: Schema.String,
      limit: Schema.Finite,
    },
    success: PathSearch,
    error: BrainCallFailed,
    staleTime: "10 seconds",
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const access = yield* BrainAccess;
      const http = yield* BrainHttp;

      return ({ brainId, scope, query, limit }) =>
        Effect.flatMap(access.targetOf(brainId), (target) =>
          Effect.map(
            http.searchPaths(target, scope, query, limit),
            (found): PathSearch => ({ query, ...found })
          )
        );
    })
  );
}

export class ContentSearchQuery extends Query.Service<ContentSearchQuery>()(
  "cairn/web/ContentSearchQuery",
  {
    args: {
      brainId: BrainId,
      threadId: ThreadId,
      text: Schema.String,
      options: ContentSearchOptions,
      limit: Schema.Finite,
    },
    success: ContentSearchResult,
    error: BrainCallFailed,
    staleTime: "10 seconds",
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const access = yield* BrainAccess;
      const http = yield* BrainHttp;

      return ({ brainId, threadId, text, options, limit }) =>
        Effect.flatMap(access.targetOf(brainId), (target) =>
          http.searchContents(target, threadId, { text, options, limit })
        );
    })
  );
}
