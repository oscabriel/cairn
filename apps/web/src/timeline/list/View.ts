import { Predicate } from "effect";
import { Mount } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { Child } from "../../ui/Child.ts";
import { layoutOf } from "./Layout.ts";
import type { Message } from "./Message.ts";
import type { Model } from "./Model.ts";
import { GAP, ObserveList, PROBE, PROBE_KEY, ROW_KEY } from "./Place.ts";

export interface ViewInputs<Item extends object, Msg> {
  readonly items: ReadonlyArray<Item>;
  readonly itemToKey: (item: Item) => string;
  readonly itemToView: (item: Item) => Child<Msg>;
  readonly itemToOffScreenView: (item: Item) => Child<Msg>;
  readonly itemToEstimatedHeightPx: (item: Item) => number;
  readonly className: string;
  readonly attributes: Html.Attributes;
  readonly toMessage: (message: Message) => Msg;
}

const REMEMBERED_LISTS = 24;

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

  return h.div
    .key(model.id)
    .id(model.id)
    .attr("role", "list")
    .attr("data-following", Predicate.isTagged(place, "End") ? "true" : "false")
    .attr("data-place-key", placeRow?.key)
    .attr(
      "data-place-offset",
      placeRow === undefined ? undefined : String(placeRow.offset)
    )
    .attr("data-broken", model.broken === "none" ? undefined : model.broken)
    .onMount(ObserveList({ id: model.id }).pipe(Mount.map(inputs.toMessage)))
    .style(SCROLLER_STYLE)
    .class(inputs.className)
    .attrs(inputs.attributes)
    .children(...slots, probe);
};
