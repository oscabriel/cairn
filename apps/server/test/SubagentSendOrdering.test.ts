import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { Approval, RequestApproval } from "@cairn/domain/aggregates/Approval";
import { Capacity } from "@cairn/domain/aggregates/Capacity";
import { AddProject, Project } from "@cairn/domain/aggregates/Project";
import {
  RecordRunState,
  RequestLaunch,
  Thread,
} from "@cairn/domain/aggregates/Thread";
import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import { asSystem } from "@cairn/domain/AsSystem";
import {
  ApprovalId,
  BRAIN_KEY,
  ProjectId,
  RunId,
  ThreadId,
} from "@cairn/domain/Ids";
import {
  HarnessNote,
  ModelCatalogPort,
  PiHarnessPort,
  RequestId,
  WorkspacePort,
} from "@cairn/domain/Ports";
import type { ModelAvailability } from "@cairn/domain/Ports";
import { StartSubagent } from "@cairn/domain/sagas/StartSubagent";
import {
  SUBAGENT_SEND_TOOL,
  SUBMIT_RESULT_TOOL,
} from "@cairn/domain/SubagentTools";
import {
  BriefText,
  DisplayText,
  ModelSpec,
  NO_LIMIT_BUDGET,
  Title,
} from "@cairn/domain/Types";
import { ROLE_SECTION } from "@cairn/harness/context/RolePrompt";
import { durable, PiDurableError } from "@cairn/harness/pi/Durable";
import { HarnessModels } from "@cairn/harness/pi/HarnessModels";
import { PiHarness } from "@cairn/harness/pi/PiHarness";
import { SubagentOperations } from "@cairn/harness/tools/SubagentTools";
import type { SendToSubagentRequest } from "@cairn/harness/tools/SubagentTools";
import {
  freshRequest,
  readResultRequest,
  writeResultRequest,
} from "@cairn/harness/tools/TypedResult";
import type { ResultRequest } from "@cairn/harness/tools/TypedResult";
import { NOTE_ENTRY_KIND } from "@cairn/harness/transcript/TranscriptProjection";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  getCurrentSystemMessage,
} from "@earendil-works/pi-ai";
import type {
  AssistantMessage,
  FauxResponseStep,
  Message,
} from "@earendil-works/pi-ai";
import { describe, expect, it } from "@effect/vitest";
import {
  Context,
  DateTime,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  MutableRef,
  Option,
  Predicate,
  Schema,
} from "effect";

import { brainServer } from "../src/BrainServer.ts";
import { DomainAccess } from "../src/model/DomainAccess.ts";
import { HarnessAccess } from "../src/rim/HarnessAccess.ts";
import { SubagentOperationsLive } from "../src/rim/SubagentOperationsLive.ts";
import { eventually, FAUX_MODEL, toolTurn } from "./EndToEndKit.ts";
import { tempDir, testConfigInput, testLimit } from "./TestKit.ts";

const ORDER_LIMIT = testLimit(120_000);

const PROJECT = ProjectId.make("p-order");

const PARENT = ThreadId.make("t-order-parent");

const CHILD = ThreadId.make("subagent-order-child");

const OTHER_MODEL = ModelSpec.make("faux/faux-2");

const BRIEF = "Read README and say what it holds.";

const ROUTED_ANSWERS = 80;

const READS_OF_A_WAITING_RESTART = 6;

const COUNT_SCHEMA: Schema.JsonObject = {
  type: "object",
  properties: { count: { type: "integer" } },
  required: ["count"],
};

const OTHER_SCHEMA: Schema.JsonObject = {
  type: "object",
  properties: { answer: { type: "string" } },
  required: ["answer"],
};

const ACCEPTED: ResultRequest = {
  schema: Option.some(COUNT_SCHEMA),
  calls: 1,
  nudgeCounted: false,
  accepted: true,
};

interface Hold {
  readonly pass: Effect.Effect<void>;
  readonly reached: Effect.Effect<void>;
  readonly release: Effect.Effect<void>;
}

const makeHold = Effect.gen(function* () {
  const reached = yield* Deferred.make<undefined>();
  const released = yield* Deferred.make<undefined>();

  return {
    pass: Effect.andThen(
      Deferred.succeed(reached, undefined),
      Deferred.await(released)
    ),
    reached: Deferred.await(reached),
    release: Effect.asVoid(Deferred.succeed(released, undefined)),
  } satisfies Hold;
});

const intercept = <S extends object>(
  service: S,
  change: (original: S) => Partial<S>
) =>
  Effect.sync(() => {
    const original = { ...service };

    Object.assign(service, change(original));

    return {
      restore: Effect.sync(() => {
        Object.assign(service, original);
      }),
    };
  });

interface World {
  readonly access: DomainAccess["Service"];
  readonly pi: PiHarness["Service"];
  readonly workspaces: WorkspacePort["Service"];
  readonly catalog: ModelCatalogPort["Service"];
  readonly port: PiHarnessPort["Service"];
  readonly parentSteps: Array<FauxResponseStep>;
  readonly childSteps: Array<FauxResponseStep>;
  readonly childRead: Array<ReadonlyArray<string>>;
  readonly nextHarnessUse: MutableRef.MutableRef<Option.Option<Hold>>;
  readonly domainReads: MutableRef.MutableRef<number>;
  readonly ops: SubagentOperations["Service"];
}

const textTurn = (text: string): AssistantMessage =>
  fauxAssistantMessage([fauxText(text)]);

const userTextsOf = (messages: ReadonlyArray<Message>): ReadonlyArray<string> =>
  messages.flatMap((message) => {
    if (message.role !== "user") {
      return [];
    }

    return Predicate.isString(message.content)
      ? [message.content]
      : [
          message.content
            .flatMap((part) => (part.type === "text" ? [part.text] : []))
            .join("\n"),
        ];
  });

const routed =
  ({
    parentSteps,
    childSteps,
    childRead,
  }: Pick<
    World,
    "parentSteps" | "childSteps" | "childRead"
  >): FauxResponseStep =>
  async (context, options, state, model) => {
    const role =
      getCurrentSystemMessage(context.messages)?.sections?.[ROLE_SECTION] ?? "";
    const isChild = role.includes("You are a subagent in Cairn");

    if (isChild) {
      childRead.push(userTextsOf(context.messages));
    }

    const step = (isChild ? childSteps : parentSteps).shift() ?? textTurn("ok");

    return Predicate.isFunction(step)
      ? await step(context, options, state, model)
      : step;
  };

const held = () => {
  const started = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  const response: FauxResponseStep = async (_context, options) => {
    started.resolve(undefined);

    const stopped = Option.match(Option.fromUndefinedOr(options?.signal), {
      onNone: () => [],
      onSome: (signal) => [once(signal, "abort")],
    });

    await Promise.race([release.promise, ...stopped]);

    return textTurn("held answer");
  };

  return {
    response,
    started: Effect.promise(async () => {
      await started.promise;
    }),
    release: Effect.sync(() => {
      release.resolve(undefined);
    }),
  };
};

const boot = Effect.fnUntraced(function* (
  home: Option.Option<string> = Option.none()
) {
  const dir = yield* Option.match(home, {
    onNone: () => tempDir("cairn-subagent-order-"),
    onSome: (kept) => Effect.succeed(kept),
  });
  const store = Option.isSome(home) ? "sqlite" : "memory";
  const faux = fauxProvider({});
  const models = createModels();
  const parentSteps: Array<FauxResponseStep> = [];
  const childSteps: Array<FauxResponseStep> = [];
  const childRead: Array<ReadonlyArray<string>> = [];
  const nextHarnessUse = MutableRef.make(Option.none<Hold>());
  const domainReads = MutableRef.make(0);

  models.setProvider(faux.provider);
  faux.setResponses(
    Array.from({ length: ROUTED_ANSWERS }, () =>
      routed({ parentSteps, childSteps, childRead })
    )
  );

  const context = yield* Layer.build(
    brainServer({
      config: Option.some(testConfigInput(path.join(dir, "brain"))),
      domainStore: store,
      harnessStore: store,
      harnessModels: Option.some(HarnessModels.layerStatic(models)),
      bridge: false,
      agentDir: Option.none(),
    })
  );
  const access = Context.get(context, DomainAccess);
  const harnessAccess = Context.get(context, HarnessAccess);
  const observed = context.pipe(
    Context.add(
      HarnessAccess,
      HarnessAccess.of({
        harness: Effect.suspend(() => {
          const hold = MutableRef.getAndSet(nextHarnessUse, Option.none());

          return Effect.andThen(
            Option.match(hold, {
              onNone: () => Effect.void,
              onSome: (found) => found.pass,
            }),
            harnessAccess.harness
          );
        }),
        fill: (harness) => harnessAccess.fill(harness),
      })
    ),
    Context.add(
      DomainAccess,
      DomainAccess.of({
        run: (effect) =>
          Effect.tap(access.run(effect), () =>
            Effect.sync(() => MutableRef.increment(domainReads))
          ),
        fill: (filled) => access.fill(filled),
      })
    )
  );
  const ops = yield* Layer.build(
    SubagentOperationsLive.pipe(Layer.provide(Layer.succeedContext(observed)))
  ).pipe(Effect.map(Context.get(SubagentOperations)));
  const root = path.join(dir, "project");

  mkdirSync(root, { recursive: true });
  writeFileSync(path.join(root, "README"), "hello\n");

  return {
    world: {
      access,
      pi: Context.get(context, PiHarness),
      workspaces: Context.get(context, WorkspacePort),
      catalog: Context.get(context, ModelCatalogPort),
      port: Context.get(context, PiHarnessPort),
      parentSteps,
      childSteps,
      childRead,
      nextHarnessUse,
      domainReads,
      ops,
    } satisfies World,
    root,
  };
});

const childAnswers = (world: World, steps: ReadonlyArray<FauxResponseStep>) =>
  Effect.sync(() => {
    world.childSteps.splice(0, world.childSteps.length, ...steps);
    world.childRead.length = 0;
  });

const threadOf = (world: World, threadId: ThreadId) =>
  world.access.run(
    Effect.gen(function* () {
      const threads = yield* Thread;
      const state = yield* threads.get(threadId);

      return state._tag === "Thread"
        ? Option.some<ThreadRecord>(state)
        : Option.none<ThreadRecord>();
    })
  );

const holdsSlot = (world: World) =>
  world.access.run(
    Effect.gen(function* () {
      const capacity = yield* Capacity;
      const { slots } = yield* capacity.get(BRAIN_KEY);

      return slots.includes(CHILD);
    })
  );

const recorded = (
  world: World,
  what: string,
  ready: (thread: ThreadRecord) => boolean
) => eventually(what, threadOf(world, CHILD), Option.exists(ready));

const working = (world: World) =>
  recorded(
    world,
    "the child to be recorded working",
    (thread) => thread.run.activity === "working"
  );

const resting = Effect.fnUntraced(function* (world: World) {
  yield* world.pi.waitForIdle(CHILD);
  yield* recorded(
    world,
    "the child to be recorded resting",
    (thread) =>
      thread.run.activity !== "working" && thread.run.activity !== "preparing"
  );
});

const spawnChild = (world: World) =>
  world.ops.spawn({
    parentThreadId: PARENT,
    childThreadId: CHILD,
    commandId: RequestId.make(`subagent-spawn:${CHILD}`),
    title: Title.make("Look around"),
    task: BriefText.make(BRIEF),
    model: Option.none(),
    workspace: "project",
    place: Option.none(),
    mode: Option.none(),
    budget: Option.none(),
    doneWhen: Option.none(),
  });

const parentWorld = Effect.fnUntraced(function* (
  home: Option.Option<string> = Option.none()
) {
  const { world, root } = yield* boot(home);

  yield* world.access.run(
    Effect.gen(function* () {
      const projects = yield* Project;
      const threads = yield* Thread;
      const at = yield* DateTime.now;

      yield* projects
        .send(
          new AddProject({
            projectId: PROJECT,
            title: Title.make("Order"),
            root,
            isScratch: false,
          })
        )
        .pipe(asSystem("test"));
      yield* threads
        .send(
          new RequestLaunch({
            threadId: PARENT,
            projectId: PROJECT,
            lineage: Option.none(),
            launch: {
              title: Option.some(Title.make("Parent")),
              model: Option.some(FAUX_MODEL),
              workspace: {
                _tag: "ProjectCheckout",
                branch: Option.none(),
                path: Option.none(),
              },
              modeCeiling: "full-access",
              permissions: { mode: "full-access", allow: [] },
              budget: NO_LIMIT_BUDGET,
            },
            initialPrompt: Option.none(),
            doneWhen: Option.none(),
          })
        )
        .pipe(asSystem("test"));
      yield* eventually(
        "the parent to rest after its launch",
        threads.get(PARENT),
        (thread) =>
          thread._tag === "Thread" &&
          thread.launched &&
          thread.run.activity === "idle"
      );
      yield* threads.send(
        new RecordRunState({
          threadId: PARENT,
          runId: RunId.make("run-order-parent"),
          report: { _tag: "Started", at },
        })
      );
    })
  );

  return world;
});

const slotFreed = (world: World) =>
  eventually(
    "the settled child to free its slot",
    holdsSlot(world),
    (holds) => !holds
  );

const childWorld = Effect.fnUntraced(function* () {
  const world = yield* parentWorld();

  yield* spawnChild(world);
  yield* recorded(
    world,
    "the child to complete its brief",
    ({ run }) => run.activity === "idle" && Option.isSome(run.endedAt)
  );
  yield* world.pi.waitForIdle(CHILD);
  yield* slotFreed(world);

  return world;
});

const onceOpened = (world: World, then: Effect.Effect<void>) =>
  intercept(world.pi, (original) => ({
    createConversation: (
      spec: Parameters<typeof world.pi.createConversation>[0]
    ) =>
      spec.threadId === CHILD
        ? Effect.tap(original.createConversation(spec), () => then)
        : original.createConversation(spec),
  }));

const everyModelIs = (world: World, availability: ModelAvailability) =>
  intercept(world.catalog, () => ({
    check: () => Effect.succeed(availability),
  }));

const stopCarriedOut = Effect.fnUntraced(function* (world: World) {
  const aborted = yield* Deferred.make<undefined>();

  yield* intercept(world.port, (original) => ({
    abort: (...scope: Parameters<typeof world.port.abort>) =>
      Effect.tap(original.abort(...scope), () =>
        Deferred.succeed(aborted, undefined)
      ),
  }));

  return { carriedOut: Deferred.await(aborted) };
});

const stopChild = Effect.fnUntraced(function* (world: World) {
  const { carriedOut } = yield* stopCarriedOut(world);

  yield* world.ops.stop({
    callerThreadId: PARENT,
    childThreadId: CHILD,
    commandId: RequestId.make(`subagent-stop:${CHILD}`),
    reason: Option.none(),
  });
  yield* carriedOut;
});

const losingRunRecords = (world: World) =>
  intercept(world.access, (original) => ({
    run: (effect) =>
      original.run(
        Effect.gen(function* () {
          const threads = yield* Thread;

          return yield* Effect.provideService(effect, Thread, {
            ...threads,
            send: (command, options) =>
              command._tag === "RecordRunState" && command.threadId === CHILD
                ? Effect.die("lost by this test")
                : threads.send(command, options),
          });
        })
      ),
  }));

const briefMeets = (
  world: World,
  meet: (
    submit: ReturnType<PiHarness["Service"]["submitTurn"]>
  ) => ReturnType<PiHarness["Service"]["submitTurn"]>
) =>
  intercept(world.pi, (original) => ({
    submitTurn: (request: Parameters<typeof world.pi.submitTurn>[0]) =>
      request.threadId === CHILD && request.kind === "initial"
        ? meet(original.submitTurn(request))
        : original.submitTurn(request),
  }));

const holdAdmission = Effect.fnUntraced(function* (
  world: World,
  requestId: RequestId
) {
  const hold = yield* makeHold;
  const { restore } = yield* intercept(world.pi, (original) => ({
    submitTurn: (request: Parameters<typeof world.pi.submitTurn>[0]) =>
      request.requestId === requestId
        ? Effect.andThen(hold.pass, original.submitTurn(request))
        : original.submitTurn(request),
    submitAsBrain: (request: Parameters<typeof world.pi.submitAsBrain>[0]) =>
      request.requestId === requestId
        ? Effect.andThen(hold.pass, original.submitAsBrain(request))
        : original.submitAsBrain(request),
  }));

  return { ...hold, restore };
});

const sentWhileWaiting = Effect.fnUntraced(function* (
  world: World,
  restart: SendToSubagentRequest
) {
  const readsBefore = MutableRef.get(world.domainReads);
  const seen = yield* eventually(
    "the restart to look at the child again or to send",
    Effect.map(
      world.pi.admittedRequest(CHILD, restart.requestId),
      (admitted) => ({
        admitted,
        reads: MutableRef.get(world.domainReads) - readsBefore,
      })
    ),
    ({ admitted, reads }) => admitted || reads >= READS_OF_A_WAITING_RESTART
  );

  return seen.admitted;
});

const launchEnded = (world: World) =>
  eventually(
    "the child's launch to end",
    world.access.run(
      Effect.gen(function* () {
        const starts = yield* StartSubagent;

        return yield* starts.get(CHILD).status;
      })
    ),
    (launch) => launch._tag === "Completed" || launch._tag === "Died"
  );

const failingAdmission = (world: World) =>
  intercept(world.pi, () => ({
    submitAsBrain: () =>
      Effect.fail(
        new PiDurableError({
          operation: "submit-as-brain",
          message: "the harness refused this test's message",
          cause: "test",
        })
      ),
  }));

const sendRequest = (
  key: string,
  overrides: Partial<SendToSubagentRequest> = {}
): SendToSubagentRequest => ({
  callerThreadId: PARENT,
  childThreadId: CHILD,
  requestId: RequestId.make(`subagent-send:${key}`),
  message: BriefText.make(`Message ${key}.`),
  mode: "follow_up",
  freshContext: false,
  model: Option.none(),
  outputSchema: Option.none(),
  ...overrides,
});

const typedRequest = (
  key: string,
  overrides: Partial<SendToSubagentRequest> = {}
) =>
  sendRequest(key, {
    outputSchema: Option.some(COUNT_SCHEMA),
    ...overrides,
  });

const requestOf = (world: World) =>
  durable(
    "read-result-request",
    async (context) => await readResultRequest(world.pi.harness, CHILD, context)
  );

const setRequest = (world: World, request: ResultRequest) =>
  durable("write-result-request", async (context) => {
    await world.pi.harness.commit(
      async (tx) => await writeResultRequest(tx, CHILD, request),
      context
    );
  });

const answerOf = <E>(
  exit: Exit.Exit<{ readonly delivery: string }, E>
): string =>
  Exit.match(exit, {
    onSuccess: (sent) => sent.delivery,
    onFailure: (cause) => {
      const failure = cause.reasons.find((reason) => reason._tag === "Fail");

      if (failure === undefined || !Predicate.isObject(failure.error)) {
        return "died";
      }

      const { error } = failure;
      const tag = "_tag" in error ? String(error._tag) : "untagged";

      if ("reason" in error) {
        return `${tag}: ${String(error.reason)}`;
      }

      return "retryable" in error
        ? `${tag}: retryable ${String(error.retryable)}`
        : tag;
    },
  });

const answer = (world: World, request: SendToSubagentRequest) =>
  Effect.map(Effect.exit(world.ops.send(request)), answerOf);

const sendHeldAfterItsReads = Effect.fnUntraced(function* (
  world: World,
  request: SendToSubagentRequest
) {
  const hold = yield* makeHold;

  MutableRef.set(world.nextHarnessUse, Option.some(hold));

  const fiber = yield* Effect.forkChild(answer(world, request));

  yield* hold.reached;

  return { answer: Effect.andThen(hold.release, Fiber.join(fiber)) };
});

const readOf = (
  world: World,
  texts: ReadonlyArray<string>
): ReadonlyArray<string> =>
  (world.childRead.at(-1) ?? []).filter((text) => texts.includes(text));

const decodeNote = Schema.decodeUnknownOption(HarnessNote);

const settlementsMissing = (world: World) =>
  Effect.map(world.pi.readEntries(PARENT), (entries) =>
    entries.flatMap((entry) =>
      entry.kind === NOTE_ENTRY_KIND
        ? Option.toArray(decodeNote(entry.data)).flatMap((note) =>
            note._tag === "Settlement" ? [note.resultMissing] : []
          )
        : []
    )
  );

const missingOfRun = (world: World, runIds: ReadonlyArray<RunId>) =>
  Effect.map(world.pi.readEntries(PARENT), (entries) => {
    const notes = entries.flatMap((entry) =>
      entry.kind === NOTE_ENTRY_KIND
        ? Option.toArray(decodeNote(entry.data))
        : []
    );

    return runIds.flatMap((runId) =>
      notes.flatMap((note) =>
        note._tag === "Settlement" && note.runId === runId
          ? [note.resultMissing]
          : []
      )
    );
  });

const runOf = (world: World) =>
  Effect.map(threadOf(world, CHILD), (thread) =>
    Option.flatMap(thread, ({ run }) => run.runId)
  );

const sendAndSettle = Effect.fnUntraced(function* (
  world: World,
  request: SendToSubagentRequest
) {
  const before = yield* runOf(world);

  yield* world.ops.send(request);

  const thread = yield* recorded(
    world,
    `the run of ${request.requestId} to settle`,
    ({ run }) =>
      run.activity === "idle" &&
      Option.isSome(run.runId) &&
      Option.getOrNull(run.runId) !== Option.getOrNull(before)
  );

  return Option.getOrThrow(Option.flatMap(thread, ({ run }) => run.runId));
});

const standing = (world: World) =>
  Effect.all({
    holds: holdsSlot(world),
    child: Effect.map(
      threadOf(world, CHILD),
      Option.map(({ run, stopRequested }) => ({
        activity: run.activity,
        ran: Option.isSome(run.runId),
        stopRequested,
      }))
    ),
  });

const launchNode = (world: World) =>
  world.access.run(
    Effect.gen(function* () {
      const threads = yield* Thread;

      yield* threads
        .send(
          new RequestLaunch({
            threadId: CHILD,
            projectId: PROJECT,
            lineage: Option.some({
              parentThreadId: PARENT,
              rootThreadId: PARENT,
              relation: "workflow_node",
            }),
            launch: {
              title: Option.some(Title.make("Node")),
              model: Option.some(FAUX_MODEL),
              workspace: {
                _tag: "ProjectCheckout",
                branch: Option.none(),
                path: Option.none(),
              },
              modeCeiling: "full-access",
              permissions: { mode: "full-access", allow: [] },
              budget: NO_LIMIT_BUDGET,
            },
            initialPrompt: Option.none(),
            doneWhen: Option.none(),
          })
        )
        .pipe(asSystem("test"));
    })
  );

describe("a subagent_send that overlaps the start of another's run", () => {
  it.live(
    "queues a plain message behind the typed run it read as idle, and the run still owes its result",
    () =>
      Effect.gen(function* () {
        const world = yield* childWorld();
        const typedRun = held();

        yield* childAnswers(world, [typedRun.response]);

        const plain = yield* sendHeldAfterItsReads(world, sendRequest("plain"));
        const typed = yield* answer(world, typedRequest("typed"));

        yield* typedRun.started;

        const plainAnswer = yield* plain.answer;
        const asked = yield* requestOf(world);

        yield* typedRun.release;
        yield* resting(world);

        expect({
          typed,
          plainAnswer,
          asked,
          read: readOf(world, ["Message typed.", "Message plain."]),
        }).toStrictEqual({
          typed: "started",
          plainAnswer: "queued",
          asked: freshRequest(Option.some(COUNT_SCHEMA)),
          read: ["Message typed.", "Message plain."],
        });
      }).pipe(Effect.scoped),
    ORDER_LIMIT
  );

  it.live.each([
    ["a follow-up", { mode: "follow_up" }],
    ["a steer", { mode: "steer" }],
  ] as const)(
    "refuses %s that asks for a typed result of the run another started, and leaves what that run owes",
    ([, overrides]) =>
      Effect.gen(function* () {
        const world = yield* childWorld();
        const answers: Array<unknown> = [];

        for (const first of [typedRequest("first"), sendRequest("again")]) {
          const firstRun = held();

          yield* childAnswers(world, [firstRun.response]);

          const second = yield* sendHeldAfterItsReads(
            world,
            typedRequest(`second-to-${first.requestId}`, {
              ...overrides,
              outputSchema: Option.some(OTHER_SCHEMA),
            })
          );

          yield* world.ops.send(first);
          yield* firstRun.started;
          yield* working(world);

          const refused = yield* second.answer;
          const asked = yield* requestOf(world);

          yield* firstRun.release;
          yield* resting(world);

          answers.push({
            refused,
            kept: asked.schema,
            read: world.childRead
              .flat()
              .some((text) => text.startsWith("Message second")),
          });
        }

        expect(answers).toStrictEqual([
          {
            refused: "SubagentBusy: output_schema",
            kept: Option.some(COUNT_SCHEMA),
            read: false,
          },
          {
            refused: "SubagentBusy: output_schema",
            kept: Option.none(),
            read: false,
          },
        ]);
      }).pipe(Effect.scoped),
    ORDER_LIMIT
  );

  it.live(
    "refuses a fresh-context message when another send's run starts between its reset and its admission",
    () =>
      Effect.gen(function* () {
        const world = yield* childWorld();
        const typedRun = held();
        const reset = yield* makeHold;

        yield* childAnswers(world, [typedRun.response]);
        yield* intercept(world.pi, (original) => ({
          resetAsBrain: (threadId: ThreadId, requestId: RequestId) =>
            Effect.tap(
              original.resetAsBrain(threadId, requestId),
              () => reset.pass
            ),
        }));

        const fresh = yield* Effect.forkChild(
          answer(world, sendRequest("fresh", { freshContext: true }))
        );

        yield* reset.reached;

        const typed = yield* answer(world, typedRequest("typed"));

        yield* typedRun.started;
        yield* reset.release;

        const freshAnswer = yield* Fiber.join(fresh);
        const asked = yield* requestOf(world);

        yield* typedRun.release;
        yield* resting(world);

        expect({ typed, freshAnswer, asked }).toStrictEqual({
          typed: "started",
          freshAnswer: "SubagentBusy: fresh_context",
          asked: freshRequest(Option.some(COUNT_SCHEMA)),
        });
      }).pipe(Effect.scoped),
    ORDER_LIMIT
  );

  it.live(
    "leaves the working run the slot a refused send reserved",
    () =>
      Effect.gen(function* () {
        const world = yield* childWorld();
        const firstRun = held();
        const late = typedRequest("late");

        yield* childAnswers(world, [firstRun.response]);

        const admission = yield* holdAdmission(world, late.requestId);
        const refused = yield* Effect.forkChild(answer(world, late));

        yield* admission.reached;
        yield* world.ops.send(sendRequest("first"));
        yield* firstRun.started;
        yield* admission.release;

        const refusal = yield* Fiber.join(refused);
        const holds = yield* holdsSlot(world);

        yield* firstRun.release;
        yield* resting(world);
        yield* slotFreed(world);

        expect({ refusal, holds }).toStrictEqual({
          refusal: "SubagentBusy: output_schema",
          holds: true,
        });
      }).pipe(Effect.scoped),
    ORDER_LIMIT
  );

  it.live(
    "frees the slot it took when its message is not admitted, and leaves a working run its own",
    () =>
      Effect.gen(function* () {
        const world = yield* childWorld();
        const run = held();
        const failing = yield* failingAdmission(world);
        const idle = yield* answer(world, sendRequest("to-resting"));
        const heldAfterResting = yield* holdsSlot(world);

        yield* failing.restore;
        yield* childAnswers(world, [run.response]);
        yield* world.ops.send(sendRequest("first"));
        yield* run.started;
        yield* working(world);
        yield* failingAdmission(world);

        const busy = yield* answer(world, sendRequest("to-working"));
        const heldAfterWorking = yield* holdsSlot(world);

        yield* run.release;
        yield* slotFreed(world);

        expect({
          idle,
          heldAfterResting,
          busy,
          heldAfterWorking,
        }).toStrictEqual({
          idle: "SubagentsUnavailable: retryable true",
          heldAfterResting: false,
          busy: "SubagentsUnavailable: retryable true",
          heldAfterWorking: true,
        });
      }).pipe(Effect.scoped),
    ORDER_LIMIT
  );

  it.live(
    "keeps a typed result asked by one of two sends a parent makes in one model turn",
    () =>
      Effect.gen(function* () {
        const world = yield* childWorld();
        const running = held();

        yield* childAnswers(world, [running.response]);
        yield* eventually(
          "the settlement to reach the parent",
          settlementsMissing(world),
          (notes) => notes.length === 1
        );
        yield* world.pi.waitForIdle(PARENT);
        yield* Effect.sync(() => {
          world.parentSteps.push(
            toolTurn([
              [
                SUBAGENT_SEND_TOOL,
                {
                  thread_id: CHILD,
                  message: "Message typed.",
                  output_schema: COUNT_SCHEMA,
                },
              ],
              [
                SUBAGENT_SEND_TOOL,
                { thread_id: CHILD, message: "Message plain." },
              ],
            ])
          );
        });
        yield* world.pi.submitTurn({
          threadId: PARENT,
          requestId: RequestId.make("req-order-two-sends"),
          kind: "follow_up",
          inputKind: "user",
          text: Option.some("Send both."),
          attachments: [],
        });
        yield* running.started;
        yield* world.pi.waitForIdle(PARENT);

        const entries = yield* world.pi.readEntries(PARENT);
        const typedRefused = entries
          .flatMap((entry) => entry.model ?? [])
          .some(
            (message) =>
              message.role === "toolResult" &&
              message.toolName === SUBAGENT_SEND_TOOL &&
              message.isError
          );
        const asked = yield* requestOf(world);

        yield* running.release;
        yield* resting(world);

        expect(Option.isSome(asked.schema)).toBe(!typedRefused);
        expect(world.childRead[0]?.at(-1)).toBe(
          typedRefused ? "Message plain." : "Message typed."
        );
      }).pipe(Effect.scoped),
    ORDER_LIMIT
  );
});

describe("a subagent_send that overlaps the end of a run", () => {
  it.live(
    "starts a run that owes nothing when the typed run it read as working has ended, and the typed run's settlement still says its result is missing",
    () =>
      Effect.gen(function* () {
        const world = yield* childWorld();
        const typedRun = held();
        const outcomeRead = yield* makeHold;

        yield* eventually(
          "the brief's settlement to reach the parent",
          settlementsMissing(world),
          (notes) => notes.length === 1
        );
        yield* childAnswers(world, [typedRun.response]);
        yield* world.ops.send(typedRequest("typed"));
        yield* typedRun.started;
        yield* working(world);
        yield* intercept(world.pi, (original) => ({
          readOutcome: (threadId: ThreadId, runId: RunId) =>
            Effect.andThen(
              outcomeRead.pass,
              original.readOutcome(threadId, runId)
            ),
        }));

        const plain = yield* sendHeldAfterItsReads(world, sendRequest("plain"));

        yield* typedRun.release;
        yield* world.pi.waitForIdle(CHILD);

        const plainAnswer = yield* plain.answer;
        const asked = yield* requestOf(world);

        yield* resting(world);
        yield* outcomeRead.release;

        const missing = yield* eventually(
          "all settlements to reach the parent",
          settlementsMissing(world),
          (notes) => notes.length === 3
        );

        expect({
          plainAnswer,
          asked: asked.schema,
          missing: missing.filter(Boolean).length,
        }).toStrictEqual({
          plainAnswer: "started",
          asked: Option.none(),
          missing: 1,
        });
      }).pipe(Effect.scoped),
    ORDER_LIMIT
  );

  it.live(
    "starts a run that owes nothing with a queued message's new text when the typed run ended during the edit",
    () =>
      Effect.gen(function* () {
        const world = yield* childWorld();
        const typedRun = held();

        yield* childAnswers(world, [typedRun.response]);
        yield* world.ops.send(typedRequest("typed"));
        yield* typedRun.started;
        yield* working(world);
        yield* world.ops.send(sendRequest("queued"));
        yield* intercept(world.pi, (original) => ({
          withdrawQueued: (
            ...args: Parameters<typeof world.pi.withdrawQueued>
          ) =>
            Effect.tap(original.withdrawQueued(...args), () =>
              Effect.andThen(
                typedRun.release,
                Effect.orDie(world.pi.waitForIdle(CHILD))
              )
            ),
        }));

        const queue = yield* world.ops.queue({
          callerThreadId: PARENT,
          childThreadId: CHILD,
          command: { _tag: "List" },
        });
        const edited = yield* world.ops.queue({
          callerThreadId: PARENT,
          childThreadId: CHILD,
          command: {
            _tag: "Edit",
            item: queue.queue[0]?.item ?? -1,
            text: BriefText.make("Message edited."),
            requestId: RequestId.make("subagent-send:edited"),
          },
        });
        const asked = yield* requestOf(world);

        yield* resting(world);

        expect({
          outcome: edited.outcome,
          asked: asked.schema,
          read: readOf(world, ["Message queued.", "Message edited."]),
        }).toStrictEqual({
          outcome: "edited",
          asked: Option.none(),
          read: ["Message edited."],
        });
      }).pipe(Effect.scoped),
    ORDER_LIMIT
  );

  it.live.each([
    ["plain", "missing", "plain"],
    ["missing", "accepted", "plain"],
    ["missing", "missing", "accepted", "plain", "missing"],
  ] as const)(
    "settles each run with what it owed when every settlement is read after the last run: %s, %s, %s",
    (runs) =>
      Effect.gen(function* () {
        const world = yield* childWorld();
        const outcomeRead = yield* makeHold;
        const settled: Array<RunId> = [];

        yield* eventually(
          "the brief's settlement to reach the parent",
          settlementsMissing(world),
          (notes) => notes.length === 1
        );
        yield* intercept(world.pi, (original) => ({
          readOutcome: (threadId: ThreadId, runId: RunId) =>
            Effect.andThen(
              outcomeRead.pass,
              original.readOutcome(threadId, runId)
            ),
        }));

        for (const [index, kind] of runs.entries()) {
          const key = `run-${String(index)}`;

          yield* childAnswers(
            world,
            kind === "accepted"
              ? [
                  toolTurn([
                    [
                      SUBMIT_RESULT_TOOL,
                      { result: { count: index }, divergence: "None" },
                    ],
                  ]),
                ]
              : []
          );
          settled.push(
            yield* sendAndSettle(
              world,
              kind === "plain" ? sendRequest(key) : typedRequest(key)
            )
          );
        }

        yield* outcomeRead.release;

        const missing = yield* eventually(
          "every settlement to reach the parent",
          missingOfRun(world, settled),
          (notes) => notes.length === runs.length
        );

        expect(missing).toStrictEqual(runs.map((kind) => kind === "missing"));
      }).pipe(Effect.scoped),
    ORDER_LIMIT
  );

  it.live(
    "frees the slot a queued steer's edit took when the run ended during the edit and the new text is not admitted",
    () =>
      Effect.gen(function* () {
        const world = yield* childWorld();
        const run = held();

        yield* childAnswers(world, [run.response]);
        yield* world.ops.send(sendRequest("first"));
        yield* run.started;
        yield* working(world);
        yield* world.ops.send(sendRequest("steer", { mode: "steer" }));
        yield* failingAdmission(world);
        yield* intercept(world.pi, (original) => ({
          withdrawQueued: (
            ...args: Parameters<typeof world.pi.withdrawQueued>
          ) =>
            Effect.tap(original.withdrawQueued(...args), () =>
              run.release.pipe(
                Effect.andThen(Effect.orDie(world.pi.waitForIdle(CHILD))),
                Effect.andThen(slotFreed(world))
              )
            ),
        }));

        const queue = yield* world.ops.queue({
          callerThreadId: PARENT,
          childThreadId: CHILD,
          command: { _tag: "List" },
        });
        const edited = yield* world.ops.queue({
          callerThreadId: PARENT,
          childThreadId: CHILD,
          command: {
            _tag: "Edit",
            item: queue.queue[0]?.item ?? -1,
            text: BriefText.make("Message edited."),
            requestId: RequestId.make("subagent-send:edited"),
          },
        });

        expect({
          mode: queue.queue[0]?.mode,
          outcome: edited.outcome,
          holds: yield* holdsSlot(world),
        }).toStrictEqual({
          mode: "steer",
          outcome: "edit_unsent",
          holds: false,
        });
      }).pipe(Effect.scoped),
    ORDER_LIMIT
  );

  it.live(
    "refuses a new message while a restart is stopping the run, answers a repeated one as delivered, and the restart's own message still starts the next one",
    () =>
      Effect.gen(function* () {
        const world = yield* childWorld();
        const stopping = held();
        const restarted = held();
        const abort = yield* makeHold;

        yield* childAnswers(world, [stopping.response, restarted.response]);
        yield* world.ops.send(sendRequest("first"));
        yield* stopping.started;
        yield* working(world);

        const delivered = [
          sendRequest("before"),
          sendRequest("before-steer", { mode: "steer" }),
        ];

        yield* Effect.forEach(delivered, (request) => world.ops.send(request));
        yield* intercept(world.pi, (original) => ({
          abortConversation: (threadId: ThreadId, keepQueue: boolean) =>
            Effect.andThen(
              abort.pass,
              original.abortConversation(threadId, keepQueue)
            ),
        }));

        const restart = yield* Effect.forkChild(
          answer(world, typedRequest("restart", { mode: "restart" }))
        );

        yield* abort.reached;

        const followUp = yield* answer(world, sendRequest("follow-up"));
        const steer = yield* answer(
          world,
          sendRequest("steer", { mode: "steer" })
        );

        const repeated = yield* Effect.forEach(delivered, (request) =>
          answer(world, request)
        );

        yield* abort.release;

        const restartAnswer = yield* Fiber.join(restart);

        yield* restarted.started;

        const asked = yield* requestOf(world);

        yield* restarted.release;
        yield* resting(world);

        expect({
          followUp,
          steer,
          repeated,
          restartAnswer,
          asked,
          read: readOf(world, [
            "Message first.",
            "Message follow-up.",
            "Message steer.",
            "Message restart.",
          ]),
        }).toStrictEqual({
          followUp: "SubagentStillStopping",
          steer: "SubagentStillStopping",
          repeated: ["queued", "steered"],
          restartAnswer: "restarted",
          asked: freshRequest(Option.some(COUNT_SCHEMA)),
          read: ["Message first.", "Message restart."],
        });
      }).pipe(Effect.scoped),
    ORDER_LIMIT
  );
});

describe("a subagent_send before the child's brief", () => {
  it.live.each(["memory", "sqlite"] as const)(
    "is refused in every mode until the brief is sent, and the child reads its brief first, on the %s store",
    (store) =>
      Effect.gen(function* () {
        const home = yield* tempDir("cairn-subagent-order-home-");
        const world = yield* parentWorld(
          store === "sqlite" ? Option.some(home) : Option.none()
        );
        const brief = yield* makeHold;

        yield* briefMeets(world, (submit) =>
          Effect.andThen(brief.pass, submit)
        );
        yield* spawnChild(world);
        yield* brief.reached;

        const early = yield* Effect.forEach(
          [
            sendRequest("plain"),
            typedRequest("typed"),
            sendRequest("steer", { mode: "steer" }),
            sendRequest("fresh", { freshContext: true }),
            sendRequest("restart", { mode: "restart" }),
          ],
          (request) => answer(world, request)
        );

        yield* brief.release;
        yield* recorded(
          world,
          "the child to complete its brief",
          ({ run }) => run.activity === "idle" && Option.isSome(run.endedAt)
        );
        yield* world.pi.waitForIdle(CHILD);

        const firstRead = [...world.childRead];
        const retried = yield* answer(world, sendRequest("plain"));

        yield* resting(world);

        expect({
          early,
          firstRead,
          retried,
          read: readOf(world, [BRIEF, "Message plain."]),
        }).toStrictEqual({
          early: Array.from(
            { length: 5 },
            () => "SubagentsUnavailable: retryable true"
          ),
          firstRead: [[BRIEF]],
          retried: "started",
          read: [BRIEF, "Message plain."],
        });
      }).pipe(Effect.scoped),
    ORDER_LIMIT
  );

  it.live(
    "waits with a restart until the launch it stopped is recorded as stopped, and the child never reads the brief",
    () =>
      Effect.gen(function* () {
        const world = yield* parentWorld();
        const opened = yield* makeHold;
        const abandoned = yield* makeHold;
        const request = sendRequest("restart", { mode: "restart" });
        const { carriedOut } = yield* stopCarriedOut(world);

        yield* onceOpened(world, opened.pass);
        yield* intercept(world.workspaces, (original) => ({
          release: (threadId: ThreadId) =>
            threadId === CHILD
              ? Effect.andThen(abandoned.pass, original.release(threadId))
              : original.release(threadId),
        }));
        yield* spawnChild(world);
        yield* opened.reached;

        const restart = yield* Effect.forkChild(answer(world, request));

        yield* carriedOut;
        yield* opened.release;
        yield* abandoned.reached;

        const sentBeforeStopped = yield* sentWhileWaiting(world, request);

        yield* abandoned.release;

        const restarted = yield* Fiber.join(restart);
        const holds = yield* holdsSlot(world);

        yield* resting(world);

        expect({
          sentBeforeStopped,
          restarted,
          holds,
          read: world.childRead,
        }).toStrictEqual({
          sentBeforeStopped: false,
          restarted: "restarted",
          holds: true,
          read: [["Message restart."]],
        });
      }).pipe(Effect.scoped),
    ORDER_LIMIT
  );
});

describe("a subagent_send while the child's conversation is not open", () => {
  it.live(
    "refuses a typed message as busy and every other as not yet possible, asks no stop and changes no model",
    () =>
      Effect.gen(function* () {
        const world = yield* parentWorld();
        const opening = yield* makeHold;

        yield* intercept(world.pi, (original) => ({
          createConversation: (
            spec: Parameters<typeof world.pi.createConversation>[0]
          ) =>
            spec.threadId === CHILD
              ? Effect.andThen(opening.pass, original.createConversation(spec))
              : original.createConversation(spec),
        }));
        yield* everyModelIs(world, { _tag: "Runnable" });
        yield* spawnChild(world);
        yield* opening.reached;

        const answers = yield* Effect.forEach(
          [
            typedRequest("typed"),
            sendRequest("plain"),
            sendRequest("model", { model: Option.some(OTHER_MODEL) }),
            sendRequest("steer", { mode: "steer" }),
            sendRequest("restart", { mode: "restart" }),
          ],
          (request) => answer(world, request)
        );
        const child = yield* threadOf(world, CHILD);

        yield* opening.release;

        expect({
          answers,
          child: Option.map(child, ({ model, stopRequested }) => ({
            model,
            stopRequested,
          })),
        }).toStrictEqual({
          answers: [
            "SubagentBusy: output_schema",
            "SubagentsUnavailable: retryable true",
            "SubagentsUnavailable: retryable true",
            "SubagentsUnavailable: retryable true",
            "SubagentsUnavailable: retryable true",
          ],
          child: Option.some({
            model: Option.some(FAUX_MODEL),
            stopRequested: false,
          }),
        });
      }).pipe(Effect.scoped),
    ORDER_LIMIT
  );
});

describe("a restart whose stop lands after the launch's last look", () => {
  const stoppedTooLate = Effect.fnUntraced(function* (
    meet: Parameters<typeof briefMeets>[1]
  ) {
    const world = yield* parentWorld();
    const opened = yield* makeHold;
    const brief = yield* makeHold;
    const request = sendRequest("restart", { mode: "restart" });
    const { carriedOut } = yield* stopCarriedOut(world);

    yield* losingRunRecords(world);
    yield* onceOpened(world, opened.pass);
    yield* briefMeets(world, (submit) =>
      Effect.andThen(brief.pass, meet(submit))
    );
    yield* spawnChild(world);
    yield* opened.reached;

    const restart = yield* sendHeldAfterItsReads(world, request);

    yield* opened.release;
    yield* brief.reached;

    const answered = yield* Effect.forkChild(restart.answer);

    yield* carriedOut;

    return { world, request, brief, answered };
  });

  it.live(
    "starts its message once a launch whose brief broke has ended",
    () =>
      Effect.gen(function* () {
        const { world, brief, answered } = yield* stoppedTooLate(() =>
          Effect.die("the brief's send broke")
        );

        yield* brief.release;

        const restarted = yield* Fiber.join(answered);

        yield* world.pi.waitForIdle(CHILD);

        expect({ restarted, read: world.childRead }).toStrictEqual({
          restarted: "restarted",
          read: [["Message restart."]],
        });
      }).pipe(Effect.scoped),
    ORDER_LIMIT
  );

  it.live(
    "sends nothing while the brief's run goes on",
    () =>
      Effect.gen(function* () {
        const run = held();
        const { world, request, brief, answered } = yield* stoppedTooLate(
          (submit) => submit
        );

        yield* childAnswers(world, [run.response]);
        yield* brief.release;
        yield* run.started;
        yield* launchEnded(world);

        const sent = yield* sentWhileWaiting(world, request);

        yield* Fiber.interrupt(answered);
        yield* run.release;
        yield* world.pi.waitForIdle(CHILD);

        expect({ sent, read: world.childRead }).toStrictEqual({
          sent: false,
          read: [[BRIEF]],
        });
      }).pipe(Effect.scoped),
    ORDER_LIMIT
  );
});

describe("a subagent_send to a child whose first run was never recorded", () => {
  it.live(
    "joins the brief's run once the brief is sent, while its launch is still ending",
    () =>
      Effect.gen(function* () {
        const world = yield* parentWorld();
        const run = held();
        const launch = yield* makeHold;

        yield* losingRunRecords(world);
        yield* childAnswers(world, [run.response]);
        yield* briefMeets(world, (submit) =>
          Effect.tap(submit, () => launch.pass)
        );
        yield* spawnChild(world);
        yield* launch.reached;
        yield* run.started;

        const plain = yield* answer(world, sendRequest("plain"));

        yield* launch.release;
        yield* run.release;
        yield* world.pi.waitForIdle(CHILD);

        expect({ plain, read: world.childRead }).toStrictEqual({
          plain: "queued",
          read: [[BRIEF], [BRIEF, "Message plain."]],
        });
      }).pipe(Effect.scoped),
    ORDER_LIMIT
  );

  it.live.each([
    ["a follow-up", {}],
    ["a steer", { mode: "steer" }],
    ["a restart", { mode: "restart" }],
    ["a typed message", { outputSchema: Option.some(COUNT_SCHEMA) }],
    ["a fresh context", { freshContext: true }],
  ] as const)(
    "reaches it with %s when its launch died before the brief was sent",
    ([, overrides]) =>
      Effect.gen(function* () {
        const world = yield* parentWorld();

        yield* briefMeets(world, () => Effect.die("the brief's send broke"));
        yield* spawnChild(world);
        yield* recorded(
          world,
          "the child to be launched",
          (thread) => thread.launched
        );

        const delivered = yield* eventually(
          "the child to take a message",
          answer(world, sendRequest("after", overrides)),
          (found) => found !== "SubagentsUnavailable: retryable true"
        );

        yield* world.pi.waitForIdle(CHILD);

        expect({
          delivered,
          read: world.childRead[0],
        }).toStrictEqual({
          delivered: "started",
          read: ["Message after."],
        });
      }).pipe(Effect.scoped),
    ORDER_LIMIT
  );

  it.live.each([
    ["a follow-up", {}],
    ["a steer", { mode: "steer" }],
    ["a restart", { mode: "restart" }],
    ["a typed message", { outputSchema: Option.some(COUNT_SCHEMA) }],
  ] as const)(
    "reaches it with %s after a restarted brain recorded the run the last one could not",
    ([, overrides]) =>
      Effect.gen(function* () {
        const home = yield* tempDir("cairn-subagent-order-home-");

        yield* Effect.scoped(
          Effect.gen(function* () {
            const world = yield* parentWorld(Option.some(home));

            yield* losingRunRecords(world);
            yield* spawnChild(world);
            yield* eventually(
              "the child to read its brief",
              Effect.sync(() => world.childRead.length),
              (reads) => reads > 0
            );
            yield* world.pi.waitForIdle(CHILD);
          })
        );

        const { world } = yield* boot(Option.some(home));

        yield* recorded(
          world,
          "the restarted brain to record the brief's run",
          ({ run }) => run.activity === "idle" && Option.isSome(run.runId)
        );

        const delivered = yield* answer(world, sendRequest("after", overrides));

        yield* world.pi.waitForIdle(CHILD);

        expect({
          delivered,
          read: world.childRead[0],
        }).toStrictEqual({
          delivered: "started",
          read: [BRIEF, "Message after."],
        });
      }).pipe(Effect.scoped),
    ORDER_LIMIT
  );

  it.live(
    "reaches it when the brain stopped with the brief's run in flight and its start unrecorded",
    () =>
      Effect.gen(function* () {
        const home = yield* tempDir("cairn-subagent-order-home-");

        yield* Effect.scoped(
          Effect.gen(function* () {
            const world = yield* parentWorld(Option.some(home));
            const run = held();

            yield* losingRunRecords(world);
            yield* childAnswers(world, [run.response]);
            yield* spawnChild(world);
            yield* run.started;
          })
        );

        const { world } = yield* boot(Option.some(home));

        yield* world.pi.waitForIdle(CHILD);

        const delivered = yield* answer(world, sendRequest("after"));

        yield* world.pi.waitForIdle(CHILD);

        expect({
          delivered,
          read: world.childRead.at(-1),
        }).toStrictEqual({
          delivered: "started",
          read: [BRIEF, "Message after."],
        });
      }).pipe(Effect.scoped),
    ORDER_LIMIT
  );
});

describe("a subagent_send to a child whose launch died while it was preparing", () => {
  const diedPreparing = Effect.fnUntraced(function* (
    home: Option.Option<string>
  ) {
    const world = yield* parentWorld(home);

    yield* onceOpened(world, Effect.die("the launch broke once it opened"));
    yield* spawnChild(world);
    yield* launchEnded(world);

    return world;
  });

  const MODES = [
    ["a follow-up", {}],
    ["a steer", { mode: "steer" }],
    ["a restart", { mode: "restart" }],
    ["a typed message", { outputSchema: Option.some(COUNT_SCHEMA) }],
    ["a fresh context", { freshContext: true }],
  ] as const;

  describe.each([
    ["left alone", { stops: false, reboots: false }],
    ["stopped", { stops: true, reboots: false }],
    ["stopped, and its brain restarted", { stops: true, reboots: true }],
  ] as const)("and was then %s", (_left, { stops, reboots }) => {
    it.live.each(MODES)(
      "starts a run with %s, whose settlement frees the slot the launch held",
      ([, overrides]) =>
        Effect.gen(function* () {
          const home = yield* tempDir("cairn-subagent-order-home-");
          const left = Effect.tap(
            diedPreparing(reboots ? Option.some(home) : Option.none()),
            (world) => (stops ? stopChild(world) : Effect.void)
          );
          const world = reboots
            ? yield* Effect.andThen(
                Effect.scoped(left),
                Effect.map(boot(Option.some(home)), (booted) => booted.world)
              )
            : yield* left;
          const before = yield* standing(world);
          const delivered = yield* answer(
            world,
            sendRequest("after", overrides)
          );

          yield* recorded(
            world,
            "the message's run to settle",
            ({ run }) => Option.isSome(run.endedAt) && run.activity === "idle"
          );
          yield* slotFreed(world);

          expect({
            before,
            delivered,
            read: world.childRead[0],
          }).toStrictEqual({
            before: {
              holds: true,
              child: Option.some({
                activity: "preparing",
                ran: false,
                stopRequested: stops,
              }),
            },
            delivered: "started",
            read: ["Message after."],
          });
        }).pipe(Effect.scoped),
      ORDER_LIMIT
    );
  });

  it.live(
    "does not take one for dead that a restart read as preparing just before its launch ended, and stops its brief's run",
    () =>
      Effect.gen(function* () {
        const world = yield* parentWorld();
        const opened = yield* makeHold;
        const run = held();

        yield* childAnswers(world, [run.response]);
        yield* onceOpened(world, opened.pass);
        yield* spawnChild(world);
        yield* opened.reached;

        const restart = yield* sendHeldAfterItsReads(
          world,
          sendRequest("restart", { mode: "restart" })
        );

        yield* opened.release;
        yield* run.started;
        yield* working(world);
        yield* launchEnded(world);

        const restarted = yield* restart.answer;

        yield* run.release;
        yield* resting(world);

        expect({
          restarted,
          read: readOf(world, [BRIEF, "Message restart."]),
        }).toStrictEqual({
          restarted: "restarted",
          read: [BRIEF, "Message restart."],
        });
      }).pipe(Effect.scoped),
    ORDER_LIMIT
  );

  it.live(
    "starts the message of a restart whose stop landed before the launch died",
    () =>
      Effect.gen(function* () {
        const world = yield* parentWorld();
        const opened = yield* makeHold;
        const { carriedOut } = yield* stopCarriedOut(world);

        yield* onceOpened(
          world,
          Effect.andThen(
            opened.pass,
            Effect.die("the launch broke once it opened")
          )
        );
        yield* spawnChild(world);
        yield* opened.reached;

        const restart = yield* Effect.forkChild(
          answer(world, sendRequest("restart", { mode: "restart" }))
        );

        yield* carriedOut;
        yield* opened.release;

        const restarted = yield* Fiber.join(restart);

        yield* recorded(
          world,
          "the restart's run to settle",
          ({ run }) => Option.isSome(run.endedAt) && run.activity === "idle"
        );
        yield* slotFreed(world);

        expect({ restarted, read: world.childRead }).toStrictEqual({
          restarted: "restarted",
          read: [["Message restart."]],
        });
      }).pipe(Effect.scoped),
    ORDER_LIMIT
  );
});

describe("a subagent_send to a workflow node", () => {
  const promptNode = Effect.fnUntraced(function* (world: World) {
    yield* world.pi.submitTurn({
      threadId: CHILD,
      requestId: RequestId.make("node:prompt"),
      kind: "follow_up",
      inputKind: "brain",
      text: Option.some(BRIEF),
      attachments: [],
    });
    yield* world.pi.waitForIdle(CHILD);
  });

  it.live(
    "is refused while its launch goes on and no run is recorded, whatever its conversation holds, and reaches it once the launch is over",
    () =>
      Effect.gen(function* () {
        const world = yield* parentWorld();
        const opened = yield* makeHold;

        yield* losingRunRecords(world);
        yield* onceOpened(world, opened.pass);
        yield* launchNode(world);
        yield* opened.reached;
        yield* promptNode(world);

        const early = yield* answer(world, sendRequest("early"));

        yield* opened.release;

        const after = yield* eventually(
          "the node to take a message",
          answer(world, sendRequest("after")),
          (found) => found !== "SubagentsUnavailable: retryable true"
        );

        expect({
          early,
          after,
          run: yield* runOf(world),
        }).toStrictEqual({
          early: "SubagentsUnavailable: retryable true",
          after: "started",
          run: Option.none(),
        });
      }).pipe(Effect.scoped),
    ORDER_LIMIT
  );

  it.live(
    "reaches it once a run is recorded, while its launch is still ending",
    () =>
      Effect.gen(function* () {
        const world = yield* parentWorld();
        const launch = yield* makeHold;

        yield* briefMeets(world, (submit) =>
          Effect.tap(submit, () => launch.pass)
        );
        yield* launchNode(world);
        yield* launch.reached;

        const early = yield* answer(world, sendRequest("early"));

        yield* promptNode(world);
        yield* recorded(
          world,
          "the node to complete its prompt",
          ({ run }) => run.activity === "idle" && Option.isSome(run.endedAt)
        );

        const after = yield* answer(world, sendRequest("after"));

        yield* launch.release;

        expect({ early, after }).toStrictEqual({
          early: "SubagentsUnavailable: retryable true",
          after: "started",
        });
      }).pipe(Effect.scoped),
    ORDER_LIMIT
  );
});

describe("a subagent_send repeated after it was delivered", () => {
  const DELIVERED = [
    sendRequest("plain", { model: Option.some(FAUX_MODEL) }),
    typedRequest("typed", { model: Option.some(FAUX_MODEL) }),
  ];

  const deliveredWorld = Effect.fnUntraced(function* () {
    const world = yield* childWorld();

    yield* everyModelIs(world, { _tag: "Runnable" });
    yield* Effect.forEach(DELIVERED, (request) =>
      sendAndSettle(world, request)
    );

    return world;
  });

  it.live(
    "answers as delivered when its model can no longer run",
    () =>
      Effect.gen(function* () {
        const world = yield* deliveredWorld();

        yield* everyModelIs(world, {
          _tag: "Unavailable",
          reason: "no_credential",
        });

        expect({
          repeated: yield* Effect.forEach(DELIVERED, (request) =>
            answer(world, request)
          ),
          new: yield* answer(
            world,
            sendRequest("new", { model: Option.some(FAUX_MODEL) })
          ),
        }).toStrictEqual({
          repeated: ["started", "started"],
          new: "SubagentModelUnavailable: no_credential",
        });
      }).pipe(Effect.scoped),
    ORDER_LIMIT
  );

  it.live(
    "answers as delivered while the child waits for an answer",
    () =>
      Effect.gen(function* () {
        const world = yield* deliveredWorld();

        yield* world.access.run(
          Effect.gen(function* () {
            const approvals = yield* Approval;

            yield* approvals.send(
              new RequestApproval({
                approvalId: ApprovalId.make("tool.order-question"),
                threadId: CHILD,
                parentThreadId: Option.some(PARENT),
                rootThreadId: PARENT,
                origin: Option.none(),
                route: "parent",
                payload: {
                  _tag: "question",
                  question: DisplayText.make("Which file?"),
                  options: [],
                  reasonFor: [],
                  questions: Option.none(),
                  blocking: true,
                },
              })
            );
          })
        );

        yield* eventually(
          "the child's question to be seen",
          world.ops.inspect({
            callerThreadId: PARENT,
            childThreadId: CHILD,
            includeOutput: false,
          }),
          ({ subagent }) =>
            subagent.questions.length + subagent.approvalsWithUser > 0
        );

        expect({
          repeated: yield* Effect.forEach(DELIVERED, (request) =>
            answer(world, request)
          ),
          new: yield* answer(world, sendRequest("new")),
        }).toStrictEqual({
          repeated: ["started", "started"],
          new: "SubagentAwaitsAnswer",
        });
      }).pipe(Effect.scoped),
    ORDER_LIMIT
  );
});

describe("a subagent_send repeated after its first attempt was cut off", () => {
  it.live(
    "asks nothing of the child when it was cut off before its message was admitted, and starts one typed run when repeated",
    () =>
      Effect.gen(function* () {
        const world = yield* childWorld();
        const typedRun = held();
        const cut = yield* makeHold;
        const request = typedRequest("typed");

        yield* setRequest(world, ACCEPTED);
        yield* childAnswers(world, [typedRun.response]);
        const cutOff = yield* intercept(world.pi, () => ({
          submitTurn: () => Effect.andThen(cut.pass, Effect.never),
          submitAsBrain: () => Effect.andThen(cut.pass, Effect.never),
        }));

        const first = yield* Effect.forkChild(answer(world, request));

        yield* cut.reached;
        yield* Fiber.interrupt(first);

        const afterCut = yield* requestOf(world);

        yield* cutOff.restore;

        const repeated = yield* answer(world, request);

        yield* typedRun.started;
        yield* working(world);

        const asked = yield* requestOf(world);
        const again = yield* answer(world, request);

        yield* typedRun.release;
        yield* resting(world);

        expect({
          afterCut,
          repeated,
          asked,
          again,
          read: readOf(world, ["Message typed."]),
        }).toStrictEqual({
          afterCut: ACCEPTED,
          repeated: "started",
          asked: freshRequest(Option.some(COUNT_SCHEMA)),
          again: "started",
          read: ["Message typed."],
        });
      }).pipe(Effect.scoped),
    ORDER_LIMIT
  );

  it.live(
    "gives both copies of one typed message the same answer when they overlap, and starts one run",
    () =>
      Effect.gen(function* () {
        const world = yield* childWorld();
        const typedRun = held();
        const request = typedRequest("typed");

        yield* childAnswers(world, [typedRun.response]);

        const admission = yield* holdAdmission(world, request.requestId);
        const overtaken = yield* Effect.forkChild(answer(world, request));

        yield* admission.reached;
        yield* admission.restore;

        const first = yield* answer(world, request);

        yield* typedRun.started;

        yield* admission.release;

        const second = yield* Fiber.join(overtaken);
        const asked = yield* requestOf(world);

        yield* typedRun.release;
        yield* resting(world);

        expect({
          first,
          second,
          asked,
          read: readOf(world, ["Message typed."]),
        }).toStrictEqual({
          first: "started",
          second: "started",
          asked: freshRequest(Option.some(COUNT_SCHEMA)),
          read: ["Message typed."],
        });
      }).pipe(Effect.scoped),
    ORDER_LIMIT
  );

  it.live(
    "leaves a later run's accepted result alone and takes no slot when an earlier message is repeated",
    () =>
      Effect.gen(function* () {
        const world = yield* childWorld();

        for (const request of [sendRequest("plain"), typedRequest("typed")]) {
          yield* world.ops.send(request);
          yield* resting(world);
        }

        yield* slotFreed(world);
        yield* setRequest(world, ACCEPTED);
        yield* childAnswers(world, []);

        const repeated = yield* Effect.forEach(
          [sendRequest("plain"), typedRequest("typed")],
          (request) => answer(world, request)
        );

        expect({
          repeated,
          asked: yield* requestOf(world),
          ran: world.childRead,
          holds: yield* holdsSlot(world),
        }).toStrictEqual({
          repeated: ["started", "started"],
          asked: ACCEPTED,
          ran: [],
          holds: false,
        });
      }).pipe(Effect.scoped),
    ORDER_LIMIT
  );
});
