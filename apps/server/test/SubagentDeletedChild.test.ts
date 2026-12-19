import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { AddProject, Project } from "@cairn/domain/aggregates/Project";
import {
  DeleteChildThread,
  RecordRunState,
  RequestLaunch,
  Thread,
} from "@cairn/domain/aggregates/Thread";
import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import { asSystem } from "@cairn/domain/AsSystem";
import { ProjectId, RunId, ThreadId } from "@cairn/domain/Ids";
import { RequestId } from "@cairn/domain/Ports";
import { BriefText, NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import { HarnessModels } from "@cairn/harness/pi/HarnessModels";
import { PiHarness } from "@cairn/harness/pi/PiHarness";
import { SubagentOperations } from "@cairn/harness/tools/SubagentTools";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
} from "@earendil-works/pi-ai";
import type {
  AssistantMessage,
  FauxProviderHandle,
  FauxResponseStep,
} from "@earendil-works/pi-ai";
import { describe, expect, it } from "@effect/vitest";
import { Cause, Context, DateTime, Effect, Exit, Layer, Option } from "effect";

import { brainServer } from "../src/BrainServer.ts";
import { DomainAccess } from "../src/model/DomainAccess.ts";
import { SubagentOperationsLive } from "../src/rim/SubagentOperationsLive.ts";
import { eventually, FAUX_MODEL } from "./EndToEndKit.ts";
import { tempDir, testConfigInput, testLimit } from "./TestKit.ts";

const DELETED_LIMIT = testLimit(120_000);

const PROJECT = ProjectId.make("p-deleted");

const PARENT = ThreadId.make("t-deleted-parent");

const CHILD = ThreadId.make("subagent-deleted-child");

interface World {
  readonly access: DomainAccess["Service"];
  readonly pi: PiHarness["Service"];
  readonly faux: FauxProviderHandle;
  readonly ops: SubagentOperations["Service"];
}

const textTurn = (text: string): AssistantMessage =>
  fauxAssistantMessage([fauxText(text)]);

const plenty = (
  first: ReadonlyArray<FauxResponseStep>
): ReadonlyArray<FauxResponseStep> => [
  ...first,
  ...Array.from({ length: 40 }, () => textTurn("ok")),
];

const boot = Effect.fnUntraced(function* () {
  const dir = yield* tempDir("cairn-subagent-deleted-");
  const faux = fauxProvider({});
  const models = createModels();

  models.setProvider(faux.provider);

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
      faux,
      ops,
    } satisfies World,
    root,
  };
});

const respond = (world: World, responses: ReadonlyArray<FauxResponseStep>) =>
  Effect.sync(() => {
    world.faux.setResponses([...responses]);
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
            title: Title.make("Deleted"),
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
          runId: RunId.make("run-deleted-parent"),
          report: { _tag: "Started", at },
        })
      );
    })
  );
  yield* respond(world, plenty([textTurn("The child is done.")]));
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
  yield* eventually(
    "the child to answer its task",
    world.pi.readEntries(CHILD),
    (entries) => JSON.stringify(entries).includes("The child is done.")
  );
  yield* activityIs(world, CHILD, false);
  yield* world.pi.waitForIdle(CHILD);
  yield* world.pi.waitForIdle(PARENT);

  return world;
});

const MESSAGE = BriefText.make("Count the beans again.");

const refusalOf = <A, E extends { readonly _tag: string }>(
  exit: Exit.Exit<A, E>
): string =>
  Exit.match(exit, {
    onSuccess: () => "answered",
    onFailure: (cause) =>
      Option.match(Cause.findErrorOption(cause), {
        onNone: () => "died",
        onSome: (error) => error._tag,
      }),
  });

describe("a deleted subagent", () => {
  it.live(
    "is not found by subagent_send, status, stop or queue, and no run starts in it",
    () =>
      Effect.gen(function* () {
        const world = yield* childWorld();

        yield* world.access.run(
          Effect.gen(function* () {
            const threads = yield* Thread;

            yield* threads.send(new DeleteChildThread({ threadId: CHILD }));
          })
        );

        const sent = yield* Effect.exit(
          world.ops.send({
            callerThreadId: PARENT,
            childThreadId: CHILD,
            requestId: RequestId.make("subagent-send:deleted"),
            message: MESSAGE,
            mode: "follow_up",
            freshContext: false,
            model: Option.none(),
            outputSchema: Option.none(),
          })
        );
        const inspected = yield* Effect.exit(
          world.ops.inspect({
            callerThreadId: PARENT,
            childThreadId: CHILD,
            includeOutput: true,
          })
        );
        const stopped = yield* Effect.exit(
          world.ops.stop({
            callerThreadId: PARENT,
            childThreadId: CHILD,
            commandId: RequestId.make("subagent-stop:deleted"),
            reason: Option.none(),
          })
        );
        const queued = yield* Effect.exit(
          world.ops.queue({
            callerThreadId: PARENT,
            childThreadId: CHILD,
            command: { _tag: "List" },
          })
        );
        const entries = yield* world.pi.readEntries(CHILD);

        expect({
          sent: refusalOf(sent),
          inspected: refusalOf(inspected),
          stopped: refusalOf(stopped),
          queued: refusalOf(queued),
          reached: JSON.stringify(entries).includes(MESSAGE),
          activity: Option.map(
            yield* threadOf(world, CHILD),
            (thread) => thread.run.activity
          ),
        }).toStrictEqual({
          sent: "SubagentNotFound",
          inspected: "SubagentNotFound",
          stopped: "SubagentNotFound",
          queued: "SubagentNotFound",
          reached: false,
          activity: Option.some("idle"),
        });
      }).pipe(Effect.scoped),
    DELETED_LIMIT
  );
});
