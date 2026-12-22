import type { ThreadId } from "@cairn/domain/Ids";
import type { DiffEnd, DiffRange } from "@cairn/domain/wire/Changes";
import { Option, Schema } from "effect";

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
