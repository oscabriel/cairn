import { Option } from "effect";
import type { Html } from "effect/ui/html";

import type { Child } from "./Child.ts";
import { TYPE, WEIGHT_MEDIUM } from "./Classes.ts";
import { classNames } from "./ClassNames.ts";
import type { StatusMark } from "./Glyph.ts";
import { markOfTone, statusGlyph } from "./Glyph.ts";
import type { Tone } from "./Tone.ts";
import { TONE_RULE, TONE_TEXT, TONE_WASH } from "./Tone.ts";

export interface BannerContent<Msg = never, R = never> {
  readonly tone: Tone;
  readonly mark: Option.Option<StatusMark>;
  readonly title: string;
  readonly detail: Option.Option<string>;
  readonly actions: ReadonlyArray<Child<Msg, R>>;
}

export const bannerClass = (tone: Tone): string =>
  classNames(
    "flex min-w-0 flex-wrap items-center gap-x-(--space-3) gap-y-(--space-2) rounded-(--radius-small) border-l-3 px-(--space-3) py-(--space-2) text-ink-1",
    TYPE.ui,
    TONE_WASH[tone],
    TONE_RULE[tone]
  );

export const banner = <Msg, R = never>(
  h: Html.H<Msg>,
  content: BannerContent<Msg, R>,
  attributes?: Html.Attributes
) => {
  const base = h.div
    .attr("data-slot", "banner")
    .attr("data-tone", content.tone);

  return (attributes === undefined ? base : base.attrs(attributes))
    .class(bannerClass(content.tone))
    .children(
      h.div
        .attr("role", content.tone === "failed" ? "alert" : "status")
        .class("flex min-w-0 flex-[1_1_16rem] items-start gap-(--space-2)")
        .children(
          h.span.class("mt-0.5", TONE_TEXT[content.tone]).children(
            statusGlyph(
              h,
              Option.getOrElse(content.mark, () => markOfTone(content.tone)),
              "regular"
            )
          ),
          h.p
            .class("min-w-0 break-words")
            .children(
              h.span.class(WEIGHT_MEDIUM).children(content.title),
              Option.isSome(content.detail) && " ",
              Option.isSome(content.detail) &&
                h.span.class("text-ink-2").children(content.detail.value)
            )
        ),
      content.actions.length > 0 &&
        h.div
          .class("ms-auto flex shrink-0 flex-wrap gap-(--space-2)")
          .children(...content.actions)
    );
};
