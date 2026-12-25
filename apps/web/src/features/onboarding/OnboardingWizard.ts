import { BrainId, ProjectId } from "@cairn/domain/Ids";
import { Match, Option, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Button, buttonDefaults } from "../../kit/Button.ts";
import { TYPE, WEIGHT_MEDIUM, WEIGHT_STRONG } from "../../kit/Classes.ts";
import { BrainLine } from "../brains/BrainSwitcher.ts";
import { PairFormNoDeps } from "../brains/PairForm.ts";
import { connectionWord } from "../Describe.ts";
import { AddProjectFormForBrain } from "../projects/AddProjectForm.ts";
import { ProviderConnectFormNoDeps } from "../providers/ProviderConnectForm.ts";

export const OnboardingStep = UiSchema.TaggedEnum({
  Brain: {},
  Provider: { brainId: BrainId, name: Schema.String },
  Project: { brainId: BrainId, name: Schema.String },
});

export type OnboardingStep = typeof OnboardingStep.Type;

export const OnboardingMessage = UiSchema.TaggedEnum({
  PairedBrain: { brainId: BrainId, name: Schema.String },
  ConnectedProvider: { ready: Schema.Boolean },
  ClickedSkipProvider: {},
  AddedProject: { projectId: ProjectId },
  ClickedSkipProject: {},
});

export type OnboardingMessage = typeof OnboardingMessage.Type;

export const OnboardingEvents = UiSchema.TaggedEnum({
  Finished: { brainId: BrainId, projectId: Schema.Option(ProjectId) },
});

export const OnboardingProps = Schema.Struct({
  brains: Schema.Array(BrainLine),
  pageAddress: Schema.Option(Schema.String),
});

export const OnboardingModel = Schema.Struct({ step: OnboardingStep });

export type OnboardingModel = typeof OnboardingModel.Type;

const STEP_NUMBER: Readonly<Record<OnboardingStep["_tag"], number>> = {
  Brain: 1,
  Provider: 2,
  Project: 3,
};

const STEP_TITLE: Readonly<Record<OnboardingStep["_tag"], string>> = {
  Brain: "Connect your brain",
  Provider: "Connect a model provider",
  Project: "Add your first project",
};

const toProject = (step: OnboardingStep): OnboardingStep =>
  step._tag === "Provider"
    ? OnboardingStep.Project({ brainId: step.brainId, name: step.name })
    : step;

const finish = (step: OnboardingStep, projectId: Option.Option<ProjectId>) =>
  step._tag === "Project"
    ? Option.some(
        OnboardingEvents.Finished({ brainId: step.brainId, projectId })
      )
    : Option.none();

export const OnboardingWizardNoDeps = Html.component({
  name: "OnboardingWizard",
  props: OnboardingProps,
  model: OnboardingModel,
  message: OnboardingMessage,
  events: OnboardingEvents,
}).make({
  init: () => ({ step: OnboardingStep.Brain() }),
  update: {
    PairedBrain: ($, { brainId, name }) =>
      $.set({ step: OnboardingStep.Provider({ brainId, name }) }),
    ConnectedProvider: ($, { ready }) =>
      ready ? $.set({ step: toProject($.model.step) }) : $.model,
    ClickedSkipProvider: ($) => $.set({ step: toProject($.model.step) }),
    AddedProject: ($, { projectId }) =>
      Option.match(finish($.model.step, Option.some(projectId)), {
        onNone: () => $.model,
        onSome: (event) => $.emit(event),
      }),
    ClickedSkipProject: ($) =>
      Option.match(finish($.model.step, Option.none()), {
        onNone: () => $.model,
        onSome: (event) => $.emit(event),
      }),
  },
  view: (h, model) => {
    const { step } = model;
    const stateOf = (brainId: BrainId) =>
      Option.fromNullishOr(
        h.props.brains.find((brain) => brain.brainId === brainId)
      );

    const body = Match.valueTags(step, {
      Brain: () => [
        h.p
          .class("text-ink-2", TYPE.body)
          .children(
            "Cairn runs on your own machine. Point this browser at its brain."
          ),
        PairFormNoDeps(h, {
          key: "onboarding-pair",
          props: {
            submitLabel: "Pair this browser",
            suggested: h.props.pageAddress,
          },
          onEmit: {
            Paired: ({ brainId, name }) =>
              OnboardingMessage.PairedBrain({ brainId, name }),
          },
        }),
      ],
      Provider: ({ brainId, name }) => [
        h.p
          .class("text-ink-2", TYPE.body)
          .children(
            `${name} is paired. Give it a model to think with, or skip and connect one later in Settings.`
          ),
        ProviderConnectFormNoDeps(h, {
          key: `onboarding-provider:${brainId}`,
          props: { brainId },
          onEmit: {
            Connected: ({ problem }) =>
              OnboardingMessage.ConnectedProvider({
                ready: Option.isNone(problem),
              }),
          },
        }),
        h.div.class("flex justify-end").children(
          Button(
            h,
            {
              ...buttonDefaults<OnboardingMessage>(),
              variant: "ghost",
              onPress: Option.some(OnboardingMessage.ClickedSkipProvider()),
            },
            ["Skip for now"]
          )
        ),
      ],
      Project: ({ brainId, name }) => {
        const line = stateOf(brainId);
        const state = Option.match(line, {
          onNone: () => "connecting" as const,
          onSome: (brain) => brain.state,
        });

        return [
          h.p
            .class("text-ink-2", TYPE.body)
            .children(
              `Projects are folders on ${name}'s host. Each gets one project thread.`
            ),
          state === "live"
            ? AddProjectFormForBrain(h, {
                key: `onboarding-project:${brainId}:${String(
                  Option.match(line, {
                    onNone: () => 0,
                    onSome: (brain) => brain.generation,
                  })
                )}`,
                props: { brainId, submitLabel: "Add project" },
                onEmit: {
                  Added: ({ projectId }) =>
                    OnboardingMessage.AddedProject({ projectId }),
                },
              })
            : h.p
                .attr("role", "status")
                .class("text-ink-3", TYPE.small)
                .children(`${name}: ${connectionWord(state)}`),
          h.div.class("flex justify-end").children(
            Button(
              h,
              {
                ...buttonDefaults<OnboardingMessage>(),
                variant: "ghost",
                onPress: Option.some(OnboardingMessage.ClickedSkipProject()),
              },
              ["Skip and open Cairn"]
            )
          ),
        ];
      },
    });

    return h.div.class("h-dvh overflow-y-auto").children(
      h.main
        .attrs({ "data-slot": "onboarding", "data-step": step._tag })
        .class(
          "mx-auto flex min-h-full w-full max-w-lg flex-col justify-center gap-(--space-4) px-(--space-4) py-(--space-8)"
        )
        .children(
          h.p
            .class("text-ink-3", TYPE.small, WEIGHT_MEDIUM)
            .children(`Step ${String(STEP_NUMBER[step._tag])} of 3`),
          h.h1
            .class("text-ink-1", TYPE.title, WEIGHT_STRONG)
            .children(STEP_TITLE[step._tag]),
          h.section
            .attr("aria-label", STEP_TITLE[step._tag])
            .class(
              "flex flex-col gap-(--space-4) rounded-(--radius-large) bg-surface-ground p-(--space-5) shadow-(--elevation-2)"
            )
            .children(body)
        )
    );
  },
});
