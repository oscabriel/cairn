// Draws an icon (its node data from ui/Phosphor.ts: Phosphor, regular weight, the user, 2026-11-13)
// as Foldkit markup: one filled path on Phosphor's 256 unit square, in the current ink.

import { Array } from "effect";
import type { Html, HtmlBuilder } from "foldkit/html";

/** One icon's nodes: element tags with their attributes. */
export type IconNode = ReadonlyArray<
  readonly [string, Readonly<Record<string, string | number | undefined>>]
>;

const attributesOf = <Message>(
  h: HtmlBuilder<Message>,
  attributes: Readonly<Record<string, string | number | undefined>>
) =>
  Object.entries(attributes).flatMap(([name, value]) =>
    value === undefined ? [] : [h.Attribute(name, String(value))]
  );

const child = <Message>(
  h: HtmlBuilder<Message>,
  tag: string,
  attributes: Readonly<Record<string, string | number | undefined>>
): Html => {
  const nodeAttributes = attributesOf(h, attributes);

  if (tag === "circle") {
    return h.circle(nodeAttributes);
  }

  if (tag === "ellipse") {
    return h.ellipse(nodeAttributes);
  }

  if (tag === "line") {
    return h.line(nodeAttributes);
  }

  if (tag === "polygon") {
    return h.polygon(nodeAttributes);
  }

  if (tag === "polyline") {
    return h.polyline(nodeAttributes);
  }

  return tag === "rect" ? h.rect(nodeAttributes) : h.path(nodeAttributes);
};

/**
 * The icon as an inline SVG, filled in the current ink. `name` is the view's name for it
 * (`chevron-down`), carried as its `icon icon-<name>` classes; `className` is added after them.
 * `hook` names a `data-<hook>` attribute set to `true`, for the composer's control icons and
 * chevron hooks.
 */
export const icon = <Message>(
  h: HtmlBuilder<Message>,
  node: IconNode,
  name: string,
  className: string,
  hook?: string
): Html =>
  h.svg(
    [
      ...Array.fromNullishOr(hook).map((attribute) =>
        h.DataAttribute(attribute, "true")
      ),
      h.Attribute("xmlns", "http://www.w3.org/2000/svg"),
      h.Attribute("width", "24"),
      h.Attribute("height", "24"),
      h.Attribute("viewBox", "0 0 256 256"),
      h.Attribute("fill", "currentColor"),
      h.Attribute("aria-hidden", "true"),
      h.Class(`icon icon-${name} ${className}`),
    ],
    node.map(([tag, attributes]) => child(h, tag, attributes))
  );
