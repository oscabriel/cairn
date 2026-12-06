import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { ProjectId, ThreadId } from "@cairn/protocol/Ids";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { LiveDoc } from "@earendil-works/pi-durable";
import type { Harness } from "@earendil-works/pi-durable";
import { assert, describe, it, vi } from "@effect/vitest";
import {
  Array as Arr,
  Context,
  Duration,
  Effect,
  Fiber,
  Latch,
  Layer,
  Option,
  Predicate,
  Ref,
  Stream,
} from "effect";
import type { Scope } from "effect";

import {
  UNDECIDED,
  expirePending,
  cancelAbandonedApprovalsAtBoot,
  expireLapsedApprovalsAtBoot,
} from "../approvals/ApprovalLedger.ts";
import { eventuallySome as waitFor, testLimit } from "../EventuallyTestKit.ts";
import { parentHalted } from "../subagents/Delivery.ts";
import { escalateIn, mirrorIdOf } from "../subagents/QuestionRoute.ts";
import { Brain } from "./Brain.ts";
import { testBrain } from "./BrainTestKit.ts";
import { Approvals, ThreadMeta, ThreadReceipt } from "./CairnDocs.ts";
import type { ApprovalRecord } from "./CairnDocs.ts";
import { conformanceTools } from "./conformance/ConformanceTools.ts";
import { FauxModels, FAUX_MODEL } from "./FauxModels.ts";
import { HarnessSeam } from "./HarnessSeam.ts";
import type { HarnessEvent } from "./HarnessSeam.ts";
import { PendingApprovals } from "./PendingApprovals.ts";
import { piConversationId } from "./PiIds.ts";
import { ChildDoc, EscalationsDoc, SubagentsDoc } from "./SubagentDocs.ts";

const THREAD_ID = ThreadId.make("0190f0c0-0000-7000-8000-0000000000c1");

const CARRY_ON_AFTER = Duration.seconds(3);

type FauxMessage = ReturnType<typeof fauxAssistantMessage>;

type AbortContext = Parameters<Harness["abortTask"]>[1];

const harnessLayer = (dataDir: string) =>
  testBrain({
    dataDir,
    extra: [conformanceTools],
    model: { tokensPerSecond: 2000, settings: { retry: { enabled: false } } },
  });

const waitForEvents = <Tag extends HarnessEvent["_tag"]>(
  events: Ref.Ref<ReadonlyArray<HarnessEvent>>,
  tag: Tag,
  count: number
) =>
  waitFor(
    Effect.map(Ref.get(events), (all) => {
      const found = all.filter(
        (event): event is Extract<HarnessEvent, { readonly _tag: Tag }> =>
          Predicate.isTagged(event, tag) && event.threadId === THREAD_ID
      );

      return Arr.isReadonlyArrayNonEmpty(found) && found.length >= count
        ? Option.some(found)
        : Option.none();
    })
  );

const answerUnlessAborted = (
  signal: AbortSignal | undefined,
  after: Duration.Duration,
  message: FauxMessage
) =>
  Effect.callback<FauxMessage>((resume) => {
    signal?.addEventListener(
      "abort",
      () => {
        resume(
          Effect.succeed(fauxAssistantMessage("", { stopReason: "aborted" }))
        );
      },
      { once: true }
    );
  }).pipe(
    Effect.timeoutOrElse({
      duration: after,
      orElse: () => Effect.succeed(message),
    })
  );

interface Fixture {
  readonly seam: HarnessSeam["Service"];
  readonly brain: Brain["Service"];
  readonly conversationId: ReturnType<typeof piConversationId>;
  readonly faux: FauxModels["Service"]["faux"];
  readonly events: Ref.Ref<ReadonlyArray<HarnessEvent>>;
  readonly run: <A, E>(effect: Effect.Effect<A, E>) => Promise<A>;
  readonly holdNextAbort: (
    move: Effect.Effect<void>
  ) => Effect.Effect<Ref.Ref<boolean>>;
}

const withHarness = <A, E>(
  body: (fixture: Fixture) => Effect.Effect<A, E, Scope.Scope>
) =>
  Effect.acquireUseRelease(
    Effect.sync(() => mkdtempSync(path.join(tmpdir(), "cairn-harness-stop-"))),
    (dataDir) =>
      Effect.scoped(
        Effect.gen(function* () {
          const context = yield* Layer.build(harnessLayer(dataDir));
          const seam = Context.get(context, HarnessSeam);
          const brain = Context.get(context, Brain);
          const { faux } = Context.get(context, FauxModels);
          const run = Effect.runPromiseWith(yield* Effect.context());
          const events = yield* Ref.make<ReadonlyArray<HarnessEvent>>([]);

          yield* seam.events.pipe(
            Stream.runForEach((event) =>
              Ref.update(events, (all) => [...all, event])
            ),
            Effect.forkScoped
          );
          yield* brain.resume;

          const { conversationId } = yield* seam.ensureThread({
            threadId: THREAD_ID,
            projectId: ProjectId.make("harness-stop-test"),
            model: FAUX_MODEL,
            thinkingLevel: "off",
            cwd: process.cwd(),
            instructions: Option.none(),
            runtimeMode: "full-access",
          });

          const holdNextAbort = Effect.fnUntraced(function* (
            move: Effect.Effect<void>
          ) {
            const { harness } = yield* Effect.orDie(brain.session);
            const abortTask = harness.abortTask.bind(harness);
            const held = yield* Ref.make(false);

            const movedFrom = (taskId: number, abortContext: AbortContext) =>
              Effect.promise(
                async () =>
                  await harness.snapshot(
                    LiveDoc,
                    piConversationId(conversationId),
                    abortContext
                  )
              ).pipe(
                Effect.map((live) =>
                  Option.filter(
                    Option.fromUndefinedOr(live?.run),
                    (next) => next.taskId !== taskId
                  )
                ),
                waitFor
              );

            harness.abortTask = async (taskId, abortContext) => {
              if (!(await run(Ref.getAndSet(held, true)))) {
                await run(
                  Effect.andThen(move, movedFrom(taskId, abortContext))
                );
              }

              return await abortTask(taskId, abortContext);
            };

            return held;
          });

          return yield* body({
            seam,
            brain,
            conversationId: piConversationId(conversationId),
            faux,
            events,
            run,
            holdNextAbort,
          });
        })
      ).pipe(Effect.orDie),
    (dataDir) =>
      Effect.sync(() => {
        rmSync(dataDir, { recursive: true, force: true });
      })
  );

describe("PiDurableHarness stop", () => {
  it.live(
    "a stop whose run hands over to the next generation between its read and its abort still interrupts the run",
    () =>
      withHarness(({ seam, faux, events, run, holdNextAbort }) =>
        Effect.gen(function* () {
          faux.setResponses([
            async () =>
              await Promise.resolve(
                fauxAssistantMessage([fauxToolCall("gate", {})], {
                  stopReason: "toolUse",
                })
              ),
            async (_request, options) =>
              await run(
                answerUnlessAborted(
                  options?.signal,
                  CARRY_ON_AFTER,
                  fauxAssistantMessage("carried on")
                )
              ),
          ]);

          yield* seam.submit(THREAD_ID, {
            requestId: "handover-1",
            content: [{ type: "text", text: "open the gate" }],
            entry: Option.none(),
            whenBusy: "followUp",
          });

          const [asked] = yield* waitForEvents(
            events,
            "RuntimeRequestUpdated",
            1
          );

          const aborted = yield* holdNextAbort(
            seam
              .respond(THREAD_ID, asked.id, {
                decision: "accept",
                reason: Option.none(),
                answers: Option.none(),
                launch: Option.none(),
              })
              .pipe(Effect.orDie)
          );

          yield* seam.stop(THREAD_ID, { clearQueue: false, subagents: "keep" });

          const [terminal] = yield* waitForEvents(events, "RunTerminal", 1);

          assert.isTrue(
            yield* Ref.get(aborted),
            "the stop never aborted a task"
          );
          assert.strictEqual(terminal.status, "interrupted");
        })
      ),
    testLimit(30_000)
  );

  it.live(
    "a stop whose run answered and started a queued follow-up between its read and its abort leaves the follow-up running",
    () =>
      withHarness(({ seam, faux, events, run, holdNextAbort }) =>
        Effect.gen(function* () {
          const firstAnswer = yield* Latch.make(false);

          faux.setResponses([
            async () =>
              await run(
                Effect.as(firstAnswer.await, fauxAssistantMessage("one done"))
              ),
            async (_request, options) =>
              await run(
                answerUnlessAborted(
                  options?.signal,
                  Duration.seconds(1),
                  fauxAssistantMessage("two done")
                )
              ),
          ]);

          yield* seam.submit(THREAD_ID, {
            requestId: "queued-1",
            content: [{ type: "text", text: "one" }],
            entry: Option.none(),
            whenBusy: "followUp",
          });
          yield* waitForEvents(events, "RunStarted", 1);
          yield* seam.submit(THREAD_ID, {
            requestId: "queued-2",
            content: [{ type: "text", text: "two" }],
            entry: Option.none(),
            whenBusy: "followUp",
          });

          const aborted = yield* holdNextAbort(firstAnswer.open);

          yield* seam.stop(THREAD_ID, { clearQueue: false, subagents: "keep" });

          const [terminal] = yield* waitForEvents(events, "RunTerminal", 1);

          const answers = (yield* waitForEvents(events, "MessageCommitted", 1))
            .filter((message) => message.role === "assistant")
            .map((message) => message.text);

          assert.isTrue(
            yield* Ref.get(aborted),
            "the stop never aborted a task"
          );
          assert.strictEqual(terminal.status, "completed");
          assert.deepStrictEqual(answers, ["one done", "two done"]);
        })
      ),
    testLimit(30_000)
  );

  it.live(
    "a Stop all that keeps the queue holds the stopped run's wakes, not those of the follow-up's run that started as it stopped",
    () =>
      withHarness(
        ({ seam, brain, conversationId, faux, events, run, holdNextAbort }) =>
          Effect.gen(function* () {
            const firstAnswer = yield* Latch.make(false);

            faux.setResponses([
              async () =>
                await run(
                  Effect.as(firstAnswer.await, fauxAssistantMessage("one done"))
                ),
              async (_request, options) =>
                await run(
                  answerUnlessAborted(
                    options?.signal,
                    Duration.seconds(1),
                    fauxAssistantMessage("two done")
                  )
                ),
            ]);

            yield* seam.submit(THREAD_ID, {
              requestId: "held-1",
              content: [{ type: "text", text: "one" }],
              entry: Option.none(),
              whenBusy: "followUp",
            });
            yield* waitForEvents(events, "RunStarted", 1);
            yield* seam.submit(THREAD_ID, {
              requestId: "held-2",
              content: [{ type: "text", text: "two" }],
              entry: Option.none(),
              whenBusy: "followUp",
            });

            yield* holdNextAbort(firstAnswer.open);
            yield* seam.stop(THREAD_ID, {
              clearQueue: false,
              subagents: "stop",
            });

            const [terminal] = yield* waitForEvents(events, "RunTerminal", 1);
            const { harness } = yield* Effect.orDie(brain.session);

            const halted = yield* Effect.promise(
              async () =>
                await harness.commit(
                  async (tx) => await parentHalted(tx, conversationId),
                  BACKGROUND_CONTEXT
                )
            );

            assert.strictEqual(terminal.status, "completed");
            assert.isFalse(
              halted,
              "the follow-up's run, started after the stopped one, is held"
            );
          })
      ),
    testLimit(30_000)
  );

  it.live(
    "a Stop all whose run handed over and whose last generation completed before its abort landed holds that run's wakes",
    () =>
      withHarness(
        ({ seam, brain, conversationId, faux, events, run, holdNextAbort }) =>
          Effect.gen(function* () {
            const nextAnswer = yield* Latch.make(false);

            faux.setResponses([
              async () =>
                await Promise.resolve(
                  fauxAssistantMessage([fauxToolCall("gate", {})], {
                    stopReason: "toolUse",
                  })
                ),
              async () =>
                await run(
                  Effect.as(
                    nextAnswer.await,
                    fauxAssistantMessage("carried on")
                  )
                ),
            ]);

            yield* seam.submit(THREAD_ID, {
              requestId: "hold-handover-1",
              content: [{ type: "text", text: "open the gate" }],
              entry: Option.none(),
              whenBusy: "followUp",
            });

            const [asked] = yield* waitForEvents(
              events,
              "RuntimeRequestUpdated",
              1
            );

            yield* holdNextAbort(
              seam
                .respond(THREAD_ID, asked.id, {
                  decision: "accept",
                  reason: Option.none(),
                  answers: Option.none(),
                  launch: Option.none(),
                })
                .pipe(Effect.orDie)
            );

            const { harness } = yield* Effect.orDie(brain.session);
            const abortTask = harness.abortTask.bind(harness);
            const calls = yield* Ref.make(0);

            harness.abortTask = async (taskId, abortContext) => {
              if ((await run(Ref.getAndUpdate(calls, (n) => n + 1))) === 1) {
                await run(
                  Effect.andThen(
                    nextAnswer.open,
                    waitFor(
                      Effect.map(
                        Effect.promise(
                          async () =>
                            await harness.snapshot(
                              LiveDoc,
                              conversationId,
                              abortContext
                            )
                        ),
                        (live) =>
                          live?.run === undefined
                            ? Option.some(true)
                            : Option.none()
                      )
                    )
                  )
                );
              }

              return await abortTask(taskId, abortContext);
            };

            yield* seam.stop(THREAD_ID, {
              clearQueue: false,
              subagents: "stop",
            });

            const [terminal] = yield* waitForEvents(events, "RunTerminal", 1);

            const halted = yield* Effect.promise(
              async () =>
                await harness.commit(
                  async (tx) => await parentHalted(tx, conversationId),
                  BACKGROUND_CONTEXT
                )
            );

            assert.strictEqual(yield* Ref.get(calls), 2, "the stop followed");
            assert.strictEqual(terminal.status, "completed");
            assert.isTrue(
              halted,
              "the stopped run's last generation is not held"
            );
          })
      ),
    testLimit(30_000)
  );
});

const openBrain = (dataDir: string) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(harnessLayer(dataDir));
    const seam = Context.get(context, HarnessSeam);
    const brain = Context.get(context, Brain);
    const pending = Context.get(context, PendingApprovals);
    const { faux } = Context.get(context, FauxModels);
    const run = Effect.runPromiseWith(yield* Effect.context());
    const events = yield* Ref.make<ReadonlyArray<HarnessEvent>>([]);

    yield* seam.events.pipe(
      Stream.runForEach((event) =>
        Ref.update(events, (all) => [...all, event])
      ),
      Effect.forkScoped
    );

    return { seam, brain, pending, faux, run, events };
  });

const ensure = (seam: HarnessSeam["Service"]) =>
  Effect.map(
    seam.ensureThread({
      threadId: THREAD_ID,
      projectId: ProjectId.make("harness-stop-test"),
      model: FAUX_MODEL,
      thinkingLevel: "off",
      cwd: process.cwd(),
      instructions: Option.none(),
      runtimeMode: "full-access",
    }),
    ({ conversationId }) => piConversationId(conversationId)
  );

const decisions = (
  brain: Brain["Service"],
  conversationId: ReturnType<typeof piConversationId>
) =>
  Effect.gen(function* () {
    const { harness } = yield* Effect.orDie(brain.session);

    const doc = yield* Effect.promise(
      async () =>
        await harness.snapshot(Approvals, conversationId, BACKGROUND_CONTEXT)
    );

    return Object.values(doc?.items ?? {}).map(
      (item) => [item.status, item.decidedBy] as const
    );
  });

const gateThenAnswer = (
  faux: FauxModels["Service"]["faux"],
  run: <A, E>(effect: Effect.Effect<A, E>) => Promise<A>
) => {
  faux.setResponses([
    async () =>
      await Promise.resolve(
        fauxAssistantMessage([fauxToolCall("gate", {})], {
          stopReason: "toolUse",
        })
      ),
    async (_request, options) =>
      await run(
        answerUnlessAborted(
          options?.signal,
          CARRY_ON_AFTER,
          fauxAssistantMessage("never seen")
        )
      ),
  ]);
};

const askGate = (
  seam: HarnessSeam["Service"],
  events: Ref.Ref<ReadonlyArray<HarnessEvent>>
) =>
  Effect.gen(function* () {
    yield* seam.submit(THREAD_ID, {
      requestId: "gate-1",
      content: [{ type: "text", text: "open the gate" }],
      entry: Option.none(),
      whenBusy: "followUp",
    });

    return yield* waitForEvents(events, "RuntimeRequestUpdated", 1);
  });

const withDataDir = <A, E>(body: (dataDir: string) => Effect.Effect<A, E>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => mkdtempSync(path.join(tmpdir(), "cairn-harness-cut-"))),
    (dataDir) => Effect.orDie(body(dataDir)),
    (dataDir) =>
      Effect.sync(() => {
        rmSync(dataDir, { recursive: true, force: true });
      })
  );

describe("PiDurableHarness stop, cut off between its abort and its cancellation", () => {
  it.live(
    "a crash after the abort mark leaves the record pending, and the boot repair cancels it",
    () =>
      withDataDir((dataDir) =>
        Effect.gen(function* () {
          const conversationId = yield* Effect.scoped(
            Effect.gen(function* () {
              const { seam, brain, faux, run, events } =
                yield* openBrain(dataDir);

              gateThenAnswer(faux, run);
              yield* brain.resume;

              const id = yield* ensure(seam);

              yield* askGate(seam, events);

              const { harness } = yield* Effect.orDie(brain.session);

              const live = yield* Effect.promise(
                async () =>
                  await harness.snapshot(LiveDoc, id, BACKGROUND_CONTEXT)
              );

              const runTask = live?.run?.taskId;

              assert.isDefined(runTask);

              yield* Effect.promise(async () => {
                await harness.abortTask(runTask, BACKGROUND_CONTEXT);
              });

              return id;
            })
          );

          yield* Effect.scoped(
            Effect.gen(function* () {
              const { seam, brain } = yield* openBrain(dataDir);

              assert.deepStrictEqual(yield* decisions(brain, conversationId), [
                ["pending", null],
              ]);

              const cancelled = yield* cancelAbandonedApprovalsAtBoot.pipe(
                Effect.provideService(Brain, brain)
              );

              assert.strictEqual(cancelled, 1);

              yield* brain.resume;

              assert.deepStrictEqual(yield* decisions(brain, conversationId), [
                ["cancelled", { kind: "system", why: "boot" }],
              ]);

              const states = yield* seam.inspect;

              assert.deepStrictEqual(
                states.flatMap((state) => state.pendingApprovals),
                []
              );
            })
          );
        })
      ),
    testLimit(30_000)
  );

  it.live(
    "a stop whose caller is interrupted after the abort still cancels the record",
    () =>
      withDataDir((dataDir) =>
        Effect.scoped(
          Effect.gen(function* () {
            const { seam, brain, faux, run, events } =
              yield* openBrain(dataDir);

            gateThenAnswer(faux, run);
            yield* brain.resume;

            const conversationId = yield* ensure(seam);

            yield* askGate(seam, events);

            const { harness } = yield* Effect.orDie(brain.session);
            const abortTask = harness.abortTask.bind(harness);
            const marked = yield* Latch.make(false);
            const callerGone = yield* Latch.make(false);

            harness.abortTask = async (taskId, abortContext) => {
              const mark = await abortTask(taskId, abortContext);

              await run(Effect.andThen(marked.open, callerGone.await));

              return mark;
            };

            const stopping = yield* seam
              .stop(THREAD_ID, { clearQueue: false, subagents: "keep" })
              .pipe(Effect.forkChild);

            yield* marked.await;
            yield* Fiber.interrupt(stopping);
            yield* callerGone.open;

            const settled = yield* waitFor(
              Effect.map(decisions(brain, conversationId), (found) =>
                Option.filter(Option.some(found), (all) =>
                  all.every(([status]) => status !== "pending")
                )
              )
            );

            assert.deepStrictEqual(settled, [
              ["cancelled", { kind: "system", why: "run-stopped" }],
            ]);
          })
        )
      ),
    testLimit(30_000)
  );
});

describe("PiDurableHarness answer during a stop", () => {
  it.live(
    "an answer between the stop's abort mark and its cancellation does not accept the held record",
    () =>
      withDataDir((dataDir) =>
        Effect.scoped(
          Effect.gen(function* () {
            const { seam, brain, faux, run, events } =
              yield* openBrain(dataDir);

            gateThenAnswer(faux, run);
            yield* brain.resume;

            const conversationId = yield* ensure(seam);
            const [asked] = yield* askGate(seam, events);

            const { harness } = yield* Effect.orDie(brain.session);
            const abortTask = harness.abortTask.bind(harness);
            const marked = yield* Latch.make(false);
            const answered = yield* Latch.make(false);

            harness.abortTask = async (taskId, abortContext) => {
              const mark = await abortTask(taskId, abortContext);

              await run(Effect.andThen(marked.open, answered.await));

              return mark;
            };

            const stopping = yield* seam
              .stop(THREAD_ID, { clearQueue: false, subagents: "keep" })
              .pipe(Effect.forkChild);

            yield* marked.await;
            yield* seam.respond(THREAD_ID, asked.id, {
              decision: "accept",
              reason: Option.none(),
              answers: Option.none(),
              launch: Option.none(),
            });
            yield* answered.open;
            yield* Fiber.join(stopping);

            assert.deepStrictEqual(yield* decisions(brain, conversationId), [
              ["cancelled", { kind: "system", why: "run-stopped" }],
            ]);
          })
        )
      ),
    testLimit(30_000)
  );
});

const proposedCriteria = (id: string, expiresAt: number): ApprovalRecord => ({
  id,
  toolTaskId: 0,
  tool: "goal_propose_criteria",
  kind: "criteria",
  summary: "Proposed criteria",
  status: "pending",
  askedAt: 5,
  expiresAt,
  answeredAt: null,
  run: null,
  executorRequestId: null,
  ...UNDECIDED,
});

describe("PiDurableHarness inspect", () => {
  it.live(
    "names an idle thread's pending record that no task waits on",
    () =>
      withDataDir((dataDir) =>
        Effect.scoped(
          Effect.gen(function* () {
            const { seam, brain } = yield* openBrain(dataDir);
            const conversationId = yield* ensure(seam);
            const { harness } = yield* Effect.orDie(brain.session);

            yield* Effect.promise(async () => {
              await harness.commit(async (tx) => {
                const { items } = await tx.doc(Approvals, conversationId);

                items["criteria-1"] = proposedCriteria(
                  "criteria-1",
                  Number.MAX_SAFE_INTEGER
                );
              }, BACKGROUND_CONTEXT);
            });

            yield* brain.resume;

            const states = yield* seam.inspect;

            assert.deepStrictEqual(
              states.map((state) => [
                state.threadId,
                state.pendingApprovals.map((pending) => pending.id),
              ]),
              [[THREAD_ID, ["criteria-1"]]]
            );
          })
        )
      ),
    testLimit(30_000)
  );

  it.live(
    "the boot sweep expires a lapsed record nothing waits on, and only that one",
    () =>
      withDataDir((dataDir) =>
        Effect.scoped(
          Effect.gen(function* () {
            const { seam, brain } = yield* openBrain(dataDir);
            const conversationId = yield* ensure(seam);
            const { harness } = yield* Effect.orDie(brain.session);
            const now = brain.now();

            yield* Effect.promise(async () => {
              await harness.commit(async (tx) => {
                const { items } = await tx.doc(Approvals, conversationId);

                items["criteria-lapsed"] = proposedCriteria(
                  "criteria-lapsed",
                  10
                );
                items["criteria-open"] = proposedCriteria(
                  "criteria-open",
                  now + 60_000
                );
                items["budget-raise-0"] = {
                  ...proposedCriteria("budget-raise-0", 10),
                  tool: "budget_raise",
                  kind: "tool-call",
                  summary: "Raise the budget",
                };
              }, BACKGROUND_CONTEXT);
            });

            const expired = yield* expireLapsedApprovalsAtBoot.pipe(
              Effect.provideService(Brain, brain)
            );

            assert.strictEqual(expired, 1);
            assert.deepStrictEqual(yield* decisions(brain, conversationId), [
              ["expired", { kind: "expiry" }],
              ["pending", null],
              ["pending", null],
            ]);
          })
        )
      ),
    testLimit(30_000)
  );

  it.live(
    "the boot sweep ends a mirror whose child's question ended without ending it",
    () =>
      withDataDir((dataDir) =>
        Effect.scoped(
          Effect.gen(function* () {
            const { seam, brain } = yield* openBrain(dataDir);
            const parentId = yield* ensure(seam);
            const { harness } = yield* Effect.orDie(brain.session);

            const childId = yield* Effect.promise(
              async () =>
                await harness.commit(async (tx) => {
                  const child = await tx.createConversation({
                    ownership: { kind: "ownerless" },
                  });

                  const meta = await tx.doc(ThreadMeta, child.id);

                  meta.threadId = "child-thread";
                  await tx.doc(ThreadReceipt, "child-thread", {
                    conversationId: child.id,
                  });

                  const link = await tx.doc(ChildDoc, child.id);

                  link.key = "brief-1";
                  link.parentConversationId = parentId;

                  const registry = await tx.doc(SubagentsDoc, parentId);

                  registry.items["brief-1"] = {
                    threadId: "child-thread",
                    conversationId: child.id,
                    anchorTaskId: 1,
                    briefApprovalId: "brief-1",
                    description: "a child",
                    dispatch: {
                      spec: null,
                      resolved: {
                        spec: "faux/scripted",
                        model: { provider: "faux", modelId: "scripted" },
                        thinkingLevel: null,
                        priced: false,
                      },
                      previewed: null,
                      dispatchedAt: 1,
                    },
                    isolation: "shared",
                    worktree: null,
                    status: "working",
                    wake: "answer",
                    settlements: [],
                    runs: [],
                    delivered: 0,
                    questions: {},
                    inputs: {},
                  };

                  const { items } = await tx.doc(Approvals, child.id);

                  items["call-9"] = {
                    ...proposedCriteria("call-9", 2000),
                    toolTaskId: 9,
                    tool: "ask_parent",
                    kind: "user-input",
                    route: "parent",
                  };

                  return child.id;
                }, BACKGROUND_CONTEXT)
            );

            yield* Effect.promise(async () => {
              await harness.commit(async (tx) => {
                await escalateIn(tx, {
                  parentConversationId: parentId,
                  childConversationId: childId,
                  approvalId: "call-9",
                  now: 1100,
                  why: "The parent's run ended without settling it.",
                });
              }, BACKGROUND_CONTEXT);
              await harness.commit(async (tx) => {
                const { items } = await tx.doc(Approvals, childId);
                const question = items["call-9"];

                if (question !== undefined) {
                  expirePending(question, 2000);
                }
              }, BACKGROUND_CONTEXT);
            });

            yield* expireLapsedApprovalsAtBoot.pipe(
              Effect.provideService(Brain, brain)
            );

            const mirrorId = mirrorIdOf(childId, "call-9");

            const { approvals, registry, index } = yield* Effect.promise(
              async () => ({
                approvals: await harness.snapshot(
                  Approvals,
                  parentId,
                  BACKGROUND_CONTEXT
                ),
                registry: await harness.snapshot(
                  SubagentsDoc,
                  parentId,
                  BACKGROUND_CONTEXT
                ),
                index: await harness.snapshot(
                  EscalationsDoc,
                  parentId,
                  BACKGROUND_CONTEXT
                ),
              })
            );

            const mirror = approvals?.items[mirrorId];

            assert.strictEqual(mirror?.status, "expired");
            assert.deepStrictEqual(mirror?.decidedBy, { kind: "expiry" });
            assert.strictEqual(
              registry?.items["brief-1"]?.questions["call-9"]?.state,
              "cancelled"
            );
            assert.strictEqual(index?.items["call-9"]?.status, "resolved");
          })
        )
      ),
    testLimit(30_000)
  );
});

describe("the boot's approval reads", () => {
  it.live(
    "one scan of every conversation serves both boot sweeps and every inspect; a record committed after it is still found",
    () =>
      withDataDir((dataDir) =>
        Effect.scoped(
          Effect.gen(function* () {
            const THREADS = 40;
            const { seam, brain, pending } = yield* openBrain(dataDir);

            const conversations = yield* Effect.forEach(
              Arr.range(1, THREADS),
              (n) =>
                Effect.map(
                  seam.ensureThread({
                    threadId: ThreadId.make(
                      `0190f0c0-0000-7000-8000-${String(n).padStart(12, "0")}`
                    ),
                    projectId: ProjectId.make("boot-reads-test"),
                    model: FAUX_MODEL,
                    thinkingLevel: "off",
                    cwd: process.cwd(),
                    instructions: Option.none(),
                    runtimeMode: "full-access",
                  }),
                  ({ conversationId }) => piConversationId(conversationId)
                )
            );

            const { harness } = yield* Effect.orDie(brain.session);

            const reads = vi.spyOn(harness, "snapshot");

            const approvalReads = () =>
              reads.mock.calls.filter(([token]) => Object.is(token, Approvals))
                .length;

            yield* Effect.gen(function* () {
              yield* cancelAbandonedApprovalsAtBoot;
              yield* expireLapsedApprovalsAtBoot;
            }).pipe(
              Effect.provideService(Brain, brain),
              Effect.provideService(PendingApprovals, pending)
            );
            yield* brain.resume;
            yield* seam.inspect;
            yield* seam.inspect;

            const afterBoot = approvalReads();

            const target = conversations.at(-1);

            assert.isDefined(target);

            yield* Effect.promise(async () => {
              await harness.commit(async (tx) => {
                const { items } = await tx.doc(Approvals, target);

                items["criteria-late"] = proposedCriteria(
                  "criteria-late",
                  Number.MAX_SAFE_INTEGER
                );
              }, BACKGROUND_CONTEXT);
            });

            const states = yield* seam.inspect;

            assert.deepStrictEqual(
              [
                afterBoot,
                states.flatMap((state) =>
                  state.pendingApprovals.map((record) => record.id)
                ),
              ],
              [THREADS, ["criteria-late"]]
            );
          })
        )
      ),
    testLimit(60_000)
  );
});
