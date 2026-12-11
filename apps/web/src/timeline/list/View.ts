import { Predicate } from "effect";
import { Mount } from "effect/ui";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import { layoutOf } from "./Layout.ts";
import type { Message } from "./Message.ts";
import type { Model } from "./Model.ts";
import { isMeasuredAt } from "./Model.ts";
import {
  END_SPACE,
  GAP,
  ObserveList,
  PROBE,
  PROBE_KEY,
  PROBE_REVISION,
  ROW_KEY,
  ROW_REVISION,
} from "./Place.ts";

export interface ViewInputs<Item extends object, Msg, R = never> {
  readonly items: ReadonlyArray<Item>;
  readonly itemToKey: (item: Item) => string;
  readonly itemToRevision: (item: Item) => string;
  readonly itemToView: (item: Item) => View.Input<Msg, R>;
  readonly itemToOffScreenView: (item: Item) => View.Input<Msg>;
  readonly itemToEstimatedHeightPx: (item: Item) => number;
  readonly className: string;
  readonly attributes: Html.Attributes;
  readonly toMessage: (message: Message) => Msg;
}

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

export const measuredList = <Item extends object, Msg, R = never>(
  h: Html.H<Msg>,
  model: Model,
  inputs: ViewInputs<Item, Msg, R>
) => {
  const { items } = inputs;
  const keys = items.map(inputs.itemToKey);
  const revisions = items.map(inputs.itemToRevision);

  const layout = layoutOf(model, {
    keys,
    estimate: (index) => {
      const item = items[index];

      return item === undefined ? 0 : inputs.itemToEstimatedHeightPx(item);
    },
    current: (index) =>
      isMeasuredAt(model, keys[index] ?? "", revisions[index] ?? ""),
  });

  const row = (index: number) => {
    const item = items[index];
    const key = keys[index] ?? "";

    if (item === undefined) {
      return null;
    }

    return h.div
      .key(key)
      .attr("role", "listitem")
      .attr(`data-${ROW_KEY}`, key)
      .attr(`data-${ROW_REVISION}`, revisions[index] ?? "")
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

    return h.div
      .key(key)
      .attr(`data-${PROBE_KEY}`, key)
      .attr(`data-${PROBE_REVISION}`, revisions[index] ?? "")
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

  const endSpace =
    layout.endSpace > 0 &&
    h.div
      .key(`${model.id}-end-space`)
      .attr("aria-hidden", "true")
      .attr(`data-${END_SPACE}`, "true")
      .style({ height: `${String(layout.endSpace)}px` });

  const { place } = model;
  const placeRow = place._tag === "End" ? undefined : place;

  return h.div
    .key(model.id)
    .id(model.id)
    .attr("role", "list")
    .attr("data-following", layout.following ? "true" : "false")
    .attr(
      "data-anchored",
      Predicate.isTagged(place, "Anchored") ? "true" : undefined
    )
    .attr("data-place-key", placeRow?.key)
    .attr(
      "data-place-offset",
      placeRow === undefined ? undefined : String(placeRow.offset)
    )
    .attr("data-jump-key", model.jumpSeq === 0 ? undefined : placeRow?.key)
    .attr(
      "data-jump-seq",
      model.jumpSeq === 0 ? undefined : String(model.jumpSeq)
    )
    .attr("data-broken", model.broken === "none" ? undefined : model.broken)
    .onMount(ObserveList({ id: model.id }).pipe(Mount.map(inputs.toMessage)))
    .style(SCROLLER_STYLE)
    .class(inputs.className)
    .attrs(inputs.attributes)
    .children(...slots, endSpace, probe);
};
