import { assert, describe, it } from "@effect/vitest";
import { Option } from "effect";

import type { Rows } from "../src/timeline/list/Layout.ts";
import {
  fitsViewport,
  layoutOf,
  MAX_UNMEASURED_DRAWN,
  placeShowing,
  PROBE_ROWS,
  rowsInView,
} from "../src/timeline/list/Layout.ts";
import { Message } from "../src/timeline/list/Message.ts";
import type { Model } from "../src/timeline/list/Model.ts";
import { init, isMeasuredAt, Place } from "../src/timeline/list/Model.ts";
import { keepRows, update } from "../src/timeline/list/Update.ts";

const ROW_PX = 100;

const rowsOf = (
  count: number,
  changed: ReadonlySet<number> = new Set()
): Rows => ({
  keys: Array.from({ length: count }, (_, index) => `r${String(index)}`),
  estimate: () => ROW_PX,
  current: (index) => !changed.has(index),
});

const heightsFor = (from: number, to: number): Record<string, number> =>
  Object.fromEntries(
    Array.from({ length: to - from }, (_, offset) => [
      `r${String(from + offset)}`,
      ROW_PX,
    ])
  );

const listOf = (fields: Partial<Model>): Model => ({
  ...init("list"),
  width: 800,
  viewportHeight: 1000,
  ...fields,
});

const drawnIndices = (model: Model, rows: Rows): ReadonlyArray<number> =>
  layoutOf(model, rows).slots.flatMap((slot) =>
    slot.kind === "row" ? [slot.index] : []
  );

const gapHeights = (model: Model, rows: Rows): ReadonlyArray<number> =>
  layoutOf(model, rows).slots.flatMap((slot) =>
    slot.kind === "gap" ? [slot.height] : []
  );

describe("the scroll range", () => {
  it("holds only the end of a list with nothing measured, drawn, and measures nothing yet", () => {
    const layout = layoutOf(init("list"), rowsOf(100));

    assert.strictEqual(layout.start, 73);
    assert.isTrue(layout.slots.every((slot) => slot.kind === "row"));
    assert.deepStrictEqual(layout.probe, []);
  });

  it("starts at the oldest measured row: older rows are not laid out at all", () => {
    const model = listOf({ heights: heightsFor(60, 100) });
    const layout = layoutOf(model, rowsOf(100));

    assert.strictEqual(layout.start, 60);
    assert.strictEqual(layout.totalHeight, 40 * ROW_PX);
  });

  it("parks rows beyond the buffer behind one gap of their exact heights", () => {
    const heights = { ...heightsFor(0, 100), r10: 250 };
    const model = listOf({ heights, place: Place.End() });
    const rows = rowsOf(100);

    assert.deepStrictEqual(drawnIndices(model, rows).slice(0, 2), [80, 81]);
    assert.deepStrictEqual(gapHeights(model, rows), [80 * ROW_PX + 150]);
  });

  it("draws a row the list never measured where the reader is, and measures one elsewhere first", () => {
    const heights = { ...heightsFor(0, 100) };

    delete heights.r5;
    delete heights.r95;

    const model = listOf({ heights, place: Place.End() });
    const layout = layoutOf(model, rowsOf(100));

    assert.include(drawnIndices(model, rowsOf(100)), 95);
    assert.notInclude(drawnIndices(model, rowsOf(100)), 5);
    assert.deepStrictEqual(gapHeights(model, rowsOf(100)), [79 * ROW_PX]);
    assert.include(layout.probe, 5);
  });

  it("draws at most a frame's worth of rows it never measured at once, as a page of history lands", () => {
    const model = listOf({
      heights: { ...heightsFor(0, 1), ...heightsFor(61, 100) },
      place: Place.Row({ key: "r0", offset: 0 }),
      scrollTop: 0,
      viewportHeight: 4000,
    });

    const drawn = drawnIndices(model, rowsOf(100));

    assert.strictEqual(
      drawn.filter((index) => index >= 1 && index <= 60).length,
      MAX_UNMEASURED_DRAWN
    );
    assert.strictEqual(layoutOf(model, rowsOf(100)).probe[0], 33);
  });

  it("keeps the reader's row drawn when history taller than the window joins above it", () => {
    const model = listOf({
      heights: heightsFor(12, 100),
      place: Place.Row({ key: "r12", offset: 0 }),
      scrollTop: 0,
    });

    const joined = update(
      model,
      Message.MeasuredRows({
        width: 800,
        rows: Array.from({ length: 12 }, (_, index) => ({
          key: `r${String(index)}`,
          revision: "1",
          height: 250,
        })),
        offScreen: true,
      })
    );

    const rows = rowsOf(100);

    assert.strictEqual(layoutOf(joined, rows).start, 0);
    assert.include(drawnIndices(joined, rows), 12);
    assert.notInclude(drawnIndices({ ...joined, broken: "extend" }, rows), 12);
  });

  it("lays every row out at an estimate under the broken `estimate` control", () => {
    const model = listOf({ heights: heightsFor(90, 100), broken: "estimate" });
    const layout = layoutOf(model, rowsOf(100));

    assert.strictEqual(layout.start, 0);
    assert.notInclude(drawnIndices(model, rowsOf(100)), 5);
    assert.deepStrictEqual(layout.probe, []);
  });
});

describe("measuring off-screen", () => {
  it("measures the rows above the range while the reader follows the end, nearest first", () => {
    const model = listOf({ heights: heightsFor(60, 100), place: Place.End() });

    assert.deepStrictEqual(
      layoutOf(model, rowsOf(100)).probe,
      Array.from({ length: PROBE_ROWS }, (_, offset) => 59 - offset)
    );
  });

  it("does not grow the range while the reader is in history far from its top", () => {
    const model = listOf({
      heights: heightsFor(40, 100),
      place: Place.Row({ key: "r80", offset: 0 }),
      scrollTop: 4000,
    });

    assert.deepStrictEqual(layoutOf(model, rowsOf(100)).probe, []);
  });

  it("grows the range after a pause near its top, until history is measured well ahead", () => {
    const reading = listOf({
      heights: heightsFor(40, 100),
      place: Place.Row({ key: "r45", offset: 0 }),
      scrollTop: 500,
      scrolling: true,
    });

    assert.deepStrictEqual(layoutOf(reading, rowsOf(100)).probe, []);

    const paused = update(reading, Message.SettledScroll());

    assert.strictEqual(layoutOf(paused, rowsOf(100)).probe[0], 39);

    const pushedDown = update(
      paused,
      Message.Scrolled({
        scrollTop: 1700,
        viewportHeight: 1000,
        place: Place.Row({ key: "r45", offset: 0 }),
        byUser: false,
        jumpSeq: 0,
      })
    );

    assert.isTrue(pushedDown.extending);

    const scrolledAgain = update(
      pushedDown,
      Message.Scrolled({
        scrollTop: 1600,
        viewportHeight: 1000,
        place: Place.Row({ key: "r44", offset: 0 }),
        byUser: true,
        jumpSeq: 0,
      })
    );

    assert.isFalse(scrolledAgain.extending);
  });

  it("measures nothing while the reader scrolls", () => {
    const model = listOf({ heights: heightsFor(60, 100), scrolling: true });

    assert.deepStrictEqual(layoutOf(model, rowsOf(100)).probe, []);
  });

  it("measures stale and changed rows again, nearest the window first, laid out as before", () => {
    const model = listOf({
      heights: heightsFor(0, 30),
      stale: { ...heightsFor(30, 100), r40: 180 },
      place: Place.End(),
    });

    const rows = rowsOf(100, new Set([5]));
    const layout = layoutOf(model, rows);

    assert.strictEqual(layout.totalHeight, 100 * ROW_PX + 80);
    assert.deepStrictEqual(layout.probe.slice(0, 3), [79, 78, 77]);
    assert.notInclude(layout.probe, 5);

    const near = listOf({
      heights: heightsFor(0, 100),
      place: Place.Row({ key: "r10", offset: 0 }),
      scrollTop: 0,
    });

    assert.deepStrictEqual(layoutOf(near, rows).probe, []);

    const changedFar = listOf({
      heights: heightsFor(0, 100),
      place: Place.End(),
    });

    assert.deepStrictEqual(layoutOf(changedFar, rows).probe, [5]);
  });

  it("waits to measure a row that changed far below the reader until the reader nears it", () => {
    const model = listOf({
      heights: heightsFor(0, 100),
      place: Place.Row({ key: "r10", offset: 0 }),
      scrollTop: 1000,
    });

    const rows = rowsOf(100, new Set([35, 45, 95]));

    assert.deepStrictEqual(layoutOf(model, rows).probe, [35]);

    const nearer = listOf({
      ...model,
      place: Place.Row({ key: "r70", offset: 0 }),
      scrollTop: 7000,
    });

    assert.include(layoutOf(nearer, rows).probe, 95);
  });
});

const measured = (offScreen: boolean, width = 800) =>
  Message.MeasuredRows({
    width,
    rows: [{ key: "r1", revision: "1", height: 120 }],
    offScreen,
  });

describe("measurements", () => {
  it("are dropped when taken off-screen as a gesture starts, so the range holds under it", () => {
    const scrolling = update(
      listOf({}),
      Message.Scrolled({
        scrollTop: 10,
        viewportHeight: 1000,
        place: Place.Row({ key: "r0", offset: -10 }),
        byUser: true,
        jumpSeq: 0,
      })
    );

    assert.isTrue(scrolling.scrolling);
    assert.strictEqual(update(scrolling, measured(true)), scrolling);

    const settled = update(scrolling, Message.SettledScroll());

    assert.isFalse(settled.scrolling);
    assert.deepStrictEqual(update(settled, measured(true)).heights, {
      r1: 120,
    });
  });

  it("dropped under a gesture leave a measured row stale, so it is measured again after", () => {
    const model = listOf({
      heights: heightsFor(0, 30),
      place: Place.Row({ key: "r29", offset: 0 }),
      scrollTop: 2900,
      scrolling: true,
    });

    const rows = rowsOf(30);
    const dropped = update(model, measured(true));

    assert.isUndefined(dropped.heights.r1);
    assert.deepStrictEqual(dropped.stale, { r1: ROW_PX });
    assert.strictEqual(layoutOf(dropped, rows).totalHeight, 30 * ROW_PX);

    const settled = update(dropped, Message.SettledScroll());

    assert.notInclude(
      layoutOf(update(model, Message.SettledScroll()), rows).probe,
      1
    );
    assert.include(layoutOf(settled, rows).probe, 1);
  });

  it("land at once from rows on screen, even during a gesture", () => {
    const model = update(listOf({ scrolling: true }), measured(false));

    assert.deepStrictEqual(model.heights, { r1: 120 });
  });

  it("leave the Model as it was when nothing changed", () => {
    const model = listOf({ heights: { r1: 120 }, revisions: { r1: "1" } });

    assert.strictEqual(update(model, measured(false)), model);
  });

  it("record the revision each row was measured at, so a revised row is measured again", () => {
    const model = update(listOf({ heights: { r1: 120 } }), measured(false));

    assert.deepStrictEqual(model.revisions, { r1: "1" });
    assert.isTrue(isMeasuredAt(model, "r1", "1"));
    assert.isFalse(isMeasuredAt(model, "r1", "2"));
  });

  it("keep every height as stale through a width change", () => {
    const model = listOf({ heights: { r1: 120, r2: 40 } });
    const resized = update(model, Message.Resized({ width: 390, height: 900 }));

    assert.deepStrictEqual(resized.heights, {});
    assert.deepStrictEqual(resized.stale, { r1: 120, r2: 40 });
    assert.strictEqual(resized.width, 390);

    const remeasured = update(model, measured(false, 390));

    assert.deepStrictEqual(remeasured.heights, { r1: 120 });
    assert.deepStrictEqual(remeasured.stale, { r1: 120, r2: 40 });
  });

  it("forget rows that are gone", () => {
    const model = keepRows(
      listOf({ heights: { r1: 120, r2: 40 }, stale: { r3: 9 } }),
      new Set(["r1"])
    );

    assert.deepStrictEqual(model.heights, { r1: 120 });
    assert.deepStrictEqual(model.stale, {});
  });

  it("forget the revisions of rows that are gone", () => {
    const model = keepRows(
      listOf({ revisions: { r1: "a", r2: "b" } }),
      new Set(["r2"])
    );

    assert.deepStrictEqual(model.revisions, { r2: "b" });
  });
});

const KEYS = ["above", "card", "below"];

const threeRows = (
  heights: Record<string, number>,
  viewportHeight: number,
  place: Place = Place.End()
) => listOf({ heights, viewportHeight, place });

const showing = (heights: Record<string, number>, viewportHeight: number) =>
  placeShowing(threeRows(heights, viewportHeight), KEYS, "card");

describe("the place that shows a row in full", () => {
  it("is the end while the row fits there, and its top where it does not", () => {
    const heights = { above: 900, card: 200, below: 40 };

    assert.deepStrictEqual(
      [240, 239, 224, 210, 201, 150].map((viewport) =>
        showing(heights, viewport)
      ),
      [
        Place.End(),
        Place.Row({ key: "card", offset: 24 }),
        Place.Row({ key: "card", offset: 24 }),
        Place.Row({ key: "card", offset: 10 }),
        Place.Row({ key: "card", offset: 4 }),
        Place.Row({ key: "card", offset: 4 }),
      ].map(Option.some)
    );
  });

  it("waits for the heights that decide it, and no others", () => {
    assert.deepStrictEqual(
      [
        showing({ above: 900, card: 200 }, 240),
        showing({ above: 900, below: 40 }, 240),
        showing({ card: 200, below: 40 }, 0),
        showing({ card: 200, below: 40 }, 240),
        showing({ below: 400 }, 240),
        placeShowing(threeRows({ above: 1 }, 240), ["above"], "card"),
      ],
      [
        Option.none(),
        Option.none(),
        Option.none(),
        Option.some(Place.End()),
        Option.some(Place.Row({ key: "card", offset: 24 })),
        Option.none(),
      ]
    );
  });
});

const inView = (place: Place, viewportHeight = 300) => [
  ...rowsInView(
    threeRows({ above: 200, card: 100, below: 200 }, viewportHeight, place),
    { keys: KEYS, estimate: () => 0 }
  ),
];

describe("the rows in view", () => {
  it("are those wholly inside the viewport at the list's place", () => {
    assert.deepStrictEqual(inView(Place.End()), ["card", "below"]);
    assert.deepStrictEqual(inView(Place.Row({ key: "above", offset: 0 })), [
      "above",
      "card",
    ]);
    assert.deepStrictEqual(inView(Place.Row({ key: "above", offset: -50 })), [
      "card",
    ]);
    assert.deepStrictEqual(inView(Place.Row({ key: "below", offset: 24 })), [
      "card",
      "below",
    ]);
    assert.deepStrictEqual(inView(Place.Row({ key: "above", offset: 24 })), [
      "above",
      "card",
    ]);
    assert.deepStrictEqual(inView(Place.Row({ key: "gone", offset: 24 })), [
      "card",
      "below",
    ]);
    assert.deepStrictEqual(inView(Place.End(), 600), KEYS);
  });

  it("fit the viewport only once each is known to", () => {
    const rows = { keys: KEYS, estimate: () => 0 };
    const heights = { above: 200, card: 100, below: 200 };

    assert.deepStrictEqual(
      [501, 499, 498].map((viewport) =>
        fitsViewport(threeRows(heights, viewport), rows)
      ),
      [true, true, false]
    );
    assert.isFalse(fitsViewport(threeRows({ above: 200 }, 900), rows));
  });
});
