import { BrainId } from "@cairn/domain/Ids";
import { Option, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { TYPE } from "../../kit/Classes.ts";
import { Sheet } from "../../kit/Sheet.ts";
import { PairFormNoDeps } from "./PairForm.ts";

export const AddBrainDialogMessage = UiSchema.TaggedEnum({
  Closed: {},
  PairedBrain: { brainId: BrainId, name: Schema.String },
});

export type AddBrainDialogMessage = typeof AddBrainDialogMessage.Type;

export const AddBrainDialogEvents = UiSchema.TaggedEnum({
  Closed: {},
  Added: { brainId: BrainId },
});

export const AddBrainDialogNoDeps = Html.component({
  name: "AddBrainDialog",
  props: Schema.Struct({ open: Schema.Boolean }),
  model: Schema.Struct({}),
  message: AddBrainDialogMessage,
  events: AddBrainDialogEvents,
}).make({
  init: () => ({}),
  update: {
    Closed: ($) => $.emit(AddBrainDialogEvents.Closed()),
    PairedBrain: ($, { brainId }) =>
      $.emit(AddBrainDialogEvents.Added({ brainId })),
  },
  view: (h) =>
    Sheet(h, {
      id: "add-brain",
      title: "Add a brain",
      kind: "dialog",
      layout: "text",
      role: "dialog",
      open: h.props.open,
      closeLabel: "Close",
      onClose: () => AddBrainDialogMessage.Closed(),
      body: [
        h.p
          .class("pb-(--space-3) text-ink-2", TYPE.ui)
          .children(
            "Each brain keeps its own projects and threads. This browser stays paired to every brain you add."
          ),
        PairFormNoDeps(h, {
          props: { submitLabel: "Pair", suggested: Option.none() },
          onEmit: {
            Paired: ({ brainId, name }) =>
              AddBrainDialogMessage.PairedBrain({ brainId, name }),
          },
        }),
      ],
      actions: [],
    }),
});
