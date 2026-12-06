import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import {
  ApprovalId,
  ConversationId as ConversationIdOf,
} from "@cairn/protocol/Ids";
import type { ConversationId } from "@cairn/protocol/Ids";
import { ThreadArchive, ThreadDelete } from "@cairn/protocol/ShellCommands";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { DocumentObserver } from "@earendil-works/pi-durable";
import { LiveDoc } from "@earendil-works/pi-durable";
import { assert, describe, it } from "@effect/vitest";
import {
  Context,
  Duration,
  Effect,
  Layer,
  Logger,
  Option,
  Predicate,
  PubSub,
  Ref,
  Stream,
} from "effect";
import type { Scope } from "effect";

import { Brain } from "../brain/Brain.ts";
import { Approvals } from "../brain/CairnDocs.ts";
import { piDurableLayer } from "../brain/conformance/Targets.ts";
import { durable, durableRunner, runnerOf } from "../brain/Durable.ts";
import type { DurableRunner } from "../brain/Durable.ts";
import { FauxModels, FAUX_MODEL } from "../brain/FauxModels.ts";
import { HarnessSeam } from "../brain/HarnessSeam.ts";
import type { HarnessEvent } from "../brain/HarnessSeam.ts";
import { piConversationId } from "../brain/PiIds.ts";
import { EscalationsDoc, SubagentsDoc } from "../brain/SubagentDocs.ts";
import { NO_SUBAGENT_FAULTS } from "../brain/SubagentFaults.ts";
import { EscalationWhy } from "../brain/SubagentText.ts";
import { eventuallySome as waitFor, testLimit } from "../EventuallyTestKit.ts";
import { EventSink } from "../shell/EventSink.ts";
import {
  createProject,
  createThread,
  ShellTestLayer,
  testCommandId,
  testThreadId,
} from "../shell/ShellTestKit.ts";
import type { ThreadRows } from "../shell/ThreadRows.ts";
import {
  escalateStrandedQuestions,
  QuestionRoutes,
  watchFor,
} from "./QuestionRoute.ts";
import { DEFAULT_TOOL_OPTIONS } from "./SubagentTools.ts";
import type { SubagentToolOptions } from "./SubagentTools.ts";

const PARENT = testThreadId(1);

const LONG_WINDOW = DEFAULT_TOOL_OPTIONS;

const registryOf = (parent: ConversationId) =>
  Effect.gen(function* () {
    const { harness } = yield* Effect.orDie(
      Effect.flatMap(Brain, (brain) => brain.session)
    );

    return yield* durable(
      "test.registry",
      async (context) =>
        await harness.snapshot(SubagentsDoc, piConversationId(parent), context)
    );
  });

const liveOf = (parent: ConversationId) =>
  Effect.gen(function* () {
    const { harness } = yield* Effect.orDie(
      Effect.flatMap(Brain, (brain) => brain.session)
    );

    return yield* durable(
      "test.live",
      async (context) =>
        await harness.snapshot(LiveDoc, piConversationId(parent), context)
    );
  });

type Fiber = "none" | "running";

type Before = "ask" | "archive-then-ask";

interface Asked {
  readonly parent: ConversationId;
  readonly inject: (event: HarnessEvent) => Effect.Effect<void>;
  readonly release: Effect.Effect<void>;
}

type Services = Scope.Scope | Brain | HarnessSeam | ThreadRows | EventSink;

const withQuestion = <A, E>(
  tuning: SubagentToolOptions,
  fiber: Fiber,
  body: (asked: Asked) => Effect.Effect<A, E, Services>,
  before: Before = "ask"
) =>
  Effect.acquireUseRelease(
    Effect.sync(() => mkdtempSync(path.join(tmpdir(), "cairn-questions-"))),
    (dataDir) =>
      Effect.scoped(
        Effect.gen(function* () {
          const injected = yield* PubSub.unbounded<HarnessEvent>();

          const base = Layer.merge(
            piDurableLayer(dataDir, NO_SUBAGENT_FAULTS, tuning),
            ShellTestLayer
          );

          const seamWithInjected = Layer.effect(
            HarnessSeam,
            Effect.gen(function* () {
              const seam = yield* HarnessSeam;

              return HarnessSeam.of({
                ...seam,
                events: Stream.merge(seam.events, Stream.fromPubSub(injected)),
              });
            })
          ).pipe(Layer.provide(base));

          const layer =
            fiber === "running"
              ? Layer.merge(
                  base,
                  QuestionRoutes.pipe(
                    Layer.provide(seamWithInjected),
                    Layer.provide(base)
                  )
                )
              : base;

          const context = yield* Layer.build(layer);
          const seam = Context.get(context, HarnessSeam);
          const brain = Context.get(context, Brain);
          const sink = Context.get(context, EventSink);
          const { faux } = Context.get(context, FauxModels);
          const events = yield* Ref.make<ReadonlyArray<HarnessEvent>>([]);
          const gate = Promise.withResolvers<boolean>();
          const childGate = Promise.withResolvers<boolean>();

          if (before === "ask") {
            childGate.resolve(true);
          }

          yield* seam.events.pipe(
            Stream.runForEach((event) =>
              Ref.update(events, (all) => [...all, event])
            ),
            Effect.forkScoped
          );

          const project = createProject(1);

          yield* sink.commitCommand(project.command);
          yield* sink.commitCommand(createThread(project.projectId, 1));

          faux.setResponses([
            fauxAssistantMessage(
              fauxToolCall(
                "subagent_spawn",
                {
                  description: "Count the files",
                  brief: "Count the files in one folder.",
                },
                { id: "call_1" }
              ),
              { stopReason: "toolUse" }
            ),
            fauxAssistantMessage("Waiting for Go."),
            async (): Promise<AssistantMessage> => {
              await childGate.promise;

              return fauxAssistantMessage(
                fauxToolCall(
                  "ask_parent",
                  { question: "Which folder?" },
                  { id: "cq" }
                ),
                { stopReason: "toolUse" }
              );
            },
            async (): Promise<AssistantMessage> => {
              await gate.promise;

              return fauxAssistantMessage("Still thinking.");
            },
            fauxAssistantMessage("src has 4 files."),
            fauxAssistantMessage("Noted."),
          ]);

          yield* brain.resume;

          const ensured = yield* seam.ensureThread({
            threadId: PARENT,
            projectId: project.projectId,
            model: FAUX_MODEL,
            thinkingLevel: "off",
            cwd: process.cwd(),
            instructions: Option.none(),
            runtimeMode: "full-access",
          });

          yield* seam.submit(PARENT, {
            requestId: "r1",
            content: [{ type: "text", text: "delegate it" }],
            entry: Option.none(),
            whenBusy: "followUp",
          });

          const brief = yield* waitFor(
            Effect.map(Ref.get(events), (all) =>
              Option.firstSomeOf(
                all.map((event) =>
                  Predicate.isTagged(event, "RuntimeRequestUpdated") &&
                  event.kind === "brief" &&
                  event.status === "pending"
                    ? Option.some(event.id)
                    : Option.none()
                )
              )
            )
          );

          yield* seam.respond(PARENT, ApprovalId.make(brief), {
            decision: "accept",
            reason: Option.none(),
            answers: Option.none(),
            launch: Option.none(),
          });

          if (before === "archive-then-ask") {
            yield* sink.commitCommand(
              ThreadArchive.make({
                commandId: testCommandId(41),
                threadId: PARENT,
              })
            );
            childGate.resolve(true);
          }

          yield* waitFor(
            Effect.gen(function* () {
              const registry = yield* registryOf(ensured.conversationId);
              const live = yield* liveOf(ensured.conversationId);

              const asked = Object.values(registry?.items ?? {}).some(
                (item) => Object.keys(item.questions).length > 0
              );

              return asked &&
                (live?.run !== undefined || before === "archive-then-ask")
                ? Option.some(true)
                : Option.none();
            })
          ).pipe(Effect.provideContext(context));

          const release = Effect.sync(() => {
            gate.resolve(true);
          });

          return yield* body({
            parent: ensured.conversationId,
            inject: (event) =>
              PubSub.publish(injected, event).pipe(Effect.asVoid),
            release,
          }).pipe(Effect.ensuring(release), Effect.provideContext(context));
        })
      ).pipe(Effect.orDie),
    (dataDir) =>
      Effect.sync(() => {
        rmSync(dataDir, { recursive: true, force: true });
      })
  );

const escalationOf = (parent: ConversationId) =>
  Effect.gen(function* () {
    const { harness } = yield* Effect.orDie(
      Effect.flatMap(Brain, (brain) => brain.session)
    );

    return yield* waitFor(
      durable("test.escalations", async (context) => {
        const index = await harness.snapshot(
          EscalationsDoc,
          piConversationId(parent),
          context
        );

        return Option.fromUndefinedOr(Object.entries(index?.items ?? {}).at(0));
      })
    );
  });

const answeredInParent = (parent: ConversationId, why: string) =>
  Effect.gen(function* () {
    const [approvalId, entry] = yield* escalationOf(parent);

    assert.strictEqual(entry.why, why);
    assert.strictEqual(entry.status, "open");

    const { harness } = yield* Effect.orDie(
      Effect.flatMap(Brain, (brain) => brain.session)
    );

    const mirror = yield* durable("test.mirror", async (context) => {
      const approvals = await harness.snapshot(
        Approvals,
        piConversationId(parent),
        context
      );

      return Object.values(approvals?.items ?? {}).find(
        (record) => record.mirrorOf?.approvalId === approvalId
      );
    });

    assert.isDefined(mirror);
    assert.strictEqual(mirror?.status, "pending");

    const seam = yield* HarnessSeam;

    const answer = {
      decision: "accept" as const,
      reason: Option.none(),
      answers: Option.some([{ index: 0, picks: [], custom: "src" }]),
      launch: Option.none(),
    };

    yield* seam.respond(PARENT, ApprovalId.make(mirror?.id ?? ""), answer);
    yield* seam.respond(PARENT, ApprovalId.make(mirror?.id ?? ""), {
      ...answer,
      answers: Option.some([{ index: 0, picks: [], custom: "lib" }]),
    });

    const [, resolved] = yield* waitFor(
      Effect.map(escalationOf(parent), (found) =>
        found[1].status === "resolved" ? Option.some(found) : Option.none()
      )
    );

    assert.strictEqual(resolved.why, why);

    const registry = yield* registryOf(parent);

    const marks = Object.values(registry?.items ?? {}).flatMap((item) =>
      Object.values(item.questions)
    );

    assert.deepStrictEqual(
      marks.map((mark) => mark.state),
      ["answered"]
    );

    const childConversation = Object.values(registry?.items ?? {}).at(
      0
    )?.conversationId;

    const record = yield* durable("test.child-record", async (context) => {
      const approvals = await harness.snapshot(
        Approvals,
        piConversationId(ConversationIdOf.make(childConversation ?? 0)),
        context
      );

      return approvals?.items[approvalId];
    });

    assert.strictEqual(record?.status, "accepted");
    assert.strictEqual(record?.decidedBy?.kind, "user");
    assert.strictEqual(record?.answer?.answers?.[0]?.custom, "src");
  });

const nothingEscalated = (parent: ConversationId) =>
  Effect.gen(function* () {
    yield* Effect.sleep(Duration.millis(400));

    const registry = yield* registryOf(parent);

    return Object.values(registry?.items ?? {}).every((item) =>
      Object.values(item.questions).every((mark) => mark.state === "pending")
    );
  });

describe("question routing's automatic escalations", () => {
  it.live(
    "a question the parent's model holds past the window goes to the user",
    () =>
      withQuestion(
        { ...DEFAULT_TOOL_OPTIONS, questionWindowMillis: 300 },
        "none",
        ({ parent }) => answeredInParent(parent, EscalationWhy.parentSlow(300))
      ),
    testLimit(30_000)
  );

  it.live(
    "a question whose parent thread is archived goes to the user",
    () =>
      withQuestion(LONG_WINDOW, "running", ({ parent }) =>
        Effect.gen(function* () {
          const sink = yield* EventSink;

          yield* Effect.orDie(
            sink.commitCommand(
              ThreadArchive.make({
                commandId: testCommandId(42),
                threadId: PARENT,
              })
            )
          );

          yield* answeredInParent(parent, EscalationWhy.parentArchived);
        })
      ),
    testLimit(30_000)
  );

  it.live(
    "a question asked of a parent the user already archived goes to the user",
    () =>
      withQuestion(
        LONG_WINDOW,
        "running",
        ({ parent }) => answeredInParent(parent, EscalationWhy.parentArchived),
        "archive-then-ask"
      ),
    testLimit(30_000)
  );

  it.live(
    "the start scan escalates a question whose parent was deleted while no fiber ran",
    () =>
      withQuestion(LONG_WINDOW, "none", ({ parent }) =>
        Effect.gen(function* () {
          const sink = yield* EventSink;

          yield* Effect.orDie(
            sink.commitCommand(
              ThreadDelete.make({
                commandId: testCommandId(43),
                threadId: PARENT,
              })
            )
          );

          assert.isTrue(yield* nothingEscalated(parent));
          assert.strictEqual(yield* Effect.orDie(escalateStrandedQuestions), 1);
          assert.strictEqual(yield* Effect.orDie(escalateStrandedQuestions), 0);

          yield* answeredInParent(parent, EscalationWhy.parentDeleted);
        })
      ),
    testLimit(30_000)
  );
});

describe("a side of the question race whose wait fails (Q-11)", () => {
  const failing: DocumentObserver = {
    watchDoc: async () =>
      await Promise.reject(new Error("storage failed under the watch")),
  };

  const idleSide = async (
    signal: AbortSignal,
    run: DurableRunner = runnerOf(Context.empty())
  ) =>
    await watchFor(
      run,
      failing,
      LiveDoc,
      piConversationId(ConversationIdOf.make(1)),
      () => true,
      "idle",
      signal
    );

  const raced = async (millis: number) => {
    const race = new AbortController();
    let early = false;

    const side = idleSide(race.signal).then((end) => {
      early = true;

      return end;
    });

    await sleep(millis);

    const before = early;

    race.abort();

    return [before, await side] as const;
  };

  const onEndedRace = async () => {
    const race = new AbortController();

    race.abort();

    return await idleSide(race.signal);
  };

  it.live(
    "waits for the race's end instead of winning it, and a race already ended cuts it at once",
    () =>
      Effect.gen(function* () {
        assert.deepStrictEqual(
          yield* Effect.promise(async () => await raced(200)),
          [false, "cut"]
        );
        assert.strictEqual(
          yield* Effect.promise(async () => await onEndedRace()),
          "cut"
        );
      })
  );

  const ranThrough = async (run: DurableRunner) => {
    const race = new AbortController();
    const side = idleSide(race.signal, run);

    await sleep(100);
    race.abort();

    return await side;
  };

  it.live(
    "logs the failed side through the runner it is given, so the line reaches the app's loggers",
    () =>
      Effect.gen(function* () {
        const lines: Array<string> = [];

        const run = yield* durableRunner.pipe(
          Effect.provide(
            Logger.layer(
              [
                Logger.map(Logger.formatJson, (line) => {
                  lines.push(line);
                }),
              ],
              { mergeWithExisting: false }
            )
          )
        );

        assert.strictEqual(
          yield* Effect.promise(async () => await ranThrough(run)),
          "cut"
        );

        assert.isTrue(
          lines.some((line) =>
            line.includes('"event":"question_route_side_failed"')
          ),
          `no side failure line among ${JSON.stringify(lines)}`
        );
      })
  );
});
