import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import { BrainId, ThreadId } from "@cairn/domain/Ids";
import { RequestId } from "@cairn/domain/Ports";
import { isReadOnlyMode } from "@cairn/domain/Types";
import { Option, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Button, buttonDefaults } from "../../kit/Button.ts";
import { TYPE } from "../../kit/Classes.ts";
import { SubmitTurn } from "../../queries/BrainCommands.ts";
import { CairnUi } from "../../queries/CairnUi.ts";
import { MintId } from "../../queries/ClientCommands.ts";
import { callFailureText, modesOffered } from "../Describe.ts";
import { IMPLEMENT_PLAN_TEXT } from "./PlanArtifacts.ts";
import { threadOf } from "./ThreadDetailResult.ts";
import type { DetailResult } from "./ThreadDetailResult.ts";

export const PlanImplementMessage = UiSchema.TaggedEnum({
  Pressed: {},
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

const readOnlyThreadOf = (detail: DetailResult): Option.Option<ThreadRecord> =>
  Option.filter(threadOf(detail), (thread) =>
    isReadOnlyMode(thread.permissions.mode)
  );

const readOnlyHint = (thread: ThreadRecord): string =>
  modesOffered(thread).some((mode) => !isReadOnlyMode(mode))
    ? "This thread is read only. Pick a wider mode to implement the plan."
    : "This thread stays read only, so it cannot implement the plan.";

const handlePressed = PlanImplementDef.update("Pressed", ($) =>
  $.model.sending
    ? $.model
    : $.evolve({ sending: true, error: Option.none() }).run(mint())
);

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
    Minted: handleMinted,
    Sent: ($) => $.evolve({ sending: false }),
    Failed: ($, { reason }) =>
      $.evolve({ sending: false, error: Option.some(reason) }),
  },
  view: (h, model) => {
    const readOnly = readOnlyThreadOf(h.queries.detail);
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
            isDisabled: Option.isSome(readOnly),
            onPress: Option.some(PlanImplementMessage.Pressed()),
          },
          ["Implement"]
        ),
      offered &&
        Option.isSome(readOnly) &&
        h.p
          .attr("data-slot", "implement-hint")
          .class("basis-full text-ink-3", TYPE.small)
          .children(readOnlyHint(readOnly.value)),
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
