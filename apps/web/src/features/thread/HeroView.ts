import { BrainId, ProjectId, ThreadId } from "@cairn/domain/Ids";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { SendShortcut } from "../../domain/ClientSettings.ts";
import { TYPE, WEIGHT_STRONG } from "../../kit/Classes.ts";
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
        "mx-auto flex w-full max-w-(--chat-content-max-width) flex-1 flex-col justify-center gap-(--space-4) px-(--space-4) py-(--space-8)"
      )
      .children(
        h.h1
          .class("text-center text-ink-1", TYPE.display, WEIGHT_STRONG)
          .children(heroHeading(h.props.projectTitle)),
        ComposerNoDeps(h, {
          key: h.props.projectId,
          props: {
            brainId: h.props.brainId,
            target: ComposerTarget.Hero({ projectId: h.props.projectId }),
            sendShortcut: h.props.sendShortcut,
            modelLabel: "Default model",
            workspaceLabel: "Project checkout",
            placeholder: "Describe the work",
          },
          onEmit: {
            Launching: ({ threadId }) =>
              HeroViewMessage.LaunchingThread({ threadId }),
            Sent: ({ threadId }) =>
              HeroViewMessage.LaunchedThread({ threadId }),
          },
        })
      ),
});
