import { EntryId } from "@cairn/protocol/Ids";
import type { EventStatus, ReactorStatus } from "@cairn/protocol/Workflows";
import {
  Context,
  DateTime,
  Duration,
  Effect,
  FiberSet,
  Layer,
  Option,
  Queue,
  Schema,
  Stream,
} from "effect";

import type { BootRepair } from "../BootRepair.ts";
import { shutdownHook } from "../Shutdown.ts";
import { Brain } from "./Brain.ts";
import type { BrainUnavailable } from "./Brain.ts";
import { durable } from "./Durable.ts";
import type { DurableCallError } from "./Durable.ts";
import type { DeadLetterState, EventRecord, Reactor } from "./Events.ts";
import {
  deadLetter,
  DeadLettersDoc,
  isLogEntryKind,
  lagOf,
  reactOnce,
  registerCursors,
  reactorKinds,
  UnreadableEvent,
  wakesFor,
} from "./Events.ts";

export const FAILING_AFTER = 3;

export const DEAD_LETTER_AFTER = 5;

export type DeadLetterPush = (letter: DeadLetterState) => Effect.Effect<void>;

export const NO_DEAD_LETTER_PUSH: DeadLetterPush = () => Effect.void;

export const LAG_LIMIT = 100_000;

const RETRY_FIRST = Duration.millis(100);

const RETRY_MAX = Duration.seconds(30);

const at = (millis: number) => DateTime.makeUnsafe(millis);

const MESSAGE_LIMIT = 4096;

export const boundedMessage = (message: string) =>
  message.length <= MESSAGE_LIMIT
    ? message
    : `${message.slice(0, MESSAGE_LIMIT - 1)}…`;

const retryAfter = (failures: number) =>
  Duration.min(
    Duration.times(RETRY_FIRST, 2 ** Math.min(failures - 1, 16)),
    RETRY_MAX
  );

const letterLine = (letter: DeadLetterState) =>
  boundedMessage(
    `Dead-lettered event ${String(letter.eventId)} (${letter.kind}) after ${String(letter.failures)} failed step${letter.failures === 1 ? "" : "s"}: ${letter.error}`
  );

const lastLetterOf = (
  letters: ReadonlyArray<DeadLetterState>,
  reactorName: string
): Option.Option<DeadLetterState> => {
  let newest: DeadLetterState | undefined;

  for (const letter of letters) {
    if (
      letter.reactor === reactorName &&
      (newest === undefined || letter.at >= newest.at)
    ) {
      newest = letter;
    }
  }

  return Option.fromUndefinedOr(newest);
};

interface Failure {
  readonly at: number;
  readonly message: string;
}

const newerFailure = (
  own: Option.Option<Failure>,
  letter: Option.Option<Failure>
): Option.Option<Failure> =>
  Option.isSome(own) && Option.isSome(letter) && letter.value.at > own.value.at
    ? letter
    : Option.orElse(own, () => letter);

export class ReactorStepFailed extends Schema.TaggedError<ReactorStepFailed>()(
  "ReactorStepFailed",
  {
    message: Schema.String,
    reactor: Schema.String,
    eventId: Schema.Option(EntryId),
    unreadable: Schema.Boolean,
    closed: Schema.Boolean,
    cause: Schema.Defect(),
  }
) {}

interface ReactorState {
  readonly reactor: Reactor;
  readonly kinds: ReadonlySet<string>;
  readonly wake: Queue.Queue<true>;
  lastHandledAt: Option.Option<number>;
  lastFailure: Option.Option<{ readonly at: number; readonly message: string }>;
  failuresInARow: number;
  poison: Option.Option<{
    readonly eventId: EntryId;
    readonly failures: number;
  }>;
}

type StepEnd = "handled" | "idle" | "failed";

const unreadableOf = (cause: unknown): Option.Option<UnreadableEvent> =>
  cause instanceof UnreadableEvent ? Option.some(cause) : Option.none();

export class EventReactors extends Context.Service<
  EventReactors,
  {
    readonly start: Effect.Effect<void>;
    readonly stop: Effect.Effect<void>;
    readonly status: Effect.Effect<
      EventStatus,
      BrainUnavailable | DurableCallError
    >;
  }
>()("cairn/server/brain/EventReactors") {
  static readonly fromSources = <E, R, R2 = never>(
    sources: ReadonlyArray<Effect.Effect<Reactor, E, R>>,
    push: Effect.Effect<DeadLetterPush, never, R2> = Effect.succeed(
      NO_DEAD_LETTER_PUSH
    )
  ) =>
    Layer.effect(
      EventReactors,
      Effect.gen(function* () {
        const brain = yield* Brain;
        const reactors = yield* Effect.all(sources);
        const pushLetter = yield* push;
        const names = new Set<string>();

        for (const { name } of reactors) {
          if (name.trim() === "" || name.trim() !== name || names.has(name)) {
            return yield* Effect.die(
              `The event reactor name "${name}" is empty, padded or used twice. Give each reactor its own trimmed name.`
            );
          }

          names.add(name);
        }

        const states: ReadonlyArray<ReactorState> = yield* Effect.forEach(
          reactors,
          (target) =>
            Effect.map(Queue.sliding<true>(1), (wake): ReactorState => ({
              reactor: target,
              kinds: reactorKinds(target),
              wake,
              lastHandledAt: Option.none(),
              lastFailure: Option.none(),
              failuresInARow: 0,
              poison: Option.none(),
            }))
        );

        const wakeAll = Effect.sync(() => {
          for (const state of states) {
            Queue.offerUnsafe(state.wake, true);
          }
        });

        yield* brain.subscribeCommits((_session, publication) => {
          for (const change of publication.changes) {
            if (change.type === "entry" && isLogEntryKind(change.value.kind)) {
              for (const state of states) {
                if (wakesFor(change.value.kind, state.kinds)) {
                  Queue.offerUnsafe(state.wake, true);
                }
              }
            }
          }
        });

        const fibers = yield* FiberSet.make();
        let running = false;

        const step = (state: ReactorState) =>
          Effect.gen(function* () {
            const session = yield* brain.session;
            const attempted = { event: Option.none<EventRecord>() };

            return yield* durable(
              "events.react",
              async (context) =>
                await session.harness.commit(
                  async (tx) =>
                    await reactOnce(tx, state.reactor, state.kinds, (event) => {
                      attempted.event = Option.some(event);
                    }),
                  context
                )
            ).pipe(
              Effect.mapError((failure) => {
                const unreadable = unreadableOf(failure.cause);

                return new ReactorStepFailed({
                  message: failure.message,
                  reactor: state.reactor.name,
                  eventId: Option.orElse(
                    Option.map(attempted.event, (event) => event.id),
                    () => Option.map(unreadable, (found) => found.eventId)
                  ),
                  unreadable: Option.isSome(unreadable),
                  closed: failure.closed,
                  cause: failure.cause,
                });
              })
            );
          }).pipe(Effect.uninterruptible);

        const recordFailure = Effect.fn("EventReactors.recordFailure")(
          function* (state: ReactorState, failed: ReactorStepFailed) {
            state.failuresInARow += 1;
            state.poison = Option.map(failed.eventId, (eventId) => ({
              eventId,
              failures: Option.match(
                Option.filter(state.poison, (on) => on.eventId === eventId),
                { onNone: () => 1, onSome: (on) => on.failures + 1 }
              ),
            }));
            state.lastFailure = Option.some({
              at: brain.now(),
              message: boundedMessage(failed.message),
            });

            const annotations = {
              event: "event_reactor_failed",
              reactor: state.reactor.name,
              failuresInARow: state.failuresInARow,
              eventId: Option.match(failed.eventId, {
                onNone: () => "none",
                onSome: String,
              }),
              error: failed.message,
            };

            yield* Effect.logWarning("event reactor step failed").pipe(
              Effect.annotateLogs(annotations)
            );

            if (state.failuresInARow === FAILING_AFTER) {
              yield* Effect.logError("event reactor keeps failing").pipe(
                Effect.annotateLogs({
                  ...annotations,
                  event: "event_reactor_failing",
                })
              );
            }
          }
        );

        const passPoison = Effect.fn("EventReactors.passPoison")(function* (
          state: ReactorState,
          eventId: EntryId,
          failures: number,
          error: string
        ) {
          const session = yield* brain.session;
          const passedAt = brain.now();

          const passed = yield* durable(
            "events.dead-letter",
            async (context) =>
              await session.harness.commit(
                async (tx) =>
                  await deadLetter(tx, state.reactor, state.kinds, {
                    eventId,
                    error: boundedMessage(error),
                    failures,
                    at: passedAt,
                  }),
                context
              )
          );

          state.poison = Option.none();

          for (const letter of Option.toArray(passed)) {
            state.failuresInARow = 0;
            state.lastFailure = Option.some({
              at: passedAt,
              message: letterLine(letter),
            });

            yield* Effect.logError("event reactor dead-lettered an event").pipe(
              Effect.annotateLogs({
                event: "event_dead_lettered",
                reactor: state.reactor.name,
                eventId: letter.eventId,
                kind: letter.kind,
                failures,
                error: letter.error,
              })
            );

            yield* pushLetter(letter);
          }

          return "handled" as const;
        }, Effect.uninterruptible);

        const afterFailure = Effect.fn("EventReactors.afterFailure")(
          function* (state: ReactorState, failed: ReactorStepFailed) {
            yield* recordFailure(state, failed);

            const poison = Option.filter(
              state.poison,
              (on) => failed.unreadable || on.failures >= DEAD_LETTER_AFTER
            );

            if (Option.isNone(poison)) {
              return "failed" as const;
            }

            return yield* passPoison(
              state,
              poison.value.eventId,
              poison.value.failures,
              failed.message
            );
          },
          Effect.catchTags({
            BrainUnavailable: () => Effect.succeed<StepEnd>("idle"),
            DurableCallError: (failure) =>
              failure.closed
                ? Effect.succeed<StepEnd>("idle")
                : Effect.as(
                    Effect.logWarning(
                      "event reactor could not dead-letter an event"
                    ).pipe(
                      Effect.annotateLogs({
                        event: "event_dead_letter_failed",
                        error: failure.message,
                      })
                    ),
                    "failed" as const
                  ),
          })
        );

        const stepOnce = (state: ReactorState) =>
          step(state).pipe(
            Effect.map((handled): StepEnd => {
              if (Option.isNone(handled)) {
                return "idle";
              }

              state.lastHandledAt = Option.some(brain.now());
              state.failuresInARow = 0;
              state.poison = Option.none();

              return "handled";
            }),
            Effect.catchTags({
              BrainUnavailable: () => Effect.succeed<StepEnd>("idle"),
              ReactorStepFailed: (failed) =>
                failed.closed
                  ? Effect.succeed<StepEnd>("idle")
                  : afterFailure(state, failed),
            })
          );

        const drain = (state: ReactorState) =>
          Effect.gen(function* () {
            let end: StepEnd = "handled";

            while (end === "handled") {
              end = yield* stepOnce(state);
            }

            return end;
          });

        const loop = (state: ReactorState) =>
          Effect.gen(function* () {
            for (;;) {
              yield* Queue.take(state.wake);

              const end = yield* drain(state);

              if (end === "failed") {
                yield* Effect.sleep(retryAfter(state.failuresInARow));
                Queue.offerUnsafe(state.wake, true);
              }
            }
          }).pipe(Effect.annotateLogs({ reactor: state.reactor.name }));

        const start = Effect.gen(function* () {
          if (running) {
            return;
          }

          running = true;

          yield* brain.session.pipe(
            Effect.flatMap((session) =>
              durable("events.register", async (context) => {
                await session.harness.commit(async (tx) => {
                  await registerCursors(tx, reactors, brain.now());
                }, context);
              })
            ),
            Effect.catchTags({
              BrainUnavailable: (failure) =>
                Effect.logError("event reactor cursors not registered").pipe(
                  Effect.annotateLogs({
                    event: "event_reactors_register_failed",
                    error: failure.message,
                  })
                ),
              DurableCallError: (failure) =>
                Effect.logError("event reactor cursors not registered").pipe(
                  Effect.annotateLogs({
                    event: "event_reactors_register_failed",
                    error: failure.message,
                  })
                ),
            })
          );

          for (const state of states) {
            yield* FiberSet.run(fibers, loop(state));
          }

          yield* FiberSet.run(
            fibers,
            Stream.runForEach(brain.sessions, () => wakeAll)
          );

          yield* Effect.logInfo("event reactors started").pipe(
            Effect.annotateLogs({
              event: "event_reactors_started",
              reactors: states.length,
            })
          );
        });

        const stop = Effect.gen(function* () {
          if (!running) {
            return;
          }

          running = false;
          yield* FiberSet.clear(fibers);
        });

        const status = Effect.gen(function* () {
          const session = yield* brain.session;

          const lags = yield* durable(
            "events.status",
            async (context) =>
              await session.harness.commit(async (tx) => {
                const counted: Array<number> = [];

                for (const state of states) {
                  counted.push(
                    // oxlint-disable-next-line no-await-in-loop
                    await lagOf(tx, state.reactor, state.kinds, LAG_LIMIT)
                  );
                }

                return counted;
              }, context)
          );

          const letters = yield* durable(
            "events.dead-letters",
            async (context) => {
              const held = await session.harness.snapshot(
                DeadLettersDoc,
                context
              );

              return Object.values(held?.items ?? {});
            }
          );

          const reactorsStatus = states.map((state, index): ReactorStatus => {
            const failure = newerFailure(
              state.lastFailure,
              Option.map(
                lastLetterOf(letters, state.reactor.name),
                (letter) => ({ at: letter.at, message: letterLine(letter) })
              )
            );

            return {
              reactor: state.reactor.name,
              lag: lags[index] ?? 0,
              lastHandledAt: Option.map(state.lastHandledAt, at),
              lastFailure: Option.map(failure, (each) => ({
                at: at(each.at),
                message: each.message,
              })),
              failuresInARow: state.failuresInARow,
            };
          });

          return { reactors: reactorsStatus };
        }).pipe(Effect.withSpan("EventReactors.status"));

        return EventReactors.of({ start, stop, status });
      })
    );

  static readonly layerOff = Layer.succeed(
    EventReactors,
    EventReactors.of({
      start: Effect.void,
      stop: Effect.void,
      status: Effect.succeed({ reactors: [] }),
    })
  );
}

export const startEventReactors: BootRepair<EventReactors> = {
  name: "start event reactors",
  repair: EventReactors.use((reactors) => reactors.start),
};

export const stopEventReactors = shutdownHook(
  "stop event reactors",
  EventReactors.use((reactors) => reactors.stop)
);
