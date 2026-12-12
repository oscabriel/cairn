import { RunFailureClass } from "@cairn/domain/Types";
import { Duration, Effect, Option, Schedule, Schema } from "effect";

export const NODE_USAGE_HOLD = Duration.minutes(15);

export const NODE_STOP_POLL = Duration.seconds(5);

export const RETRIED_FAILURES: ReadonlySet<RunFailureClass> =
  new Set<RunFailureClass>(["provider_error", "transport_error"]);

const Answered = Schema.TaggedStruct("Answered", {});

const Unanswered = Schema.TaggedStruct("Unanswered", {});

const Stopped = Schema.TaggedStruct("Stopped", {});

const Failed = Schema.TaggedStruct("Failed", {
  failure: RunFailureClass,
  retried: Schema.Boolean,
});

const TimedOut = Schema.TaggedStruct("TimedOut", { limit: Schema.Duration });

const NodeTurnSchema = Schema.Union([
  Answered,
  Unanswered,
  Stopped,
  Failed,
  TimedOut,
]);

export type NodeTurn = typeof NodeTurnSchema.Type;

export const NodeTurn = {
  Answered: (): NodeTurn => Answered.make({}),
  Unanswered: (): NodeTurn => Unanswered.make({}),
  Stopped: (): NodeTurn => Stopped.make({}),
  Failed: (fields: Omit<typeof Failed.Type, "_tag">): NodeTurn =>
    Failed.make(fields),
  TimedOut: (fields: Omit<typeof TimedOut.Type, "_tag">): NodeTurn =>
    TimedOut.make(fields),
};

export interface NodeTurns<E, R> {
  readonly prompt: Effect.Effect<NodeTurn, E, R>;
  goOn(key: string): Effect.Effect<NodeTurn, E, R>;
  hold(round: number): Effect.Effect<void, E, R>;
  release(round: number): Effect.Effect<void, E, R>;
  readonly stopped: Effect.Effect<boolean, E, R>;
  readonly stop: Effect.Effect<void, E, R>;
}

const stoppedDuringHold = <E, R>(turns: NodeTurns<E, R>) =>
  turns.stopped.pipe(
    Effect.repeat({
      until: (stopped) => stopped,
      schedule: Schedule.spaced(NODE_STOP_POLL),
    }),
    Effect.timeoutOption(NODE_USAGE_HOLD),
    Effect.map(Option.isSome)
  );

const turnsUntilSettled = Effect.fnUntraced(function* <E, R>(
  turns: NodeTurns<E, R>
) {
  let turn = yield* turns.prompt;
  let retried = false;
  let held = 0;

  while (turn._tag === "Failed") {
    if (turn.failure === "usage_limit") {
      held += 1;
      yield* turns.hold(held);

      if (yield* stoppedDuringHold(turns)) {
        return NodeTurn.Stopped();
      }

      yield* turns.release(held);
      turn = yield* turns.goOn(`resume:${String(held)}`);
      continue;
    }

    if (retried || !RETRIED_FAILURES.has(turn.failure)) {
      return NodeTurn.Failed({ failure: turn.failure, retried });
    }

    retried = true;

    if (yield* turns.stopped) {
      return NodeTurn.Stopped();
    }

    turn = yield* turns.goOn("retry");
  }

  return turn;
});

export const superviseNode = <E, R>(
  turns: NodeTurns<E, R>,
  limit: Option.Option<Duration.Duration>
): Effect.Effect<NodeTurn, E, R> =>
  Option.match(limit, {
    onNone: () => turnsUntilSettled(turns),
    onSome: (within) =>
      turnsUntilSettled(turns).pipe(
        Effect.timeoutOption(within),
        Effect.flatMap(
          Option.match({
            onSome: Effect.succeed,
            onNone: () =>
              turns.stop.pipe(Effect.as(NodeTurn.TimedOut({ limit: within }))),
          })
        )
      ),
  });
