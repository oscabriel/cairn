// The measured list's view: the rows near the reader drawn, the rest parked behind gaps of their
// frozen height, and a few rows drawn off-screen to be measured before they count (Layout.ts).
// The off-screen rows sit in a zero-height, clipped, hidden box inside the scroller, at the rows'
// own width, so their height is the height they will have in the list.
//
// Replaces @foldkit/ui's virtual list (github.com/foldkit/foldkit, packages/ui/src/virtualList at
// 0.169.0): its item attributes (`data-virtual-list-item-key`, `-index`, `aria-setsize`,
// `aria-posinset`), keyed rows and a Mount on the scroller are kept, so the judges read the same
// hooks. Changed: no estimated heights in the layout, no scroll Commands (Place.ts sets
// `scrollTop` itself, before paint), rows are parked by frozen height, and the list is a plain
// `effect/ui` view function over its owner's Model, its messages mapped by `toMessage`.
//
// MIT License. Copyright (c) 2025 Devin Jameson
//
// Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
// associated documentation files (the "Software"), to deal in the Software without restriction,
// including without limitation the rights to use, copy, modify, merge, publish, distribute,
// sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all copies or
// substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT
// NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
// NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
// DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT
// OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

import { Predicate } from "effect";
import { Mount } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { Child } from "../../ui/Child.ts";
import { layoutOf } from "./Layout.ts";
import type { Message } from "./Message.ts";
import type { Model } from "./Model.ts";
import { GAP, ObserveList, PROBE, PROBE_KEY, ROW_KEY } from "./Place.ts";

/** What the list's owner passes. */
export interface ViewInputs<Item extends object, Msg> {
  readonly items: ReadonlyArray<Item>;
  readonly itemToKey: (item: Item) => string;
  readonly itemToView: (item: Item) => Child<Msg>;
  /**
   * A row's off-screen copy, drawn in the measuring box. A memoized row needs its own `h.lazy`
   * key here (one per position), so a row and its copy never share a cache entry.
   */
  readonly itemToOffScreenView: (item: Item) => Child<Msg>;
  /** A row's height before it is measured: only how many rows a list with nothing measured draws. */
  readonly itemToEstimatedHeightPx: (item: Item) => number;
  readonly className: string;
  /** More attributes on the scroller, such as its test id. */
  readonly attributes: Html.Attributes;
  /** Wraps the list's own messages (its scroller's reports) in the owner's. */
  readonly toMessage: (message: Message) => Msg;
}

/** How many lists remember which item each row was last drawn from. */
const REMEMBERED_LISTS = 24;

/**
 * Per list, the item each row was last drawn from (on screen or off). A parked row whose item is
 * no longer that one changed since it was measured, so it is measured again.
 *
 * A row counts as current once drawn, before its measurement lands. That holds because every
 * drawn row's measurement reaches the Model: on screen it is always taken, and off screen one
 * dropped under a gesture moves the row's height to `stale` (Update.ts), so the layout measures it
 * again whatever this map says. Module state, as the view has no other place to keep items between
 * renders; it is bounded to `REMEMBERED_LISTS` lists, and a test that renders the list shares it.
 */
const drawnItems = new Map<string, Map<string, object>>();

const drawnItemsOf = (id: string): Map<string, object> => {
  const known = drawnItems.get(id) ?? new Map<string, object>();

  drawnItems.delete(id);
  drawnItems.set(id, known);

  for (const key of drawnItems.keys()) {
    if (drawnItems.size <= REMEMBERED_LISTS) {
      break;
    }

    drawnItems.delete(key);
  }

  return known;
};

/** The off-screen box: no height, clipped and hidden, so it adds nothing to the scroll range. */
const PROBE_STYLE: Html.Style = {
  position: "absolute",
  top: "0",
  left: "0",
  right: "0",
  height: "0",
  overflow: "hidden",
  visibility: "hidden",
  contain: "layout paint style",
  pointerEvents: "none",
};

const ROW_STYLE: Html.Style = { display: "grid" };

const SCROLLER_STYLE: Html.Style = {
  position: "relative",
  overflow: "auto",
  overflowAnchor: "none",
  padding: "0",
};

/** The measured list, for items of type `Item`, in an owner whose messages are `Msg`. */
export const measuredList = <Item extends object, Msg>(
  h: Html.H<Msg>,
  model: Model,
  inputs: ViewInputs<Item, Msg>
) => {
  const { items } = inputs;
  const keys = items.map(inputs.itemToKey);
  const drawn = drawnItemsOf(model.id);

  const layout = layoutOf(model, {
    keys,
    estimate: (index) => {
      const item = items[index];

      return item === undefined ? 0 : inputs.itemToEstimatedHeightPx(item);
    },
    current: (index) => drawn.get(keys[index] ?? "") === items[index],
  });

  const row = (index: number) => {
    const item = items[index];
    const key = keys[index] ?? "";

    if (item === undefined) {
      return null;
    }

    drawn.set(key, item);

    return h.div
      .key(key)
      .attr("role", "listitem")
      .attr(`data-${ROW_KEY}`, key)
      .attr("data-virtual-list-item-index", String(index))
      .attr("aria-setsize", String(items.length))
      .attr("aria-posinset", String(index + 1))
      .style(ROW_STYLE)
      .children(inputs.itemToView(item));
  };

  const offScreen = (index: number) => {
    const item = items[index];
    const key = keys[index] ?? "";

    if (item === undefined) {
      return null;
    }

    drawn.set(key, item);

    return h.div
      .key(key)
      .attr(`data-${PROBE_KEY}`, key)
      .style(ROW_STYLE)
      .children(inputs.itemToOffScreenView(item));
  };

  const slots = layout.slots.map((slot) =>
    slot.kind === "row"
      ? row(slot.index)
      : h.div
          .key(`gap:${slot.key}`)
          .attr("role", "presentation")
          .attr(`data-${GAP}`, "true")
          .style({ height: `${String(slot.height)}px` })
  );

  const probe =
    layout.probe.length > 0 &&
    h.div
      .key(`${model.id}-probe`)
      .attr("aria-hidden", "true")
      .attr(`data-${PROBE}`, "true")
      .style(PROBE_STYLE)
      .children(...layout.probe.map(offScreen));

  const { place } = model;
  const placeRow = Predicate.isTagged(place, "Row") ? place : undefined;

  return (
    h.div
      .key(model.id)
      .id(model.id)
      .attr("role", "list")
      .attr(
        "data-following",
        Predicate.isTagged(place, "End") ? "true" : "false"
      )
      .attr("data-place-key", placeRow?.key)
      .attr(
        "data-place-offset",
        placeRow === undefined ? undefined : String(placeRow.offset)
      )
      // Only the judges' harness sets a broken control.
      .attr("data-broken", model.broken === "none" ? undefined : model.broken)
      .onMount(ObserveList({ id: model.id }).pipe(Mount.map(inputs.toMessage)))
      .style(SCROLLER_STYLE)
      .class(inputs.className)
      .attrs(inputs.attributes)
      .children(...slots, probe)
  );
};
