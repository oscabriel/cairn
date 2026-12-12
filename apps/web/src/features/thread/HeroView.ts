import { BrainId, ProjectId, ThreadId } from "@cairn/domain/Ids";
import { Function, Option, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { SendShortcut } from "../../domain/ClientSettings.ts";
import {
  classNames,
  FEEDBACK_MOTION,
  FOCUS_RING,
  TYPE,
  WEIGHT_STRONG,
} from "../../kit/Classes.ts";
import { brainInitials } from "../brains/BrainSwitcher.ts";
import { ComposerNoDeps, ComposerTarget } from "./Composer.ts";
import { HeroProject, HeroProjectPickerNoDeps } from "./HeroProjectPicker.ts";

export const HeroViewMessage = UiSchema.TaggedEnum({
  LaunchingThread: { threadId: ThreadId },
  LaunchedThread: { threadId: ThreadId },
  PickedProject: { projectId: ProjectId },
  AskedAddProject: {},
  AskedWithoutProject: {},
});

export type HeroViewMessage = typeof HeroViewMessage.Type;

export const HeroViewEvents = UiSchema.TaggedEnum({
  Launching: { threadId: ThreadId },
  Launched: { threadId: ThreadId },
  PickedProject: { projectId: ProjectId },
  AddProject: {},
  StartWithoutProject: {},
});

export const HeroViewProps = Schema.Struct({
  brainId: BrainId,
  projectId: ProjectId,
  projectTitle: Schema.String,
  projects: Schema.Array(HeroProject),
  canStartScratch: Schema.Boolean,
  scratchShortcut: Schema.Option(Schema.String),
  sendShortcut: SendShortcut,
});

export type HeroViewProps = typeof HeroViewProps.Type;

export const HERO_PLACEHOLDER =
  "Describe the work. @ files, $ skills, / commands";

export const START_WITHOUT_PROJECT = "or start without a project";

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
    PickedProject: ($, { projectId }) =>
      $.emit(HeroViewEvents.PickedProject({ projectId })),
    AskedAddProject: ($) => $.emit(HeroViewEvents.AddProject()),
    AskedWithoutProject: ($) => $.emit(HeroViewEvents.StartWithoutProject()),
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
              .attr("data-slot", "hero-heading")
              .class(
                "flex w-full max-w-full flex-col items-center justify-center text-center tracking-[-0.02em] text-ink-1 sm:flex-row sm:gap-x-[0.3em]",
                TYPE.display,
                WEIGHT_STRONG
              )
              .children(
                h.span
                  .attr("data-slot", "hero-heading-narrow")
                  .class("sm:hidden")
                  .children("What should we build?"),
                h.span
                  .attr("data-slot", "hero-heading-wide")
                  .class("hidden shrink-0 sm:inline")
                  .children("What should we build in"),
                h.span
                  .attr("data-slot", "hero-heading-project")
                  .class(
                    "flex min-w-0 max-w-full items-baseline justify-center max-sm:text-(length:--text-body) max-sm:leading-(--text-body-leading) max-sm:font-(--weight-medium)"
                  )
                  .children(
                    HeroProjectPickerNoDeps(h, {
                      key: "hero-project-picker",
                      props: {
                        projectId: h.props.projectId,
                        projectTitle: h.props.projectTitle,
                        projects: h.props.projects,
                      },
                      onEmit: {
                        Picked: ({ projectId }) =>
                          HeroViewMessage.PickedProject({ projectId }),
                        AddProject: () => HeroViewMessage.AskedAddProject(),
                      },
                    }),
                    h.span.class("hidden shrink-0 sm:inline").children("?")
                  )
              ),
            h.props.canStartScratch &&
              h.button
                .attrs({
                  type: "button",
                  "data-slot": "hero-without-project",
                  title: Option.match(h.props.scratchShortcut, {
                    onNone: () => "Start a scratch thread",
                    onSome: (shortcut) =>
                      `Start a scratch thread (${shortcut})`,
                  }),
                })
                .class(
                  classNames(
                    "cursor-pointer rounded-(--radius-small) text-ink-3 underline-offset-2 hover:text-ink-1 hover:underline",
                    TYPE.small,
                    FOCUS_RING,
                    FEEDBACK_MOTION
                  )
                )
                .on("click", HeroViewMessage.AskedWithoutProject())
                .children(START_WITHOUT_PROJECT),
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
