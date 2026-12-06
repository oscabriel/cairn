import {
  BACKGROUND_CONTEXT,
  withAbortSignal,
} from "@earendil-works/chord/context";
import type {
  CommitPublication,
  Report,
  ReportInfo,
  Storage,
} from "@earendil-works/pi-durable";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import {
  Clock,
  Context,
  Duration,
  Effect,
  Exit,
  Fiber,
  Function,
  Layer,
  Option,
  Queue,
  Ref,
  Schedule,
  Schema,
  Stream,
  SubscriptionRef,
} from "effect";
import type { Cause, Scope } from "effect";

import { Arms } from "./Arms.ts";
import { BrainOpenTimeout } from "./BrainOpenTimeout.ts";
import { BrainStore } from "./BrainStore.ts";
import { DurableCallError, durable, errorText } from "./Durable.ts";
import { Extensions } from "./Extensions.ts";
import { ModelSource } from "./ModelSource.ts";
import { RestartLimit } from "./RestartLimit.ts";

const CLOSE_TIMEOUT = Duration.seconds(5);

export class BrainUnavailable extends Schema.TaggedError<BrainUnavailable>()(
  "BrainUnavailable",
  {
    message: Schema.String,
    state: Schema.Literals(["opening", "reopening", "closing"]),
  }
) {}

export interface BrainSession {
  readonly harness: Harness;
  readonly storage: Storage;
  readonly generation: number;
}

export type CommitListener = (
  session: BrainSession,
  publication: CommitPublication
) => void;

const reportFields = (info: ReportInfo) =>
  "task" in info && info.task !== undefined
    ? {
        type: info.kind,
        taskId: info.task.id,
        task: info.task.kind,
        conversationId: info.task.conversationId,
      }
    : { type: info.kind };

const reopenSchedule = Schedule.min([
  Schedule.exponential(Duration.millis(250)),
  Schedule.spaced(Duration.seconds(8)),
]);

interface Opened {
  readonly storage: Storage;
  readonly harness: Harness;
}

interface Opening {
  readonly cancel: AbortController;
  storage: Option.Option<Storage>;
  landed: Option.Option<Opened>;
  abandoned: boolean;
}

const newOpening = (): Opening => ({
  cancel: new AbortController(),
  storage: Option.none(),
  landed: Option.none(),
  abandoned: false,
});

const boundedClose = (
  what: string,
  close: Effect.Effect<void, DurableCallError>
) => {
  const unfinished = (failure: DurableCallError | Cause.TimeoutError) =>
    Effect.logWarning(`brain ${what} close did not finish`).pipe(
      Effect.annotateLogs({ error: errorText(failure) })
    );

  return close.pipe(
    Effect.timeout(CLOSE_TIMEOUT),
    Effect.catchTags({
      DurableCallError: unfinished,
      TimeoutError: unfinished,
    })
  );
};

const closeHarness = (harness: Harness) =>
  boundedClose(
    "session",
    durable("close", async (context) => {
      await harness.close(context);
    })
  );

const closeStorage = (storage: Storage) =>
  boundedClose(
    "storage",
    durable("storage.close", async () => {
      await storage.close(BACKGROUND_CONTEXT);
    })
  );

export class Brain extends Context.Service<
  Brain,
  {
    readonly session: Effect.Effect<BrainSession, BrainUnavailable>;
    readonly sessions: Stream.Stream<BrainSession>;
    readonly subscribeCommits: (
      listener: CommitListener
    ) => Effect.Effect<void, never, Scope.Scope>;
    readonly resume: Effect.Effect<void, BrainUnavailable>;
    now(): number;
  }
>()("cairn/server/brain/Brain") {
  static readonly layerNoDeps = Layer.effect(
    Brain,
    Effect.gen(function* () {
      const store = yield* BrainStore;
      const models = yield* ModelSource;
      const arms = yield* Arms;
      const extensions = yield* Extensions;
      const restartLimit = yield* RestartLimit;
      const clock = yield* Clock.Clock;

      const now = () => clock.currentTimeMillisUnsafe();

      const registry = createRegistry();

      for (const extension of extensions.installed) {
        registry.install(extension);
      }

      const reports = yield* Queue.unbounded<Report>();

      const logReport = Effect.fn("Brain.report")(function* (report: Report) {
        yield* Effect.logWarning("pi-durable report").pipe(
          Effect.annotateLogs({
            ...reportFields(report),
            error: errorText(report.error),
          })
        );
      });

      yield* Queue.take(reports).pipe(
        Effect.flatMap(logReport),
        Effect.forever,
        Effect.forkScoped
      );

      const current = yield* SubscriptionRef.make(Option.none<BrainSession>());
      const down = yield* Ref.make<BrainUnavailable["state"]>("opening");
      const resumed = yield* Ref.make(false);

      let generation = 0;

      const listeners = new Set<CommitListener>();
      const detach = new Map<CommitListener, () => void>();

      const attach = (session: BrainSession, listener: CommitListener) => {
        const observation = session.harness.observeCommits({
          advance: (publication) => {
            listener(session, publication);
          },
          end: Function.constVoid,
        });

        detach.set(listener, () => {
          observation.detach();
        });
      };

      let latest: BrainSession | undefined;

      const openParts = (opening: Opening) =>
        Effect.gen(function* () {
          const storage = yield* store.open;

          opening.storage = Option.some(storage);

          if (opening.abandoned) {
            yield* closeStorage(storage);

            return yield* new DurableCallError({
              message: "pi-durable open was given up before it began",
              operation: "open",
              closed: true,
              cause: undefined,
            });
          }

          const harness = yield* durable(
            "open",
            async (context) =>
              await Harness.open(
                storage,
                {
                  models: () => models.models(),
                  settings: () => ({
                    ...models.settings(),
                    restartLimit,
                  }),
                  registry,
                  env: arms.env,
                  now,
                  onReport: (report) => {
                    Queue.offerUnsafe(reports, report);
                  },
                },
                withAbortSignal(opening.cancel.signal, context)
              )
          ).pipe(Effect.tapError(() => closeStorage(storage)));

          return { storage, harness } satisfies Opened;
        });

      const land = Effect.fnUntraced(function* ({ storage, harness }: Opened) {
        const opened = yield* Effect.sync(() => {
          generation += 1;

          const session: BrainSession = { harness, storage, generation };

          latest = session;

          for (const listener of listeners) {
            attach(session, listener);
          }

          return session;
        });

        yield* Effect.logInfo("brain session opened").pipe(
          Effect.annotateLogs({
            event: "brain_session_opened",
            generation: opened.generation,
          })
        );

        return opened;
      });

      const first = yield* openParts(newOpening()).pipe(
        Effect.flatMap(land),
        Effect.orDie
      );

      yield* SubscriptionRef.set(current, Option.some(first));

      const opening = new Set<Opening>();

      const closeLanded = (attempt: Opening, opened: Opened) =>
        closeHarness(opened.harness).pipe(
          Effect.ensuring(closeStorage(opened.storage).pipe(Effect.ignore)),
          Effect.ensuring(
            Effect.sync(() => {
              opening.delete(attempt);
            })
          )
        );

      const abandon = (attempt: Opening) =>
        Effect.suspend(() => {
          attempt.abandoned = true;
          attempt.cancel.abort();

          return Option.match(attempt.landed, {
            onNone: () =>
              Effect.forEach(Option.toArray(attempt.storage), closeStorage, {
                discard: true,
              }).pipe(Effect.ignore),
            onSome: (landed) => closeLanded(attempt, landed),
          });
        });

      yield* Effect.addFinalizer(() =>
        Effect.gen(function* () {
          yield* Ref.set(down, "closing");

          const open = yield* SubscriptionRef.getAndSet(current, Option.none());

          if (Option.isSome(open)) {
            yield* closeHarness(open.value.harness);
          }

          yield* Effect.forEach(
            [...opening],
            (attempt) =>
              Effect.andThen(
                abandon(attempt),
                Effect.forEach(Option.toArray(attempt.storage), closeStorage, {
                  discard: true,
                })
              ),
            { concurrency: "unbounded", discard: true }
          );
        })
      );

      const openTimeout = yield* BrainOpenTimeout;

      const startOpen = Effect.gen(function* () {
        const attempt = newOpening();

        opening.add(attempt);

        const fiber = yield* openParts(attempt).pipe(
          Effect.onExit(
            Exit.match({
              onFailure: () =>
                Effect.sync(() => {
                  opening.delete(attempt);
                }),
              onSuccess: (opened) =>
                Effect.suspend(() => {
                  if (attempt.abandoned) {
                    return closeLanded(attempt, opened);
                  }

                  attempt.landed = Option.some(opened);

                  return Effect.void;
                }),
            })
          ),
          Effect.forkDetach({ startImmediately: true })
        );

        return { attempt, fiber };
      });

      const reopen = Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const { attempt, fiber } = yield* startOpen;

          const opened = yield* restore(
            Fiber.join(fiber).pipe(Effect.timeout(openTimeout))
          ).pipe(Effect.onError(() => abandon(attempt)));

          opening.delete(attempt);

          const next = yield* land(opened);

          yield* SubscriptionRef.set(current, Option.some(next));

          if (yield* Ref.get(resumed)) {
            next.harness.resume();
          }

          return next;
        })
      );

      const supervise = (session: BrainSession): Effect.Effect<void> =>
        Effect.gen(function* () {
          const end = yield* Effect.promise(
            async () => await session.harness.closed
          );

          if (end.kind === "closed") {
            return yield* Effect.void;
          }

          yield* Ref.set(down, "reopening");
          yield* SubscriptionRef.set(current, Option.none());
          yield* Effect.logError("brain session failed; reopening").pipe(
            Effect.annotateLogs({ error: errorText(end.error) })
          );

          const next = yield* reopen.pipe(
            Effect.tapError((error) =>
              Effect.logError("brain reopen failed").pipe(
                Effect.annotateLogs({ error: error.message })
              )
            ),
            Effect.retry(reopenSchedule),
            Effect.orDie
          );

          return yield* supervise(next);
        });

      yield* supervise(first).pipe(Effect.forkScoped);

      const session = Effect.gen(function* () {
        const open = yield* SubscriptionRef.get(current);

        if (Option.isSome(open)) {
          return open.value;
        }

        const state = yield* Ref.get(down);

        return yield* new BrainUnavailable({
          message: `The brain is ${state}. Try again in a moment.`,
          state,
        });
      });

      const subscribeCommits = (listener: CommitListener) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            listeners.add(listener);

            if (latest !== undefined) {
              attach(latest, listener);
            }
          }),
          () =>
            Effect.sync(() => {
              listeners.delete(listener);
              detach.get(listener)?.();
              detach.delete(listener);
            })
        );

      return Brain.of({
        session,
        subscribeCommits,
        sessions: SubscriptionRef.changes(current).pipe(
          Stream.filter(Option.isSome),
          Stream.map((open) => open.value),
          Stream.changesWith((a, b) => a.generation === b.generation)
        ),
        resume: Effect.gen(function* () {
          yield* Ref.set(resumed, true);

          const open = yield* SubscriptionRef.get(current);
          const state = yield* Ref.get(down);

          if (Option.isNone(open) && state === "closing") {
            return yield* new BrainUnavailable({
              message: `The brain is ${state}. Try again in a moment.`,
              state,
            });
          }

          if (Option.isSome(open)) {
            open.value.harness.resume();
          }

          return yield* Effect.void;
        }),
        now,
      });
    })
  );
}
