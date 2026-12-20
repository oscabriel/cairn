import { setTimeout as delay } from "node:timers/promises";

import { CapacityFull } from "@cairn/domain/aggregates/Capacity";
import {
  CannotSpawnSubagent,
  InvalidBudget,
  InvalidModeCeiling,
  ModelRequired,
  ThreadArchivedError,
  ThreadExists,
  ThreadNotFound,
} from "@cairn/domain/aggregates/Thread";
import {
  HAND_UNSUPPORTED_TEXT,
  handReadinessOf,
  LOCATIONS_TEXT,
  UNCHECKED_HAND,
} from "@cairn/domain/HandStatus";
import { ApprovalId, BrainId, ThreadId } from "@cairn/domain/Ids";
import { PROPOSE_PLAN_TOOL } from "@cairn/domain/PlanTools";
import { RequestId } from "@cairn/domain/Ports";
import type { ApprovalSignal } from "@cairn/domain/Ports";
import {
  ASK_PARENT_TOOL,
  askParentOfDetails,
  GOAL_TOOLS,
  locationsOfDetails,
  MODELS_TOOL,
  modelsOfDetails,
  REPORT_TOOL,
  replyOfDetails,
  reportOfDetails,
  SCHEDULE_TOOLS,
  sendOfDetails,
  spawnOfDetails,
  statusOfDetails,
  stopOfDetails,
  SUBAGENT_LOCATIONS_TOOL,
  SUBAGENT_REPLY_TOOL,
  SUBAGENT_SEND_TOOL,
  SUBAGENT_SPAWN_TOOL,
  SUBAGENT_STATUS_TOOL,
  SUBAGENT_STOP_TOOL,
  SUBAGENT_TOOLS,
  WORKFLOW_TOOLS,
} from "@cairn/domain/SubagentTools";
import type {
  SubagentSpawnDetails,
  SubagentStopDetails,
} from "@cairn/domain/SubagentTools";
import { HandName, HandPath, ModelSpec, Title } from "@cairn/domain/Types";
import type { ThreadRole } from "@cairn/domain/Types";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import type {
  AssistantMessage,
  FauxProviderHandle,
  ToolCall,
} from "@earendil-works/pi-ai";
import {
  createRegistry,
  defineExtension,
  Harness,
  MemoryStorage,
  ToolTask,
} from "@earendil-works/pi-durable";
import type {
  Conversation,
  Extension,
  JsonObject,
  Storage,
  ToolRegistration,
} from "@earendil-works/pi-durable";
import { assert, describe, it } from "@effect/vitest";
import { Context, Effect, Layer, Option, Ref } from "effect";

import { STAY_TEXT } from "../src/hands/HandTexts.ts";
import { ThreadDoc } from "../src/pi/ThreadDoc.ts";
import { deliverApprovalSignal } from "../src/tools/ApprovalGate.ts";
import {
  CHILD_THREAD_PREFIX,
  DELEGATED_REFUSED_TEXT,
  DELEGATING_REFUSED_TEXT,
  NO_ROLE_TEXT,
  NoParentThread,
  NotAQuestion,
  NotYourSubagent,
  QuestionNotFound,
  QuestionNotYours,
  QuestionSettled,
  QuestionWithUser,
  REPORT_RECORDED_TEXT,
  STATUS_OUTPUT_LIMIT,
  SubagentArchived,
  SubagentModelUnavailable,
  SubagentNotFound,
  SubagentOperations,
  SubagentsUnavailable,
  SubagentTools,
  SubagentWorktreeUnavailable,
  UNBOUND_TEXT,
} from "../src/tools/SubagentTools.ts";
import type {
  AskParentRequest,
  InspectSubagentRequest,
  ReplyToQuestionRequest,
  SendToSubagentRequest,
  SpawnSubagentRequest,
  StopSubagentRequest,
  SubagentSummary,
} from "../src/tools/SubagentTools.ts";
import { crashable, recorder } from "./PiTestKit.ts";
import { testLimit } from "./TestKit.ts";

const PARENT = ThreadId.make("thread-parent");

const CHILD = ThreadId.make("subagent-child");

const STRANGER = ThreadId.make("thread-stranger");

const PARENT_MODEL = ModelSpec.make("faux/faux-1");

const OTHER_MODEL = ModelSpec.make("other/large-model");

const QUESTION = ApprovalId.make("tool.t7");

type Operations = SubagentOperations["Service"];

interface Calls {
  readonly spawn: ReadonlyArray<SpawnSubagentRequest>;
  readonly send: ReadonlyArray<SendToSubagentRequest>;
  readonly list: ReadonlyArray<ThreadId>;
  readonly inspect: ReadonlyArray<InspectSubagentRequest>;
  readonly stop: ReadonlyArray<StopSubagentRequest>;
  readonly reply: ReadonlyArray<ReplyToQuestionRequest>;
  readonly askParent: ReadonlyArray<AskParentRequest>;
  readonly listModels: ReadonlyArray<ThreadId>;
  readonly listLocations: ReadonlyArray<ThreadId>;
}

const NO_CALLS: Calls = {
  spawn: [],
  send: [],
  list: [],
  inspect: [],
  stop: [],
  reply: [],
  askParent: [],
  listModels: [],
  listLocations: [],
};

const totalOf = (calls: Calls): number =>
  Object.values(calls).reduce<number>(
    (count, list: ReadonlyArray<unknown>) => count + list.length,
    0
  );

const childSummary = (
  overrides: Partial<SubagentSummary> = {}
): SubagentSummary => ({
  threadId: CHILD,
  title: Option.some("Read the parser"),
  activity: "working",
  stopRequested: false,
  archived: false,
  model: Option.some(PARENT_MODEL),
  workspace: {
    _tag: "GitWorktree",
    baseRef: "main",
    branch: Option.some("cairn/parser"),
    path: Option.none(),
  },
  questions: [],
  approvalsWithUser: 0,
  onHand: Option.none(),
  ...overrides,
});

const spawnOutcome = (
  request: SpawnSubagentRequest,
  status: SubagentSpawnDetails["status"]
): SubagentSpawnDetails => ({
  childThreadId: request.childThreadId,
  title: request.title,
  model: Option.orElse(request.model, () => Option.some(PARENT_MODEL)),
  place: Option.flatMap(request.place, ({ hand, folder }) =>
    Option.map(folder, (path) => ({
      _tag: "HandFolder" as const,
      hand,
      folder: path,
    }))
  ),
  handTitle: Option.none(),
  workspaceKind:
    request.workspace === "worktree" ? "GitWorktree" : "ProjectCheckout",
  mode: Option.getOrElse(request.mode, () => "auto" as const),
  status,
});

const spawnOnce =
  (spawned: Ref.Ref<ReadonlySet<ThreadId>>) =>
  (request: SpawnSubagentRequest) =>
    Ref.modify(spawned, (known) => [
      spawnOutcome(
        request,
        known.has(request.childThreadId) ? "already_started" : "starting"
      ),
      new Set([...known, request.childThreadId]),
    ]);

const defaultsOf = (spawned: Ref.Ref<ReadonlySet<ThreadId>>): Operations => ({
  spawn: spawnOnce(spawned),
  send: (request) =>
    Effect.succeed({
      childThreadId: request.childThreadId,
      title: Option.some("Read the parser"),
      delivery: "queued" as const,
      model: Option.none(),
      freshContext: false,
      onHand: Option.none(),
    }),
  list: () => Effect.succeed([]),
  inspect: () =>
    Effect.succeed({
      subagent: childSummary(),
      output: Option.none(),
      result: Option.none(),
      resultMissing: false,
    }),
  stop: (request) =>
    Effect.succeed({
      childThreadId: request.childThreadId,
      title: Option.some("Read the parser"),
      alreadyStopped: false,
      alreadyAsked: false,
      onHand: Option.none(),
      hand: Option.none(),
    }),
  reply: (request) =>
    Effect.succeed({ approvalId: request.approvalId, childThreadId: CHILD }),
  askParent: () => Effect.succeed({ route: "parent" as const }),
  listModels: () =>
    Effect.succeed({
      models: [
        {
          spec: PARENT_MODEL,
          label: Option.some("Faux One"),
          thinkingLevels: [],
          favorite: true,
          peer: Option.none(),
        },
        {
          spec: OTHER_MODEL,
          label: Option.some("Other Large"),
          thinkingLevels: ["low", "high"],
          favorite: false,
          peer: Option.some(BrainId.make("brain-peer")),
        },
      ],
      currentModel: Option.some(PARENT_MODEL),
      lastUsedModel: Option.none(),
      unavailable: [],
    }),
  listLocations: () =>
    Effect.succeed({
      here: { name: Option.some("Desk"), root: Option.some("/srv/parser") },
      hands: [],
    }),
  queue: () =>
    Effect.fail(
      new SubagentsUnavailable({
        operation: "queue",
        retryable: false,
        cause: "this fake keeps no queue",
      })
    ),
});

interface Fake {
  readonly calls: Ref.Ref<Calls>;
  readonly spawned: Ref.Ref<ReadonlySet<ThreadId>>;
  readonly layer: Layer.Layer<SubagentOperations>;
}

const makeFake = Effect.fnUntraced(function* (
  overrides: (spawned: Ref.Ref<ReadonlySet<ThreadId>>) => Partial<Operations>
) {
  const calls = yield* Ref.make<Calls>(NO_CALLS);
  const spawned = yield* Ref.make<ReadonlySet<ThreadId>>(new Set());
  const impl: Operations = { ...defaultsOf(spawned), ...overrides(spawned) };
  const note = (change: (all: Calls) => Calls) => Ref.update(calls, change);

  return {
    calls,
    spawned,
    layer: Layer.succeed(
      SubagentOperations,
      SubagentOperations.of({
        spawn: (request) =>
          Effect.andThen(
            note((all) => ({ ...all, spawn: [...all.spawn, request] })),
            impl.spawn(request)
          ),
        send: (request) =>
          Effect.andThen(
            note((all) => ({ ...all, send: [...all.send, request] })),
            impl.send(request)
          ),
        list: (request) =>
          Effect.andThen(
            note((all) => ({ ...all, list: [...all.list, request] })),
            impl.list(request)
          ),
        inspect: (request) =>
          Effect.andThen(
            note((all) => ({ ...all, inspect: [...all.inspect, request] })),
            impl.inspect(request)
          ),
        stop: (request) =>
          Effect.andThen(
            note((all) => ({ ...all, stop: [...all.stop, request] })),
            impl.stop(request)
          ),
        reply: (request) =>
          Effect.andThen(
            note((all) => ({ ...all, reply: [...all.reply, request] })),
            impl.reply(request)
          ),
        askParent: (request) =>
          Effect.andThen(
            note((all) => ({ ...all, askParent: [...all.askParent, request] })),
            impl.askParent(request)
          ),
        listModels: (request) =>
          Effect.andThen(
            note((all) => ({
              ...all,
              listModels: [...all.listModels, request],
            })),
            impl.listModels(request)
          ),
        listLocations: (request) =>
          Effect.andThen(
            note((all) => ({
              ...all,
              listLocations: [...all.listLocations, request],
            })),
            impl.listLocations(request)
          ),
        queue: (request) => impl.queue(request),
      })
    ),
  } satisfies Fake;
});

const callsOf = <Op extends keyof Calls>(calls: Calls, op: Op): Calls[Op] =>
  calls[op];

const isJsonObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const relay: ToolRegistration = {
  name: "relay",
  description: "Call another tool as a nested call, as a script would.",
  parameters: {
    type: "object",
    properties: { tool: { type: "string" }, args: { type: "object" } },
    required: ["tool", "args"],
  },
  execute: async (args, api, context) => {
    const relayed = isJsonObject(args) ? args : {};
    const nested = await api.executeTool(
      typeof relayed.tool === "string" ? relayed.tool : "",
      isJsonObject(relayed.args) ? relayed.args : {},
      context
    );

    return {
      output: [{ type: "text", text: "relayed" }],
      details: {
        isError: nested.isError,
        output: nested.structuredOutput ?? null,
      },
    };
  },
};

const relayExtension = defineExtension({ name: "test.relay", tools: [relay] });

const openHarness = (
  storage: Storage,
  extensions: ReadonlyArray<Extension>,
  faux: FauxProviderHandle
) =>
  Effect.promise(async () => {
    const models = createModels();
    const registry = createRegistry();

    models.setProvider(faux.provider);

    for (const extension of extensions) {
      registry.install(extension);
    }

    const harness = await Harness.open(
      storage,
      { models, registry },
      BACKGROUND_CONTEXT
    );

    harness.resume();

    return harness;
  });

const closeHarness = (harness: Harness) =>
  Effect.ignore(
    Effect.tryPromise(async () => {
      await harness.close(BACKGROUND_CONTEXT);
    })
  );

interface Rig {
  readonly fake: Fake;
  readonly extension: Extension;
  readonly faux: FauxProviderHandle;
  readonly harness: Harness;
}

const rigWith = Effect.fnUntraced(function* (
  overrides: (
    spawned: Ref.Ref<ReadonlySet<ThreadId>>
  ) => Partial<Operations> = () => ({})
) {
  const fake = yield* makeFake(overrides);
  const services = yield* Layer.build(
    SubagentTools.layerNoDeps.pipe(
      Layer.provide(Layer.mergeAll(fake.layer, (yield* recorder).layer))
    )
  );
  const { extension } = Context.get(services, SubagentTools);
  const faux = fauxProvider();
  const harness = yield* Effect.acquireRelease(
    openHarness(new MemoryStorage(), [extension, relayExtension], faux),
    closeHarness
  );

  return { fake, extension, faux, harness } satisfies Rig;
});

interface Binding {
  readonly threadId: ThreadId | null;
  readonly role: ThreadRole | null;
  readonly hidden?: ReadonlyArray<string>;
}

const projectThread: Binding = { threadId: PARENT, role: "project" };

const scratchThread: Binding = { threadId: PARENT, role: "scratch" };

const subagentThread: Binding = { threadId: CHILD, role: "subagent" };

const nodeThread: Binding = { threadId: CHILD, role: "workflow_node" };

const openThread = (
  harness: Harness,
  extension: Extension,
  faux: FauxProviderHandle,
  binding: Binding
) =>
  Effect.promise(async () => {
    const model = faux.getModel();
    const hidden = (extension.tools ?? []).filter((tool) =>
      (binding.hidden ?? []).includes(tool.name)
    );

    return await harness.createConversation(
      {
        ownership: { kind: "ownerless" },
        agent: {
          model: { provider: model.provider, modelId: model.id },
          ...(hidden.length === 0 ? {} : { modelTools: { remove: hidden } }),
        },
        init: async (tx, conversationId) => {
          const doc = await tx.doc(ThreadDoc, conversationId);

          doc.threadId = binding.threadId;
          doc.role = binding.role;
        },
      },
      BACKGROUND_CONTEXT
    );
  });

const toolTurn = (
  name: string,
  args: ToolCall["arguments"]
): AssistantMessage =>
  fauxAssistantMessage([fauxToolCall(name, args, { id: "call_0" })], {
    stopReason: "toolUse",
  });

const textTurn = (text: string): AssistantMessage =>
  fauxAssistantMessage([fauxText(text)]);

const submit = (conversation: Conversation) =>
  Effect.promise(async () => {
    await conversation.submit(
      { type: "input", content: "go" },
      BACKGROUND_CONTEXT
    );
  });

const idle = (conversation: Conversation) =>
  Effect.promise(async () => {
    await conversation.waitForIdle(BACKGROUND_CONTEXT);
  });

interface Seen {
  readonly name: string;
  readonly text: string;
  readonly details: unknown;
  readonly isError: boolean;
}

const resultsOf = (conversation: Conversation) =>
  Effect.promise(async () => {
    const view = await conversation.context(BACKGROUND_CONTEXT);

    return view.entries
      .filter((entry) => entry.kind === "pi.tool-result")
      .flatMap((entry) => entry.model ?? [])
      .flatMap((message): ReadonlyArray<Seen> =>
        message.role === "toolResult"
          ? [
              {
                name: message.toolName,
                text: message.content
                  .flatMap((part) => (part.type === "text" ? [part.text] : []))
                  .join("\n"),
                details: message.details,
                isError: message.isError,
              },
            ]
          : []
      );
  });

const only = (results: ReadonlyArray<Seen>): Seen => {
  assert.strictEqual(results.length, 1);

  const [first] = results;

  assert.isDefined(first);

  return first;
};

const callTool = Effect.fnUntraced(function* (
  rig: Rig,
  binding: Binding,
  name: string,
  args: JsonObject
) {
  const conversation = yield* openThread(
    rig.harness,
    rig.extension,
    rig.faux,
    binding
  );

  rig.faux.setResponses([toolTurn(name, args), textTurn("done")]);
  yield* submit(conversation);
  yield* idle(conversation);

  return only(yield* resultsOf(conversation));
});

const settle = <A>(
  probe: Effect.Effect<A>,
  done: (value: A) => boolean
): Effect.Effect<A> =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 500; attempt += 1) {
      const value = yield* probe;

      if (done(value)) {
        return value;
      }

      yield* Effect.promise(async () => {
        await delay(10);
      });
    }

    return yield* probe;
  });

const sleepingTools = (harness: Harness) =>
  Effect.promise(async () => {
    const inspection = await harness.inspect(BACKGROUND_CONTEXT);

    return inspection.tasks
      .map((task) => task.record)
      .filter(
        (record) =>
          record.kind === ToolTask.definition.name &&
          record.state.status === "sleeping"
      );
  });

const SPAWN_ARGS = {
  title: "Read the parser",
  task: "Read src/parser.ts and report how it handles errors.\n",
};

const unavailable = (operation: SubagentsUnavailable["operation"]) =>
  new SubagentsUnavailable({ operation, retryable: true, cause: null });

describe(SubagentTools, () => {
  it.effect(
    "registers each tool the domain names for delegation, every one replay-safe",
    () =>
      Effect.gen(function* () {
        const rig = yield* rigWith();
        const tools = rig.extension.tools ?? [];

        assert.sameMembers(
          tools.map((tool) => tool.name),
          SUBAGENT_TOOLS.filter(
            (name) =>
              !SCHEDULE_TOOLS.includes(name) &&
              !WORKFLOW_TOOLS.includes(name) &&
              !GOAL_TOOLS.includes(name) &&
              name !== PROPOSE_PLAN_TOOL
          )
        );
        assert.isTrue(tools.every((tool) => tool.replay === "safe"));
        assert.isTrue(
          tools.every(
            (tool) =>
              !/claude|gpt|gemini|opus|sonnet|haiku/iu.test(
                JSON.stringify([tool.description, tool.parameters])
              )
          )
        );
      }).pipe(Effect.scoped)
  );

  describe("models", () => {
    it.effect(
      "lists exact specs, marks favorites and names its own model",
      () =>
        Effect.gen(function* () {
          const rig = yield* rigWith();
          const seen = yield* callTool(rig, projectThread, MODELS_TOOL, {});
          const details = modelsOfDetails(seen.details);

          assert.isFalse(seen.isError);
          assert.include(seen.text, "This thread runs on faux/faux-1.");
          assert.include(seen.text, "- faux/faux-1 (Faux One) · favorite");
          assert.include(
            seen.text,
            "- other/large-model (Other Large) · levels: low, high · runs on linked brain brain-peer"
          );
          assert.isTrue(Option.isSome(details));
          assert.strictEqual(Option.getOrThrow(details).count, 2);
          assert.deepStrictEqual(
            Option.getOrThrow(details).currentModel,
            Option.some(PARENT_MODEL)
          );
          assert.deepStrictEqual(
            callsOf(yield* Ref.get(rig.fake.calls), "listModels"),
            [PARENT]
          );
        }).pipe(Effect.scoped)
    );

    it.effect("narrows by a filter, and an empty match is an answer", () =>
      Effect.gen(function* () {
        const rig = yield* rigWith();
        const narrowed = yield* callTool(rig, scratchThread, MODELS_TOOL, {
          filter: " LARGE ",
        });
        const empty = yield* callTool(rig, projectThread, MODELS_TOOL, {
          filter: "nothing-like-this",
        });

        assert.include(narrowed.text, "other/large-model");
        assert.notInclude(narrowed.text, "- faux/faux-1");
        assert.strictEqual(
          Option.getOrThrow(modelsOfDetails(narrowed.details)).count,
          1
        );
        assert.isFalse(empty.isError);
        assert.include(
          empty.text,
          'No available model matches "nothing-like-this". Providers with models: faux, other.'
        );
        assert.deepStrictEqual(
          Option.getOrThrow(modelsOfDetails(empty.details)).filter,
          Option.some("nothing-like-this")
        );
      }).pipe(Effect.scoped)
    );
  });

  describe("subagent_locations", () => {
    it.effect(
      "lists this brain and each hand, with its folder, what was found there and what it cannot do",
      () =>
        Effect.gen(function* () {
          const rig = yield* rigWith(() => ({
            listLocations: () =>
              Effect.succeed({
                here: {
                  name: Option.some(Title.make("Desk")),
                  root: Option.some("/srv/parser"),
                },
                hands: [
                  {
                    name: HandName.make("mac"),
                    title: Title.make("Kitchen Mac"),
                    folder: Option.none(),
                    status: UNCHECKED_HAND,
                    readiness: handReadinessOf(UNCHECKED_HAND),
                  },
                ],
              }),
          }));
          const seen = yield* callTool(
            rig,
            projectThread,
            SUBAGENT_LOCATIONS_TOOL,
            {}
          );
          const details = Option.getOrThrow(locationsOfDetails(seen.details));

          assert.isFalse(seen.isError);
          assert.include(seen.text, "/srv/parser");
          assert.include(seen.text, '- Kitchen Mac (mac), hand "mac":');
          assert.include(seen.text, "no folder is registered");
          assert.include(seen.text, "Never checked.");
          assert.include(seen.text, LOCATIONS_TEXT);
          assert.include(seen.text, HAND_UNSUPPORTED_TEXT.join(", "));
          assert.strictEqual(details.hands[0]?.readiness._tag, "Unknown");
          assert.deepStrictEqual(
            callsOf(yield* Ref.get(rig.fake.calls), "listLocations"),
            [PARENT]
          );
        }).pipe(Effect.scoped)
    );
  });

  describe("subagent_spawn", () => {
    it.effect(
      "spawns with a minted child id and returns as soon as it starts",
      () =>
        Effect.gen(function* () {
          const rig = yield* rigWith();
          const seen = yield* callTool(
            rig,
            projectThread,
            SUBAGENT_SPAWN_TOOL,
            SPAWN_ARGS
          );
          const [request] = callsOf(yield* Ref.get(rig.fake.calls), "spawn");
          const details = Option.getOrThrow(spawnOfDetails(seen.details));

          assert.isDefined(request);
          assert.isFalse(seen.isError);
          assert.isTrue(request?.childThreadId.startsWith(CHILD_THREAD_PREFIX));
          assert.strictEqual(
            request?.commandId,
            `subagent-spawn:${request?.childThreadId ?? ""}`
          );
          assert.strictEqual(request?.parentThreadId, PARENT);
          assert.strictEqual(
            request?.task,
            "Read src/parser.ts and report how it handles errors."
          );
          assert.strictEqual(request?.workspace, "project");
          assert.isTrue(Option.isNone(request?.model ?? Option.some(1)));
          assert.isTrue(Option.isNone(request?.budget ?? Option.some(1)));
          assert.strictEqual(details.childThreadId, request?.childThreadId);
          assert.strictEqual(details.status, "starting");
          assert.include(
            seen.text,
            `"Read the parser" (${details.childThreadId})`
          );
          assert.include(seen.text, "end your turn");
        }).pipe(Effect.scoped)
    );

    it.effect("passes the optional choices through to the port", () =>
      Effect.gen(function* () {
        const rig = yield* rigWith();

        yield* callTool(rig, scratchThread, SUBAGENT_SPAWN_TOOL, {
          ...SPAWN_ARGS,
          model: "other/large-model:high",
          workspace: "worktree",
          mode: "auto-accept-edits",
          done_when: " pnpm test ",
          max_usd: 1.5,
          max_tokens: 200_000,
        });

        const [request] = callsOf(yield* Ref.get(rig.fake.calls), "spawn");

        assert.deepStrictEqual(
          request?.model,
          Option.some(ModelSpec.make("other/large-model:high"))
        );
        assert.strictEqual(request?.workspace, "worktree");
        assert.deepStrictEqual(request?.mode, Option.some("auto-accept-edits"));
        assert.deepStrictEqual(request?.doneWhen, Option.some("pnpm test"));
        assert.deepStrictEqual(
          request?.budget,
          Option.some({
            maxListMicros: Option.some(1_500_000),
            maxTokens: Option.some(200_000),
          })
        );
      }).pipe(Effect.scoped)
    );

    it.effect(
      "passes a hand with or without a folder, and refuses a folder with no hand",
      () =>
        Effect.gen(function* () {
          const rig = yield* rigWith();
          const hand = HandName.make("mac");
          const folder = HandPath.make("/Users/me/parser");
          const alone = yield* callTool(
            rig,
            projectThread,
            SUBAGENT_SPAWN_TOOL,
            { ...SPAWN_ARGS, hand }
          );

          yield* callTool(rig, projectThread, SUBAGENT_SPAWN_TOOL, {
            ...SPAWN_ARGS,
            hand,
            hand_folder: folder,
          });

          const homeless = yield* callTool(
            rig,
            projectThread,
            SUBAGENT_SPAWN_TOOL,
            { ...SPAWN_ARGS, hand_folder: folder }
          );
          const schemed = yield* callTool(
            rig,
            projectThread,
            SUBAGENT_SPAWN_TOOL,
            { ...SPAWN_ARGS, hand, output_schema: { type: "object" } }
          );

          assert.isFalse(alone.isError);
          assert.include(homeless.text, "no hand was passed");
          assert.include(schemed.text, "no submit_result");

          for (const refused of [homeless, schemed]) {
            assert.isTrue(refused.isError);
            assert.isTrue(refused.text.endsWith(STAY_TEXT));
          }

          assert.deepStrictEqual(
            callsOf(yield* Ref.get(rig.fake.calls), "spawn").map(
              ({ place }) => place
            ),
            [
              Option.some({ hand, folder: Option.none() }),
              Option.some({ hand, folder: Option.some(folder) }),
            ]
          );
        }).pipe(Effect.scoped)
    );

    it.effect("refuses bad arguments without calling the port", () =>
      Effect.gen(function* () {
        const rig = yield* rigWith();
        const blank = yield* callTool(rig, projectThread, SUBAGENT_SPAWN_TOOL, {
          title: "   ",
          task: "x",
        });
        const badModel = yield* callTool(
          rig,
          projectThread,
          SUBAGENT_SPAWN_TOOL,
          { ...SPAWN_ARGS, model: "a model name" }
        );
        const badWorkspace = yield* callTool(
          rig,
          projectThread,
          SUBAGENT_SPAWN_TOOL,
          { ...SPAWN_ARGS, workspace: "elsewhere" }
        );

        assert.isTrue(blank.isError);
        assert.include(blank.text, "subagent_spawn arguments do not match");
        assert.isTrue(badModel.isError);
        assert.isTrue(badWorkspace.isError);
        assert.deepStrictEqual(
          callsOf(yield* Ref.get(rig.fake.calls), "spawn"),
          []
        );
      }).pipe(Effect.scoped)
    );

    it.effect(
      "turns each refusal from the port into one sentence",
      () =>
        Effect.gen(function* () {
          const cases = [
            [
              new CapacityFull({ maxSlots: 8, active: 8 }),
              "All 8 subagent slots are in use, so no subagent was started.",
            ],
            [
              new CannotSpawnSubagent({
                parentThreadId: PARENT,
                reason: "depth_exceeded",
              }),
              "a subagent cannot start subagents of its own",
            ],
            [
              new CannotSpawnSubagent({
                parentThreadId: PARENT,
                reason: "not_working",
              }),
              "only while its run is working",
            ],
            [
              new CannotSpawnSubagent({
                parentThreadId: PARENT,
                reason: "stop_requested",
              }),
              "This thread is being stopped",
            ],
            [
              new InvalidModeCeiling({
                reason: "above_ceiling",
                mode: "full-access",
                ceiling: "auto",
              }),
              'Mode "full-access" is wider than this thread\'s mode "auto"',
            ],
            [
              new InvalidBudget({
                budget: {
                  maxListMicros: Option.some(-1),
                  maxTokens: Option.none(),
                  warnPercent: 80,
                },
              }),
              "The budget is not valid",
            ],
            [
              new ModelRequired({ threadId: CHILD }),
              "Call models and pass a spec",
            ],
            [
              new SubagentModelUnavailable({
                model: OTHER_MODEL,
                reason: "no_credential",
              }),
              "Model other/large-model cannot run a subagent now: its provider has no usable credential.",
            ],
            [
              new SubagentWorktreeUnavailable({
                parentThreadId: PARENT,
                reason: "not_a_git_checkout",
              }),
              "is not a git checkout",
            ],
            [
              new ThreadNotFound({ threadId: PARENT }),
              "no record of this thread",
            ],
            [
              new ThreadArchivedError({ threadId: PARENT }),
              "This thread is archived",
            ],
            [new ThreadExists({ threadId: CHILD }), "is already taken"],
            [
              unavailable("spawn"),
              "Cairn could not start the subagent just now.",
            ],
          ] as const;

          for (const [error, sentence] of cases) {
            const rig = yield* rigWith(() => ({
              spawn: () => Effect.fail(error),
            }));
            const seen = yield* callTool(
              rig,
              projectThread,
              SUBAGENT_SPAWN_TOOL,
              SPAWN_ARGS
            );

            assert.isTrue(seen.isError, error._tag);
            assert.include(seen.text, sentence);
          }
        }).pipe(Effect.scoped),
      testLimit(30_000)
    );

    it.effect(
      "names the same child and command when the call replays after a crash, and starts one child",
      () =>
        Effect.gen(function* () {
          const memory = new MemoryStorage();
          const first = crashable(memory);
          const fake = yield* makeFake((spawned) => {
            const spawnIt = spawnOnce(spawned);
            const attempts = { count: 0 };

            return {
              spawn: (request) =>
                Effect.tap(spawnIt(request), () =>
                  Effect.sync(() => {
                    attempts.count += 1;

                    if (attempts.count === 1) {
                      first.crash();
                    }
                  })
                ),
            };
          });
          const services = yield* Layer.build(
            SubagentTools.layerNoDeps.pipe(
              Layer.provide(Layer.mergeAll(fake.layer, (yield* recorder).layer))
            )
          );
          const { extension } = Context.get(services, SubagentTools);
          const faux = fauxProvider();
          const before = yield* openHarness(
            first.storage,
            [extension, relayExtension],
            faux
          );
          const conversation = yield* openThread(
            before,
            extension,
            faux,
            projectThread
          );

          faux.setResponses([
            toolTurn(SUBAGENT_SPAWN_TOOL, SPAWN_ARGS),
            textTurn("started"),
          ]);
          yield* submit(conversation);
          yield* settle(Ref.get(fake.calls), (calls) => totalOf(calls) > 0);
          yield* closeHarness(before);

          const after = yield* Effect.acquireRelease(
            openHarness(
              crashable(memory).storage,
              [extension, relayExtension],
              faux
            ),
            closeHarness
          );
          const reopened = yield* Effect.promise(
            async () =>
              await after.conversation(conversation.id, BACKGROUND_CONTEXT)
          );

          assert.isDefined(reopened);

          if (reopened === undefined) {
            return;
          }

          yield* idle(reopened);

          const requests = callsOf(yield* Ref.get(fake.calls), "spawn");
          const seen = only(yield* resultsOf(reopened));
          const details = Option.getOrThrow(spawnOfDetails(seen.details));

          assert.strictEqual(requests.length, 2);
          assert.strictEqual(
            requests[0]?.childThreadId,
            requests[1]?.childThreadId
          );
          assert.strictEqual(requests[0]?.commandId, requests[1]?.commandId);
          assert.strictEqual((yield* Ref.get(fake.spawned)).size, 1);
          assert.strictEqual(details.childThreadId, requests[0]?.childThreadId);
          assert.strictEqual(details.status, "already_started");
          assert.isFalse(seen.isError);
        }).pipe(Effect.scoped),
      testLimit(20_000)
    );
  });

  describe("subagent_send", () => {
    it.effect("sends a follow-up under a stable request id", () =>
      Effect.gen(function* () {
        const rig = yield* rigWith();
        const seen = yield* callTool(rig, projectThread, SUBAGENT_SEND_TOOL, {
          thread_id: CHILD,
          message: "Also check the lexer.",
        });
        const [request] = callsOf(yield* Ref.get(rig.fake.calls), "send");
        const details = Option.getOrThrow(sendOfDetails(seen.details));

        assert.isFalse(seen.isError);
        assert.strictEqual(request?.callerThreadId, PARENT);
        assert.strictEqual(request?.childThreadId, CHILD);
        assert.strictEqual(request?.mode, "follow_up");
        assert.isTrue(request?.requestId.startsWith("subagent-send:"));
        assert.strictEqual(details.delivery, "queued");
        assert.include(seen.text, "it reads it after its current answer");
      }).pipe(Effect.scoped)
    );

    it.effect(
      "refuses an empty message and names each refusal",
      () =>
        Effect.gen(function* () {
          const blank = yield* callTool(
            yield* rigWith(),
            projectThread,
            SUBAGENT_SEND_TOOL,
            { thread_id: CHILD, message: " " }
          );

          assert.isTrue(blank.isError);

          const cases = [
            [
              new NotYourSubagent({
                threadId: STRANGER,
                callerThreadId: PARENT,
              }),
              `Thread ${STRANGER} is not one of this thread's subagents`,
            ],
            [new SubagentNotFound({ threadId: STRANGER }), "No thread"],
            [new SubagentArchived({ threadId: CHILD }), "is archived"],
            [
              new CapacityFull({ maxSlots: 4, active: 4 }),
              `All 4 subagent slots are in use, so the idle subagent ${CHILD} could not be woken`,
            ],
          ] as const;

          for (const [error, sentence] of cases) {
            const rig = yield* rigWith(() => ({
              send: () => Effect.fail(error),
            }));
            const seen = yield* callTool(
              rig,
              projectThread,
              SUBAGENT_SEND_TOOL,
              {
                thread_id: CHILD,
                message: "more",
                mode: "steer",
              }
            );

            assert.isTrue(seen.isError, error._tag);
            assert.include(seen.text, sentence);
          }
        }).pipe(Effect.scoped),
      testLimit(20_000)
    );
  });

  describe("subagent_status", () => {
    it.effect("lists direct children, and says when there are none", () =>
      Effect.gen(function* () {
        const none = yield* callTool(
          yield* rigWith(),
          projectThread,
          SUBAGENT_STATUS_TOOL,
          {}
        );
        const rig = yield* rigWith(() => ({
          list: () =>
            Effect.succeed([
              childSummary({
                questions: [
                  { approvalId: QUESTION, question: "Which branch?" },
                ],
              }),
              childSummary({
                threadId: ThreadId.make("subagent-two"),
                title: Option.none(),
                activity: "idle",
                workspace: {
                  _tag: "ProjectCheckout",
                  branch: Option.none(),
                  path: Option.none(),
                },
                approvalsWithUser: 1,
              }),
            ]),
        }));
        const seen = yield* callTool(
          rig,
          projectThread,
          SUBAGENT_STATUS_TOOL,
          {}
        );
        const details = Option.getOrThrow(statusOfDetails(seen.details));

        assert.strictEqual(none.text, "This thread has no subagents.");
        assert.include(seen.text, "2 subagent(s), 1 working:");
        assert.include(
          seen.text,
          `"Read the parser" (${CHILD}): working; model faux/faux-1; a git worktree on cairn/parser.`
        );
        assert.include(seen.text, `(approval_id ${QUESTION}): Which branch?`);
        assert.include(seen.text, "subagent-two: finished, idle");
        assert.include(seen.text, "1 tool approval(s) waiting for the user.");
        assert.deepStrictEqual(details, {
          childThreadId: Option.none(),
          count: 2,
          activeCount: 1,
          children: details.children,
        });
        assert.deepStrictEqual(
          details.children.map(({ childThreadId, onHand }) => [
            childThreadId,
            onHand,
          ]),
          [
            [CHILD, Option.none()],
            [ThreadId.make("subagent-two"), Option.none()],
          ]
        );
        assert.deepStrictEqual(
          callsOf(yield* Ref.get(rig.fake.calls), "list"),
          [PARENT]
        );
      }).pipe(Effect.scoped)
    );

    it.effect("shows one child's latest output, cut at a stated size", () =>
      Effect.gen(function* () {
        const long = "x".repeat(STATUS_OUTPUT_LIMIT + 5);
        const rig = yield* rigWith(() => ({
          inspect: () =>
            Effect.succeed({
              subagent: childSummary({ activity: "idle" }),
              output: Option.some({ text: long, from: "report" as const }),
              result: Option.none(),
              resultMissing: false,
            }),
        }));
        const seen = yield* callTool(rig, projectThread, SUBAGENT_STATUS_TOOL, {
          thread_id: CHILD,
        });
        const quiet = yield* callTool(
          rig,
          projectThread,
          SUBAGENT_STATUS_TOOL,
          {
            thread_id: CHILD,
            include_output: false,
          }
        );
        const requests = callsOf(yield* Ref.get(rig.fake.calls), "inspect");

        assert.include(seen.text, "Its latest report:");
        assert.include(seen.text, "[Cut at 32,000 of 32,005 characters.]");
        assert.notInclude(seen.text, "x".repeat(STATUS_OUTPUT_LIMIT + 1));
        assert.notInclude(quiet.text, "Its latest report:");
        assert.deepStrictEqual(
          requests.map((request) => request.includeOutput),
          [true, false]
        );
        assert.deepStrictEqual(
          statusOfDetails(seen.details),
          Option.some({
            childThreadId: Option.some(CHILD),
            count: 1,
            activeCount: 0,
            children: [
              {
                childThreadId: CHILD,
                title: childSummary({}).title,
                onHand: Option.none(),
              },
            ],
          })
        );
      }).pipe(Effect.scoped)
    );

    it.effect("refuses a thread that is not a direct child", () =>
      Effect.gen(function* () {
        const rig = yield* rigWith(() => ({
          inspect: () =>
            Effect.fail(
              new NotYourSubagent({
                threadId: STRANGER,
                callerThreadId: PARENT,
              })
            ),
        }));
        const seen = yield* callTool(rig, projectThread, SUBAGENT_STATUS_TOOL, {
          thread_id: STRANGER,
        });

        assert.isTrue(seen.isError);
        assert.include(seen.text, "is not one of this thread's subagents");
      }).pipe(Effect.scoped)
    );
  });

  describe("subagent_stop", () => {
    it.effect("stops a child, and says when it was not running", () =>
      Effect.gen(function* () {
        const rig = yield* rigWith();
        const stopped = yield* callTool(
          rig,
          projectThread,
          SUBAGENT_STOP_TOOL,
          {
            thread_id: CHILD,
            reason: "superseded",
          }
        );
        const idleRig = yield* rigWith(() => ({
          stop: (request) =>
            Effect.succeed<SubagentStopDetails>({
              childThreadId: request.childThreadId,
              title: Option.none(),
              alreadyStopped: true,
              alreadyAsked: false,
              onHand: Option.none(),
              hand: Option.none(),
            }),
        }));
        const already = yield* callTool(
          idleRig,
          projectThread,
          SUBAGENT_STOP_TOOL,
          { thread_id: CHILD }
        );
        const [request] = callsOf(yield* Ref.get(rig.fake.calls), "stop");

        assert.isFalse(stopped.isError);
        assert.strictEqual(
          stopped.text,
          `Stopping subagent "Read the parser" (${CHILD}). It settles as stopped, and its settlement note reaches this thread without waking it. When you name it in your reply, write [Read the parser](cairn-thread://v1/${CHILD}), which the user sees as a link to its thread.`
        );
        assert.deepStrictEqual(request?.reason, Option.some("superseded"));
        assert.isTrue(request?.commandId.startsWith("subagent-stop:"));
        assert.isTrue(
          Option.getOrThrow(stopOfDetails(already.details)).alreadyStopped
        );
        assert.include(already.text, "was not running");
      }).pipe(Effect.scoped)
    );

    it.effect("refuses an unknown thread", () =>
      Effect.gen(function* () {
        const rig = yield* rigWith(() => ({
          stop: () => Effect.fail(new SubagentNotFound({ threadId: STRANGER })),
        }));
        const seen = yield* callTool(rig, projectThread, SUBAGENT_STOP_TOOL, {
          thread_id: STRANGER,
        });

        assert.isTrue(seen.isError);
        assert.include(seen.text, `No thread ${STRANGER} exists`);
      }).pipe(Effect.scoped)
    );
  });

  describe("subagent_reply", () => {
    it.effect("answers a child's question", () =>
      Effect.gen(function* () {
        const rig = yield* rigWith();
        const seen = yield* callTool(rig, projectThread, SUBAGENT_REPLY_TOOL, {
          approval_id: QUESTION,
          answer: " Use main. ",
        });
        const [request] = callsOf(yield* Ref.get(rig.fake.calls), "reply");

        assert.isFalse(seen.isError);
        assert.strictEqual(request?.answer, "Use main.");
        assert.strictEqual(request?.approvalId, QUESTION);
        assert.isTrue(request?.commandId.startsWith("subagent-reply:"));
        assert.deepStrictEqual(
          replyOfDetails(seen.details),
          Option.some({ approvalId: QUESTION, childThreadId: CHILD })
        );
      }).pipe(Effect.scoped)
    );

    it.effect(
      "names why a question cannot be answered",
      () =>
        Effect.gen(function* () {
          const cases = [
            [new QuestionNotFound({ approvalId: QUESTION }), "No question"],
            [
              new NotAQuestion({ approvalId: QUESTION, kind: "tool_gate" }),
              "is a tool approval, and only the user answers those",
            ],
            [
              new QuestionNotYours({
                approvalId: QUESTION,
                threadId: STRANGER,
                callerThreadId: PARENT,
              }),
              "is not one of this thread's subagents",
            ],
            [
              new QuestionSettled({ approvalId: QUESTION, status: "answered" }),
              "was already answered",
            ],
            [
              new QuestionWithUser({ approvalId: QUESTION }),
              "has gone to the user",
            ],
            [
              unavailable("reply"),
              "Cairn could not deliver the answer just now.",
            ],
          ] as const;

          for (const [error, sentence] of cases) {
            const rig = yield* rigWith(() => ({
              reply: () => Effect.fail(error),
            }));
            const seen = yield* callTool(
              rig,
              projectThread,
              SUBAGENT_REPLY_TOOL,
              {
                approval_id: QUESTION,
                answer: "yes",
              }
            );

            assert.isTrue(seen.isError, error._tag);
            assert.include(seen.text, sentence);
          }
        }).pipe(Effect.scoped),
      testLimit(20_000)
    );
  });

  describe("ask_parent", () => {
    const signals: ReadonlyArray<
      readonly [string, ApprovalSignal, string, string]
    > = [
      [
        "an answer",
        {
          _tag: "Answered",
          kind: "question",
          answer: {
            _tag: "question",
            decision: "answer",
            text: "Use main.",
            reason: Option.none(),
            answers: Option.none(),
          },
        },
        "answered",
        "Answer: Use main.",
      ],
      [
        "a decline",
        {
          _tag: "Answered",
          kind: "question",
          answer: {
            _tag: "question",
            decision: "decline",
            text: "Not now",
            reason: Option.none(),
            answers: Option.none(),
          },
        },
        "declined",
        "Your question was declined: Not now.",
      ],
      [
        "a cancel",
        { _tag: "Cancelled", reason: "thread_archived" },
        "cancelled",
        "cancelled before anyone answered it (the thread was archived)",
      ],
      ["an expiry", { _tag: "Expired" }, "expired", "before it expired"],
    ];

    for (const [label, signal, status, sentence] of signals) {
      it.effect(
        `records the question once, sleeps, and resumes on ${label}`,
        () =>
          Effect.gen(function* () {
            const rig = yield* rigWith();
            const conversation = yield* openThread(
              rig.harness,
              rig.extension,
              rig.faux,
              subagentThread
            );

            rig.faux.setResponses([
              toolTurn(ASK_PARENT_TOOL, {
                question: "Which branch should I base on?",
                options: ["main", "develop"],
              }),
              textTurn("going on"),
            ]);
            yield* submit(conversation);

            const asleep = yield* settle(
              sleepingTools(rig.harness),
              (tasks) => tasks.length > 0
            );
            const [request] = callsOf(
              yield* Ref.get(rig.fake.calls),
              "askParent"
            );

            assert.strictEqual(asleep.length, 1);
            assert.isDefined(request);

            if (request === undefined) {
              return;
            }

            assert.strictEqual(request.threadId, CHILD);
            assert.deepStrictEqual(request.options, ["main", "develop"]);
            assert.match(request.approvalId, /^tool\.t\d+$/u);

            const outcome = yield* deliverApprovalSignal(rig.harness, {
              threadId: CHILD,
              approvalId: request.approvalId,
              key: RequestId.make("signal-1"),
              signal,
            });

            yield* idle(conversation);

            const seen = only(yield* resultsOf(conversation));

            assert.strictEqual(outcome, "delivered");
            assert.isFalse(seen.isError);
            assert.include(seen.text, sentence);
            assert.deepStrictEqual(
              askParentOfDetails(seen.details),
              Option.some({ approvalId: request.approvalId, status })
            );
            assert.strictEqual(
              callsOf(yield* Ref.get(rig.fake.calls), "askParent").length,
              1
            );
          }).pipe(Effect.scoped),
        testLimit(20_000)
      );
    }

    it.effect("does not park when the thread has no parent to ask", () =>
      Effect.gen(function* () {
        const rig = yield* rigWith(() => ({
          askParent: (request) =>
            Effect.fail(new NoParentThread({ threadId: request.threadId })),
        }));
        const seen = yield* callTool(rig, nodeThread, ASK_PARENT_TOOL, {
          question: "Which one?",
        });

        assert.isTrue(seen.isError);
        assert.include(seen.text, "This thread has no parent to ask");
      }).pipe(Effect.scoped)
    );

    it.effect("refuses a single option or a blank question", () =>
      Effect.gen(function* () {
        const rig = yield* rigWith();
        const single = yield* callTool(rig, subagentThread, ASK_PARENT_TOOL, {
          question: "Which one?",
          options: ["only"],
        });
        const blank = yield* callTool(rig, subagentThread, ASK_PARENT_TOOL, {
          question: "",
        });

        assert.isTrue(single.isError);
        assert.isTrue(blank.isError);
        assert.deepStrictEqual(
          callsOf(yield* Ref.get(rig.fake.calls), "askParent"),
          []
        );
      }).pipe(Effect.scoped)
    );
  });

  describe("report", () => {
    it.effect(
      "records details the settlement reads back, and calls nothing",
      () =>
        Effect.gen(function* () {
          const rig = yield* rigWith();
          const seen = yield* callTool(rig, subagentThread, REPORT_TOOL, {
            summary: "Parser errors are swallowed in parse().\n",
            status: "partial",
            artifacts: ["src/parser.ts", "cairn/parser"],
          });
          const plain = yield* callTool(rig, nodeThread, REPORT_TOOL, {
            summary: "Done.",
          });

          assert.isFalse(seen.isError);
          assert.strictEqual(seen.text, REPORT_RECORDED_TEXT);
          assert.deepStrictEqual(
            reportOfDetails(seen.details),
            Option.some({
              status: "partial" as const,
              summary: "Parser errors are swallowed in parse().",
              artifacts: ["src/parser.ts", "cairn/parser"],
            })
          );
          assert.deepStrictEqual(
            reportOfDetails(plain.details),
            Option.some({
              status: "done" as const,
              summary: "Done.",
              artifacts: [],
            })
          );
          assert.strictEqual(totalOf(yield* Ref.get(rig.fake.calls)), 0);
        }).pipe(Effect.scoped)
    );

    it.effect("refuses an empty summary", () =>
      Effect.gen(function* () {
        const seen = yield* callTool(
          yield* rigWith(),
          subagentThread,
          REPORT_TOOL,
          { summary: "  " }
        );

        assert.isTrue(seen.isError);
      }).pipe(Effect.scoped)
    );
  });

  describe("the role guard", () => {
    const delegatingCalls: ReadonlyArray<readonly [string, JsonObject]> = [
      [MODELS_TOOL, {}],
      [SUBAGENT_LOCATIONS_TOOL, {}],
      [SUBAGENT_SPAWN_TOOL, SPAWN_ARGS],
      [SUBAGENT_SEND_TOOL, { thread_id: CHILD, message: "more" }],
      [SUBAGENT_STATUS_TOOL, {}],
      [SUBAGENT_STOP_TOOL, { thread_id: CHILD }],
      [SUBAGENT_REPLY_TOOL, { approval_id: QUESTION, answer: "yes" }],
    ];

    const delegatedCalls: ReadonlyArray<readonly [string, JsonObject]> = [
      [ASK_PARENT_TOOL, { question: "Which one?" }],
      [REPORT_TOOL, { summary: "Done." }],
    ];

    it.effect(
      "refuses each top-level tool to a subagent, a workflow node and a judge",
      () =>
        Effect.gen(function* () {
          const rig = yield* rigWith();

          for (const [name, args] of delegatingCalls) {
            for (const binding of [
              subagentThread,
              nodeThread,
              { threadId: CHILD, role: "judge" as const },
            ]) {
              const seen = yield* callTool(rig, binding, name, args);

              assert.isTrue(seen.isError, `${name} as ${String(binding.role)}`);
              assert.strictEqual(
                seen.text,
                DELEGATING_REFUSED_TEXT(name, binding.role ?? "judge")
              );
            }
          }

          assert.strictEqual(totalOf(yield* Ref.get(rig.fake.calls)), 0);
        }).pipe(Effect.scoped),
      testLimit(30_000)
    );

    it.effect(
      "refuses each subagent tool to a project and a scratch thread",
      () =>
        Effect.gen(function* () {
          const rig = yield* rigWith();

          for (const [name, args] of delegatedCalls) {
            for (const binding of [projectThread, scratchThread]) {
              const seen = yield* callTool(rig, binding, name, args);

              assert.isTrue(seen.isError, `${name} as ${String(binding.role)}`);
              assert.strictEqual(
                seen.text,
                DELEGATED_REFUSED_TEXT(name, binding.role ?? "project")
              );
            }
          }

          assert.strictEqual(totalOf(yield* Ref.get(rig.fake.calls)), 0);
        }).pipe(Effect.scoped),
      testLimit(20_000)
    );

    it.effect(
      "refuses every tool in a conversation with no thread or no role",
      () =>
        Effect.gen(function* () {
          const rig = yield* rigWith();

          for (const [name, args] of [...delegatingCalls, ...delegatedCalls]) {
            const unbound = yield* callTool(
              rig,
              { threadId: null, role: "project" },
              name,
              args
            );
            const roleless = yield* callTool(
              rig,
              { threadId: PARENT, role: null },
              name,
              args
            );

            assert.strictEqual(unbound.text, UNBOUND_TEXT(name));
            assert.strictEqual(roleless.text, NO_ROLE_TEXT(name));
          }

          assert.strictEqual(totalOf(yield* Ref.get(rig.fake.calls)), 0);
        }).pipe(Effect.scoped),
      testLimit(30_000)
    );

    it.effect(
      "refuses a hidden tool that a script reaches through a nested call",
      () =>
        Effect.gen(function* () {
          const rig = yield* rigWith();
          const hiddenChild: Binding = {
            ...subagentThread,
            hidden: delegatingCalls.map(([name]) => name),
          };
          const seen = yield* callTool(rig, hiddenChild, "relay", {
            tool: SUBAGENT_SPAWN_TOOL,
            args: SPAWN_ARGS,
          });
          assert.deepStrictEqual(seen.details, {
            isError: true,
            output: DELEGATING_REFUSED_TEXT(SUBAGENT_SPAWN_TOOL, "subagent"),
          });
          assert.strictEqual(totalOf(yield* Ref.get(rig.fake.calls)), 0);
        }).pipe(Effect.scoped)
    );
  });
});
