// The parent banner (plan wave 6, 6D; surfaces note S6; ADR 0027): above a thread's composer, while
// any of its subagents (or theirs) asks the user something, one line says so in the rows' own words
// from the one state table ("Subagent · Approval", "2 subagents · Waiting for Go", or "3 subagents
// need you" with each child's word after its name; U-14), names each asking child as a link to its
// thread, and offers Open for the first, whose own card answers it. It hides
// while the thread asks the user something itself, since its request card then has the lane (an
// escalated question is the parent's own mirror, answered on that card). The rows' rollup is the
// one thread-state function's; this banner reads the same rollup (`parentBannerOf`).
//
// The behaviour is t3code's `childInputBannerItem` (ChatView.tsx at
// fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92), drawn in the Stone look with L3's banner frame. It
// draws no state of its own: the shell rows decide it, so a reload or a second device shows the
// same banner.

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

/** What the banner reads of the root Model: the open route and the shell rows. */
export interface ParentBannerModel {
  readonly route: AppRoute;
  readonly shell: Option.Option<ShellSnapshot>;
}

/** What the banner shows for the open thread, if anything. */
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
        // A phone finger needs the hit target the look rules ask of every control (look round 4).
        "rounded-(--radius-small) text-ink-2 underline decoration-stroke-2 underline-offset-2 hover:text-ink-1 pointer-coarse:inline-flex pointer-coarse:min-h-(--hit-target) pointer-coarse:items-center",
        FOCUS_RING
      )
      .children(child.title),
    // Children asking for different things each say what, in their row's word.
    showsWord && ` (${askingLabelOf(child).word})`,
    !isLast && ","
  );

/**
 * The banner, or nothing; a sibling of the request card in the composer's lane. It sits on the
 * docked composer as one box with it (Ink, the user, 2026-11-14): the composer's width, a hairline
 * round it and its tone's bar at its edge, its lower corners square, and the box under it gives up
 * its upper corners and the gap between them (`data-composer-join`, styles.css).
 */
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
