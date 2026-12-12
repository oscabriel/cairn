import { Duration, Effect, Option, Schema, Stream } from "effect";
import { Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

export const STATUS_SHOW_DELAY = Duration.millis(400);

export const STATUS_MIN_VISIBLE = Duration.millis(400);

export const DelayedStatusProps = Schema.Struct({
  status: Schema.Option(Schema.String),
});

export type DelayedStatusProps = typeof DelayedStatusProps.Type;

export const DelayedStatusPhase = Schema.Literals(["idle", "holding", "held"]);

export type DelayedStatusPhase = typeof DelayedStatusPhase.Type;

export const DelayedStatusModel = Schema.Struct({
  phase: DelayedStatusPhase,
  shown: Schema.Option(Schema.String),
});

export type DelayedStatusModel = typeof DelayedStatusModel.Type;

export const DelayedStatusMessage = UiSchema.TaggedEnum({
  WaitedToShow: {},
  HeldLongEnough: {},
  Changed: { status: Schema.String },
  Released: {},
});

export interface DelayedStatusParts {
  readonly shown: Option.Option<string>;
}

const IDLE: DelayedStatusModel = { phase: "idle", shown: Option.none() };

const after = <A>(delay: Duration.Duration, message: A) =>
  Stream.fromEffect(Effect.as(Effect.sleep(delay), message));

export const shownStatusOf = (
  model: DelayedStatusModel,
  props: DelayedStatusProps
): Option.Option<string> => {
  if (model.phase === "idle") {
    return Option.none();
  }

  return model.phase === "held"
    ? props.status
    : Option.orElse(props.status, () => model.shown);
};

const changedStatus = (
  model: DelayedStatusModel,
  props: DelayedStatusProps
): Option.Option<string> =>
  model.phase === "idle"
    ? Option.none()
    : Option.filter(
        props.status,
        (status) => !Option.contains(model.shown, status)
      );

export const DelayedStatus = Html.component({
  name: "DelayedStatus",
  props: DelayedStatusProps,
  model: DelayedStatusModel,
  message: DelayedStatusMessage,
  restore: false,
}).make({
  init: () => IDLE,
  update: {
    WaitedToShow: ($) =>
      Option.match($.props.status, {
        onNone: () => $.model,
        onSome: (status) =>
          $.set({ phase: "holding", shown: Option.some(status) }),
      }),
    HeldLongEnough: ($) =>
      Option.isSome($.props.status) ? $.evolve({ phase: "held" }) : $.set(IDLE),
    Changed: ($, { status }) =>
      $.model.phase === "idle"
        ? $.model
        : $.set({ phase: "holding", shown: Option.some(status) }),
    Released: ($) => $.set(IDLE),
  },
  subscriptions: ({ model, props }) => [
    model.phase === "idle" &&
      Option.isSome(props.status) &&
      Subscription.make(
        "delayed-status-wait",
        after(STATUS_SHOW_DELAY, DelayedStatusMessage.WaitedToShow())
      ),
    model.phase === "holding" &&
      Subscription.make(
        "delayed-status-hold",
        Option.getOrElse(model.shown, () => ""),
        () => after(STATUS_MIN_VISIBLE, DelayedStatusMessage.HeldLongEnough())
      ),
    model.phase === "held" &&
      Option.isNone(props.status) &&
      Subscription.make(
        "delayed-status-release",
        Stream.make(DelayedStatusMessage.Released())
      ),
    ...Option.toArray(
      Option.map(changedStatus(model, props), (status) =>
        Subscription.make("delayed-status-change", status, (changed) =>
          Stream.make(DelayedStatusMessage.Changed({ status: changed }))
        )
      )
    ),
  ],
  parts: (p, model): DelayedStatusParts => ({
    shown: shownStatusOf(model, p.props),
  }),
});
