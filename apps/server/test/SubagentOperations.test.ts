import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { Approval, RequestApproval } from "@cairn/domain/aggregates/Approval";
import {
  Capacity,
  ConfigureCapacity,
  ReserveSlot,
} from "@cairn/domain/aggregates/Capacity";
import { AddProject, Project } from "@cairn/domain/aggregates/Project";
import {
  ConnectProvider,
  ProviderAccount,
  RecordProbe,
} from "@cairn/domain/aggregates/ProviderAccount";
import { Settings, SetFavoriteModel } from "@cairn/domain/aggregates/Settings";
import {
  ArchiveThread,
  RecordRunState,
  RequestLaunch,
  RequestStop,
  SetPermissions,
  Thread,
  UnarchiveThread,
} from "@cairn/domain/aggregates/Thread";
import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import { asSystem } from "@cairn/domain/AsSystem";
import {
  AccountId,
  ApprovalId,
  BRAIN_KEY,
  ProjectId,
  RunId,
  ThreadId,
} from "@cairn/domain/Ids";
import { RequestId } from "@cairn/domain/Ports";
import { SUBAGENT_SPAWN_TOOL } from "@cairn/domain/SubagentTools";
import {
  BriefText,
  DisplayText,
  DoneWhenCommand,
  ModelSpec,
  NO_LIMIT_BUDGET,
  Title,
} from "@cairn/domain/Types";
import type { LocalWorkspace, PermissionMode } from "@cairn/domain/Types";
import { SettingsView } from "@cairn/domain/views/SettingsView";
import { durable } from "@cairn/harness/pi/Durable";
import { HarnessModels } from "@cairn/harness/pi/HarnessModels";
import { PiHarness, ThreadNotOpen } from "@cairn/harness/pi/PiHarness";
import { readThreadBinding, ThreadDoc } from "@cairn/harness/pi/ThreadDoc";
import { PROJECT_WORK_TOOLS } from "@cairn/harness/tools/RoleGate";
import { SubagentOperations } from "@cairn/harness/tools/SubagentTools";
import type { SpawnSubagentRequest } from "@cairn/harness/tools/SubagentTools";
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
import { AgentDoc } from "@earendil-works/pi-durable";
import { describe, expect, it } from "@effect/vitest";
import {
  Context,
  DateTime,
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Predicate,
} from "effect";

import { brainServer } from "../src/BrainServer.ts";
import { SCRATCH_PROJECT_ID } from "../src/model/BootSeed.ts";
import { DomainAccess } from "../src/model/DomainAccess.ts";
import {
  rebindThreadRoles,
  RUN_CATCH_UP,
  SubagentOperationsLive,
} from "../src/rim/SubagentOperationsLive.ts";
import { eventually, FAUX_MODEL, toolTurn } from "./EndToEndKit.ts";
import { tempDir, testConfigInput, testLimit } from "./TestKit.ts";

const OPS_LIMIT = testLimit(120_000);

const PROJECT = ProjectId.make("p-ops");

const PARENT = ThreadId.make("t-ops-parent");

const OTHER = ThreadId.make("t-ops-other");

const CHILD = ThreadId.make("subagent-ops-child");

const CHILD_ANSWER = "The child is done.";

const projectCheckout: LocalWorkspace = {
  _tag: "ProjectCheckout",
  branch: Option.none(),
  path: Option.none(),
};

interface World {
  readonly dir: string;
  readonly context: Context.Context<DomainAccess | PiHarness>;
  readonly access: DomainAccess["Service"];
  readonly pi: PiHarness["Service"];
  readonly faux: FauxProviderHandle;
  readonly ops: SubagentOperations["Service"];
}

const textTurn = (text: string): AssistantMessage =>
  fauxAssistantMessage([fauxText(text)]);

const plenty = (
  first: ReadonlyArray<FauxResponseStep> = []
): ReadonlyArray<FauxResponseStep> => [
  ...first,
  ...Array.from({ length: 40 }, () => textTurn("ok")),
];

const boot = Effect.fnUntraced(function* () {
  const dir = yield* tempDir("cairn-subagent-ops-");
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

  return {
    dir,
    context,
    access: Context.get(context, DomainAccess),
    pi: Context.get(context, PiHarness),
    faux,
    ops,
  } satisfies World;
});

const respond = (world: World, responses: ReadonlyArray<FauxResponseStep>) =>
  Effect.sync(() => {
    world.faux.setResponses([...responses]);
  });

const git = (cwd: string, ...args: ReadonlyArray<string>): string =>
  execFileSync("git", [...args], {
    cwd,
    encoding: "utf-8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.invalid",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.invalid",
    },
  });

const folder = (world: World, name: string): string => {
  const root = path.join(world.dir, name);

  mkdirSync(root, { recursive: true });
  writeFileSync(path.join(root, "README"), "hello\n");

  return root;
};

const gitRepo = (world: World, name: string): string => {
  const root = folder(world, name);

  git(root, "init", "--quiet", "--initial-branch", "main");
  git(root, "add", "README");
  git(root, "commit", "--quiet", "-m", "first");

  return root;
};

const addProject = (world: World, projectId: ProjectId, root: string) =>
  world.access.run(
    Effect.gen(function* () {
      const projects = yield* Project;

      yield* projects
        .send(
          new AddProject({
            projectId,
            title: Title.make(`Project ${projectId}`),
            root,
            isScratch: false,
          })
        )
        .pipe(asSystem("test"));
    })
  );

interface LaunchOptions {
  readonly projectId?: ProjectId;
  readonly workspace?: LocalWorkspace;
  readonly mode?: PermissionMode;
}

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

const opened = (world: World, threadId: ThreadId) =>
  eventually(
    `${threadId} to open in the harness`,
    world.pi.conversationOf(threadId).pipe(Effect.option),
    Option.isSome
  );

const launchTopLevel = Effect.fnUntraced(function* (
  world: World,
  threadId: ThreadId,
  options: LaunchOptions = {}
) {
  const mode = options.mode ?? "full-access";

  yield* world.access.run(
    Effect.gen(function* () {
      const threads = yield* Thread;

      yield* threads
        .send(
          new RequestLaunch({
            threadId,
            projectId: options.projectId ?? PROJECT,
            lineage: Option.none(),
            launch: {
              title: Option.some(Title.make(`Thread ${threadId}`)),
              model: Option.some(FAUX_MODEL),
              workspace: options.workspace ?? projectCheckout,
              modeCeiling: mode,
              permissions: { mode, allow: [] },
              budget: NO_LIMIT_BUDGET,
            },
            initialPrompt: Option.none(),
            doneWhen: Option.none(),
          })
        )
        .pipe(asSystem("test"));
    })
  );
  yield* opened(world, threadId);
  yield* eventually(
    `${threadId} to rest after its launch`,
    threadOf(world, threadId),
    (thread) =>
      Option.exists(
        thread,
        (found) => found.launched && found.run.activity === "idle"
      )
  );
});

let runCounter = 0;

const markWorking = (world: World, threadId: ThreadId) =>
  world.access.run(
    Effect.gen(function* () {
      const threads = yield* Thread;
      const at = yield* DateTime.now;

      runCounter += 1;

      yield* threads.send(
        new RecordRunState({
          threadId,
          runId: RunId.make(`run-test-${String(runCounter)}`),
          report: { _tag: "Started", at },
        })
      );
    })
  );

const spawnRequest = (
  overrides: Partial<SpawnSubagentRequest> = {}
): SpawnSubagentRequest => {
  const childThreadId = overrides.childThreadId ?? CHILD;

  return {
    parentThreadId: PARENT,
    childThreadId,
    commandId: RequestId.make(`subagent-spawn:${childThreadId}`),
    title: Title.make("Look around"),
    task: BriefText.make("Read README and say what it holds."),
    model: Option.none(),
    workspace: "project",
    place: Option.none(),
    mode: Option.none(),
    budget: Option.none(),
    doneWhen: Option.none(),
    ...overrides,
  };
};

const capacitySlots = (world: World) =>
  world.access.run(
    Effect.gen(function* () {
      const capacity = yield* Capacity;

      return (yield* capacity.get(BRAIN_KEY)).slots;
    })
  );

const resting = (world: World, threadId: ThreadId) =>
  Effect.gen(function* () {
    yield* eventually(
      `${threadId} to rest`,
      threadOf(world, threadId),
      (thread) =>
        Option.exists(
          thread,
          (found) =>
            found.run.activity !== "working" &&
            found.run.activity !== "preparing"
        )
    );
    yield* eventually(
      `${threadId}'s slot to be free`,
      capacitySlots(world),
      (slots) => !slots.includes(threadId)
    );
    yield* world.pi.waitForIdle(threadId);
  });

const projectWorld = Effect.fnUntraced(function* () {
  const world = yield* boot();

  yield* addProject(world, PROJECT, folder(world, "project"));
  yield* launchTopLevel(world, PARENT);
  yield* launchTopLevel(world, OTHER);

  return world;
});

const settledChildWorld = Effect.fnUntraced(function* () {
  const world = yield* projectWorld();

  yield* respond(world, plenty([textTurn(CHILD_ANSWER)]));
  yield* markWorking(world, PARENT);
  yield* world.ops.spawn(spawnRequest());
  yield* opened(world, CHILD);
  yield* resting(world, CHILD);
  yield* world.pi.waitForIdle(PARENT);

  return world;
});

const failureOf = <A, E>(exit: Exit.Exit<A, E>): unknown =>
  Exit.isFailure(exit)
    ? exit.cause.reasons.find((reason) => reason._tag === "Fail")
    : undefined;

const tagOf = <A, E>(exit: Exit.Exit<A, E>): string | undefined => {
  const failure = failureOf(exit);

  return Predicate.isObject(failure) &&
    "error" in failure &&
    Predicate.isObject(failure.error) &&
    "_tag" in failure.error
    ? String(failure.error._tag)
    : undefined;
};

const baseRefOf = (thread: Option.Option<ThreadRecord>) =>
  Option.map(thread, (found) =>
    found.workspace._tag === "GitWorktree"
      ? found.workspace.baseRef
      : found.workspace._tag
  );

const errorOf = <A, E>(exit: Exit.Exit<A, E>): unknown => {
  const failure = failureOf(exit);

  return Predicate.isObject(failure) && "error" in failure
    ? failure.error
    : undefined;
};

const gate = () => {
  const started = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();

  return {
    response: async () => {
      started.resolve(undefined);
      await release.promise;

      return textTurn("gated answer");
    },
    started: Effect.promise(async () => {
      await started.promise;
    }),
    release: Effect.sync(() => {
      release.resolve(undefined);
    }),
  };
};

const entriesText = (world: World, threadId: ThreadId) =>
  world.pi
    .readEntries(threadId)
    .pipe(Effect.map((entries) => JSON.stringify(entries)));

describe("SubagentOperationsLive.spawn", () => {
  it.live(
    "starts one child on its parent's model, and a repeat with the same ids answers already_started",
    () =>
      Effect.gen(function* () {
        const world = yield* projectWorld();

        yield* respond(world, plenty([textTurn(CHILD_ANSWER)]));
        yield* markWorking(world, PARENT);

        const first = yield* world.ops.spawn(spawnRequest());
        const again = yield* world.ops.spawn(spawnRequest());

        yield* opened(world, CHILD);
        yield* resting(world, CHILD);

        const child = yield* threadOf(world, CHILD);
        const childEntries = yield* entriesText(world, CHILD);
        const listed = yield* eventually(
          "the parent to list its child",
          world.ops.list(PARENT),
          (children) => children.length > 0
        );

        expect({
          first,
          again: again.status,
          lineage: Option.map(child, (thread) => thread.lineage),
          briefs: childEntries.split("Read README and say what it holds.")
            .length,
          listed: listed.map((summary) => summary.threadId),
        }).toStrictEqual({
          first: {
            childThreadId: CHILD,
            title: "Look around",
            model: Option.some(FAUX_MODEL),
            workspaceKind: "ProjectCheckout",
            place: Option.none(),
            handTitle: Option.none(),
            mode: "full-access",
            status: "starting",
          },
          again: "already_started",
          lineage: Option.some(
            Option.some({
              parentThreadId: PARENT,
              rootThreadId: PARENT,
              relation: "subagent",
            })
          ),
          briefs: 2,
          listed: [CHILD],
        });
      }).pipe(Effect.scoped),
    OPS_LIMIT
  );

  it.live(
    "waits for its parent's run to be recorded, then claims the spawn under the same command id",
    () =>
      Effect.gen(function* () {
        const world = yield* projectWorld();

        yield* respond(world, plenty());

        const spawning = yield* Effect.forkChild(
          world.ops.spawn(spawnRequest())
        );

        yield* Effect.sleep("300 millis");
        yield* markWorking(world, PARENT);

        const spawned = yield* Fiber.join(spawning);

        yield* opened(world, CHILD);

        expect(spawned.status).toBe("starting");
      }).pipe(Effect.scoped),
    OPS_LIMIT
  );

  it.live(
    "refuses when a parent's run stays idle, with the domain's reason",
    () =>
      Effect.gen(function* () {
        const world = yield* projectWorld();
        const started = yield* DateTime.now;
        const refused = yield* Effect.exit(world.ops.spawn(spawnRequest()));
        const waited = DateTime.distance(started, yield* DateTime.now);

        expect({
          error: errorOf(refused),
          waited: Duration.isGreaterThanOrEqualTo(waited, RUN_CATCH_UP),
          child: Option.isSome(yield* threadOf(world, CHILD)),
        }).toMatchObject({
          error: { _tag: "CannotSpawnSubagent", reason: "not_working" },
          waited: true,
          child: false,
        });
      }).pipe(Effect.scoped),
    OPS_LIMIT
  );

  it.live(
    "maps every refusal to its error and starts nothing",
    () =>
      Effect.gen(function* () {
        const world = yield* projectWorld();
        const narrow = ThreadId.make("t-ops-narrow");

        yield* launchTopLevel(world, narrow, { mode: "auto" });
        yield* respond(world, plenty());
        yield* markWorking(world, PARENT);
        yield* markWorking(world, narrow);

        const missingParent = yield* Effect.exit(
          world.ops.spawn(
            spawnRequest({ parentThreadId: ThreadId.make("t-ops-nobody") })
          )
        );
        const taken = yield* Effect.exit(
          world.ops.spawn(spawnRequest({ childThreadId: OTHER }))
        );
        const unknownModel = yield* Effect.exit(
          world.ops.spawn(
            spawnRequest({
              model: Option.some(ModelSpec.make("openai/no-such-model")),
            })
          )
        );
        const noRepo = yield* Effect.exit(
          world.ops.spawn(spawnRequest({ workspace: "worktree" }))
        );
        const tooWide = yield* Effect.exit(
          world.ops.spawn(
            spawnRequest({
              parentThreadId: narrow,
              mode: Option.some("full-access"),
            })
          )
        );
        const child = yield* threadOf(world, CHILD);

        expect({
          missingParent: tagOf(missingParent),
          taken: errorOf(taken),
          unknownModel: errorOf(unknownModel),
          noRepo: errorOf(noRepo),
          tooWide: errorOf(tooWide),
          child: Option.isSome(child),
        }).toMatchObject({
          missingParent: "ThreadNotFound",
          taken: { _tag: "ThreadExists", threadId: OTHER },
          unknownModel: {
            _tag: "SubagentModelUnavailable",
            model: "openai/no-such-model",
          },
          noRepo: {
            _tag: "SubagentWorktreeUnavailable",
            reason: "not_a_git_checkout",
          },
          tooWide: {
            _tag: "InvalidModeCeiling",
            reason: "above_ceiling",
            mode: "full-access",
            ceiling: "auto",
          },
          child: false,
        });
      }).pipe(Effect.scoped),
    OPS_LIMIT
  );

  it.live(
    "branches a worktree from the checkout's branch or a detached head's commit, and keeps a scratch thread's child in scratch",
    () =>
      Effect.gen(function* () {
        const world = yield* boot();
        const repo = gitRepo(world, "repo");
        const detached = gitRepo(world, "detached");
        const detachedProject = ProjectId.make("p-ops-detached");
        const detachedParent = ThreadId.make("t-ops-detached");
        const scratchParent = ThreadId.make("t-ops-scratch");

        git(detached, "checkout", "--quiet", "--detach");
        const detachedAt = git(detached, "rev-parse", "HEAD").trim();
        const detachedChild = ThreadId.make("subagent-ops-detached");
        yield* addProject(world, PROJECT, repo);
        yield* addProject(world, detachedProject, detached);
        yield* launchTopLevel(world, PARENT);
        yield* launchTopLevel(world, detachedParent, {
          projectId: detachedProject,
        });
        yield* launchTopLevel(world, scratchParent, {
          projectId: SCRATCH_PROJECT_ID,
          workspace: { _tag: "ScratchDir", path: Option.none() },
        });
        yield* respond(world, plenty());
        yield* markWorking(world, PARENT);
        yield* markWorking(world, detachedParent);
        yield* markWorking(world, scratchParent);

        const worktree = yield* world.ops.spawn(
          spawnRequest({ workspace: "worktree" })
        );
        const headless = yield* world.ops.spawn(
          spawnRequest({
            parentThreadId: detachedParent,
            childThreadId: detachedChild,
            workspace: "worktree",
          })
        );
        const scratchChild = ThreadId.make("subagent-ops-scratch");
        const scratch = yield* world.ops.spawn(
          spawnRequest({
            parentThreadId: scratchParent,
            childThreadId: scratchChild,
            workspace: "worktree",
          })
        );
        const child = yield* threadOf(world, CHILD);
        const headlessChild = yield* threadOf(world, detachedChild);

        expect({
          worktree: worktree.workspaceKind,
          baseRef: baseRefOf(child),
          headless: headless.workspaceKind,
          headlessBaseRef: baseRefOf(headlessChild),
          scratch: scratch.workspaceKind,
        }).toMatchObject({
          worktree: "GitWorktree",
          baseRef: Option.some("main"),
          headless: "GitWorktree",
          headlessBaseRef: Option.some(detachedAt),
          scratch: "ScratchDir",
        });
      }).pipe(Effect.scoped),
    OPS_LIMIT
  );

  it.live(
    "is reached by a thread's own subagent_spawn call during its run",
    () =>
      Effect.gen(function* () {
        const world = yield* projectWorld();

        yield* respond(
          world,
          plenty([
            toolTurn([
              [
                SUBAGENT_SPAWN_TOOL,
                { title: "Read it", task: "Read README and report." },
              ],
            ]),
          ])
        );
        yield* world.pi.submitTurn({
          threadId: PARENT,
          requestId: RequestId.make("req-ops-tool"),
          kind: "follow_up",
          inputKind: "user",
          text: Option.some("Start a subagent to read README."),
          attachments: [],
        });

        const parentEntries = yield* eventually(
          "the spawn's result in the parent",
          entriesText(world, PARENT),
          (text) => text.includes("Started subagent")
        );
        const children = yield* eventually(
          "the parent to list its child",
          world.ops.list(PARENT),
          (listed) => listed.length === 1
        );

        expect({
          started: parentEntries.includes("Started subagent"),
          refused: parentEntries.includes("not working"),
          child: children.map((summary) => summary.model),
        }).toStrictEqual({
          started: true,
          refused: false,
          child: [Option.some(FAUX_MODEL)],
        });
      }).pipe(Effect.scoped),
    OPS_LIMIT
  );
});

describe("SubagentOperationsLive.send", () => {
  it.live(
    "reserves a slot for a follow-up to an idle child, queues behind a working one and steers it as a brain input",
    () =>
      Effect.gen(function* () {
        const world = yield* settledChildWorld();
        const held = gate();

        yield* respond(world, plenty([held.response]));

        const followUp = yield* world.ops.send({
          callerThreadId: PARENT,
          childThreadId: CHILD,
          requestId: RequestId.make("subagent-send:one"),
          message: BriefText.make("Now read it again."),
          mode: "follow_up",
          freshContext: false,
          model: Option.none(),
          outputSchema: Option.none(),
        });

        yield* held.started;

        const slotsWhileWorking = yield* capacitySlots(world);

        yield* eventually(
          "the child's run to be recorded",
          threadOf(world, CHILD),
          (thread) =>
            Option.exists(thread, (found) => found.run.activity === "working")
        );

        const steered = yield* world.ops.send({
          callerThreadId: PARENT,
          childThreadId: CHILD,
          requestId: RequestId.make("subagent-send:two"),
          message: BriefText.make("Look at the second line too."),
          mode: "steer",
          freshContext: false,
          model: Option.none(),
          outputSchema: Option.none(),
        });
        const queued = yield* world.ops.send({
          callerThreadId: PARENT,
          childThreadId: CHILD,
          requestId: RequestId.make("subagent-send:three"),
          message: BriefText.make("Then stop."),
          mode: "follow_up",
          freshContext: false,
          model: Option.none(),
          outputSchema: Option.none(),
        });

        yield* held.release;
        yield* resting(world, CHILD);

        const steerIdle = yield* world.ops.send({
          callerThreadId: PARENT,
          childThreadId: CHILD,
          requestId: RequestId.make("subagent-send:four"),
          message: BriefText.make("One more look."),
          mode: "steer",
          freshContext: false,
          model: Option.none(),
          outputSchema: Option.none(),
        });

        yield* resting(world, CHILD);

        const childEntries = yield* world.pi.readEntries(CHILD);
        const userInputs = childEntries.filter(
          (entry) => entry.kind === "cairn.user"
        ).length;
        const text = JSON.stringify(childEntries);

        expect({
          deliveries: [followUp, steered, queued, steerIdle].map(
            (sent) => sent.delivery
          ),
          heldSlot: slotsWhileWorking.includes(CHILD),
          slotsAfter: (yield* capacitySlots(world)).includes(CHILD),
          seen: [
            "Now read it again.",
            "Look at the second line too.",
            "Then stop.",
            "One more look.",
          ].map((message) => text.includes(message)),
          userInputs,
        }).toStrictEqual({
          deliveries: ["started", "steered", "queued", "started"],
          heldSlot: true,
          slotsAfter: false,
          seen: [true, true, true, true],
          userInputs: 0,
        });
      }).pipe(Effect.scoped),
    OPS_LIMIT
  );

  it.live(
    "refuses a stranger's child, an unknown thread, a full brain and an archived child",
    () =>
      Effect.gen(function* () {
        const world = yield* settledChildWorld();
        const message = BriefText.make("Hello?");
        const sendAs = (
          callerThreadId: ThreadId,
          childThreadId: ThreadId,
          key: string
        ) =>
          Effect.exit(
            world.ops.send({
              callerThreadId,
              childThreadId,
              requestId: RequestId.make(`subagent-send:${key}`),
              message,
              mode: "follow_up",
              freshContext: false,
              model: Option.none(),
              outputSchema: Option.none(),
            })
          );

        const stranger = yield* sendAs(OTHER, CHILD, "stranger");
        const unknown = yield* sendAs(
          PARENT,
          ThreadId.make("subagent-ops-nobody"),
          "unknown"
        );

        yield* world.access.run(
          Effect.gen(function* () {
            const capacity = yield* Capacity;

            yield* capacity
              .send(new ConfigureCapacity({ maxSlots: 1 }))
              .pipe(asSystem("test"));
            yield* capacity.send(new ReserveSlot({ threadId: OTHER }));
          })
        );

        const full = yield* sendAs(PARENT, CHILD, "full");

        yield* world.access.run(
          Effect.gen(function* () {
            const threads = yield* Thread;

            yield* threads.send(new ArchiveThread({ threadId: CHILD }));
          })
        );

        const archived = yield* sendAs(PARENT, CHILD, "archived");

        expect({
          stranger: errorOf(stranger),
          unknown: errorOf(unknown),
          full: tagOf(full),
          archived: errorOf(archived),
        }).toMatchObject({
          stranger: {
            _tag: "NotYourSubagent",
            threadId: CHILD,
            callerThreadId: OTHER,
          },
          unknown: { _tag: "SubagentNotFound" },
          full: "CapacityFull",
          archived: { _tag: "SubagentArchived", threadId: CHILD },
        });
      }).pipe(Effect.scoped),
    OPS_LIMIT
  );
});

describe("SubagentOperationsLive.list and inspect", () => {
  it.live(
    "lists only the caller's children and inspects one with its final message",
    () =>
      Effect.gen(function* () {
        const world = yield* settledChildWorld();
        const listed = yield* eventually(
          "the child to rest in the parent's list",
          world.ops.list(PARENT),
          (children) =>
            children.length === 1 && children[0]?.activity === "idle"
        );
        const strangers = yield* world.ops.list(OTHER);
        const inspected = yield* world.ops.inspect({
          callerThreadId: PARENT,
          childThreadId: CHILD,
          includeOutput: true,
        });
        const brief = yield* world.ops.inspect({
          callerThreadId: PARENT,
          childThreadId: CHILD,
          includeOutput: false,
        });
        const stranger = yield* Effect.exit(
          world.ops.inspect({
            callerThreadId: OTHER,
            childThreadId: CHILD,
            includeOutput: true,
          })
        );
        const unknown = yield* Effect.exit(
          world.ops.inspect({
            callerThreadId: PARENT,
            childThreadId: ThreadId.make("subagent-ops-nobody"),
            includeOutput: true,
          })
        );

        expect({
          listed,
          strangers,
          output: inspected.output,
          summary: inspected.subagent,
          briefOutput: brief.output,
          stranger: tagOf(stranger),
          unknown: tagOf(unknown),
        }).toStrictEqual({
          listed: [
            {
              threadId: CHILD,
              title: Option.some("Look around"),
              activity: "idle",
              stopRequested: false,
              archived: false,
              model: Option.some(FAUX_MODEL),
              workspace: {
                ...projectCheckout,
                path: Option.some(path.join(world.dir, "project")),
              },
              questions: [],
              approvalsWithUser: 0,
              onHand: Option.none(),
            },
          ],
          strangers: [],
          output: Option.some({ text: CHILD_ANSWER, from: "last_message" }),
          summary: listed[0],
          briefOutput: Option.none(),
          stranger: "NotYourSubagent",
          unknown: "SubagentNotFound",
        });
      }).pipe(Effect.scoped),
    OPS_LIMIT
  );
});

describe("SubagentOperationsLive.stop", () => {
  it.live(
    "answers an idle child as already stopped, stops a working one, and leaves a stranger's child alone",
    () =>
      Effect.gen(function* () {
        const world = yield* settledChildWorld();
        const stopAs = (callerThreadId: ThreadId, key: string) =>
          world.ops.stop({
            callerThreadId,
            childThreadId: CHILD,
            commandId: RequestId.make(`subagent-stop:${key}`),
            reason: Option.none(),
          });
        const idle = yield* stopAs(PARENT, "idle");
        const held = gate();

        yield* respond(world, plenty([held.response]));
        yield* world.ops.send({
          callerThreadId: PARENT,
          childThreadId: CHILD,
          requestId: RequestId.make("subagent-send:work"),
          message: BriefText.make("Work on it."),
          mode: "follow_up",
          freshContext: false,
          model: Option.none(),
          outputSchema: Option.none(),
        });
        yield* held.started;
        yield* eventually(
          "the child's run to be recorded",
          threadOf(world, CHILD),
          (thread) =>
            Option.exists(thread, (found) => found.run.activity === "working")
        );

        const stranger = yield* Effect.exit(stopAs(OTHER, "stranger"));
        const working = yield* stopAs(PARENT, "working");

        yield* held.release;

        const stopped = yield* eventually(
          "the child to settle after the stop",
          threadOf(world, CHILD),
          (thread) =>
            Option.exists(
              thread,
              (found) => found.stopRequested && found.run.activity !== "working"
            )
        );

        expect({
          idle: idle.alreadyStopped,
          working: working.alreadyStopped,
          stranger: tagOf(stranger),
          requested: Option.map(stopped, (thread) => thread.stopRequested),
        }).toStrictEqual({
          idle: true,
          working: false,
          stranger: "NotYourSubagent",
          requested: Option.some(true),
        });
      }).pipe(Effect.scoped),
    OPS_LIMIT
  );
});

const approvalOf = (world: World, approvalId: ApprovalId) =>
  world.access.run(
    Effect.gen(function* () {
      const approvals = yield* Approval;

      return yield* approvals.get(approvalId);
    })
  );

const noteTagsOf = (world: World, threadId: ThreadId) =>
  world.pi
    .readEntries(threadId)
    .pipe(
      Effect.map((entries) =>
        entries.flatMap((entry) =>
          entry.kind === "cairn.note" &&
          Predicate.isObject(entry.data) &&
          "_tag" in entry.data &&
          typeof entry.data._tag === "string"
            ? [entry.data._tag]
            : []
        )
      )
    );

describe("SubagentOperationsLive.askParent and reply", () => {
  it.live(
    "routes a child's question to its parent with a note that wakes it, and takes the parent's answer once",
    () =>
      Effect.gen(function* () {
        const world = yield* settledChildWorld();
        const question = ApprovalId.make("tool.ask-one");
        const gateApproval = ApprovalId.make("tool.gate-one");
        const posted = yield* world.ops.askParent({
          threadId: CHILD,
          approvalId: question,
          question: DisplayText.make("Which file?"),
          options: [DisplayText.make("README"), DisplayText.make("LICENSE")],
          questions: Option.none(),
        });
        const again = yield* world.ops.askParent({
          threadId: CHILD,
          approvalId: question,
          question: DisplayText.make("Which file?"),
          options: [DisplayText.make("README"), DisplayText.make("LICENSE")],
          questions: Option.none(),
        });
        const notes = yield* eventually(
          "the question note to reach the parent",
          noteTagsOf(world, PARENT),
          (tags) => tags.includes("Question")
        );
        const listed = yield* eventually(
          "the question in the parent's list",
          world.ops.list(PARENT),
          (children) => (children[0]?.questions.length ?? 0) > 0
        );
        const topLevel = yield* Effect.exit(
          world.ops.askParent({
            threadId: PARENT,
            approvalId: ApprovalId.make("tool.ask-top"),
            question: DisplayText.make("Anyone?"),
            options: [],
            questions: Option.none(),
          })
        );

        yield* world.access.run(
          Effect.gen(function* () {
            const approvals = yield* Approval;

            yield* approvals.send(
              new RequestApproval({
                approvalId: gateApproval,
                threadId: CHILD,
                parentThreadId: Option.some(PARENT),
                rootThreadId: PARENT,
                origin: Option.none(),
                route: "parent",
                payload: {
                  _tag: "tool_gate",
                  toolName: "bash",
                  summary: DisplayText.make("ls"),
                },
              })
            );
          })
        );

        const replyAs = (
          callerThreadId: ThreadId,
          approvalId: ApprovalId,
          key: string
        ) =>
          Effect.exit(
            world.ops.reply({
              callerThreadId,
              approvalId,
              commandId: RequestId.make(`subagent-reply:${key}`),
              answer: DisplayText.make("README"),
            })
          );
        const stranger = yield* replyAs(OTHER, question, "stranger");
        const unknown = yield* replyAs(
          PARENT,
          ApprovalId.make("tool.nobody"),
          "unknown"
        );
        const notQuestion = yield* replyAs(PARENT, gateApproval, "gate");
        const answered = yield* replyAs(PARENT, question, "answer");
        const twice = yield* replyAs(PARENT, question, "twice");
        const stored = yield* approvalOf(world, question);

        expect({
          posted,
          again,
          notes: notes.filter((tag) => tag === "Question").length,
          questions: listed[0]?.questions,
          approvalsWithUser: listed[0]?.approvalsWithUser,
          topLevel: errorOf(topLevel),
          stranger: errorOf(stranger),
          unknown: tagOf(unknown),
          notQuestion: errorOf(notQuestion),
          answered: Exit.isSuccess(answered) ? answered.value : answered,
          twice: errorOf(twice),
          stored:
            stored._tag === "Requested"
              ? {
                  route: stored.route,
                  status: stored.status,
                  decider: stored.decider,
                }
              : stored,
        }).toMatchObject({
          posted: { route: "parent" },
          again: { route: "parent" },
          notes: 1,
          questions: [{ approvalId: question, question: "Which file?" }],
          approvalsWithUser: 0,
          topLevel: { _tag: "NoParentThread", threadId: PARENT },
          stranger: {
            _tag: "QuestionNotYours",
            threadId: CHILD,
            callerThreadId: OTHER,
          },
          unknown: "QuestionNotFound",
          notQuestion: { _tag: "NotAQuestion", kind: "tool_gate" },
          answered: { approvalId: question, childThreadId: CHILD },
          twice: { _tag: "QuestionSettled", status: "answered" },
          stored: {
            route: "parent",
            status: "answered",
            decider: Option.some({ _tag: "ParentThread", threadId: PARENT }),
          },
        });
      }).pipe(Effect.scoped),
    OPS_LIMIT
  );

  it.live(
    "sends a question to the user when the parent cannot be woken, and refuses the parent's answer",
    () =>
      Effect.gen(function* () {
        const world = yield* settledChildWorld();
        const question = ApprovalId.make("tool.ask-held");

        yield* world.access.run(
          Effect.gen(function* () {
            const threads = yield* Thread;

            yield* threads
              .send(new RequestStop({ threadId: PARENT, subagents: "stop" }))
              .pipe(asSystem("test"));
          })
        );
        yield* eventually(
          "the parent's wakes to be held",
          threadOf(world, PARENT),
          (thread) => Option.exists(thread, (found) => found.wakeHeld)
        );

        const posted = yield* world.ops.askParent({
          threadId: CHILD,
          approvalId: question,
          question: DisplayText.make("Which file?"),
          options: [],
          questions: Option.none(),
        });
        const refused = yield* Effect.exit(
          world.ops.reply({
            callerThreadId: PARENT,
            approvalId: question,
            commandId: RequestId.make("subagent-reply:held"),
            answer: DisplayText.make("README"),
          })
        );
        const listed = yield* eventually(
          "the question in the parent's list",
          world.ops.list(PARENT),
          (children) => (children[0]?.approvalsWithUser ?? 0) > 0
        );
        const notes = yield* noteTagsOf(world, PARENT);
        const stored = yield* approvalOf(world, question);

        expect({
          posted,
          refused: errorOf(refused),
          questions: listed[0]?.questions,
          approvalsWithUser: listed[0]?.approvalsWithUser,
          questionNotes: notes.filter((tag) => tag === "Question").length,
          route: stored._tag === "Requested" ? stored.route : stored._tag,
        }).toMatchObject({
          posted: { route: "user" },
          refused: { _tag: "QuestionWithUser", approvalId: question },
          questions: [],
          approvalsWithUser: 1,
          questionNotes: 0,
          route: "user",
        });
      }).pipe(Effect.scoped),
    OPS_LIMIT
  );
});

describe("SubagentOperationsLive.listModels", () => {
  it.live(
    "lists the healthy providers' models as exact specs with favorites marked, the caller's model and the last used one",
    () =>
      Effect.gen(function* () {
        const world = yield* projectWorld();
        const work = AccountId.make("acct-ops-work");
        const down = AccountId.make("acct-ops-down");

        yield* world.access.run(
          Effect.gen(function* () {
            const accounts = yield* ProviderAccount;
            const settings = yield* Settings;

            yield* accounts.send(
              new ConnectProvider({
                accountId: work,
                provider: "openai",
                label: Title.make("Work"),
                authKind: "api",
                source: "vault",
                keyPrefix: Option.none(),
                baseUrl: Option.none(),
              })
            );
            yield* accounts.send(
              new RecordProbe({
                accountId: work,
                health: "ok",
                availableModels: [
                  ModelSpec.make("openai/gpt-x"),
                  ModelSpec.make("openai/gpt-y"),
                ],
              })
            );
            yield* accounts.send(
              new ConnectProvider({
                accountId: down,
                provider: "anthropic",
                label: Title.make("Down"),
                authKind: "api",
                source: "vault",
                keyPrefix: Option.none(),
                baseUrl: Option.none(),
              })
            );
            yield* accounts.send(
              new RecordProbe({
                accountId: down,
                health: "failing",
                availableModels: [ModelSpec.make("anthropic/claude-z")],
              })
            );
            yield* settings
              .send(
                new SetFavoriteModel({
                  model: "openai/gpt-x",
                  favorite: true,
                })
              )
              .pipe(asSystem("test"));
          })
        );
        yield* eventually(
          "the settings view to hold both accounts",
          world.access.run(
            Effect.gen(function* () {
              const view = yield* SettingsView;

              return yield* view.get(BRAIN_KEY);
            })
          ),
          (settings) =>
            Option.exists(settings, (found) => found.providers.length === 2)
        );

        const listing = yield* world.ops.listModels(PARENT);
        const lastUsed = yield* world.access.run(
          Effect.gen(function* () {
            const settings = yield* Settings;

            return (yield* settings.get(BRAIN_KEY)).lastUsedModel;
          })
        );

        expect(listing).toStrictEqual({
          models: [
            {
              spec: "openai/gpt-x",
              label: Option.some("Work"),
              thinkingLevels: [],
              favorite: true,
              peer: Option.none(),
            },
            {
              spec: "openai/gpt-y",
              label: Option.some("Work"),
              thinkingLevels: [],
              favorite: false,
              peer: Option.none(),
            },
          ],
          currentModel: Option.some(FAUX_MODEL),
          lastUsedModel: lastUsed,
          unavailable: [
            {
              provider: "anthropic",
              label: "Down",
              reason: "failing",
              resetsAt: Option.none(),
            },
          ],
        });
      }).pipe(Effect.scoped),
    OPS_LIMIT
  );
});

const forgetRole = (world: World, threadId: ThreadId) =>
  Effect.gen(function* () {
    const conversationId = yield* world.pi.conversationOf(threadId);

    yield* durable("forget-role", async (context) => {
      await world.pi.harness.commit(async (tx) => {
        const doc = await tx.doc(ThreadDoc, conversationId);

        doc.role = null;
        doc.projectTitle = null;
      }, context);
    });
  });

const bindingOf = (world: World, threadId: ThreadId) =>
  Effect.gen(function* () {
    const conversationId = yield* world.pi.conversationOf(threadId);
    const binding = yield* durable(
      "read-binding",
      async (context) =>
        await readThreadBinding(world.pi.harness, conversationId, context)
    );

    return { role: binding.role, projectTitle: binding.projectTitle };
  });

const forgetToolScope = (world: World, threadId: ThreadId) =>
  Effect.gen(function* () {
    const conversationId = yield* world.pi.conversationOf(threadId);

    yield* durable("forget-tool-scope", async (context) => {
      await world.pi.harness.commit(async (tx) => {
        const agent = await tx.doc(AgentDoc, conversationId);

        delete agent.tools;
        delete agent.modelTools;
      }, context);
    });
  });

const workTools = (names: ReadonlyArray<string>) =>
  names.filter((name) => PROJECT_WORK_TOOLS.includes(name));

const workToolsOf = (world: World, threadId: ThreadId) =>
  Effect.gen(function* () {
    const conversationId = yield* world.pi.conversationOf(threadId);
    const agent = yield* durable("read-agent", async (context) => {
      const handle = await world.pi.harness.conversation(
        conversationId,
        context
      );

      return handle === undefined ? undefined : await handle.agent(context);
    });

    return {
      callable: workTools((agent?.callable ?? []).map((tool) => tool.name)),
      offered: workTools((agent?.tools ?? []).map((tool) => tool.name)),
    };
  });

describe("the boot pass over thread roles", () => {
  it.live(
    "gives open threads their role once, skips archived ones, survives a failing thread and leaves a run alone",
    () =>
      Effect.gen(function* () {
        const world = yield* settledChildWorld();
        const archived = ThreadId.make("t-ops-archived");

        yield* launchTopLevel(world, archived);
        yield* world.access.run(
          Effect.gen(function* () {
            const threads = yield* Thread;

            yield* threads.send(new ArchiveThread({ threadId: archived }));
          })
        );
        yield* forgetRole(world, PARENT);
        yield* forgetRole(world, CHILD);

        const held = gate();

        yield* respond(world, [held.response, textTurn("ok")]);

        const submitted = yield* world.pi.submitTurn({
          threadId: OTHER,
          requestId: RequestId.make("req-ops-busy"),
          kind: "follow_up",
          inputKind: "user",
          text: Option.some("Keep busy."),
          attachments: [],
        });

        yield* held.started;
        yield* forgetRole(world, OTHER);

        const pass = rebindThreadRoles.pipe(Effect.provide(world.context));
        const first = yield* pass;

        yield* held.release;

        if (Option.isSome(submitted.submissionId)) {
          yield* world.pi.awaitSubmission(submitted.submissionId.value);
        }

        const second = yield* pass;
        const roles = yield* Effect.all({
          parent: bindingOf(world, PARENT),
          child: bindingOf(world, CHILD),
          other: bindingOf(world, OTHER),
        });

        yield* forgetRole(world, CHILD);

        const failing = yield* rebindThreadRoles.pipe(
          Effect.provideService(PiHarness, {
            ...world.pi,
            rebindRole: (binding) =>
              binding.threadId === PARENT
                ? Effect.fail(
                    new ThreadNotOpen({ threadId: PARENT, message: "not open" })
                  )
                : world.pi.rebindRole(binding),
          }),
          Effect.provide(world.context)
        );
        const otherAnswered = (yield* entriesText(world, OTHER)).includes(
          "gated answer"
        );

        expect({
          first,
          second,
          roles,
          failing,
          otherAnswered,
        }).toStrictEqual({
          first: { changed: 3, unchanged: 0, skipped: 1, failed: 0 },
          second: { changed: 0, unchanged: 3, skipped: 1, failed: 0 },
          roles: {
            parent: {
              role: Option.some("project"),
              projectTitle: Option.some(`Project ${PROJECT}`),
            },
            child: {
              role: Option.some("subagent"),
              projectTitle: Option.some(`Project ${PROJECT}`),
            },
            other: {
              role: Option.some("project"),
              projectTitle: Option.some(`Project ${PROJECT}`),
            },
          },
          failing: { changed: 1, unchanged: 1, skipped: 1, failed: 1 },
          otherAnswered: true,
        });
      }).pipe(Effect.scoped),
    OPS_LIMIT
  );

  it.live(
    "gives a thread its role and that role's tools when it is unarchived, also one with no role recorded",
    () =>
      Effect.gen(function* () {
        const world = yield* projectWorld();
        const unarchived = ThreadId.make("t-ops-unarchived");
        const send = (command: ArchiveThread | UnarchiveThread) =>
          world.access.run(
            Effect.gen(function* () {
              const threads = yield* Thread;

              yield* threads.send(command);
            })
          );

        yield* launchTopLevel(world, unarchived);
        yield* send(new ArchiveThread({ threadId: unarchived }));
        yield* forgetRole(world, unarchived);
        yield* forgetToolScope(world, unarchived);

        const before = yield* workToolsOf(world, unarchived);
        const roleBefore = (yield* bindingOf(world, unarchived)).role;

        yield* send(new UnarchiveThread({ threadId: unarchived }));

        const bound = yield* eventually(
          "the unarchived thread to get its role",
          bindingOf(world, unarchived),
          (binding) => Option.isSome(binding.role)
        );
        const after = yield* workToolsOf(world, unarchived);

        expect({
          roleBefore,
          before,
          role: bound.role,
          projectTitle: bound.projectTitle,
          after,
        }).toStrictEqual({
          roleBefore: Option.none(),
          before: { callable: PROJECT_WORK_TOOLS, offered: PROJECT_WORK_TOOLS },
          role: Option.some("project"),
          projectTitle: Option.some(`Project ${PROJECT}`),
          after: { callable: [], offered: [] },
        });
      }).pipe(Effect.scoped),
    OPS_LIMIT
  );
});

const INVESTIGATION = ThreadId.make("subagent-ops-investigation");

const setMode = (world: World, threadId: ThreadId, mode: PermissionMode) =>
  world.access.run(
    Effect.gen(function* () {
      const threads = yield* Thread;

      yield* threads
        .send(
          new SetPermissions({ threadId, permissions: { mode, allow: [] } })
        )
        .pipe(asSystem("test"));
    })
  );

const permissionsOf = (world: World, threadId: ThreadId) =>
  Effect.gen(function* () {
    const conversationId = yield* world.pi.conversationOf(threadId);
    const binding = yield* durable(
      "read-permissions",
      async (context) =>
        await readThreadBinding(world.pi.harness, conversationId, context)
    );

    return binding.permissions;
  });

const readOnlyPermissions = { mode: "read-only", allow: [] };

const GHOST = ThreadId.make("t-ops-ghost");
const ORPHAN = ThreadId.make("subagent-ops-orphan");

const launchOrphan = (world: World) =>
  world.access.run(
    Effect.gen(function* () {
      const threads = yield* Thread;

      yield* threads
        .send(
          new RequestLaunch({
            threadId: ORPHAN,
            projectId: PROJECT,
            lineage: Option.some({
              parentThreadId: GHOST,
              rootThreadId: GHOST,
              relation: "subagent",
            }),
            launch: {
              title: Option.some(Title.make("Orphan")),
              model: Option.some(FAUX_MODEL),
              workspace: projectCheckout,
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

describe("a read-only parent and its investigations", () => {
  it.live(
    "refuses an investigation a worktree or a done-when command before looking for a repository, and starts nothing",
    () =>
      Effect.gen(function* () {
        const world = yield* projectWorld();

        yield* respond(world, plenty());
        yield* markWorking(world, PARENT);

        const worktree = yield* Effect.exit(
          world.ops.spawn(
            spawnRequest({
              mode: Option.some("read-only"),
              workspace: "worktree",
            })
          )
        );
        const doneWhen = yield* Effect.exit(
          world.ops.spawn(
            spawnRequest({
              mode: Option.some("read-only"),
              doneWhen: Option.some(DoneWhenCommand.make("pnpm test")),
            })
          )
        );

        yield* setMode(world, PARENT, "read-only");

        const inherited = yield* Effect.exit(
          world.ops.spawn(spawnRequest({ workspace: "worktree" }))
        );
        const child = yield* threadOf(world, CHILD);

        expect({
          worktree: errorOf(worktree),
          doneWhen: errorOf(doneWhen),
          inherited: errorOf(inherited),
          child: Option.isSome(child),
        }).toMatchObject({
          worktree: { _tag: "InvalidReadOnlySpawn", reason: "worktree" },
          doneWhen: { _tag: "InvalidReadOnlySpawn", reason: "done_when" },
          inherited: { _tag: "InvalidReadOnlySpawn", reason: "worktree" },
          child: false,
        });
      }).pipe(Effect.scoped),
    OPS_LIMIT
  );

  it.live(
    "refuses a wider investigation from a read-only parent before looking for a repository",
    () =>
      Effect.gen(function* () {
        const world = yield* projectWorld();

        yield* respond(world, plenty());
        yield* markWorking(world, PARENT);
        yield* setMode(world, PARENT, "read-only");

        const wider = yield* Effect.exit(
          world.ops.spawn(
            spawnRequest({ mode: Option.some("auto"), workspace: "worktree" })
          )
        );
        const child = yield* threadOf(world, CHILD);

        expect({
          wider: errorOf(wider),
          child: Option.isSome(child),
        }).toMatchObject({
          wider: {
            _tag: "InvalidModeCeiling",
            reason: "above_ceiling",
            mode: "auto",
            ceiling: "read-only",
          },
          child: false,
        });
      }).pipe(Effect.scoped),
    OPS_LIMIT
  );

  it.live(
    "refuses a message from a caller whose thread cannot be found",
    () =>
      Effect.gen(function* () {
        const world = yield* projectWorld();

        yield* respond(world, plenty());
        yield* launchOrphan(world);
        yield* opened(world, ORPHAN);
        yield* resting(world, ORPHAN);

        const sent = yield* Effect.exit(
          world.ops.send({
            callerThreadId: GHOST,
            childThreadId: ORPHAN,
            requestId: RequestId.make("subagent-send:ghost"),
            message: BriefText.make("Look at LICENSE too."),
            mode: "follow_up",
            freshContext: false,
            model: Option.none(),
            outputSchema: Option.none(),
          })
        );

        expect(errorOf(sent)).toMatchObject({
          _tag: "SubagentsUnavailable",
          operation: "send",
          retryable: false,
          cause: { _tag: "ThreadNotFound", threadId: GHOST },
        });
      }).pipe(Effect.scoped),
    OPS_LIMIT
  );

  it.live(
    "lets a read-only parent message and answer its investigation, and refuses both for its wider child",
    () =>
      Effect.gen(function* () {
        const world = yield* settledChildWorld();

        yield* respond(world, plenty([textTurn(CHILD_ANSWER)]));
        yield* markWorking(world, PARENT);

        const spawned = yield* world.ops.spawn(
          spawnRequest({
            childThreadId: INVESTIGATION,
            mode: Option.some("read-only"),
          })
        );

        yield* opened(world, INVESTIGATION);
        yield* resting(world, INVESTIGATION);
        yield* world.pi.waitForIdle(PARENT);
        yield* setMode(world, PARENT, "read-only");

        const sendTo = (childThreadId: ThreadId) =>
          Effect.exit(
            world.ops.send({
              callerThreadId: PARENT,
              childThreadId,
              requestId: RequestId.make(`subagent-send:ro-${childThreadId}`),
              message: BriefText.make("Look at LICENSE too."),
              mode: "follow_up",
              freshContext: false,
              model: Option.none(),
              outputSchema: Option.none(),
            })
          );
        const askFrom = (threadId: ThreadId, approvalId: ApprovalId) =>
          world.ops.askParent({
            threadId,
            approvalId,
            question: DisplayText.make("Which file?"),
            options: [],
            questions: Option.none(),
          });
        const replyTo = (approvalId: ApprovalId) =>
          Effect.exit(
            world.ops.reply({
              callerThreadId: PARENT,
              approvalId,
              commandId: RequestId.make(`subagent-reply:${approvalId}`),
              answer: DisplayText.make("README"),
            })
          );
        const wider = ApprovalId.make("tool.ask-wider");
        const narrow = ApprovalId.make("tool.ask-investigation");

        yield* askFrom(CHILD, wider);
        yield* askFrom(INVESTIGATION, narrow);

        const sentWider = yield* sendTo(CHILD);
        const sentNarrow = yield* sendTo(INVESTIGATION);
        const repliedWider = yield* replyTo(wider);
        const repliedNarrow = yield* replyTo(narrow);
        const record = yield* threadOf(world, INVESTIGATION);
        const bound = yield* permissionsOf(world, INVESTIGATION);
        const widerStatus = yield* approvalOf(world, wider);

        yield* resting(world, INVESTIGATION);

        expect({
          spawned: [spawned.mode, spawned.workspaceKind],
          record: Option.map(record, (found) => [
            found.modeCeiling,
            found.permissions,
          ]),
          bound,
          sentWider: errorOf(sentWider),
          sentNarrow: Exit.isSuccess(sentNarrow),
          repliedWider: errorOf(repliedWider),
          repliedNarrow: Exit.isSuccess(repliedNarrow)
            ? repliedNarrow.value
            : repliedNarrow,
          widerStatus:
            widerStatus._tag === "Requested"
              ? widerStatus.status
              : widerStatus._tag,
        }).toMatchObject({
          spawned: ["read-only", "ProjectCheckout"],
          record: Option.some(["read-only", readOnlyPermissions]),
          bound: readOnlyPermissions,
          sentWider: {
            _tag: "ReadOnlyCallerRefused",
            callerThreadId: PARENT,
            threadId: CHILD,
            mode: "full-access",
          },
          sentNarrow: true,
          repliedWider: {
            _tag: "ReadOnlyCallerRefused",
            callerThreadId: PARENT,
            threadId: CHILD,
            mode: "full-access",
          },
          repliedNarrow: { approvalId: narrow, childThreadId: INVESTIGATION },
          widerStatus: "pending",
        });
      }).pipe(Effect.scoped),
    OPS_LIMIT
  );

  it.live(
    "keeps a thread read only when it is unarchived and when the boot pass rebinds its role",
    () =>
      Effect.gen(function* () {
        const world = yield* projectWorld();
        const send = (command: ArchiveThread | UnarchiveThread) =>
          world.access.run(
            Effect.gen(function* () {
              const threads = yield* Thread;

              yield* threads.send(command);
            })
          );

        yield* setMode(world, OTHER, "read-only");
        yield* eventually(
          "the read-only mode to reach the conversation",
          permissionsOf(world, OTHER),
          (permissions) => permissions.mode === "read-only"
        );
        yield* send(new ArchiveThread({ threadId: OTHER }));
        yield* forgetRole(world, OTHER);
        yield* send(new UnarchiveThread({ threadId: OTHER }));
        yield* eventually(
          "the unarchived thread to get its role",
          bindingOf(world, OTHER),
          (binding) => Option.isSome(binding.role)
        );

        const unarchived = yield* permissionsOf(world, OTHER);

        yield* forgetRole(world, OTHER);
        yield* rebindThreadRoles.pipe(Effect.provide(world.context));

        const rebound = yield* permissionsOf(world, OTHER);

        expect({ unarchived, rebound }).toStrictEqual({
          unarchived: readOnlyPermissions,
          rebound: readOnlyPermissions,
        });
      }).pipe(Effect.scoped),
    OPS_LIMIT
  );
});
