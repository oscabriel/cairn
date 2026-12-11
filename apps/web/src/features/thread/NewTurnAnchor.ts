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

const framedOn = (
  list: ListModel,
  key: string,
  next: Option.Option<string>
): ListModel =>
  UiStruct.evolve(list, {
    reserve: () => next,
    place: (place) =>
      Predicate.isTagged(place, "Anchored") && place.key === key
        ? Option.match(next, {
            onNone: () => Place.End(),
            onSome: (found) =>
              Place.Anchored({ key: found, offset: place.offset }),
          })
        : place,
  });

const sendGone = (
  key: string,
  rows: ReadonlyArray<TimelineRow>,
  outbox: ReadonlyArray<OutboxEntry>
): boolean =>
  !rows.some((row) => row.key === key) &&
  !outbox.some((held) => outboxRowKey(held.requestId) === key);

export const framedList = (
  list: ListModel,
  rows: ReadonlyArray<TimelineRow>,
  entries: ReadonlyArray<ParsedEntry>,
  outbox: ReadonlyArray<OutboxEntry>
): ListModel =>
  Option.match(list.reserve, {
    onNone: () => list,
    onSome: (key) =>
      Option.match(replacementOf(key, rows, entries, outbox), {
        onSome: (next) => framedOn(list, key, Option.some(next)),
        onNone: () =>
          sendGone(key, rows, outbox)
            ? framedOn(list, key, Option.none())
            : list,
      }),
  });
