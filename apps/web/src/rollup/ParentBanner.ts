import {
  askingLabelOf,
  parentBannerOf,
} from "@cairn/client-logic/SubagentRollup";
import type { ParentBanner } from "@cairn/client-logic/SubagentRollup";
import type { ShellSnapshot, ThreadShell } from "@cairn/protocol/Shell";
import { Option, Predicate } from "effect";
import type { Html } from "effect/ui/html";

import type { AppRoute } from "../Route.ts";
import { threadHref } from "../Route.ts";
import { bannerClass } from "../ui/Banner.ts";
import { buttonClass } from "../ui/Button.ts";
import { FOCUS_RING, TYPE, WEIGHT_MEDIUM } from "../ui/Classes.ts";
import { classNames } from "../ui/ClassNames.ts";
import { statusGlyph } from "../ui/Glyph.ts";
import { TONE_TEXT } from "../ui/Tone.ts";

export interface ParentBannerModel {
  readonly route: AppRoute;
  readonly shell: Option.Option<ShellSnapshot>;
}

export const parentBannerFor = (
  model: ParentBannerModel
): Option.Option<ParentBanner<ThreadShell>> => {
  const { route } = model;

  if (!Predicate.isTagged(route, "Thread")) {
    return Option.none();
  }

  return Option.flatMap(model.shell, (shell) =>
    parentBannerOf(route.params.threadId, shell.threads)
  );
};

const childLink = <Msg>(
  h: Html.H<Msg>,
  child: ThreadShell,
  isLast: boolean,
  showsWord: boolean
) =>
  h.span.class("whitespace-nowrap").children(
    h.a
      .attrs({
        "data-testid": "parent-banner-child",
        "data-thread-id": child.id,
        href: threadHref(child.id),
      })
      .class(
        "rounded-(--radius-small) text-ink-2 underline decoration-stroke-2 underline-offset-2 hover:text-ink-1 pointer-coarse:inline-flex pointer-coarse:min-h-(--hit-target) pointer-coarse:items-center",
        FOCUS_RING
      )
      .children(child.title),
    showsWord && ` (${askingLabelOf(child).word})`,
    !isLast && ","
  );

export const parentBanner = <Msg>(model: ParentBannerModel, h: Html.H<Msg>) =>
  Option.match(parentBannerFor(model), {
    onNone: () => null,
    onSome: (banner) =>
      h.div
        .attrs({
          "data-testid": "parent-banner",
          "data-request": banner.request,
        })
        .class(
          "chat-composer-lane relative z-20 w-full shrink-0 px-(--space-2) pt-(--space-2) sm:px-(--space-5)"
        )
        .children(
          h.div
            .class(
              "mx-auto w-full max-w-(--chat-content-max-width) @4xl/chat:ps-18"
            )
            .children(
              h.div
                .attrs({
                  "data-slot": "banner",
                  "data-tone": "waiting",
                  "data-composer-join": "true",
                })
                .class(
                  bannerClass("waiting"),
                  "rounded-(--radius-large) rounded-b-none border border-stroke-2 border-b-0 border-l-3"
                )
                .children(
                  h.div
                    .class(
                      "flex min-w-0 flex-[1_1_16rem] items-start gap-(--space-2)"
                    )
                    .children(
                      h.span
                        .class(classNames("mt-0.5", TONE_TEXT.waiting))
                        .children(
                          statusGlyph(
                            h,
                            askingLabelOf(banner.first).mark,
                            "regular"
                          )
                        ),
                      h.p.class("min-w-0 break-words").children(
                        h.span
                          .attrs({
                            "data-slot": "parent-banner-title",
                            role: "status",
                          })
                          .class(WEIGHT_MEDIUM)
                          .children(banner.title),
                        " ",
                        h.span
                          .class("text-ink-2", TYPE.ui)
                          .children(
                            ...banner.children.flatMap((child, index) => [
                              index > 0 && " ",
                              childLink(
                                h,
                                child,
                                index === banner.children.length - 1,
                                Option.isNone(banner.label)
                              ),
                            ])
                          )
                      )
                    ),
                  h.div
                    .class("ms-auto flex shrink-0 flex-wrap gap-(--space-2)")
                    .children(
                      h.a
                        .attrs({
                          "data-testid": "parent-banner-open",
                          href: threadHref(banner.first.id),
                          "aria-label": `Open ${banner.first.title}`,
                        })
                        .class(buttonClass("secondary", "small"))
                        .children("Open")
                    )
                )
            )
        ),
  });
