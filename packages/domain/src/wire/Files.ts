import { Schema } from "effect";

import { Title, WorkspacePath } from "../Types.ts";

export const TextFileKind = Schema.Literals([
  "text",
  "markdown",
  "delimited",
  "html",
]);

export type TextFileKind = typeof TextFileKind.Type;

export const MediaFileKind = Schema.Literals(["image", "pdf"]);

export type MediaFileKind = typeof MediaFileKind.Type;

export const FileRead = Schema.Union([
  Schema.Struct({
    kind: TextFileKind,
    path: Schema.String,
    sizeBytes: Schema.Int,
    truncated: Schema.Boolean,
    content: Schema.String,
  }),
  Schema.Struct({
    kind: MediaFileKind,
    path: Schema.String,
    sizeBytes: Schema.Int,
    mimeType: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("binary"),
    path: Schema.String,
    sizeBytes: Schema.Int,
  }),
  Schema.Struct({
    kind: Schema.Literal("directory"),
    path: Schema.String,
  }),
]);

export type FileRead = typeof FileRead.Type;

export const PathKind = Schema.Literals(["file", "directory"]);

export type PathKind = typeof PathKind.Type;

export const DirectoryEntry = Schema.Struct({
  name: Schema.String,
  path: Schema.String,
  kind: PathKind,
  sizeBytes: Schema.OptionFromNullOr(Schema.Int),
});

export type DirectoryEntry = typeof DirectoryEntry.Type;

export const DirectoryListing = Schema.Struct({
  path: Schema.String,
  parent: Schema.OptionFromNullOr(Schema.String),
  entries: Schema.Array(DirectoryEntry),
  truncated: Schema.Boolean,
});

export type DirectoryListing = typeof DirectoryListing.Type;

export const PathEntry = Schema.Struct({
  path: Schema.String,
  kind: PathKind,
});

export type PathEntry = typeof PathEntry.Type;

export const PathSearchResult = Schema.Struct({
  entries: Schema.Array(PathEntry),
  truncated: Schema.Boolean,
});

export type PathSearchResult = typeof PathSearchResult.Type;

export const ContentRange = Schema.Struct({
  start: Schema.Int,
  end: Schema.Int,
});

export type ContentRange = typeof ContentRange.Type;

export const ContentMatch = Schema.Struct({
  path: Schema.String,
  line: Schema.Int,
  text: Schema.String,
  ranges: Schema.Array(ContentRange),
});

export type ContentMatch = typeof ContentMatch.Type;

export const ContentSearchResult = Schema.Struct({
  matches: Schema.Array(ContentMatch),
  truncated: Schema.Boolean,
});

export type ContentSearchResult = typeof ContentSearchResult.Type;

export const FolderEntry = Schema.Struct({
  name: Schema.String,
  path: Schema.String,
  isRepo: Schema.Boolean,
});

export type FolderEntry = typeof FolderEntry.Type;

export const FolderListing = Schema.Struct({
  path: Schema.String,
  parent: Schema.OptionFromNullOr(Schema.String),
  folders: Schema.Array(FolderEntry),
});

export type FolderListing = typeof FolderListing.Type;

export const CloneRepoRequest = Schema.Struct({
  address: Schema.String.check(Schema.isMaxLength(2048)),
  parent: WorkspacePath,
});

export type CloneRepoRequest = typeof CloneRepoRequest.Type;

export const CreateRepoRequest = Schema.Struct({
  title: Title,
  parent: WorkspacePath,
});

export type CreateRepoRequest = typeof CreateRepoRequest.Type;

export const NewFolder = Schema.Struct({ path: Schema.String });

export type NewFolder = typeof NewFolder.Type;
