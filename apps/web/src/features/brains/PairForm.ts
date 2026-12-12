import { BrainId } from "@cairn/domain/Ids";
import { Option, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Button, buttonDefaults } from "../../kit/Button.ts";
import { RecordLines } from "../../kit/Card.ts";
import { TYPE } from "../../kit/Classes.ts";
import { fieldDefaults, TextField } from "../../kit/Field.ts";
import {
  BrainProbe,
  LOCAL_AUTH_MODE,
  PairBrain,
  ProbeBrain,
} from "../../queries/BrainCommands.ts";
import { linkProblemText } from "../Describe.ts";

export const DEVICE_LABEL = "Web browser";

export const PairFormMessage = UiSchema.TaggedEnum({
  UpdatedAddress: { text: Schema.String },
  UpdatedCode: { text: Schema.String },
  ClickedProbe: {},
  Probed: { probe: BrainProbe },
  ClickedPair: {},
  ClickedChange: {},
  Paired: { brainId: BrainId, name: Schema.String },
  Failed: { reason: Schema.String },
});

export type PairFormMessage = typeof PairFormMessage.Type;

export const PairFormEvents = UiSchema.TaggedEnum({
  Paired: { brainId: BrainId, name: Schema.String },
});

export const PairFormProps = Schema.Struct({
  submitLabel: Schema.String,
  suggested: Schema.Option(Schema.String),
});

export const PairFormModel = Schema.Struct({
  address: Schema.String,
  code: Schema.String,
  probe: Schema.Option(BrainProbe),
  error: Schema.Option(Schema.String),
});

export type PairFormModel = typeof PairFormModel.Type;

const PairFormDef = Html.component({
  name: "PairForm",
  props: PairFormProps,
  model: PairFormModel,
  message: PairFormMessage,
  events: PairFormEvents,
});

const handleProbe = PairFormDef.update("ClickedProbe", ($) =>
  $.model.address.trim() === ""
    ? $.evolve({
        error: Option.some(
          "Enter the brain's address or paste a pairing link."
        ),
      })
    : $.evolve({ error: Option.none(), probe: Option.none() }).run(
        ProbeBrain.make({ address: $.model.address }).pipe(
          Command.match({
            onSuccess: (probe) => PairFormMessage.Probed({ probe }),
            onFailure: (failed) =>
              PairFormMessage.Failed({
                reason: linkProblemText(failed.reason),
              }),
          })
        )
      )
);

const handleProbed = PairFormDef.update("Probed", ($, { probe }) =>
  $.evolve({
    probe: Option.some(probe),
    code: Option.getOrElse(probe.code, () => $.model.code),
  })
);

const isDirect = (probe: BrainProbe, code: string): boolean =>
  code.trim() === "" && probe.descriptor.authMode === LOCAL_AUTH_MODE;

const handlePair = PairFormDef.update("ClickedPair", ($) => {
  if (Option.isNone($.model.probe)) {
    return $.model;
  }

  const probe = $.model.probe.value;

  if ($.model.code.trim() === "" && !isDirect(probe, $.model.code)) {
    return $.evolve({
      error: Option.some(
        "Enter the pairing code the brain shows under Settings, Devices."
      ),
    });
  }

  return $.evolve({ error: Option.none() }).run(
    PairBrain.make({
      url: probe.url,
      code: $.model.code,
      label: DEVICE_LABEL,
    }).pipe(
      Command.match({
        onSuccess: (paired) =>
          PairFormMessage.Paired({
            brainId: paired.brainId,
            name: paired.name,
          }),
        onFailure: (failed) =>
          PairFormMessage.Failed({ reason: linkProblemText(failed.reason) }),
      })
    )
  );
});

export const PairFormNoDeps = PairFormDef.make({
  init: ({ props }) => ({
    address: Option.getOrElse(props.suggested, () => ""),
    code: "",
    probe: Option.none(),
    error: Option.none(),
  }),
  update: {
    UpdatedAddress: ($, { text }) => $.evolve({ address: text }),
    UpdatedCode: ($, { text }) => $.evolve({ code: text }),
    ClickedProbe: handleProbe,
    Probed: handleProbed,
    ClickedPair: handlePair,
    ClickedChange: ($) =>
      $.evolve({ probe: Option.none(), code: "", error: Option.none() }),
    Paired: ($, { brainId, name }) =>
      $.evolve({ address: "", code: "", probe: Option.none() }).emit(
        PairFormEvents.Paired({ brainId, name })
      ),
    Failed: ($, { reason }) => $.evolve({ error: Option.some(reason) }),
  },
  view: (h, model) => {
    const probing = h.isRunning(ProbeBrain);
    const pairing = h.isRunning(PairBrain);

    const found = Option.match(model.probe, {
      onNone: () => [
        TextField(h, {
          ...fieldDefaults("address", "Brain address", model.address, (text) =>
            PairFormMessage.UpdatedAddress({ text })
          ),
          kind: "url",
          placeholder: Option.some("https://brain.example or cairn://pair?..."),
          hint: Option.some(
            "Paste the brain's address or its cairn://pair link. Brains on your network also answer at their .local name."
          ),
          isDisabled: probing,
        }),
        h.div.class("flex justify-end").children(
          Button(
            h,
            {
              ...buttonDefaults<PairFormMessage>(),
              variant: "primary",
              isBusy: probing,
              onPress: Option.some(PairFormMessage.ClickedProbe()),
            },
            ["Find brain"]
          )
        ),
      ],
      onSome: (probe) => [
        h.div
          .attrs({ "data-slot": "brain-probe", role: "status" })
          .class(
            "flex flex-col gap-(--space-2) rounded-(--radius-medium) bg-select-1 p-(--space-3)"
          )
          .children(
            RecordLines(h, [
              ["Name", probe.descriptor.name],
              ["Brain id", probe.descriptor.brainId],
              ["Address", probe.url],
              ["Sign in", probe.descriptor.authMode],
            ])
          ),
        TextField(h, {
          ...fieldDefaults("code", "Pairing code", model.code, (text) =>
            PairFormMessage.UpdatedCode({ text })
          ),
          placeholder: Option.some("ABC123"),
          hint: Option.some(
            probe.descriptor.authMode === LOCAL_AUTH_MODE
              ? "This brain trusts its network. Leave the code empty to connect directly."
              : "Six characters. For a first device, run cairn pair --uri on the brain's machine; on an already paired browser, open Settings, Devices, Pair new device."
          ),
          isDisabled: pairing,
        }),
        h.p
          .attr("data-slot", "pair-access")
          .class("text-ink-2", TYPE.small)
          .children(
            `Pairing gives this browser full access to ${probe.descriptor.name}: every thread and file, terminals, and pairing or revoking devices. Browsers that support device keys keep this sign-in tied to this browser. Other browsers store a bearer token.`
          ),
        h.div.class("flex justify-end gap-(--space-2)").children(
          Button(
            h,
            {
              ...buttonDefaults<PairFormMessage>(),
              variant: "ghost",
              isDisabled: pairing,
              onPress: Option.some(PairFormMessage.ClickedChange()),
            },
            ["Change address"]
          ),
          Button(
            h,
            {
              ...buttonDefaults<PairFormMessage>(),
              variant: "primary",
              isBusy: pairing,
              onPress: Option.some(PairFormMessage.ClickedPair()),
            },
            [
              isDirect(probe, model.code)
                ? "Connect directly"
                : h.props.submitLabel,
            ]
          )
        ),
      ],
    });

    return h.form
      .attrs({ "data-slot": "pair-form", "aria-label": "Pair with a brain" })
      .class("flex flex-col gap-(--space-3)")
      .on(
        "submit",
        Option.isNone(model.probe)
          ? PairFormMessage.ClickedProbe()
          : PairFormMessage.ClickedPair()
      )
      .children(
        found,
        h.input.attrs({ type: "submit", hidden: "", tabindex: "-1" }),
        Option.isSome(model.error) &&
          h.p
            .attr("role", "alert")
            .class("text-tone-failed", TYPE.small)
            .children(model.error.value)
      );
  },
});
