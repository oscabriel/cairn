import type { HandConfig } from "@cairn/domain/HandStatus";
import { BrainId } from "@cairn/domain/Ids";
import type { HandName, Title } from "@cairn/domain/Types";
import { HandMachine } from "@cairn/domain/views/MachinesView";
import { Effect, Option, Schema } from "effect";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import {
  classNames,
  FOCUS_RING,
  TYPE,
  WEIGHT_MEDIUM,
} from "../../kit/Classes.ts";
import { fieldDefaults, TextField } from "../../kit/Field.ts";
import { UpdateHand } from "../../queries/HandCalls.ts";
import {
  decodeHandTitle,
  HAND_FIELD_HINT,
  HAND_FIELD_HOLDS,
  HAND_FIELD_LABEL,
  handConfigOfDraft,
  HandDraft,
  HandField,
  handFieldProblem,
} from "./HandFields.ts";
import { HandHold } from "./MachineHeld.ts";
import { handFailureText, press, problemLine } from "./MachineParts.ts";

export const HandEditMessage = UiSchema.TaggedEnum({
  UpdatedField: { field: HandField, text: Schema.String },
  ClickedSave: {},
  Saved: {},
  Refused: { reason: Schema.String },
  WasHeld: { hold: HandHold },
  ClickedCancel: {},
});

export type HandEditMessage = typeof HandEditMessage.Type;

export const HandEditEvents = UiSchema.TaggedEnum({
  Began: {},
  Saved: {},
  Cancelled: {},
  Held: { hold: HandHold },
});

export const HandEditProps = Schema.Struct({
  brainId: BrainId,
  machine: HandMachine,
});

export const HandEditModel = Schema.Struct({
  opened: HandMachine,
  draft: HandDraft,
  error: Schema.Option(Schema.String),
  saving: Schema.Boolean,
});

export const FocusFirstField = Mount.make(
  "FocusFirstField",
  {},
  (form: HTMLFormElement) =>
    Effect.sync(() => {
      form.querySelector("input")?.focus();

      return Component.noop;
    })
);

const HandEditDef = Html.component({
  name: "HandEditForm",
  props: HandEditProps,
  model: HandEditModel,
  message: HandEditMessage,
  events: HandEditEvents,
});

export const draftOfMachine = (machine: HandMachine): HandDraft => ({
  title: machine.title,
  name: machine.name,
  host: machine.host,
  runtime: machine.runtime,
  agent: machine.agent,
  home: machine.home,
});

interface HandChange extends Partial<HandConfig> {
  readonly name: HandName;
  readonly title?: Title;
}

const keepsTitle = (machine: HandMachine, draft: HandDraft): boolean =>
  draft.title === machine.title;

const titleChangeOf = (
  machine: HandMachine,
  draft: HandDraft
): Option.Option<Pick<HandChange, "title">> =>
  keepsTitle(machine, draft)
    ? Option.some({})
    : Option.map(decodeHandTitle(draft.title.trim()), (title) =>
        title === machine.title ? {} : { title }
      );

export const handChangeOf = (
  machine: HandMachine,
  draft: HandDraft
): Option.Option<HandChange> =>
  Option.map(
    Option.all({
      title: titleChangeOf(machine, draft),
      config: handConfigOfDraft(draft),
    }),
    ({ title, config }) => ({
      name: machine.name,
      ...title,
      ...(config.host === machine.host ? {} : { host: config.host }),
      ...(config.runtime === machine.runtime
        ? {}
        : { runtime: config.runtime }),
      ...(config.agent === machine.agent ? {} : { agent: config.agent }),
      ...(config.home === machine.home ? {} : { home: config.home }),
    })
  );

const handleSave = HandEditDef.update("ClickedSave", ($) => {
  if ($.model.saving) {
    return $.model;
  }

  return Option.match(handChangeOf($.model.opened, $.model.draft), {
    onNone: () =>
      $.evolve({ error: Option.some("Fill in every field before you save.") }),
    onSome: (request) =>
      Object.keys(request).length === 1
        ? $.emit(HandEditEvents.Cancelled())
        : $.evolve({ error: Option.none(), saving: true })
            .emit(HandEditEvents.Began())
            .run(
              UpdateHand.make({ brainId: $.props.brainId, request }).pipe(
                Command.match({
                  onSuccess: () => HandEditMessage.Saved(),
                  onFailure: (failure) =>
                    failure._tag === "HandIsHeld"
                      ? HandEditMessage.WasHeld({ hold: failure })
                      : HandEditMessage.Refused({
                          reason: handFailureText(failure),
                        }),
                })
              )
            ),
  });
});

const editField = (
  h: Html.H<HandEditMessage>,
  draft: HandDraft,
  opened: HandMachine,
  field: HandField
) =>
  TextField(h, {
    ...fieldDefaults(
      `edit-hand-${opened.name}-${field}`,
      HAND_FIELD_LABEL[field],
      draft[field],
      (text) => HandEditMessage.UpdatedField({ field, text })
    ),
    holds: HAND_FIELD_HOLDS[field],
    enter: Option.some("done"),
    hint: Option.some(HAND_FIELD_HINT[field]),
    error:
      field === "title" && keepsTitle(opened, draft)
        ? Option.none()
        : handFieldProblem(field, draft[field]),
    keepsOutOfPasswordManagers: true,
  });

export const HandEditFormNoDeps = HandEditDef.make({
  init: ({ props }) => ({
    opened: props.machine,
    draft: draftOfMachine(props.machine),
    error: Option.none(),
    saving: false,
  }),
  update: {
    UpdatedField: ($, { field, text }) =>
      $.evolve({
        draft: (draft) => ({ ...draft, [field]: text }),
        error: Option.none(),
      }),
    ClickedSave: handleSave,
    Saved: ($) => $.evolve({ saving: false }).emit(HandEditEvents.Saved()),
    Refused: ($, { reason }) =>
      $.evolve({ saving: false, error: Option.some(reason) }),
    WasHeld: ($, { hold }) =>
      $.evolve({ saving: false }).emit(HandEditEvents.Held({ hold })),
    ClickedCancel: ($) => $.emit(HandEditEvents.Cancelled()),
  },
  view: (h, { draft, error, opened, saving }) => {
    const { title } = h.props.machine;

    return h.form
      .attrs({ "data-slot": "hand-edit", "aria-label": `Edit ${title}` })
      .class(
        "flex min-w-0 flex-col gap-(--space-3) rounded-(--radius-medium) bg-select-1 p-(--space-3)"
      )
      .onMount(FocusFirstField())
      .on("submit", HandEditMessage.ClickedSave(), { preventDefault: true })
      .children(
        editField(h, draft, opened, "title"),
        h.details
          .attr("data-slot", "hand-edit-advanced")
          .class("flex flex-col")
          .children(
            h.summary
              .class(
                classNames(
                  "flex cursor-pointer items-center rounded-(--radius-small) text-ink-2",
                  FOCUS_RING
                ),
                TYPE.ui,
                WEIGHT_MEDIUM
              )
              .children("Advanced"),
            h.div
              .class("flex flex-col gap-(--space-3) pt-(--space-2)")
              .children(
                h.p
                  .class("text-ink-3", TYPE.small)
                  .children(
                    "The brain checks the machine again before it saves a change here."
                  ),
                editField(h, draft, opened, "host"),
                editField(h, draft, opened, "runtime"),
                editField(h, draft, opened, "agent"),
                editField(h, draft, opened, "home")
              )
          ),
        problemLine(h, "hand-edit-error", error),
        h.input.attrs({ type: "submit", hidden: "", tabindex: "-1" }),
        h.div.class("flex flex-wrap justify-end gap-(--space-2)").children(
          press(h, "Cancel", HandEditMessage.ClickedCancel(), {
            variant: "ghost",
          }),
          press(h, saving ? "Saving" : "Save", HandEditMessage.ClickedSave(), {
            variant: "primary",
            busy: saving,
            disabled: Option.isNone(handChangeOf(opened, draft)),
          })
        )
      );
  },
});
