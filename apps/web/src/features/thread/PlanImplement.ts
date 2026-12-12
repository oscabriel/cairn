import { BrainId, ThreadId } from "@cairn/domain/Ids";
import { RequestId } from "@cairn/domain/Ports";
import { Option, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Button, buttonDefaults } from "../../kit/Button.ts";
import { TYPE } from "../../kit/Classes.ts";
import { SubmitTurn } from "../../queries/BrainCommands.ts";
import { CairnUi } from "../../queries/CairnUi.ts";
import { MintId } from "../../queries/ClientCommands.ts";
import { callFailureText, commandFailureText } from "../Describe.ts";
import { IMPLEMENT_PLAN_TEXT } from "./PlanArtifacts.ts";
import { threadOf } from "./ThreadDetailResult.ts";

export const PlanImplementMessage = UiSchema.TaggedEnum({
  Pressed: {},
  LeftPlanMode: {},
  Minted: { requestId: Schema.String },
  Sent: {},
  Failed: { reason: Schema.String },
});

export type PlanImplementMessage = typeof PlanImplementMessage.Type;

export const PlanImplementProps = Schema.Struct({
  brainId: BrainId,
  threadId: ThreadId,
});

export const PlanImplementModel = Schema.Struct({
  sending: Schema.Boolean,
  error: Schema.Option(Schema.String),
});

export type PlanImplementModel = typeof PlanImplementModel.Type;

const PlanImplementDef = Html.component({
  name: "PlanImplement",
  props: PlanImplementProps,
  model: PlanImplementModel,
  message: PlanImplementMessage,
  queries: {
    detail: {
      query: CairnUi.ThreadDetailView,
      args: ({ props }) => ({ key: props.threadId }),
    },
  },
});

const mint = () =>
  MintId.make({ prefix: "msg" }).pipe(
    Command.map((requestId) => PlanImplementMessage.Minted({ requestId }))
  );

const handlePressed = PlanImplementDef.update("Pressed", ($) => {
  if ($.model.sending) {
    return $.model;
  }

  const next = $.evolve({ sending: true, error: Option.none() });
  const planning = Option.exists(
    threadOf($.queries.detail),
    (thread) => thread.interaction === "plan"
  );

  return planning
    ? next.run(
        CairnUi.SetInteractionMode.make({
          input: { threadId: $.props.threadId, interaction: "default" },
        }).pipe(
          Command.match({
            onSuccess: () => PlanImplementMessage.LeftPlanMode(),
            onFailure: (failure) =>
              PlanImplementMessage.Failed({
                reason: commandFailureText(failure),
              }),
          })
        )
      )
    : next.run(mint());
});

const handleMinted = PlanImplementDef.update("Minted", ($, { requestId }) =>
  $.run(
    SubmitTurn.make({
      brainId: $.props.brainId,
      threadId: $.props.threadId,
      text: IMPLEMENT_PLAN_TEXT,
      requestId: RequestId.make(requestId),
    }).pipe(
      Command.match({
        onSuccess: () => PlanImplementMessage.Sent(),
        onFailure: (failure) =>
          PlanImplementMessage.Failed({
            reason:
              failure._tag === "AttachmentsUnavailable"
                ? "The brain refused the attachments."
                : callFailureText(failure),
          }),
      })
    )
  )
);

export const PlanImplementNoDeps = PlanImplementDef.make({
  init: () => ({ sending: false, error: Option.none() }),
  update: {
    Pressed: handlePressed,
    LeftPlanMode: ($) => $.run(mint()),
    Minted: handleMinted,
    Sent: ($) => $.evolve({ sending: false }),
    Failed: ($, { reason }) =>
      $.evolve({ sending: false, error: Option.some(reason) }),
  },
  view: (h, model) => {
    const offered = Option.exists(
      threadOf(h.queries.detail),
      (thread) => thread.launched && !thread.archived
    );

    return h.div.class("contents").children(
      offered &&
        Button(
          h,
          {
            ...buttonDefaults<PlanImplementMessage>(),
            size: "small",
            variant: "primary",
            isBusy: model.sending,
            onPress: Option.some(PlanImplementMessage.Pressed()),
          },
          ["Implement"]
        ),
      Option.isSome(model.error) &&
        h.p
          .attr("role", "alert")
          .class("basis-full text-tone-failed", TYPE.small)
          .children(model.error.value)
    );
  },
});

export const planImplement = <Msg>(
  h: Html.H<Msg>,
  brainId: BrainId,
  threadId: ThreadId,
  key: string
) =>
  PlanImplementNoDeps(h, {
    key: `implement:${key}`,
    props: { brainId, threadId },
  });
