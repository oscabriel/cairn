import { Option } from "effect";
import type { Html } from "effect/ui/html";

import type * as Attachments from "../attachments/Model.ts";
import { cardView } from "../composer/Card.ts";
import { STACK_CLASS } from "../composer/Classes.ts";
import { contextStripView } from "../composer/ContextStrip.ts";
import { draftProject } from "../composer/Drafts.ts";
import { KeepDrawerRoom } from "../composer/HeroDrawerRoom.ts";
import type { Message } from "../composer/Message.ts";
import type { Model } from "../composer/Model.ts";
import type { Child } from "../ui/Child.ts";
import { hasNoProjects, headlineView, noProjectsView } from "./Headline.ts";

type H = Html.H<Message>;

const DRAWER_OVER_HEADLINE = [
  "[&_[data-composer-drawer-layer]]:absolute",
  "[&_[data-composer-drawer-layer]]:inset-x-0",
  "[&_[data-composer-drawer-layer]]:bottom-full",
  "[&_[data-slot=command-list]]:max-h-[max(calc(var(--hit-target)_+_2_*_var(--space-1-5)),min(18rem,calc(var(--hero-drawer-room,18rem)_-_var(--space-3))))]",
].join(" ");

const page = <R>(h: H, child: Child<Message, R>) =>
  h.div
    .attrs({
      "data-testid": "hero",
      "data-chat-workspace-drop-target": "true",
      "data-chat-canvas": "true",
    })
    .class(
      "relative flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto bg-surface-ground"
    )
    .children(child);

export const heroView = (
  model: Model,
  attachments: Attachments.Model,
  h: H
) => {
  const inScratch = Option.exists(
    draftProject(model),
    (project) => project.kind === "scratch"
  );

  if (hasNoProjects(model) && !inScratch) {
    return page(h, noProjectsView(h));
  }

  return page(
    h,
    h.div
      .attr("data-chat-composer-overlay", "true")
      .onMount(KeepDrawerRoom())
      .class(
        "chat-composer-lane my-auto w-full px-(--space-3) py-(--space-6) sm:px-(--space-5)"
      )
      .children(
        h.div
          .attr("data-chat-composer-stack", "true")
          .class(`${STACK_CLASS} ${DRAWER_OVER_HEADLINE}`)
          .children(
            h.div
              .attrs({ "data-hero-headline-block": "" })
              .class("pb-(--space-6)")
              .children(headlineView(model, h)),
            cardView(
              model,
              {
                attachments,
                contextStrip: contextStripView(model, h),
              },
              h
            )
          )
      )
  );
};
