import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { ApprovalId, ProjectId } from "@cairn/protocol/Ids";
import type { ConversationId, ThreadId } from "@cairn/protocol/Ids";
import type { ModelRef } from "@cairn/protocol/Models";
import { DEFAULT_BUDGET, Micros } from "@cairn/protocol/Spend";
import { SubagentsDocument } from "@cairn/protocol/Subagents";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { AgentDoc } from "@earendil-works/pi-durable";
import { assert, describe, it } from "@effect/vitest";
import {
  Context,
  DateTime,
  Duration,
  Effect,
  Layer,
  Logger,
  Option,
  Predicate,
  References,
  Ref,
  Schema,
  Stream,
} from "effect";

import { eventuallySome as waitFor, testLimit } from "../EventuallyTestKit.ts";
import { HealthOutcome, ModelHealth } from "../models/ModelHealth.ts";
import { SettingsStore } from "../models/SettingsStore.ts";
import { testThreadId } from "../shell/ShellTestKit.ts";
import { Subagents } from "../subagents/Subagents.ts";
import { DEFAULT_TOOL_OPTIONS } from "../subagents/SubagentTools.ts";
import type { SubagentToolOptions } from "../subagents/SubagentTools.ts";
import { BudgetBook } from "../usage/BudgetBook.ts";
import { Brain } from "./Brain.ts";
import { BrainConfig } from "./BrainConfig.ts";
import { brainExtensions } from "./BrainTestKit.ts";
import { Approvals } from "./CairnDocs.ts";
import { conformanceTools } from "./conformance/ConformanceTools.ts";
import { childWorkspacesAt } from "./conformance/Targets.ts";
import { durable } from "./Durable.ts";
import { FauxModels, FAUX_MODEL } from "./FauxModels.ts";
import { HarnessSeam } from "./HarnessSeam.ts";
import type { HarnessEvent } from "./HarnessSeam.ts";
import { BASE_HARNESS_SETTINGS, ModelSource } from "./ModelSource.ts";
import { PiDurableHarness } from "./PiDurableHarness.ts";
import { piConversationId } from "./PiIds.ts";
import { SubagentsDoc } from "./SubagentDocs.ts";
import { NO_SUBAGENT_FAULTS } from "./SubagentFaults.ts";
import { renderBriefAnswer, SubagentToolText } from "./SubagentText.ts";

const PARENT = testThreadId(1);

const SET_DEFAULT = {
  ...DEFAULT_BUDGET,
  maxListMicros: Micros.make(1_000_000),
  maxTokens: 300_000,
};

const OTHER_PARENT = testThreadId(2);

const fauxModels = FauxModels.layer({
  tokensPerSecond: 2000,
  settings: { retry: { enabled: false } },
});

const ALIAS_MODEL: ModelRef = {
  provider: "openrouter",
  modelId: "~anthropic/claude-haiku-latest",
};

const aliasModels = Layer.effectContext(
  Effect.sync(() => {
    const faux = fauxProvider({
      provider: ALIAS_MODEL.provider,
      models: [
        { id: ALIAS_MODEL.modelId, contextWindow: 200_000, reasoning: true },
      ],
      tokensPerSecond: 2000,
    });

    const models = createModels();

    models.setProvider(faux.provider);

    return Context.make(
      ModelSource,
      ModelSource.of({
        models: () => models,
        settings: () => ({
          ...BASE_HARNESS_SETTINGS,
          retry: { enabled: false },
        }),
        completeSimple: () => Effect.die("these tests make no direct calls"),
      })
    ).pipe(Context.add(FauxModels, FauxModels.of({ faux })));
  })
);

const brainLayer = (
  dataDir: string,
  tuning: SubagentToolOptions,
  models: typeof fauxModels = fauxModels
) =>
  PiDurableHarness.layer.pipe(
    Layer.provide(
      brainExtensions({
        extra: [conformanceTools],
        subagents: Subagents.layerWith(NO_SUBAGENT_FAULTS, tuning),
      })
    ),
    Layer.provideMerge(BudgetBook.layer),
    Layer.provideMerge(ModelHealth.layerTest),
    Layer.provideMerge(SettingsStore.layerTest),
    Layer.provideMerge(models),
    Layer.provideMerge(childWorkspacesAt(dataDir)),
    Layer.provide(BrainConfig.layerFrom(dataDir))
  );

type Services = Layer.Success<ReturnType<typeof brainLayer>>;

interface Running {
  readonly events: Ref.Ref<ReadonlyArray<HarnessEvent>>;
  readonly parent: ConversationId;
}

const spawnCall = (description: string, model: string | null, id: string) => {
  const brief = `${description}, please.`;

  if (model === null) {
    return fauxToolCall("subagent_spawn", { description, brief }, { id });
  }

  return fauxToolCall("subagent_spawn", { description, brief, model }, { id });
};

const ensure = (threadId: ThreadId, model: ModelRef = FAUX_MODEL) =>
  Effect.flatMap(HarnessSeam, (seam) =>
    seam.ensureThread({
      threadId,
      projectId: ProjectId.make("models"),
      model,
      thinkingLevel: "off",
      cwd: process.cwd(),
      instructions: Option.none(),
      runtimeMode: "full-access",
    })
  );

const withBrain = <A, E>(
  tuning: SubagentToolOptions,
  responses: ReadonlyArray<ReturnType<typeof fauxAssistantMessage>>,
  body: (running: Running) => Effect.Effect<A, E, Services>,
  onAlias = false
) =>
  Effect.acquireUseRelease(
    Effect.sync(() => mkdtempSync(path.join(tmpdir(), "cairn-models-"))),
    (dataDir) =>
      Effect.scoped(
        Effect.gen(function* () {
          const context = yield* Layer.build(
            brainLayer(dataDir, tuning, onAlias ? aliasModels : fauxModels)
          );

          const seam = Context.get(context, HarnessSeam);
          const { faux } = Context.get(context, FauxModels);
          const events = yield* Ref.make<ReadonlyArray<HarnessEvent>>([]);

          yield* seam.events.pipe(
            Stream.runForEach((event) =>
              Ref.update(events, (all) => [...all, event])
            ),
            Effect.forkScoped
          );

          faux.setResponses([...responses]);
          yield* Context.get(context, Brain).resume;

          const ensured = yield* ensure(
            PARENT,
            onAlias ? ALIAS_MODEL : FAUX_MODEL
          ).pipe(Effect.provideContext(context));

          return yield* body({
            events,
            parent: ensured.conversationId,
          }).pipe(Effect.provideContext(context));
        })
      ).pipe(Effect.orDie),
    (dataDir) =>
      Effect.sync(() => {
        rmSync(dataDir, { recursive: true, force: true });
      })
  );

const ask = (threadId: ThreadId, requestId: string) =>
  Effect.flatMap(HarnessSeam, (seam) =>
    seam.submit(threadId, {
      requestId,
      content: [{ type: "text", text: "delegate it" }],
      entry: Option.none(),
      whenBusy: "followUp",
    })
  );

const runsEnded = (
  events: Ref.Ref<ReadonlyArray<HarnessEvent>>,
  threadId: ThreadId,
  count: number
) =>
  waitFor(
    Effect.map(Ref.get(events), (all) =>
      all.filter(
        (event) =>
          Predicate.isTagged(event, "RunTerminal") &&
          event.threadId === threadId
      ).length >= count
        ? Option.some(true)
        : Option.none()
    )
  );

const pendingBriefs = (
  events: Ref.Ref<ReadonlyArray<HarnessEvent>>,
  threadId: ThreadId
) =>
  Effect.map(Ref.get(events), (all) =>
    all.flatMap((event) =>
      Predicate.isTagged(event, "RuntimeRequestUpdated") &&
      event.threadId === threadId &&
      event.kind === "brief" &&
      event.status === "pending"
        ? [event.id]
        : []
    )
  );

const read = <A>(
  name: string,
  body: (
    harness: Effect.Success<Brain["Service"]["session"]>["harness"],
    context: Parameters<
      Effect.Success<Brain["Service"]["session"]>["harness"]["inspect"]
    >[0]
  ) => Promise<A>
) =>
  Effect.gen(function* () {
    const { harness } = yield* Effect.flatMap(Brain, (brain) => brain.session);

    return yield* durable(
      name,
      async (context) => await body(harness, context)
    );
  }).pipe(Effect.orDie);

const transcriptOf = (conversation: ConversationId) =>
  read("test.entries", async (harness, context) => {
    const page = await harness.commit(
      async (tx) =>
        await tx.scanEntries(
          {
            conversationId: piConversationId(conversation),
            order: "ascending",
          },
          200
        ),
      context
    );

    return JSON.stringify(page.items);
  });

const limitFaux = Effect.gen(function* () {
  const health = yield* ModelHealth;

  yield* health.record(
    FAUX_MODEL.provider,
    HealthOutcome.Failed({
      at: yield* DateTime.now,
      message:
        "You have hit your ChatGPT usage limit (plus plan). Try again in ~30 min.",
    })
  );
}).pipe(Effect.orDie);

const firstBrief = (
  events: Ref.Ref<ReadonlyArray<HarnessEvent>>,
  threadId: ThreadId
) =>
  waitFor(
    Effect.map(pendingBriefs(events, threadId), (ids) =>
      Option.fromUndefinedOr(ids[0])
    )
  );

const firstChild = (events: Ref.Ref<ReadonlyArray<HarnessEvent>>) =>
  waitFor(
    Effect.map(Ref.get(events), (all) =>
      Option.firstSomeOf(
        all.map((event) =>
          Predicate.isTagged(event, "ThreadEnsured") &&
          Option.isSome(event.parent)
            ? Option.some(event.conversationId)
            : Option.none()
        )
      )
    )
  );

const dispatchOf = (parent: ConversationId, child: ConversationId) =>
  read("test.child", async (harness, context) => {
    const agent = await harness.snapshot(
      AgentDoc,
      piConversationId(child),
      context
    );

    const registry = await harness.snapshot(
      SubagentsDoc,
      piConversationId(parent),
      context
    );

    return {
      model: {
        provider: agent?.model?.provider,
        modelId: agent?.model?.modelId,
      },
      thinkingLevel: agent?.thinkingLevel,
      dispatch: Object.values(registry?.items ?? {})[0]?.dispatch,
    };
  });

type Annotations = ReturnType<
  typeof References.CurrentLogAnnotations.defaultValue
>;

const keeping = (lines: Array<Annotations>) =>
  Logger.layer(
    [
      Logger.make((options) => {
        lines.push(options.fiber.getRef(References.CurrentLogAnnotations));
      }),
    ],
    { mergeWithExisting: false }
  );

const go = (threadId: ThreadId, approvalId: string) =>
  Effect.flatMap(HarnessSeam, (seam) =>
    seam.respond(threadId, ApprovalId.make(approvalId), {
      decision: "accept",
      reason: Option.none(),
      answers: Option.none(),
      launch: Option.none(),
    })
  );

describe("brief models and the brain's cap over a pi-durable brain", () => {
  it.live(
    "a brief that names no model runs on the parent's model and level",
    () =>
      withBrain(
        DEFAULT_TOOL_OPTIONS,
        [
          fauxAssistantMessage(spawnCall("Count the files", null, "c1"), {
            stopReason: "toolUse",
          }),
          fauxAssistantMessage("Waiting for Go."),
          fauxAssistantMessage("There are 3 files."),
          fauxAssistantMessage("Noted."),
        ],
        ({ events, parent }) =>
          Effect.gen(function* () {
            yield* ask(PARENT, "r1");
            yield* go(PARENT, yield* firstBrief(events, PARENT));

            const child = yield* firstChild(events);
            const found = yield* dispatchOf(parent, child);

            assert.deepStrictEqual(found.model, FAUX_MODEL);
            assert.strictEqual(found.thinkingLevel, "off");
            assert.strictEqual(found.dispatch?.spec, null);
            assert.deepStrictEqual(
              Object.keys(found.dispatch?.resolved ?? {}),
              ["spec", "model", "thinkingLevel", "priced"]
            );
            assert.deepInclude(found.dispatch?.resolved ?? {}, {
              spec: "faux/scripted",
              model: FAUX_MODEL,
              thinkingLevel: "off",
            });
          })
      ),
    testLimit(30_000)
  );

  it.live(
    "a brief that names no model runs on a parent's model whose id holds ~ and /, and the registry decodes",
    () =>
      withBrain(
        DEFAULT_TOOL_OPTIONS,
        [
          fauxAssistantMessage(spawnCall("Count the files", null, "c1"), {
            stopReason: "toolUse",
          }),
          fauxAssistantMessage("Waiting for Go."),
          fauxAssistantMessage("There are 3 files."),
          fauxAssistantMessage("Noted."),
        ],
        ({ events, parent }) =>
          Effect.gen(function* () {
            yield* ask(PARENT, "r1");
            yield* go(PARENT, yield* firstBrief(events, PARENT));

            const child = yield* firstChild(events);
            const found = yield* dispatchOf(parent, child);

            const registry = yield* read(
              "test.registry",
              async (harness, context) =>
                await harness.snapshot(
                  SubagentsDoc,
                  piConversationId(parent),
                  context
                )
            );

            assert.deepStrictEqual(found.model, ALIAS_MODEL);
            assert.deepInclude(found.dispatch?.resolved ?? {}, {
              spec: "openrouter/~anthropic/claude-haiku-latest",
              model: ALIAS_MODEL,
            });
            assert.isTrue(
              Schema.is(SubagentsDocument)(registry),
              "the registry does not decode as the protocol's SubagentsDocument"
            );
          }),
        true
      ),
    testLimit(30_000)
  );

  it.live(
    "a named provider/modelId:level is the child's model and level",
    () =>
      withBrain(
        DEFAULT_TOOL_OPTIONS,
        [
          fauxAssistantMessage(
            spawnCall("Count the files", "faux/scripted:high", "c1"),
            { stopReason: "toolUse" }
          ),
          fauxAssistantMessage("Waiting for Go."),
          fauxAssistantMessage("There are 3 files."),
          fauxAssistantMessage("Noted."),
        ],
        ({ events, parent }) =>
          Effect.gen(function* () {
            yield* ask(PARENT, "r1");
            yield* go(PARENT, yield* firstBrief(events, PARENT));

            const child = yield* firstChild(events);
            const found = yield* dispatchOf(parent, child);

            assert.deepStrictEqual(found.model, FAUX_MODEL);
            assert.strictEqual(found.thinkingLevel, "high");
            assert.strictEqual(found.dispatch?.spec, "faux/scripted:high");
            assert.deepInclude(found.dispatch?.resolved ?? {}, {
              spec: "faux/scripted:high",
              model: FAUX_MODEL,
              thinkingLevel: "high",
            });
          })
      ),
    testLimit(30_000)
  );

  it.live(
    "a spawn's brief freezes the server's default budget, and each limit the call asks over it",
    () =>
      withBrain(
        DEFAULT_TOOL_OPTIONS,
        [
          fauxAssistantMessage(
            [
              fauxToolCall(
                "subagent_spawn",
                { description: "Count the files", brief: "Count them." },
                { id: "c1" }
              ),
              fauxToolCall(
                "subagent_spawn",
                {
                  description: "Count the lines",
                  brief: "Count them.",
                  max_usd: 0.25,
                },
                { id: "c2" }
              ),
            ],
            { stopReason: "toolUse" }
          ),
          fauxAssistantMessage("Waiting for Go."),
        ],
        ({ events, parent }) =>
          Effect.gen(function* () {
            const settings = yield* SettingsStore;

            yield* settings.update({
              autoSettleDays: Option.none(),
              titleModel: Option.none(),
              bridgeEnabled: Option.none(),
              bridgeGenerationCap: Option.none(),
              defaultBudget: Option.some(SET_DEFAULT),
            });
            yield* ask(PARENT, "r1");
            yield* runsEnded(events, PARENT, 1);

            const budgets = yield* read("test.briefs", async (harness, at) => {
              const approvals = await harness.snapshot(
                Approvals,
                piConversationId(parent),
                at
              );

              return Object.values(approvals?.items ?? {})
                .filter((record) => record.tool === "subagent_spawn")
                .map((record) => [
                  record.summary,
                  record.payload?.type === "brief"
                    ? record.payload.budget
                    : undefined,
                ]);
            });

            assert.deepStrictEqual(Object.fromEntries(budgets), {
              "Count the files": { ...SET_DEFAULT },
              "Count the lines": { ...SET_DEFAULT, maxListMicros: 250_000 },
            });
          })
      ),
    testLimit(30_000)
  );

  it.live(
    "a named model that is not ready, or a role name, which is no model, is refused at the ask with its reason",
    () =>
      withBrain(
        DEFAULT_TOOL_OPTIONS,
        [
          fauxAssistantMessage(
            [
              spawnCall("Count the files", "faux/gone", "c1"),
              spawnCall("Read the readme", "@worker", "c2"),
            ],
            { stopReason: "toolUse" }
          ),
          fauxAssistantMessage("Both were refused."),
        ],
        ({ events, parent }) =>
          Effect.gen(function* () {
            yield* ask(PARENT, "r1");
            yield* runsEnded(events, PARENT, 1);

            const transcript = yield* transcriptOf(parent);

            assert.include(
              transcript,
              JSON.stringify(
                "subagent_spawn's model cannot take a child now."
              ).slice(1, -1)
            );
            assert.include(transcript, "it is not in the model catalog");
            assert.include(
              transcript,
              JSON.stringify(SubagentToolText.modelInvalid("@worker")).slice(
                1,
                -1
              )
            );
            assert.deepStrictEqual(yield* pendingBriefs(events, PARENT), []);
          })
      ),
    testLimit(30_000)
  );

  it.live(
    "a model ready at the ask but not at Go starts nothing, and the parent is told once",
    () => {
      const lines: Array<Annotations> = [];

      return withBrain(
        DEFAULT_TOOL_OPTIONS,
        [
          fauxAssistantMessage(
            spawnCall("Count the files", "faux/scripted", "c1"),
            { stopReason: "toolUse" }
          ),
          fauxAssistantMessage("Waiting for Go."),
          fauxAssistantMessage("Understood."),
          fauxAssistantMessage("Understood again."),
        ],
        ({ events, parent }) =>
          Effect.gen(function* () {
            yield* ask(PARENT, "r1");

            const brief = yield* firstBrief(events, PARENT);

            yield* runsEnded(events, PARENT, 1);

            yield* limitFaux;
            yield* go(PARENT, brief);
            yield* runsEnded(events, PARENT, 2);
            yield* Effect.sleep(Duration.millis(300));

            const told = renderBriefAnswer("Count the files", {
              kind: "noModel",
              why: "",
            });

            const transcript = yield* transcriptOf(parent);
            const head = JSON.stringify(told).slice(1, -1);

            assert.strictEqual(transcript.split(head).length - 1, 1);
            assert.include(transcript, "its plan limit is reached");

            const record = yield* read(
              "test.record",
              async (harness, context) => {
                const ledger = await harness.snapshot(
                  Approvals,
                  piConversationId(parent),
                  context
                );

                return ledger?.items[brief];
              }
            );

            assert.strictEqual(record?.status, "accepted");
            assert.strictEqual(record?.started, null);
            assert.isTrue(
              (yield* Ref.get(events)).every(
                (event) =>
                  !Predicate.isTagged(event, "ThreadEnsured") ||
                  Option.isNone(event.parent)
              )
            );

            assert.deepStrictEqual(
              lines.flatMap((line) =>
                line.event === "subagent_brief_told" ? [line.failure] : []
              ),
              ["model"]
            );
          })
      ).pipe(Effect.provide(keeping(lines)));
    },
    testLimit(30_000)
  );

  it.live(
    "a spawn past the brain's cap is refused, counting another thread's children",
    () =>
      withBrain(
        { ...DEFAULT_TOOL_OPTIONS, maxLivePerBrain: 2 },
        [
          fauxAssistantMessage(spawnCall("Count the files", null, "c1"), {
            stopReason: "toolUse",
          }),
          fauxAssistantMessage("Waiting for Go."),
          fauxAssistantMessage(
            [
              spawnCall("Read the readme", null, "c2"),
              spawnCall("Read the license", null, "c3"),
            ],
            { stopReason: "toolUse" }
          ),
          fauxAssistantMessage("One was refused."),
        ],
        ({ events }) =>
          Effect.gen(function* () {
            yield* ask(PARENT, "r1");
            yield* runsEnded(events, PARENT, 1);

            const other = yield* ensure(OTHER_PARENT);

            yield* ask(OTHER_PARENT, "r2");
            yield* runsEnded(events, OTHER_PARENT, 1);

            assert.lengthOf(yield* pendingBriefs(events, PARENT), 1);
            assert.lengthOf(yield* pendingBriefs(events, OTHER_PARENT), 1);

            const transcript = yield* transcriptOf(other.conversationId);

            assert.include(
              transcript,
              JSON.stringify(SubagentToolText.brainCapReached(2)).slice(1, -1)
            );
          })
      ),
    testLimit(30_000)
  );

  it.live(
    "a budget at its line when the user says Go starts nothing, and the parent is told once",
    () =>
      withBrain(
        DEFAULT_TOOL_OPTIONS,
        [
          fauxAssistantMessage(spawnCall("Count the files", null, "c1"), {
            stopReason: "toolUse",
          }),
          fauxAssistantMessage("Waiting for Go."),
          fauxAssistantMessage("Understood."),
          fauxAssistantMessage("Understood again."),
        ],
        ({ events, parent }) =>
          Effect.gen(function* () {
            yield* ask(PARENT, "r1");

            const brief = yield* firstBrief(events, PARENT);

            yield* runsEnded(events, PARENT, 1);

            const book = yield* BudgetBook;

            yield* book.set({
              threadId: PARENT,
              budget: { ...DEFAULT_BUDGET, maxTokens: 1000 },
              mode: "drain",
              epoch: 0,
            });
            yield* book.stand(PARENT, {
              state: "exhausted",
              spent: { listMicros: 0, tokens: 1200, unpricedTokens: 1200 },
              reached: Option.some("tokens"),
            });

            yield* go(PARENT, brief);
            yield* runsEnded(events, PARENT, 2);
            yield* Effect.sleep(Duration.millis(300));

            const told = renderBriefAnswer("Count the files", {
              kind: "noBudget",
              why: "",
            });

            const transcript = yield* transcriptOf(parent);
            const head = JSON.stringify(told).slice(1, -1);

            assert.strictEqual(transcript.split(head).length - 1, 1);
            assert.include(transcript, "Budget reached for thread");
            assert.isTrue(
              (yield* Ref.get(events)).every(
                (event) =>
                  !Predicate.isTagged(event, "ThreadEnsured") ||
                  Option.isNone(event.parent)
              )
            );
          })
      ),
    testLimit(30_000)
  );
});
