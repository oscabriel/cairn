import type { InteractionMode } from "@cairn/domain/aggregates/Thread";
import { ThreadId } from "@cairn/domain/Ids";
import { Option, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import {
  classNames,
  FEEDBACK_MOTION,
  FOCUS_RING,
  HIT_TARGET,
  TYPE,
  WEIGHT_MEDIUM,
} from "../../kit/Classes.ts";
import { Icon } from "../../kit/Icons.ts";
import { CairnUi } from "../../queries/CairnUi.ts";
import {
  commandFailureText,
  interactionDescription,
  PLAN_WORD,
} from "../Describe.ts";
import { threadOf } from "./ThreadDetailResult.ts";

export const PlanToggleMessage = UiSchema.TaggedEnum({
  Pressed: {},
  Succeeded: {},
  Failed: { reason: Schema.String },
});

export const PlanToggleEvents = UiSchema.TaggedEnum({
  FailedChange: { reason: Schema.String },
});

export const PlanToggleProps = Schema.Struct({
  threadId: ThreadId,
  compact: Schema.Boolean,
});

const PlanToggleDef = Html.component({
  name: "PlanToggle",
  props: PlanToggleProps,
  model: Schema.Struct({}),
  message: PlanToggleMessage,
  events: PlanToggleEvents,
  queries: {
    detail: {
      query: CairnUi.ThreadDetailView,
      args: ({ props }) => ({ key: props.threadId }),
    },
  },
});

export const toggledInteraction = (
  interaction: InteractionMode
): InteractionMode => (interaction === "plan" ? "default" : "plan");

const handlePressed = PlanToggleDef.update("Pressed", ($) =>
  Option.match(threadOf($.queries.detail), {
    onNone: () => $.model,
    onSome: (thread) =>
      $.run(
        CairnUi.SetInteractionMode.make({
          input: {
            threadId: $.props.threadId,
            interaction: toggledInteraction(thread.interaction),
          },
        }).pipe(
          Command.match({
            onSuccess: () => PlanToggleMessage.Succeeded(),
            onFailure: (failure) =>
              PlanToggleMessage.Failed({
                reason: commandFailureText(failure),
              }),
          })
        )
      ),
  })
);

const toggleClass = (planning: boolean, compact: boolean) =>
  classNames(
    "inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-(--radius-small) hover:bg-select-1 hover:text-ink-1",
    compact ? "w-7 justify-center" : "px-1.5",
    planning ? "bg-select-2 text-ink-1" : "text-ink-2",
    TYPE.small,
    WEIGHT_MEDIUM,
    FOCUS_RING,
    FEEDBACK_MOTION,
    HIT_TARGET
  );

export const PlanToggleNoDeps = PlanToggleDef.make({
  init: () => ({}),
  update: {
    Pressed: handlePressed,
    Succeeded: ($) => $.model,
    Failed: ($, { reason }) =>
      $.emit(PlanToggleEvents.FailedChange({ reason })),
  },
  view: (h) => {
    const shown = Option.filter(
      threadOf(h.queries.detail),
      (thread) => thread.launched && !thread.archived
    );

    return h.div.class("contents").children(
      Option.isSome(shown) &&
        h.button
          .attrs({
            type: "button",
            "data-slot": "plan-toggle",
            "data-compact": h.props.compact ? "true" : undefined,
            "aria-pressed":
              shown.value.interaction === "plan" ? "true" : "false",
            title: interactionDescription(shown.value.interaction),
          })
          .class(
            toggleClass(shown.value.interaction === "plan", h.props.compact)
          )
          .on("click", () => PlanToggleMessage.Pressed())
          .children(
            Icon(h, "Lightbulb", "small"),
            h.span.class(h.props.compact ? "sr-only" : "").children(PLAN_WORD)
          )
    );
  },
});
