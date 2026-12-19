import { Option, Predicate } from "effect";

import type { Model } from "./Model.ts";
import { JUMP_OFFSET_PX, Place } from "./Model.ts";

export const MIN_BUFFER_PX = 800;

export const DEFAULT_VIEWPORT_PX = 900;

export const PROBE_ROWS = 12;

export const MAX_UNMEASURED_DRAWN = 32;

export type Slot =
  | { readonly kind: "row"; readonly index: number }
  | { readonly kind: "gap"; readonly key: string; readonly height: number };

export interface Layout {
  readonly start: number;
  readonly slots: ReadonlyArray<Slot>;
  readonly probe: ReadonlyArray<number>;
  readonly totalHeight: number;
  readonly endSpace: number;
  readonly following: boolean;
}

export interface Rows {
  readonly keys: ReadonlyArray<string>;
  readonly estimate: (index: number) => number;
  readonly current: (index: number) => boolean;
}

const AHEAD_BUFFERS = 20;

const NEAR_TOP_BUFFERS = 2;

const bufferOf = (viewport: number): number =>
  Math.max(MIN_BUFFER_PX, viewport);

const viewportOf = (model: Model): number =>
  model.viewportHeight > 0 ? model.viewportHeight : DEFAULT_VIEWPORT_PX;

export const aheadPx = (model: Model): number =>
  AHEAD_BUFFERS * bufferOf(viewportOf(model));

export const nearTop = (model: Model, scrollTop: number): boolean =>
  scrollTop < NEAR_TOP_BUFFERS * bufferOf(viewportOf(model));

export const frozenHeight = (
  model: Model,
  key: string
): Option.Option<number> =>
  Option.fromUndefinedOr(model.heights[key] ?? model.stale[key]);

const tailStart = (rows: Rows, viewport: number): number => {
  const wanted = viewport + 2 * bufferOf(viewport);
  let filled = 0;
  let index = rows.keys.length;

  while (index > 0 && filled < wanted) {
    index -= 1;
    filled += rows.estimate(index);
  }

  return index;
};

const placedKey = (model: Model): Option.Option<string> => {
  const { place } = model;

  if (Predicate.isTagged(place, "Anchored")) {
    return Option.some(place.key);
  }

  return Predicate.isTagged(place, "Row") && model.jumpSeq !== 0
    ? Option.some(place.key)
    : Option.none();
};

interface Span {
  readonly first: number;
  readonly last: number;
}

const selectedSpan = (model: Model, rows: Rows): Option.Option<Span> => {
  const indices = model.selected
    .map((key) => rows.keys.indexOf(key))
    .filter((index) => index !== -1);

  return indices.length === 0
    ? Option.none()
    : Option.some({
        first: Math.min(...indices),
        last: Math.max(...indices),
      });
};

const rangeStart = (
  model: Model,
  rows: Rows,
  viewport: number,
  selected: Option.Option<Span>
): number => {
  if (model.broken === "estimate") {
    return 0;
  }

  const measured = rows.keys.findIndex((key) =>
    Option.isSome(frozenHeight(model, key))
  );

  const start = measured === -1 ? tailStart(rows, viewport) : measured;
  const placed = Option.match(placedKey(model), {
    onNone: () => -1,
    onSome: (key) => rows.keys.indexOf(key),
  });
  const held = Option.match(selected, {
    onNone: () => start,
    onSome: (span) => Math.min(start, span.first),
  });

  return placed === -1 ? held : Math.min(held, placed);
};

interface Windowed {
  readonly start: number;
  readonly known: ReadonlyArray<boolean>;
  readonly heights: ReadonlyArray<number>;
  readonly drawn: ReadonlyArray<boolean>;
  readonly first: number;
  readonly last: number;
  readonly top: number;
  readonly windowBottom: number;
  readonly buffer: number;
  readonly totalHeight: number;
  readonly endSpace: number;
}

const rowIndexOf = (rows: Rows, start: number, key: string): number =>
  key === "" ? -1 : rows.keys.indexOf(key, start);

const topOf = (
  model: Model,
  rows: Rows,
  start: number,
  heights: ReadonlyArray<number>,
  endTop: number
): number => {
  const { place } = model;

  if (place._tag === "End") {
    return Math.max(0, endTop);
  }

  const row = rowIndexOf(rows, start, place.key);

  if (row === -1 || model.broken === "extend") {
    return model.scrollTop;
  }

  const above = heights
    .slice(0, row - start)
    .reduce((sum, height) => sum + height, 0);

  return Math.max(0, above - place.offset);
};

const endSpaceOf = (
  model: Model,
  rows: Rows,
  start: number,
  heights: ReadonlyArray<number>,
  viewport: number
): number =>
  Option.match(model.reserve, {
    onNone: () => 0,
    onSome: (key) => {
      const row = rowIndexOf(rows, start, key);

      if (row === -1) {
        return Math.max(0, viewport - JUMP_OFFSET_PX);
      }

      const below = heights
        .slice(row - start)
        .reduce((sum, height) => sum + height, 0);

      return Math.max(0, viewport - JUMP_OFFSET_PX - below);
    },
  });

const windowOf = (model: Model, rows: Rows): Windowed => {
  const viewport = viewportOf(model);
  const buffer = bufferOf(viewport);
  const selected = selectedSpan(model, rows);
  const start = rangeStart(model, rows, viewport, selected);
  const known: Array<boolean> = [];
  const heights: Array<number> = [];

  for (let index = start; index < rows.keys.length; index += 1) {
    const frozen = frozenHeight(model, rows.keys[index] ?? "");

    known.push(Option.isSome(frozen));
    heights.push(Option.getOrElse(frozen, () => rows.estimate(index)));
  }

  const totalHeight = heights.reduce((sum, height) => sum + height, 0);
  const endSpace = endSpaceOf(model, rows, start, heights, viewport);

  const top = topOf(model, rows, start, heights, totalHeight - viewport);

  const windowTop = top - buffer;
  const windowBottom = top + viewport + buffer;
  const drawn: Array<boolean> = [];
  let first = rows.keys.length;
  let last = start - 1;
  let offsetTop = 0;
  let unmeasuredDrawn = 0;

  const isSelected = (index: number): boolean =>
    Option.exists(
      selected,
      (span) => index >= span.first && index <= span.last
    );

  for (const [offset, height] of heights.entries()) {
    const near = offsetTop + height > windowTop && offsetTop < windowBottom;
    const unmeasured = known[offset] !== true && model.broken !== "estimate";

    const draws =
      isSelected(start + offset) ||
      (near && (!unmeasured || unmeasuredDrawn < MAX_UNMEASURED_DRAWN));

    drawn.push(draws);
    unmeasuredDrawn += draws && unmeasured ? 1 : 0;

    if (near) {
      first = Math.min(first, start + offset);
      last = Math.max(last, start + offset);
    }

    offsetTop += height;
  }

  return {
    start,
    known,
    heights,
    drawn,
    first,
    last,
    top,
    windowBottom,
    buffer,
    totalHeight,
    endSpace,
  };
};

const slotsOf = (
  model: Model,
  rows: Rows,
  range: Windowed
): ReadonlyArray<Slot> => {
  const slots: Array<Slot> = [];
  let gap: Option.Option<{ key: string; height: number }> = Option.none();

  const closeGap = () => {
    Option.map(gap, (open) => {
      slots.push({ kind: "gap", key: open.key, height: open.height });
    });
    gap = Option.none();
  };

  for (const [offset, height] of range.heights.entries()) {
    const index = range.start + offset;

    if (range.drawn[offset] === true) {
      closeGap();
      slots.push({ kind: "row", index });
    } else if (range.known[offset] === true || model.broken === "estimate") {
      gap = Option.some(
        Option.match(gap, {
          onNone: () => ({ key: rows.keys[index] ?? "", height }),
          onSome: (open) => ({ key: open.key, height: open.height + height }),
        })
      );
    }
  }

  closeGap();

  return slots;
};

const refreshOf = (
  model: Model,
  rows: Rows,
  range: Windowed
): ReadonlyArray<number> => {
  const offsets: Array<number> = [];
  let offsetTop = 0;

  for (const height of range.heights) {
    offsets.push(offsetTop);
    offsetTop += height;
  }

  const farBelow = (index: number): boolean =>
    (offsets[index - range.start] ?? 0) > range.windowBottom + range.buffer;

  const wanted = (index: number): boolean =>
    range.drawn[index - range.start] !== true &&
    (model.heights[rows.keys[index] ?? ""] === undefined ||
      (!rows.current(index) && !farBelow(index)));

  const probe: Array<number> = [];

  for (
    let index = Math.max(range.start, range.first);
    index <= range.last && probe.length < PROBE_ROWS;
    index += 1
  ) {
    if (wanted(index)) {
      probe.push(index);
    }
  }

  let up = Math.min(range.first, rows.keys.length) - 1;
  let down = range.last + 1;

  while (
    probe.length < PROBE_ROWS &&
    (up >= range.start || down < rows.keys.length)
  ) {
    if (up >= range.start && wanted(up)) {
      probe.push(up);
    }

    if (down < rows.keys.length && probe.length < PROBE_ROWS && wanted(down)) {
      probe.push(down);
    }

    up -= 1;
    down += 1;
  }

  return probe;
};

const probeOf = (
  model: Model,
  rows: Rows,
  range: Windowed
): ReadonlyArray<number> => {
  if (model.broken === "estimate" || model.scrolling || model.width === 0) {
    return [];
  }

  const extend =
    range.top < aheadPx(model) &&
    (!Predicate.isTagged(model.place, "Row") || model.extending);

  const refresh = refreshOf(model, rows, range);
  const room = extend ? PROBE_ROWS - refresh.length : 0;

  const above = Array.from(
    { length: Math.max(0, Math.min(room, range.start)) },
    (_, offset) => range.start - 1 - offset
  );

  return [...refresh, ...above];
};

const ROUNDING_PX = 1;

const EDGE_PX = 4;

type RowHeights = Pick<Rows, "keys" | "estimate">;

const heightOf = (model: Model, rows: RowHeights, index: number): number =>
  Option.getOrElse(frozenHeight(model, rows.keys[index] ?? ""), () =>
    rows.estimate(index)
  );

const contentHeight = (model: Model, rows: RowHeights): number =>
  rows.keys.reduce((sum, _, index) => sum + heightOf(model, rows, index), 0);

export const fitsViewport = (model: Model, rows: RowHeights): boolean =>
  rows.keys.every((key) => Option.isSome(frozenHeight(model, key))) &&
  contentHeight(model, rows) <= viewportOf(model) + ROUNDING_PX;

export const rowsInView = (
  model: Model,
  rows: RowHeights
): ReadonlySet<string> => {
  const { place } = model;
  const viewport = viewportOf(model);
  const last = Math.max(0, contentHeight(model, rows) - viewport);
  const placed = place._tag === "End" ? -1 : rows.keys.indexOf(place.key);
  const tops = [0];

  for (const index of rows.keys.keys()) {
    tops.push((tops[index] ?? 0) + heightOf(model, rows, index));
  }

  const top =
    place._tag === "End" || placed === -1
      ? last
      : Math.min(last, Math.max(0, (tops[placed] ?? 0) - place.offset));

  return new Set(
    rows.keys.filter(
      (_, index) =>
        (tops[index] ?? 0) >= top - ROUNDING_PX &&
        (tops[index + 1] ?? 0) <= top + viewport + ROUNDING_PX
    )
  );
};

export const placeShowing = (
  model: Model,
  keys: ReadonlyArray<string>,
  key: string
): Option.Option<Place> => {
  const row = keys.indexOf(key);

  if (model.viewportHeight === 0 || row === -1) {
    return Option.none();
  }

  let fromEnd = 0;

  for (const below of keys.slice(row).toReversed()) {
    const height = frozenHeight(model, below);

    if (fromEnd > model.viewportHeight) {
      break;
    }

    if (Option.isNone(height)) {
      return Option.none();
    }

    fromEnd += height.value;
  }

  if (fromEnd <= model.viewportHeight) {
    return Option.some(Place.End());
  }

  const room = Option.match(frozenHeight(model, key), {
    onNone: () => JUMP_OFFSET_PX,
    onSome: (height) => model.viewportHeight - height,
  });

  return Option.some(
    Place.Row({
      key,
      offset: Math.min(JUMP_OFFSET_PX, Math.max(EDGE_PX, room)),
    })
  );
};

export const layoutOf = (model: Model, rows: Rows): Layout => {
  const range = windowOf(model, rows);

  return {
    start: range.start,
    slots: slotsOf(model, rows, range),
    probe: probeOf(model, rows, range),
    totalHeight: range.totalHeight,
    endSpace: range.endSpace,
    following:
      Predicate.isTagged(model.place, "End") ||
      (Predicate.isTagged(model.place, "Anchored") && range.endSpace === 0),
  };
};
