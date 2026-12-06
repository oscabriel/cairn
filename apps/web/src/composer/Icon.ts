import type { Html } from "effect/ui/html";

export type IconNode = ReadonlyArray<
  readonly [string, Readonly<Record<string, string | number | undefined>>]
>;

const applySvgAttrs = <Msg, Node, Tag extends Html.SvgTag>(
  el: Html.SvgElement<Msg, never, Node, Tag>,
  attributes: Readonly<Record<string, string | number | undefined>>
) => {
  const attrs: Record<string, string> = {};

  for (const [name, value] of Object.entries(attributes)) {
    if (value !== undefined) {
      attrs[name] = String(value);
    }
  }

  return el.attrs(attrs);
};

const child = <Msg>(
  h: Html.H<Msg>,
  tag: string,
  attributes: Readonly<Record<string, string | number | undefined>>
) => {
  if (tag === "circle") {
    return applySvgAttrs(h.circle, attributes);
  }

  if (tag === "ellipse") {
    return applySvgAttrs(h.ellipse, attributes);
  }

  if (tag === "line") {
    return applySvgAttrs(h.line, attributes);
  }

  if (tag === "polygon") {
    return applySvgAttrs(h.polygon, attributes);
  }

  if (tag === "polyline") {
    return applySvgAttrs(h.polyline, attributes);
  }

  return tag === "rect"
    ? applySvgAttrs(h.rect, attributes)
    : applySvgAttrs(h.path, attributes);
};

export const icon = <Msg>(
  h: Html.H<Msg>,
  node: IconNode,
  name: string,
  className: string,
  hook?: string
) => {
  const svg = h.svg
    .attrs({
      xmlns: "http://www.w3.org/2000/svg",
      width: "24",
      height: "24",
      viewBox: "0 0 256 256",
      fill: "currentColor",
      "aria-hidden": "true",
    })
    .class(`icon icon-${name}`, className);

  const hooked = hook === undefined ? svg : svg.attr(`data-${hook}`, "true");

  return hooked.children(
    ...node.map(([tag, attributes]) => child(h, tag, attributes))
  );
};
