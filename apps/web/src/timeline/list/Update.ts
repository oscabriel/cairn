import { Array as Arr, Option, Record } from "effect";
import { UiStruct } from "effect/ui";

import { aheadPx, nearTop } from "./Layout.ts";
import type { Measurement } from "./Message.ts";
import { Message } from "./Message.ts";
import type { Heights, Model, Revisions } from "./Model.ts";
import { JUMP_OFFSET_PX, Place } from "./Model.ts";

export const scrollToEnd = (model: Model): Model =>
  UiStruct.evolve(model, {
    place: () => Place.End(),
    reserve: () => Option.none(),
  });

export const anchorRow = (model: Model, key: string): Model =>
  UiStruct.evolve(model, {
    place: () => Place.Anchored({ key, offset: JUMP_OFFSET_PX }),
    jumpSeq: (seq) => seq + 1,
    reserve: () => Option.some(key),
  });

const reserveAfter = (
  reserve: Option.Option<string>,
  place: Place
): Option.Option<string> =>
  Place.match(place, {
    End: () => Option.none(),
    Row: () => reserve,
    Anchored: ({ key }) => Option.some(key),
  });

const sameKeys = Arr.makeEquivalence<string>((a, b) => a === b);

const selectedAs = (model: Model, keys: ReadonlyArray<string>): Model =>
  sameKeys(model.selected, keys)
    ? model
    : UiStruct.evolve(model, { selected: () => keys });

export const scrollToRow = (
  model: Model,
  key: string,
  offset = JUMP_OFFSET_PX
): Model =>
  UiStruct.evolve(model, {
    place: () => Place.Row({ key, offset }),
    jumpSeq: (seq) => seq + 1,
  });

export const moveTo = (model: Model, place: Place): Model =>
  Place.match(place, {
    End: () => scrollToEnd(model),
    Anchored: ({ key }) => anchorRow(model, key),
    Row: ({ key, offset }) => scrollToRow(model, key, offset),
  });

const overlay = (base: Heights, top: Heights): Heights =>
  Record.isEmptyRecord(top) ? base : Record.union(base, top, (_, next) => next);

const overlayRevisions = (base: Revisions, top: Revisions): Revisions =>
  Record.union(base, top, (_, next) => next);

const invalidate = (model: Model): Model =>
  UiStruct.evolve(model, {
    stale: (stale) => overlay(stale, model.heights),
    heights: () => ({}),
  });

const atWidth = (model: Model, width: number): Model => {
  if (width === model.width) {
    return model;
  }

  const moved = model.width === 0 ? model : invalidate(model);

  return UiStruct.evolve(moved, { width: () => width });
};

const withRevisions = (
  model: Model,
  rows: ReadonlyArray<Measurement>
): Model => {
  const revised = rows.filter(
    (row) => model.revisions[row.key] !== row.revision
  );

  return revised.length === 0
    ? model
    : UiStruct.evolve(model, {
        revisions: (revisions) =>
          overlayRevisions(
            revisions,
            Record.fromEntries(revised.map((row) => [row.key, row.revision]))
          ),
      });
};

const measured = (
  model: Model,
  width: number,
  rows: ReadonlyArray<Measurement>,
  offScreen: boolean
): Model => {
  const sized = atWidth(model, width);
  const changed = rows.filter((row) => sized.heights[row.key] !== row.height);

  if (offScreen && sized.scrolling) {
    const dropped = new Set(
      changed.flatMap((row) =>
        sized.heights[row.key] === undefined ? [] : [row.key]
      )
    );

    return dropped.size === 0
      ? sized
      : UiStruct.evolve(sized, {
          stale: (stale) =>
            overlay(
              stale,
              Record.filter(sized.heights, (_, key) => dropped.has(key))
            ),
          heights: (heights) =>
            Record.filter(heights, (_, key) => !dropped.has(key)),
        });
  }

  const revised = withRevisions(sized, rows);

  return changed.length === 0
    ? revised
    : UiStruct.evolve(revised, {
        heights: (heights) =>
          overlay(
            heights,
            Record.fromEntries(changed.map((row) => [row.key, row.height]))
          ),
      });
};

export const update = (model: Model, message: Message): Model =>
  Message.match(message, {
    Resized: ({ height, width }) =>
      UiStruct.evolve(atWidth(model, width), { viewportHeight: () => height }),
    Scrolled: ({ byUser, jumpSeq, place, scrollTop, viewportHeight }) =>
      UiStruct.evolve(model, {
        scrollTop: () => scrollTop,
        viewportHeight: () => viewportHeight,
        place: (held) => (jumpSeq < model.jumpSeq ? held : place),
        reserve: (reserve) =>
          jumpSeq < model.jumpSeq ? reserve : reserveAfter(reserve, place),
        scrolling: (scrolling) => scrolling || byUser,
        extending: (extending) =>
          !byUser && extending && scrollTop < aheadPx(model),
      }),
    SettledScroll: () =>
      UiStruct.evolve(model, {
        scrolling: () => false,
        extending: () => nearTop(model, model.scrollTop),
      }),
    MeasuredRows: ({ offScreen, rows, width }) =>
      measured(model, width, rows, offScreen),
    InvalidatedHeights: () => invalidate(model),
    Selected: ({ keys }) => selectedAs(model, keys),
  });

export const keepRows = (model: Model, keys: ReadonlySet<string>): Model => {
  const keep = <Value>(
    values: Readonly<Record<string, Value>>
  ): Readonly<Record<string, Value>> =>
    Object.keys(values).every((key) => keys.has(key))
      ? values
      : Record.filter(values, (_, key) => keys.has(key));

  return UiStruct.evolve(model, {
    heights: keep,
    revisions: keep,
    stale: keep,
  });
};
