import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { AddProject, Project } from "@cairn/domain/aggregates/Project";
import {
  RecordRunState,
  RequestLaunch,
  Thread,
} from "@cairn/domain/aggregates/Thread";
import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import { asSystem } from "@cairn/domain/AsSystem";
import { ProjectId, RunId, ThreadId } from "@cairn/domain/Ids";
import { RequestId } from "@cairn/domain/Ports";
import { BriefText, NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import { ROLE_SECTION } from "@cairn/harness/context/RolePrompt";
import { durable } from "@cairn/harness/pi/Durable";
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
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  getCurrentSystemMessage,
} from "@earendil-works/pi-ai";
import type { AssistantMessage, FauxResponseStep } from "@earendil-works/pi-ai";
import { describe, expect, it } from "@effect/vitest";
import {
  Context,
  DateTime,
  Effect,
  Equal,
  Exit,
  Layer,
  MutableRef,
  Option,
  Predicate,
} from "effect";
import type { Schema } from "effect";

import { brainServer } from "../src/BrainServer.ts";
import { DomainAccess } from "../src/model/DomainAccess.ts";
import { SubagentOperationsLive } from "../src/rim/SubagentOperationsLive.ts";
import { eventually, FAUX_MODEL } from "./EndToEndKit.ts";
import { tempDir, testConfigInput, testLimit } from "./TestKit.ts";

const REPLAY_LIMIT = testLimit(120_000);

const PROJECT = ProjectId.make("p-replay");

const PARENT = ThreadId.make("t-replay-parent");

const CHILD = ThreadId.make("subagent-replay-child");

const PARENT_RUN = RunId.make("run-replay-parent");

const ROUTED_ANSWERS = 80;

interface World {
  readonly access: DomainAccess["Service"];
  readonly pi: PiHarness["Service"];
  readonly childSteps: Array<FauxResponseStep>;
  readonly childRequests: MutableRef.MutableRef<number>;
  readonly ops: SubagentOperations["Service"];
}

const textTurn = (text: string): AssistantMessage =>
  fauxAssistantMessage([fauxText(text)]);

const routed =
  ({
    childSteps,
    childRequests,
  }: Pick<World, "childSteps" | "childRequests">): FauxResponseStep =>
  async (context, options, state, model) => {
    const role =
      getCurrentSystemMessage(context.messages)?.sections?.[ROLE_SECTION] ?? "";

    if (!role.includes("You are a subagent in Cairn")) {
      return textTurn("ok");
    }

    MutableRef.increment(childRequests);

    const step = childSteps.shift() ?? textTurn("ok");

    return Predicate.isFunction(step)
      ? await step(context, options, state, model)
      : step;
  };

const held = () => {
  const started = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  const aborted = Promise.withResolvers<boolean>();
  const response: FauxResponseStep = async (_context, options) => {
    started.resolve(undefined);

    const signal = Option.fromUndefinedOr(options?.signal);
    const stopped = Option.match(signal, {
      onNone: () => [],
      onSome: (found) => [
        (async () => {
          await once(found, "abort");
          aborted.resolve(true);
        })(),
      ],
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
      aborted.resolve(false);
    }),
    aborted: Effect.promise(async () => await aborted.promise),
  };
};

const boot = Effect.fnUntraced(function* () {
  const dir = yield* tempDir("cairn-subagent-replay-");
  const faux = fauxProvider({});
  const models = createModels();
  const childSteps: Array<FauxResponseStep> = [];
  const childRequests = MutableRef.make(0);

  models.setProvider(faux.provider);
  faux.setResponses(
    Array.from({ length: ROUTED_ANSWERS }, () =>
      routed({ childSteps, childRequests })
    )
  );

  const context = yield* Layer.build(
    brainServer({
      config: Option.some(testConfigInput(path.join(dir, "brain"))),
      domainStore: "memory",
      harnessStore: "memory",
      harnessModels: Option.some(HarnessModels.layerStatic(models)),
      bridge: false,
      agentDir: Option.none(),
    })
  );
  const ops = yield* Layer.build(
    SubagentOperationsLive.pipe(Layer.provide(Layer.succeedContext(context)))
  ).pipe(Effect.map(Context.get(SubagentOperations)));
  const root = path.join(dir, "project");

  mkdirSync(root, { recursive: true });
  writeFileSync(path.join(root, "README"), "hello\n");

  return {
    world: {
      access: Context.get(context, DomainAccess),
      pi: Context.get(context, PiHarness),
      childSteps,
      childRequests,
      ops,
    } satisfies World,
    root,
  };
});

const childAnswers = (world: World, steps: ReadonlyArray<FauxResponseStep>) =>
  Effect.sync(() => {
    world.childSteps.splice(0, world.childSteps.length, ...steps);
    MutableRef.set(world.childRequests, 0);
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

const activityIs = (world: World, threadId: ThreadId, working: boolean) =>
  eventually(
    `${threadId} to be ${working ? "working" : "resting"}`,
    threadOf(world, threadId),
    (thread) =>
      Option.exists(
        thread,
        (found) =>
          (found.run.activity === "working" ||
            found.run.activity === "preparing") === working
      )
  );

const runIdOf = (world: World, threadId: ThreadId) =>
  threadOf(world, threadId).pipe(
    Effect.map(Option.flatMap((thread) => thread.run.runId))
  );

const completesRunAfter = (
  world: World,
  threadId: ThreadId,
  earlier: Option.Option<RunId>
) =>
  eventually(
    `${threadId} to complete ${Option.match(earlier, {
      onNone: () => "its first run",
      onSome: (runId) => `a run after ${runId}`,
    })}`,
    threadOf(world, threadId),
    Option.exists(
      ({ run }) =>
        run.activity === "idle" &&
        Option.isSome(run.endedAt) &&
        !Equal.equals(run.runId, earlier)
    )
  );

const childWorld = Effect.fnUntraced(function* () {
  const { world, root } = yield* boot();

  yield* world.access.run(
    Effect.gen(function* () {
      const projects = yield* Project;
      const threads = yield* Thread;
      const at = yield* DateTime.now;

      yield* projects
        .send(
          new AddProject({
            projectId: PROJECT,
            title: Title.make("Replay"),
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
          runId: PARENT_RUN,
          report: { _tag: "Started", at },
        })
      );
    })
  );
  yield* childAnswers(world, [textTurn("The child is done.")]);
  yield* world.ops.spawn({
    parentThreadId: PARENT,
    childThreadId: CHILD,
    commandId: RequestId.make(`subagent-spawn:${CHILD}`),
    title: Title.make("Look around"),
    task: BriefText.make("Read README and say what it holds."),
    model: Option.none(),
    workspace: "project",
    place: Option.none(),
    mode: Option.none(),
    budget: Option.none(),
    doneWhen: Option.none(),
  });
  yield* eventually(
    "the child to open in the harness",
    world.pi.conversationOf(CHILD).pipe(Effect.option),
    Option.isSome
  );
  yield* completesRunAfter(world, CHILD, Option.none());
  yield* world.pi.waitForIdle(CHILD);
  yield* completesRunAfter(world, PARENT, Option.some(PARENT_RUN));
  yield* world.pi.waitForIdle(PARENT);

  return world;
});

const sendRequest = (
  key: string,
  overrides: Partial<SendToSubagentRequest>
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

const deliveryOf = <E>(
  exit: Exit.Exit<{ readonly delivery: string }, E>
): string =>
  Exit.match(exit, {
    onSuccess: (sent) => sent.delivery,
    onFailure: () => "refused",
  });

describe("a replayed subagent_send", () => {
  it.live(
    "answers restarted for a restart already made, and leaves the restarted run working",
    () =>
      Effect.gen(function* () {
        const world = yield* childWorld();
        const first = held();
        const restarted = held();

        yield* childAnswers(world, [first.response, restarted.response]);
        yield* world.ops.send(sendRequest("first", {}));
        yield* first.started;
        yield* activityIs(world, CHILD, true);

        const restart = sendRequest("restart", { mode: "restart" });
        const sent = yield* world.ops.send(restart);

        yield* restarted.started;
        yield* activityIs(world, CHILD, true);

        const replayed = yield* Effect.exit(world.ops.send(restart));
        const working = yield* threadOf(world, CHILD);

        yield* restarted.release;

        const abortedRestart = yield* restarted.aborted;

        yield* world.pi.waitForIdle(CHILD);
        yield* activityIs(world, CHILD, false);

        expect({
          sent: sent.delivery,
          replayed: deliveryOf(replayed),
          stillWorking: Option.exists(
            working,
            (thread) => thread.run.activity === "working"
          ),
          abortedRestart,
          childRequests: MutableRef.get(world.childRequests),
        }).toStrictEqual({
          sent: "restarted",
          replayed: "restarted",
          stillWorking: true,
          abortedRestart: false,
          childRequests: 2,
        });
      }).pipe(Effect.scoped),
    REPLAY_LIMIT
  );

  it.live(
    "answers started for a fresh-context message already sent, while the child works on it",
    () =>
      Effect.gen(function* () {
        const world = yield* childWorld();
        const fresh = held();

        yield* childAnswers(world, [fresh.response]);

        const request = sendRequest("fresh", { freshContext: true });
        const sent = yield* world.ops.send(request);

        yield* fresh.started;
        yield* activityIs(world, CHILD, true);

        const replayed = yield* Effect.exit(world.ops.send(request));

        yield* fresh.release;
        yield* world.pi.waitForIdle(CHILD);
        yield* activityIs(world, CHILD, false);

        expect({
          sent: sent.delivery,
          replayed: deliveryOf(replayed),
          childRequests: MutableRef.get(world.childRequests),
        }).toStrictEqual({
          sent: "started",
          replayed: "started",
          childRequests: 1,
        });
      }).pipe(Effect.scoped),
    REPLAY_LIMIT
  );
});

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

const OWED: ResultRequest = {
  schema: Option.some(OTHER_SCHEMA),
  calls: 1,
  nudgeCounted: false,
  accepted: false,
};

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

const refusalOf = <A, E>(exit: Exit.Exit<A, E>): string =>
  Exit.match(exit, {
    onSuccess: () => "sent",
    onFailure: (cause) => {
      const failure = cause.reasons.find((reason) => reason._tag === "Fail");

      return Predicate.isObject(failure) &&
        "error" in failure &&
        Predicate.isObject(failure.error) &&
        "reason" in failure.error
        ? String(failure.error.reason)
        : "no reason";
    },
  });

describe("output_schema on a subagent_send", () => {
  it.live(
    "asks the run a send starts for a typed result, and a send without one leaves the next run owing none",
    () =>
      Effect.gen(function* () {
        const world = yield* childWorld();
        const typedRun = held();

        yield* setRequest(world, OWED);
        yield* childAnswers(world, [typedRun.response]);
        yield* world.ops.send(
          sendRequest("typed", { outputSchema: Option.some(COUNT_SCHEMA) })
        );
        yield* typedRun.started;
        yield* activityIs(world, CHILD, true);

        const asked = yield* requestOf(world);

        yield* typedRun.release;
        yield* activityIs(world, CHILD, false);
        yield* world.pi.waitForIdle(CHILD);

        const typedRunId = yield* runIdOf(world, CHILD);

        yield* world.ops.send(sendRequest("untyped", {}));

        const cleared = yield* requestOf(world);

        yield* completesRunAfter(world, CHILD, typedRunId);

        expect({ asked, cleared: cleared.schema }).toStrictEqual({
          asked: freshRequest(Option.some(COUNT_SCHEMA)),
          cleared: Option.none(),
        });
      }).pipe(Effect.scoped),
    REPLAY_LIMIT
  );

  it.live(
    "keeps what a working run owes through a steer and a follow-up, and takes a new schema only with a restart",
    () =>
      Effect.gen(function* () {
        const world = yield* childWorld();
        const working = held();

        yield* childAnswers(world, [working.response]);
        yield* world.ops.send(sendRequest("first", {}));
        yield* working.started;
        yield* activityIs(world, CHILD, true);
        yield* setRequest(world, OWED);

        const steered = yield* Effect.exit(
          world.ops.send(sendRequest("steer", { mode: "steer" }))
        );
        const queued = yield* Effect.exit(
          world.ops.send(sendRequest("queued", {}))
        );
        const typed = yield* Effect.exit(
          world.ops.send(
            sendRequest("typed", { outputSchema: Option.some(COUNT_SCHEMA) })
          )
        );
        const typedSteer = yield* Effect.exit(
          world.ops.send(
            sendRequest("typed-steer", {
              mode: "steer",
              outputSchema: Option.some(COUNT_SCHEMA),
            })
          )
        );
        const kept = yield* requestOf(world);

        yield* working.release;
        yield* activityIs(world, CHILD, false);

        expect({
          steered: deliveryOf(steered),
          queued: deliveryOf(queued),
          typed: refusalOf(typed),
          typedSteer: refusalOf(typedSteer),
          kept,
        }).toStrictEqual({
          steered: "steered",
          queued: "queued",
          typed: "output_schema",
          typedSteer: "output_schema",
          kept: OWED,
        });
      }).pipe(Effect.scoped),
    REPLAY_LIMIT
  );
});
