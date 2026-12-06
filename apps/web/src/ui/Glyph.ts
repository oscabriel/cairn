import type { Html } from "effect/ui/html";

import { icon } from "../composer/Icon.ts";
import type { IconNode } from "../composer/Icon.ts";
import { classNames } from "./ClassNames.ts";
import {
  Circle,
  CircleCheck,
  CircleDashed,
  CircleDot,
  CircleX,
  Info,
  LoaderCircle,
  TriangleAlert,
} from "./Phosphor.ts";
import type { Tone } from "./Tone.ts";

export type StatusMark =
  | "busy"
  | "needs"
  | "done"
  | "failed"
  | "todo"
  | "idle"
  | "info"
  | "warning";

export const STATUS_MARKS: ReadonlyArray<StatusMark> = [
  "busy",
  "needs",
  "done",
  "failed",
  "todo",
  "idle",
  "info",
  "warning",
];

export type GlyphSize = "small" | "regular" | "large";

const SIZE: Readonly<Record<GlyphSize, string>> = {
  small: "size-3.5",
  regular: "size-4",
  large: "size-6",
};

const MARK: Readonly<
  Record<StatusMark, { readonly node: IconNode; readonly name: string }>
> = {
  busy: { node: LoaderCircle, name: "loader-circle" },
  needs: { node: CircleDot, name: "circle-dot" },
  done: { node: CircleCheck, name: "circle-check" },
  failed: { node: CircleX, name: "circle-x" },
  todo: { node: CircleDashed, name: "circle-dashed" },
  idle: { node: Circle, name: "circle" },
  info: { node: Info, name: "info" },
  warning: { node: TriangleAlert, name: "triangle-alert" },
};

const MARK_OF_TONE: Readonly<Record<Tone, StatusMark>> = {
  neutral: "idle",
  accent: "info",
  working: "busy",
  waiting: "needs",
  failed: "failed",
  done: "done",
};

export const markOfTone = (tone: Tone): StatusMark => MARK_OF_TONE[tone];

export const glyph = <Msg>(
  h: Html.H<Msg>,
  node: IconNode,
  name: string,
  size: GlyphSize
) => icon(h, node, name, classNames("shrink-0", SIZE[size]));

const STOP_PATH =
  "M3.5 2h5A1.5 1.5 0 0 1 10 3.5v5A1.5 1.5 0 0 1 8.5 10h-5A1.5 1.5 0 0 1 2 8.5v-5A1.5 1.5 0 0 1 3.5 2Z";

export const stopGlyph = <Msg>(h: Html.H<Msg>) =>
  h.svg
    .attrs({
      "data-glyph": "stop",
      width: "12",
      height: "12",
      viewBox: "0 0 12 12",
      fill: "currentColor",
      "aria-hidden": "true",
    })
    .class("shrink-0")
    .children(h.path.attr("d", STOP_PATH));

export const statusGlyph = <Msg>(
  h: Html.H<Msg>,
  mark: StatusMark,
  size: GlyphSize
) =>
  h.span
    .attr("data-glyph", mark)
    .class(
      "inline-flex shrink-0 items-center justify-center",
      mark === "busy" && "motion-safe:animate-spin"
    )
    .children(glyph(h, MARK[mark].node, MARK[mark].name, size));
