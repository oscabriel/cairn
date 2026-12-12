import { BrainId, ProjectId, ThreadId } from "@cairn/domain/Ids";
import { Function, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { SendShortcut } from "../../domain/ClientSettings.ts";
import { TYPE, WEIGHT_STRONG } from "../../kit/Classes.ts";
import { brainInitials } from "../brains/BrainSwitcher.ts";
import { ComposerNoDeps, ComposerTarget } from "./Composer.ts";

export const HeroViewMessage = UiSchema.TaggedEnum({
  LaunchingThread: { threadId: ThreadId },
  LaunchedThread: { threadId: ThreadId },
});

export type HeroViewMessage = typeof HeroViewMessage.Type;

export const HeroViewEvents = UiSchema.TaggedEnum({
  Launching: { threadId: ThreadId },
  Launched: { threadId: ThreadId },
});

export const HeroViewProps = Schema.Struct({
  brainId: BrainId,
  projectId: ProjectId,
  projectTitle: Schema.String,
  sendShortcut: SendShortcut,
});

export const HERO_PLACEHOLDER =
  "Describe the work. @ files, $ skills, / commands";

export const heroHeading = (projectTitle: string): string =>
  `What should we build in ${projectTitle}?`;

export const HeroViewNoDeps = Html.component({
  name: "HeroView",
  props: HeroViewProps,
  model: Schema.Struct({}),
  message: HeroViewMessage,
  events: HeroViewEvents,
}).make({
  init: () => ({}),
  update: {
    LaunchingThread: ($, { threadId }) =>
      $.emit(HeroViewEvents.Launching({ threadId })),
    LaunchedThread: ($, { threadId }) =>
      $.emit(HeroViewEvents.Launched({ threadId })),
  },
  view: (h) =>
    h.section
      .attrs({ "data-slot": "hero", "aria-label": "New project thread" })
      .class(
        "mx-auto flex w-full max-w-[40rem] flex-1 flex-col justify-center gap-(--space-5) px-(--space-5) py-(--space-8)"
      )
      .children(
        h.div
          .class("flex flex-col items-center gap-(--space-2) text-center")
          .children(
            h.div
              .attr("aria-hidden", "true")
              .class(
                "flex size-10 items-center justify-center rounded-(--radius-medium) bg-select-2 text-ink-1",
                TYPE.title,
                WEIGHT_STRONG
              )
              .children(brainInitials(h.props.projectTitle)),
            h.h1
              .class(
                "text-center tracking-[-0.02em] text-ink-1",
                TYPE.display,
                WEIGHT_STRONG
              )
              .children(heroHeading(h.props.projectTitle)),
            h.p
              .class("max-w-[44ch] text-ink-3", TYPE.ui)
              .children(
                "Your first message starts this project's persistent thread. From there it orchestrates managed threads you can inspect and steer at any time."
              )
          ),
        ComposerNoDeps(h, {
          key: h.props.projectId,
          props: {
            brainId: h.props.brainId,
            target: ComposerTarget.Hero({ projectId: h.props.projectId }),
            sendShortcut: h.props.sendShortcut,
            followUp: "queue",
            workspaceLabel: "Project checkout",
            placeholder: HERO_PLACEHOLDER,
            history: [],
          },
          onEmit: {
            Launching: ({ threadId }) =>
              HeroViewMessage.LaunchingThread({ threadId }),
            Sent: ({ threadId }) =>
              HeroViewMessage.LaunchedThread({ threadId }),
            Outbox: Function.constUndefined,
            CarriedOver: ({ threadId }) =>
              HeroViewMessage.LaunchedThread({ threadId }),
            RanCommand: Function.constUndefined,
          },
        })
      ),
});
