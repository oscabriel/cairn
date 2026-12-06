import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { ProjectId, ThreadId } from "@cairn/protocol/Ids";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import type { Storage } from "@earendil-works/pi-durable";
import { assert, describe, it } from "@effect/vitest";
import {
  Context,
  Deferred,
  Duration,
  Effect,
  Exit,
  Function,
  Fiber,
  Latch,
  Layer,
  Option,
  Predicate,
  Ref,
  Scope,
  Stream,
} from "effect";

import { eventually, testLimit, slackened } from "../EventuallyTestKit.ts";
import { Arms } from "./Arms.ts";
import { Brain } from "./Brain.ts";
import type { BrainSession } from "./Brain.ts";
import { BrainConfig } from "./BrainConfig.ts";
import { BrainOpenTimeout } from "./BrainOpenTimeout.ts";
import { BrainStore } from "./BrainStore.ts";
import { brainExtensions } from "./BrainTestKit.ts";
import { CommitFeed } from "./CommitFeed.ts";
import { FauxModels, FAUX_MODEL } from "./FauxModels.ts";
import { HarnessSeam } from "./HarnessSeam.ts";
import type { HarnessEvent } from "./HarnessSeam.ts";
import { PiDurableHarness } from "./PiDurableHarness.ts";

const isRunTerminal = (
  event: HarnessEvent
): event is Extract<HarnessEvent, { readonly _tag: "RunTerminal" }> =>
  Predicate.isTagged(event, "RunTerminal");

const THREAD_ID = ThreadId.make("0190f0c0-0000-7000-8000-0000000000b1");

const failing = (storage: Storage, failNext: { value: boolean }): Storage => {
  const commit = storage.commit.bind(storage);

  storage.commit = async (batches, receive, context) => {
    if (failNext.value) {
      failNext.value = false;

      throw new Error("storage reset (test)");
    }

    return await commit(batches, receive, context);
  };

  return storage;
};

const hanging = (storage: Storage, reached: () => void): Storage => {
  storage.scanTasks = async () => {
    reached();

    return await Promise.withResolvers<never>().promise;
  };

  return storage;
};

const recordingClose = (storage: Storage, closed: () => void): Storage => {
  const close = storage.close.bind(storage);

  storage.close = async (context) => {
    closed();

    await close(context);
  };

  return storage;
};

const brainLayer = (dataDir: string, failNext: { value: boolean }) => {
  const store = Layer.effect(
    BrainStore,
    Effect.map(BrainStore, (real) =>
      BrainStore.of({
        ...real,
        open: Effect.map(real.open, (storage) => failing(storage, failNext)),
      })
    )
  ).pipe(Layer.provide(BrainStore.layer));

  return PiDurableHarness.layerNoDeps.pipe(
    Layer.provide(CommitFeed.layerNoDeps),
    Layer.provideMerge(
      Brain.layerNoDeps.pipe(Layer.provide(store), Layer.provide(Arms.layer))
    ),
    Layer.provide(brainExtensions()),
    Layer.provideMerge(
      FauxModels.layer({
        tokensPerSecond: 2000,
        settings: { retry: { enabled: true, maxRetries: 1, baseDelayMs: 1 } },
      })
    ),
    Layer.provide(BrainConfig.layerFrom(dataDir))
  );
};

const withBrain = <A, E>(
  use: (
    context: Context.Context<HarnessSeam | Brain | FauxModels>,
    failNext: { value: boolean }
  ) => Effect.Effect<A, E, Scope.Scope>
) =>
  Effect.acquireUseRelease(
    Effect.sync(() => mkdtempSync(path.join(tmpdir(), "cairn-brain-test-"))),
    (dataDir) => {
      const failNext = { value: false };

      return Effect.scoped(
        Effect.flatMap(Layer.build(brainLayer(dataDir, failNext)), (context) =>
          use(context, failNext)
        )
      ).pipe(Effect.orDie);
    },
    (dataDir) =>
      Effect.sync(() => {
        rmSync(dataDir, { recursive: true, force: true });
      })
  );

describe("Brain supervisor", () => {
  it.live(
    "a reopened Session's resumed run still reaches RunTerminal",
    () =>
      withBrain((context, failNext) =>
        Effect.gen(function* () {
          const seam = Context.get(context, HarnessSeam);
          const brain = Context.get(context, Brain);
          const { faux } = Context.get(context, FauxModels);

          const events = yield* Ref.make<ReadonlyArray<HarnessEvent>>([]);
          const generations = yield* Ref.make<ReadonlyArray<number>>([]);

          yield* seam.events.pipe(
            Stream.runForEach((event) =>
              Ref.update(events, (all) => [...all, event])
            ),
            Effect.forkScoped
          );
          const heard = new Map<number, number>();

          yield* brain.subscribeCommits((session) => {
            heard.set(
              session.generation,
              (heard.get(session.generation) ?? 0) + 1
            );
          });
          yield* brain.sessions.pipe(
            Stream.runForEach((session: BrainSession) =>
              Ref.update(generations, (all) => [...all, session.generation])
            ),
            Effect.forkScoped
          );

          faux.setResponses([
            async () => {
              failNext.value = true;

              return await Promise.resolve(fauxAssistantMessage("lost"));
            },
            async () =>
              await Promise.resolve(fauxAssistantMessage("after reopen")),
          ]);

          yield* Effect.sleep(Duration.millis(30));
          yield* brain.resume;

          yield* seam.ensureThread({
            threadId: THREAD_ID,
            projectId: ProjectId.make("brain-test"),
            model: FAUX_MODEL,
            thinkingLevel: "off",
            cwd: process.cwd(),
            instructions: Option.none(),
            runtimeMode: "full-access",
          });
          yield* seam.submit(THREAD_ID, {
            requestId: "reopen-1",
            content: [{ type: "text", text: "hello" }],
            entry: Option.none(),
            whenBusy: "followUp",
          });

          const terminal = yield* eventually(
            Effect.map(Ref.get(events), (all) =>
              Option.fromUndefinedOr(all.find((event) => isRunTerminal(event)))
            ),
            Option.isSome
          );

          assert.deepStrictEqual(yield* Ref.get(generations), [1, 2]);
          assert.isAbove(
            heard.get(1) ?? 0,
            0,
            "no commit of the first Session"
          );
          assert.isAbove(
            heard.get(2) ?? 0,
            0,
            "no commit of the reopened Session"
          );
          assert.deepStrictEqual(
            Option.map(terminal, (event) => event.status),
            Option.some("completed"),
            "the resumed run's end was never seen"
          );
        })
      ),
    testLimit(30_000)
  );

  it.live(
    "a Session that fails before boot resumed reopens without scheduling work",
    () =>
      withBrain((context, failNext) =>
        Effect.gen(function* () {
          const seam = Context.get(context, HarnessSeam);
          const brain = Context.get(context, Brain);
          const { faux } = Context.get(context, FauxModels);
          const generations = yield* Ref.make<ReadonlyArray<number>>([]);

          yield* brain.sessions.pipe(
            Stream.runForEach((session: BrainSession) =>
              Ref.update(generations, (all) => [...all, session.generation])
            ),
            Effect.forkScoped
          );
          const called = yield* Ref.make(false);
          const run = Effect.runPromiseWith(yield* Effect.context());

          faux.setResponses([
            async () => {
              await run(Ref.set(called, true));

              return fauxAssistantMessage("ran");
            },
          ]);

          yield* seam.ensureThread({
            threadId: THREAD_ID,
            projectId: ProjectId.make("brain-test"),
            model: FAUX_MODEL,
            thinkingLevel: "off",
            cwd: process.cwd(),
            instructions: Option.none(),
            runtimeMode: "full-access",
          });
          yield* seam.submit(THREAD_ID, {
            requestId: "before-resume",
            content: [{ type: "text", text: "hello" }],
            entry: Option.none(),
            whenBusy: "followUp",
          });

          failNext.value = true;
          yield* Effect.ignore(
            seam.submit(THREAD_ID, {
              requestId: "repair-commit",
              content: [{ type: "text", text: "fails" }],
              entry: Option.none(),
              whenBusy: "followUp",
            })
          );
          yield* eventually(
            Effect.map(Ref.get(generations), (all) =>
              all.includes(2) ? Option.some(true) : Option.none()
            ),
            Option.isSome
          );
          yield* Effect.sleep(Duration.millis(500));

          assert.isFalse(
            yield* Ref.get(called),
            "the reopened Session ran work before boot resumed"
          );

          yield* brain.resume;

          const ran = yield* eventually(
            Effect.map(Ref.get(called), (found) =>
              found ? Option.some(true) : Option.none()
            ),
            Option.isSome
          );

          assert.isTrue(Option.isSome(ran));
        })
      ),
    testLimit(30_000)
  );

  it.live(
    "a reopen that lands while the brain closes is closed, not published",
    () =>
      Effect.acquireUseRelease(
        Effect.sync(() =>
          mkdtempSync(path.join(tmpdir(), "cairn-brain-test-"))
        ),
        (dataDir) =>
          Effect.gen(function* () {
            const failNext = { value: false };
            const opens = yield* Ref.make(0);
            const reopening = yield* Latch.make(false);
            const release = yield* Latch.make(false);
            const reopened = yield* Deferred.make<Storage>();

            const gated = Layer.effect(
              BrainStore,
              Effect.map(BrainStore, (real) =>
                BrainStore.of({
                  ...real,
                  open: Effect.uninterruptible(
                    Effect.gen(function* () {
                      const count = yield* Ref.updateAndGet(
                        opens,
                        (n) => n + 1
                      );

                      if (count === 2) {
                        yield* reopening.open;
                        yield* release.await;
                      }

                      const storage = failing(yield* real.open, failNext);

                      if (count === 2) {
                        yield* Deferred.succeed(reopened, storage);
                      }

                      return storage;
                    })
                  ),
                })
              )
            ).pipe(Layer.provide(BrainStore.layer));

            const layer = Brain.layerNoDeps.pipe(
              Layer.provide(gated),
              Layer.provide(Arms.layer),
              Layer.provide(brainExtensions()),
              Layer.provideMerge(
                FauxModels.layer({
                  tokensPerSecond: 2000,
                  settings: { retry: { enabled: false } },
                })
              ),
              Layer.provide(BrainConfig.layerFrom(dataDir))
            );

            const scope = yield* Scope.make();
            const context = yield* Layer.buildWithScope(layer, scope);
            const brain = Context.get(context, Brain);
            const { harness } = yield* brain.session;

            failNext.value = true;
            yield* Effect.promise(
              async () =>
                await harness
                  .commit(async (tx) => {
                    await tx.createConversation({
                      ownership: { kind: "ownerless" },
                    });
                  }, BACKGROUND_CONTEXT)
                  .then(() => "committed")
                  .catch(() => "failed")
            );
            yield* reopening.await;

            const closing = yield* Scope.close(scope, Exit.void).pipe(
              Effect.forkChild
            );

            yield* Effect.sleep(Duration.millis(100));
            yield* release.open;
            yield* Fiber.join(closing);

            const storage = yield* Deferred.await(reopened).pipe(
              Effect.timeoutOption(Duration.seconds(2))
            );

            const unavailable = yield* Effect.flip(brain.session);

            assert.strictEqual(unavailable.state, "closing");

            if (Option.isSome(storage)) {
              const after = yield* eventually(
                Effect.promise(
                  async () =>
                    await storage.value
                      .commit([], Function.constVoid, BACKGROUND_CONTEXT)
                      .then(() => "open")
                      .catch(() => "closed")
                ),
                (found) => found === "closed",
                "the late reopen's storage to close"
              );

              assert.strictEqual(after, "closed");
            }
          }),
        (dataDir) =>
          Effect.sync(() => {
            rmSync(dataDir, { recursive: true, force: true });
          })
      ),
    testLimit(30_000)
  );

  it.live(
    "a reopen whose open hangs gives up, so the brain still closes",
    () =>
      Effect.acquireUseRelease(
        Effect.sync(() =>
          mkdtempSync(path.join(tmpdir(), "cairn-brain-test-"))
        ),
        (dataDir) =>
          Effect.gen(function* () {
            const failNext = { value: false };
            const opens = yield* Ref.make(0);
            const hung = yield* Latch.make(false);
            const hungClosed = yield* Latch.make(false);
            const run = Effect.runPromiseWith(yield* Effect.context());

            const store = Layer.effect(
              BrainStore,
              Effect.map(BrainStore, (real) =>
                BrainStore.of({
                  ...real,
                  open: Effect.gen(function* () {
                    const count = yield* Ref.updateAndGet(opens, (n) => n + 1);
                    const storage = failing(yield* real.open, failNext);

                    return count === 2
                      ? recordingClose(
                          hanging(storage, () => {
                            void run(hung.open);
                          }),
                          () => {
                            void run(hungClosed.open);
                          }
                        )
                      : storage;
                  }),
                })
              )
            ).pipe(Layer.provide(BrainStore.layer));

            const layer = Brain.layerNoDeps.pipe(
              Layer.provide(store),
              Layer.provide(Arms.layer),
              Layer.provide(brainExtensions()),
              Layer.provideMerge(
                FauxModels.layer({
                  tokensPerSecond: 2000,
                  settings: { retry: { enabled: false } },
                })
              ),
              Layer.provide(BrainConfig.layerFrom(dataDir)),
              Layer.provide(
                Layer.succeed(BrainOpenTimeout, Duration.millis(300))
              )
            );

            const scope = yield* Scope.make();
            const context = yield* Layer.buildWithScope(layer, scope);
            const brain = Context.get(context, Brain);
            const { harness } = yield* brain.session;

            failNext.value = true;
            yield* Effect.promise(
              async () =>
                await harness
                  .commit(async (tx) => {
                    await tx.createConversation({
                      ownership: { kind: "ownerless" },
                    });
                  }, BACKGROUND_CONTEXT)
                  .then(() => "committed")
                  .catch(() => "failed")
            );
            yield* hung.await;

            const closed = yield* Scope.close(scope, Exit.void).pipe(
              Effect.timeoutOption(slackened(Duration.seconds(5)))
            );

            assert.isTrue(
              Option.isSome(closed),
              "the brain's close never ended"
            );

            const storageClosed = yield* hungClosed.await.pipe(
              Effect.timeoutOption(Duration.millis(500))
            );

            assert.isTrue(
              Option.isSome(storageClosed),
              "the hung reopen's storage was left open past the brain's close"
            );
          }),
        (dataDir) =>
          Effect.sync(() => {
            rmSync(dataDir, { recursive: true, force: true });
          })
      ),
    testLimit(30_000)
  );

  it.live(
    "a reopen whose open lands after its timeout closes what it opened",
    () =>
      Effect.acquireUseRelease(
        Effect.sync(() =>
          mkdtempSync(path.join(tmpdir(), "cairn-brain-test-"))
        ),
        (dataDir) =>
          Effect.gen(function* () {
            const failNext = { value: false };
            const opens = yield* Ref.make(0);
            const late = yield* Latch.make(false);
            const landed = yield* Latch.make(false);
            const lateClosed = yield* Latch.make(false);
            const run = Effect.runPromiseWith(yield* Effect.context());

            const store = Layer.effect(
              BrainStore,
              Effect.map(BrainStore, (real) =>
                BrainStore.of({
                  ...real,
                  open: Effect.gen(function* () {
                    const count = yield* Ref.updateAndGet(opens, (n) => n + 1);

                    if (count !== 2) {
                      return failing(yield* real.open, failNext);
                    }

                    return yield* Effect.promise(async () => {
                      await run(late.await);

                      const storage = recordingClose(
                        await run(real.open),
                        () => {
                          void run(lateClosed.open);
                        }
                      );

                      void run(landed.open);

                      return storage;
                    });
                  }),
                })
              )
            ).pipe(Layer.provide(BrainStore.layer));

            const layer = Brain.layerNoDeps.pipe(
              Layer.provide(store),
              Layer.provide(Arms.layer),
              Layer.provide(brainExtensions()),
              Layer.provideMerge(
                FauxModels.layer({
                  tokensPerSecond: 2000,
                  settings: { retry: { enabled: false } },
                })
              ),
              Layer.provide(BrainConfig.layerFrom(dataDir)),
              Layer.provide(
                Layer.succeed(BrainOpenTimeout, Duration.millis(300))
              )
            );

            const scope = yield* Scope.make();
            const context = yield* Layer.buildWithScope(layer, scope);
            const brain = Context.get(context, Brain);
            const { harness } = yield* brain.session;

            failNext.value = true;
            yield* Effect.promise(
              async () =>
                await harness
                  .commit(async (tx) => {
                    await tx.createConversation({
                      ownership: { kind: "ownerless" },
                    });
                  }, BACKGROUND_CONTEXT)
                  .then(() => "committed")
                  .catch(() => "failed")
            );

            const reopened = yield* eventually(
              brain.session.pipe(Effect.option),
              Option.exists((session) => session.generation > 1),
              "a reopen after the stalled one"
            );

            assert.isAbove(
              yield* Ref.get(opens),
              2,
              "the brain reopened without giving up on the stalled open"
            );
            assert.deepStrictEqual(
              Option.map(reopened, (session) => session.generation),
              Option.some(2)
            );

            yield* late.open;
            yield* landed.await;

            const closed = yield* lateClosed.await.pipe(
              Effect.timeoutOption(slackened(Duration.seconds(5)))
            );

            assert.isTrue(
              Option.isSome(closed),
              "the storage of the reopen that timed out was never closed"
            );

            yield* Scope.close(scope, Exit.void);
          }),
        (dataDir) =>
          Effect.sync(() => {
            rmSync(dataDir, { recursive: true, force: true });
          })
      ),
    testLimit(30_000)
  );
});
