// The push toggle (plan look track L7), drawn with the switch on the settings page as one of its
// rows: "Notify me on this device", what it is for, and the note that says why it cannot be turned
// on when it cannot, with the switch on the right. `PushToggle` reads the push component above it
// (`Push.ts`, which the root places around the app) and sends it the switch's flips; this module
// is deferred with the settings page.

import { Option, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { switchControl } from "../settings/Controls.ts";
import { TYPE, WEIGHT_MEDIUM } from "../ui/Classes.ts";
import { classNames } from "../ui/ClassNames.ts";
import { Message } from "./Message.ts";
import { PushStatus } from "./Model.ts";
import type { Model } from "./Model.ts";
import { PushComponent } from "./Push.ts";

/** What the toggle reads of the push component's Model. */
export type PushView = Pick<Model, "support" | "permission" | "status">;

/** The switch's element id; the settings page and judges find it by this. */
export const PUSH_SWITCH_ID = "push-notifications";

/** The line under the switch, when there is something to say. */
export const pushNote = (model: PushView): Option.Option<string> => {
  if (Option.contains(model.support, "needs-home-screen")) {
    return Option.some(
      "On iPhone and iPad, add Cairn to the Home Screen first (Share, then Add to Home Screen) and open it from there."
    );
  }

  if (Option.contains(model.support, "unsupported")) {
    return Option.some("This browser cannot show notifications from Cairn.");
  }

  const failure = PushStatus.match(model.status, {
    Unknown: () => Option.none<string>(),
    Off: () => Option.none<string>(),
    On: () => Option.none<string>(),
    Working: () => Option.none<string>(),
    Failed: ({ message }) => Option.some(message),
  });

  if (Option.isSome(failure)) {
    return failure;
  }

  if (model.permission === "denied") {
    return Option.some(
      "Notifications are blocked for Cairn. Allow them in this browser's site settings."
    );
  }

  return Option.none();
};

const isOn = (model: PushView): boolean =>
  PushStatus.match(model.status, {
    Unknown: () => false,
    Off: () => false,
    On: () => true,
    Working: () => false,
    Failed: () => false,
  });

const isDisabled = (model: PushView): boolean =>
  !Option.contains(model.support, "supported") ||
  model.permission === "denied" ||
  PushStatus.match(model.status, {
    Unknown: () => true,
    Off: () => false,
    On: () => false,
    Working: () => true,
    Failed: () => false,
  });

/** The toggle's row for `model`, its switch sending `ToggledNotifications`. */
export const pushRow = <Msg>(
  h: Html.H<Msg>,
  model: PushView,
  onToggle: (isChecked: boolean) => Msg
) =>
  h.div
    .attr("data-testid", "push-toggle")
    .class(
      "flex flex-wrap items-center justify-between gap-x-(--space-4) gap-y-(--space-2)"
    )
    .children(
      h.div
        .class("flex min-w-0 flex-[1_1_12rem] flex-col gap-(--space-0-5)")
        .children(
          h.h3
            .class(classNames("text-ink-1", TYPE.ui, WEIGHT_MEDIUM))
            .children("Notify me on this device"),
          h.p
            .class(classNames("text-ink-2", TYPE.small))
            .children(
              "A notification when a long run finishes or fails while Cairn is not on screen."
            ),
          Option.match(pushNote(model), {
            onNone: () => null,
            onSome: (note) =>
              h.p
                .attr("data-testid", "push-note")
                .attr("role", "status")
                .class(classNames("text-ink-3", TYPE.small))
                .children(note),
          })
        ),
      switchControl(h, {
        id: PUSH_SWITCH_ID,
        label: "Notify me on this device",
        showLabel: false,
        isChecked: isOn(model),
        isDisabled: isDisabled(model),
        onToggle,
      })
    );

/** The toggle's own Message: the switch was flipped, which it sends on to the push component. */
const PushToggleMessage = UiSchema.TaggedEnum({
  ToggledNotifications: { isChecked: Schema.Boolean },
});

/** The toggle on the settings page: reads the push component above it and sends it each flip. */
export const PushToggle = Html.component({
  name: "PushToggle",
  model: Schema.Null,
  message: PushToggleMessage,
  reads: { push: PushComponent },
}).make({
  init: () => null,
  update: ($, { isChecked }) =>
    $.send(PushComponent, Message.ToggledNotifications({ isChecked })),
  view: (h) =>
    pushRow(h, h.reads.push, (isChecked) =>
      PushToggleMessage.ToggledNotifications({ isChecked })
    ),
});
