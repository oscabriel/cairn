import {
  ChangedFilePath,
  CheckpointTurn,
} from "@cairn/domain/aggregates/Checkpoint";
import type { ThreadId } from "@cairn/domain/Ids";
import { NonNegativeInt } from "@cairn/domain/Types";
import { Option, Schema } from "effect";

export const SnapshotTree = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u)
);

export const DiffEnd = Schema.Union([
  Schema.TaggedStruct("Checkpoint", { turn: CheckpointTurn }),
  Schema.TaggedStruct("WorkingTree", { tree: SnapshotTree }),
]);

export type DiffEnd = typeof DiffEnd.Type;

export const DiffRange = Schema.Struct({ from: CheckpointTurn, to: DiffEnd });

export type DiffRange = typeof DiffRange.Type;

export const ChangeKind = Schema.Literals(["text", "binary", "generated"]);

export type ChangeKind = typeof ChangeKind.Type;

export const ChangedEntry = Schema.Struct({
  path: ChangedFilePath,
  kind: ChangeKind,
  added: Schema.OptionFromNullOr(NonNegativeInt),
  removed: Schema.OptionFromNullOr(NonNegativeInt),
});

export type ChangedEntry = typeof ChangedEntry.Type;

export const CheckpointMark = Schema.Struct({
  turn: CheckpointTurn,
  at: Schema.DateTimeUtcFromString,
  captured: Schema.Boolean,
  files: NonNegativeInt,
});

export type CheckpointMark = typeof CheckpointMark.Type;

export const ChangesSummary = Schema.Struct({
  checkpoints: Schema.Array(CheckpointMark),
  range: Schema.OptionFromNullOr(DiffRange),
  files: Schema.Array(ChangedEntry),
  omittedFiles: NonNegativeInt,
});

export type ChangesSummary = typeof ChangesSummary.Type;

export const FilePatch = Schema.Struct({
  path: ChangedFilePath,
  kind: ChangeKind,
  patch: Schema.String,
  truncated: Schema.Boolean,
});

export type FilePatch = typeof FilePatch.Type;

export const ChangesRange = Schema.Struct({
  from: Schema.Option(Schema.String),
  to: Schema.String,
  ignoreWhitespace: Schema.Boolean,
});

export type ChangesRange = typeof ChangesRange.Type;

export const endParam = (end: DiffEnd): string =>
  end._tag === "Checkpoint" ? String(end.turn) : `tree:${end.tree}`;

export const exactRange = (
  range: DiffRange,
  ignoreWhitespace: boolean
): ChangesRange => ({
  from: Option.some(String(range.from)),
  to: endParam(range.to),
  ignoreWhitespace,
});

export const changesPath = (
  threadId: ThreadId,
  range: ChangesRange,
  path: Option.Option<string>
): string => {
  const params = new URLSearchParams();

  if (Option.isSome(range.from)) {
    params.set("from", range.from.value);
  }

  params.set("to", range.to);

  if (range.ignoreWhitespace) {
    params.set("whitespace", "ignore");
  }

  if (Option.isSome(path)) {
    params.set("path", path.value);
  }

  return `/api/threads/${encodeURIComponent(threadId)}/changes?${params.toString()}`;
};
