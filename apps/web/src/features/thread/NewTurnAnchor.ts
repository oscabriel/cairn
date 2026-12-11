import { Option, Predicate } from "effect";
import { UiStruct } from "effect/ui";

import type { Model as ListModel } from "../../timeline/list/Model.ts";
import { Place } from "../../timeline/list/Model.ts";
import { anchorRow } from "../../timeline/list/Update.ts";
import type { OutboxEntry, TimelineRow } from "./TranscriptModel.ts";
import { claimsOutbox, outboxRowKey } from "./TranscriptModel.ts";
import type { ParsedEntry } from "./TranscriptParse.ts";

export const anchorSend = (list: ListModel, requestId: string): ListModel =>
  anchorRow(list, outboxRowKey(requestId));

const claimed = (
  entry: ParsedEntry,
  key: string,
  outbox: ReadonlyArray<OutboxEntry>
): boolean =>
  entry._tag === "User" &&
  (Option.exists(
    entry.requestId,
    (requestId) => outboxRowKey(requestId) === key
  ) ||
    outbox.some(
      (held) =>
        outboxRowKey(held.requestId) === key && claimsOutbox(entry, held)
    ));

const replacementOf = (
  key: string,
  rows: ReadonlyArray<TimelineRow>,
  entries: ReadonlyArray<ParsedEntry>,
  outbox: ReadonlyArray<OutboxEntry>
): Option.Option<string> => {
  if (rows.some((row) => row.key === key)) {
    return Option.none();
  }

  return Option.flatMap(
    Option.fromUndefinedOr(
      entries.find((entry) => claimed(entry, key, outbox))
    ),
    (entry) =>
      Option.map(
        Option.fromUndefinedOr(
          rows.find(
            (row) => row._tag === "User" && row.entryId === entry.entryId
          )
        ),
        (row) => row.key
      )
  );
};

export const framedList = (
  list: ListModel,
  rows: ReadonlyArray<TimelineRow>,
  entries: ReadonlyArray<ParsedEntry>,
  outbox: ReadonlyArray<OutboxEntry>
): ListModel =>
  Option.match(
    Option.flatMap(list.reserve, (key) =>
      Option.map(replacementOf(key, rows, entries, outbox), (next) => ({
        key,
        next,
      }))
    ),
    {
      onNone: () => list,
      onSome: ({ key, next }) =>
        UiStruct.evolve(list, {
          reserve: () => Option.some(next),
          place: (place) =>
            Predicate.isTagged(place, "Anchored") && place.key === key
              ? Place.Anchored({ key: next, offset: place.offset })
              : place,
        }),
    }
  );
