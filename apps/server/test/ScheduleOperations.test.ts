import { mkdirSync } from "node:fs";
import path from "node:path";

import { AddProject, Project } from "@cairn/domain/aggregates/Project";
import { ScheduledTask } from "@cairn/domain/aggregates/ScheduledTask";
import { RequestLaunch, Thread } from "@cairn/domain/aggregates/Thread";
import { asSystem } from "@cairn/domain/AsSystem";
import {
  LaunchProjectThread,
  LaunchProjectThreadDecision,
} from "@cairn/domain/decisions/LaunchProjectThread";
import {
  BRAIN_KEY,
  ProjectId,
  ScheduledTaskId,
  ThreadId,
} from "@cairn/domain/Ids";
import { RequestId } from "@cairn/domain/Ports";
import {
  LIST_SCHEDULED_TASKS_TOOL,
  RUN_SCHEDULED_TASK_NOW_TOOL,
  SCHEDULE_TASK_TOOL,
} from "@cairn/domain/SubagentTools";
import { NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import type { Workspace } from "@cairn/domain/Types";
import { ScheduledTasksView } from "@cairn/domain/views/ScheduledTasksView";
import { HarnessModels } from "@cairn/harness/pi/HarnessModels";
import { PiHarness } from "@cairn/harness/pi/PiHarness";
import {
  ScheduleOperations,
  scheduledTaskOfDetails,
} from "@cairn/harness/tools/ScheduleTools";
import type { CreateScheduledTaskRequest } from "@cairn/harness/tools/ScheduleTools";
import { BRAIN_INPUT_ENTRY_KIND } from "@cairn/harness/transcript/TranscriptProjection";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
} from "@earendil-works/pi-ai";
import type {
  AssistantMessage,
  FauxProviderHandle,
} from "@earendil-works/pi-ai";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { describe, expect, it } from "@effect/vitest";
import {
  Context,
  Effect,
  Layer,
  Logger,
  Option,
  Predicate,
  References,
  Result,
} from "effect";

import { brainServer } from "../src/BrainServer.ts";
import { SCRATCH_PROJECT_ID } from "../src/model/BootSeed.ts";
import { DomainAccess } from "../src/model/DomainAccess.ts";
import { ScheduleOperationsLive } from "../src/rim/ScheduleOperationsLive.ts";
import { eventually, FAUX_MODEL, toolTurn } from "./EndToEndKit.ts";
import { tempDir, testConfigInput, testLimit } from "./TestKit.ts";

const OPS_LIMIT = testLimit(120_000);

const GARDEN = ProjectId.make("p-sched-garden");

const SHED = ProjectId.make("p-sched-shed");

const GARDEN_THREAD = ThreadId.make("t-sched-garden");

const SHED_THREAD = ThreadId.make("t-sched-shed");

const SCRATCH_THREAD = ThreadId.make("t-sched-scratch");

const PROMPT = "Water the tomatoes and report the soil moisture.";

const projectCheckout: Workspace = {
  _tag: "ProjectCheckout",
  branch: Option.none(),
  path: Option.none(),
};

interface World {
  readonly dir: string;
  readonly access: DomainAccess["Service"];
  readonly pi: PiHarness["Service"];
  readonly faux: FauxProviderHandle;
  readonly ops: ScheduleOperations["Service"];
}

const textTurn = (text: string): AssistantMessage =>
  fauxAssistantMessage([fauxText(text)]);

const plenty = (
  first: ReadonlyArray<AssistantMessage> = []
): ReadonlyArray<AssistantMessage> => [
  ...first,
  ...Array.from({ length: 40 }, () => textTurn("ok")),
];

const boot = Effect.fnUntraced(function* () {
  const dir = yield* tempDir("cairn-schedule-ops-");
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
    ScheduleOperationsLive.pipe(Layer.provide(Layer.succeedContext(context)))
  ).pipe(Effect.map(Context.get(ScheduleOperations)));

  return {
    dir,
    access: Context.get(context, DomainAccess),
    pi: Context.get(context, PiHarness),
    faux,
    ops,
  } satisfies World;
});

const launchSpec = {
  title: Option.none(),
  model: Option.some(FAUX_MODEL),
  workspace: projectCheckout,
  modeCeiling: "full-access" as const,
  permissions: { mode: "full-access" as const, allow: [] },
  budget: NO_LIMIT_BUDGET,
};

const threadRests = (world: World, threadId: ThreadId) =>
  eventually(
    `${threadId} to rest after its launch`,
    world.access.run(
      Effect.gen(function* () {
        const threads = yield* Thread;

        return yield* threads.get(threadId);
      })
    ),
    (state) =>
      state._tag === "Thread" && state.launched && state.run.activity === "idle"
  );

const addProjectThread = Effect.fnUntraced(function* (
  world: World,
  projectId: ProjectId,
  threadId: ThreadId
) {
  const root = path.join(world.dir, projectId);

  mkdirSync(root, { recursive: true });

  yield* world.access.run(
    Effect.gen(function* () {
      const projects = yield* Project;
      const launches = yield* LaunchProjectThreadDecision;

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
      yield* launches
        .send(
          new LaunchProjectThread({ projectId, threadId, launch: launchSpec })
        )
        .pipe(asSystem("test"));
    })
  );
  yield* threadRests(world, threadId);
});

const addScratchThread = Effect.fnUntraced(function* (world: World) {
  yield* world.access.run(
    Effect.gen(function* () {
      const threads = yield* Thread;

      yield* threads
        .send(
          new RequestLaunch({
            threadId: SCRATCH_THREAD,
            projectId: SCRATCH_PROJECT_ID,
            lineage: Option.none(),
            launch: {
              ...launchSpec,
              workspace: { _tag: "ScratchDir", path: Option.none() },
            },
            initialPrompt: Option.none(),
            doneWhen: Option.none(),
          })
        )
        .pipe(asSystem("test"));
    })
  );
  yield* threadRests(world, SCRATCH_THREAD);
});

const twoProjects = Effect.fnUntraced(function* () {
  const world = yield* boot();

  yield* addProjectThread(world, GARDEN, GARDEN_THREAD);
  yield* addProjectThread(world, SHED, SHED_THREAD);
  world.faux.setResponses([...plenty()]);

  return world;
});

const createRequest = (
  callerThreadId: ThreadId,
  name: string
): CreateScheduledTaskRequest => ({
  callerThreadId,
  taskId: ScheduledTaskId.make(`scheduled-${name}`),
  commandId: RequestId.make(`schedule-create:${name}`),
  title: Title.make(name),
  prompt: PROMPT,
  schedule: { _tag: "Interval", minutes: 60 },
});

const scheduledTasks = (world: World) =>
  world.access.run(
    Effect.gen(function* () {
      const views = yield* ScheduledTasksView;

      return Option.match(yield* views.get(BRAIN_KEY), {
        onNone: () => [],
        onSome: (view) => view.tasks,
      });
    })
  );

const taskState = (world: World, taskId: ScheduledTaskId) =>
  world.access.run(
    Effect.gen(function* () {
      const tasks = yield* ScheduledTask;

      return yield* tasks.get(taskId);
    })
  );

const textsOf = (entries: ReadonlyArray<EntryRecord>, kind: string) =>
  entries
    .filter((entry) => entry.kind === kind)
    .flatMap((entry) => entry.model ?? [])
    .flatMap((message) => {
      if (message.role === "toolResult") {
        return message.content.flatMap((part) =>
          part.type === "text" ? [part.text] : []
        );
      }

      if (message.role !== "user") {
        return [];
      }

      return Predicate.isString(message.content)
        ? [message.content]
        : message.content.flatMap((block) =>
            block.type === "text" ? [block.text] : []
          );
    });

const toolDetailsOf = (entries: ReadonlyArray<EntryRecord>, tool: string) =>
  entries
    .filter((entry) => entry.kind === "pi.tool-result")
    .flatMap((entry) => entry.model ?? [])
    .flatMap((message) =>
      message.role === "toolResult" && message.toolName === tool
        ? [message.details]
        : []
    );

const scheduledInputs = (world: World, threadId: ThreadId) =>
  world.pi
    .readEntries(threadId)
    .pipe(
      Effect.map((entries) =>
        textsOf(entries, BRAIN_INPUT_ENTRY_KIND).filter((text) =>
          text.startsWith("Scheduled task ")
        )
      )
    );

const THREAD_LINE_EVENTS: ReadonlySet<string> = new Set([
  "scheduled_task.created",
  "scheduled_task.updated",
  "scheduled_task.deleted",
  "scheduled_task.run_now",
  "scheduled_task.refused",
]);

const threadLines = (logged: Array<string>) =>
  Logger.layer(
    [
      Logger.make((options) => {
        const annotations = options.fiber.getRef(
          References.CurrentLogAnnotations
        );
        const { event, decision, operation } = annotations;

        if (Predicate.isString(event) && THREAD_LINE_EVENTS.has(event)) {
          logged.push(
            [event, decision, operation].filter(Predicate.isString).join(" ")
          );
        }
      }),
    ],
    { mergeWithExisting: false }
  );

let turns = 0;

const userTurn = Effect.fnUntraced(function* (
  world: World,
  threadId: ThreadId,
  responses: ReadonlyArray<AssistantMessage>
) {
  turns += 1;
  world.faux.setResponses([...plenty(responses)]);
  yield* world.pi.submitTurn({
    threadId,
    requestId: RequestId.make(`req-sched-${String(turns)}`),
    kind: "follow_up",
    inputKind: "user",
    text: Option.some("Go on."),
    attachments: [],
  });
  yield* world.pi.waitForIdle(threadId);

  return yield* world.pi.readEntries(threadId);
});

describe("scheduled task operations for a thread's own project", () => {
  it.live(
    "lets a project thread schedule, list and run a task for its own project through its tools, sending the prompt once",
    () =>
      Effect.gen(function* () {
        const world = yield* twoProjects();

        yield* world.ops.create(createRequest(SHED_THREAD, "shed-task"));

        const afterSchedule = yield* userTurn(world, GARDEN_THREAD, [
          toolTurn([
            [
              SCHEDULE_TASK_TOOL,
              {
                title: "Water the tomatoes",
                prompt: PROMPT,
                schedule: {
                  kind: "daily",
                  time: "06:30",
                  weekdays: [1, 3, 5],
                  time_zone: "Europe/Madrid",
                },
              },
            ],
          ]),
        ]);
        const created = Option.getOrThrow(
          Option.flatMap(
            Option.fromUndefinedOr(
              toolDetailsOf(afterSchedule, SCHEDULE_TASK_TOOL)[0]
            ),
            scheduledTaskOfDetails
          )
        );
        const listed = yield* eventually(
          "both tasks in ScheduledTasksView",
          scheduledTasks(world),
          (tasks) => tasks.length === 2
        );
        const afterList = yield* userTurn(world, GARDEN_THREAD, [
          toolTurn([[LIST_SCHEDULED_TASKS_TOOL, {}]]),
        ]);
        const listText =
          textsOf(afterList, "pi.tool-result").find((text) =>
            text.startsWith("This project has")
          ) ?? "";

        yield* userTurn(world, GARDEN_THREAD, [
          toolTurn([
            [RUN_SCHEDULED_TASK_NOW_TOOL, { task_id: created.taskId }],
          ]),
        ]);

        const recorded = yield* eventually(
          "the run-now occurrence to be recorded",
          taskState(world, created.taskId),
          (state) =>
            state._tag === "Active" &&
            Option.exists(state.lastRun, (run) => run.status === "sent")
        );

        yield* world.pi.waitForIdle(GARDEN_THREAD);

        const inputs = yield* scheduledInputs(world, GARDEN_THREAD);
        const garden = listed.find((line) => line.taskId === created.taskId);

        expect({
          project: garden?.task.projectId,
          schedule: garden?.task.schedule._tag,
          nextDue: Option.isSome(created.nextDueAt),
          listsOwn: listText.includes(`(${created.taskId})`),
          listsOther: listText.includes("scheduled-shed-task"),
          countsOne: listText.startsWith("This project has 1 scheduled task."),
          runCount: recorded._tag === "Active" ? recorded.runCount : -1,
          inputs,
          shedInputs: yield* scheduledInputs(world, SHED_THREAD),
        }).toStrictEqual({
          project: GARDEN,
          schedule: "Daily",
          nextDue: true,
          listsOwn: true,
          listsOther: false,
          countsOne: true,
          runCount: 1,
          inputs: [`Scheduled task Water the tomatoes: ${PROMPT}`],
          shedInputs: [],
        });
      }).pipe(Effect.scoped),
    OPS_LIMIT
  );

  it.live(
    "lists only the caller's project's tasks and keeps another project's tasks out of reach",
    () => {
      const logged: Array<string> = [];

      return Effect.gen(function* () {
        const world = yield* twoProjects();
        const garden = yield* world.ops.create(
          createRequest(GARDEN_THREAD, "garden-task")
        );
        const shed = yield* world.ops.create(
          createRequest(SHED_THREAD, "shed-task")
        );

        yield* eventually(
          "both tasks in ScheduledTasksView",
          scheduledTasks(world),
          (tasks) => tasks.length === 2
        );

        const gardenList = yield* world.ops.list(GARDEN_THREAD);
        const shedList = yield* world.ops.list(SHED_THREAD);
        const target = {
          callerThreadId: GARDEN_THREAD,
          taskId: shed.taskId,
          commandId: RequestId.make("schedule-reach:1"),
        };
        const refusals = [
          yield* Effect.flip(world.ops.runNow(target)),
          yield* Effect.flip(world.ops.remove(target)),
          yield* Effect.flip(
            world.ops.update({
              ...target,
              title: Option.some(Title.make("Mine now")),
              prompt: Option.none(),
              schedule: Option.none(),
              enabled: Option.none(),
            })
          ),
        ].map((error) => error._tag);
        const shedAfter = yield* taskState(world, shed.taskId);

        expect({
          gardenProject: garden.task.projectId,
          gardenList: gardenList.map((line) => line.taskId),
          shedList: shedList.map((line) => line.taskId),
          refusals,
          shedTitle: shedAfter._tag === "Active" ? shedAfter.title : "gone",
          logged,
        }).toStrictEqual({
          gardenProject: GARDEN,
          gardenList: [garden.taskId],
          shedList: [shed.taskId],
          refusals: [
            "NotThisProjectsTask",
            "NotThisProjectsTask",
            "NotThisProjectsTask",
          ],
          shedTitle: "shed-task",
          logged: [
            "scheduled_task.created created",
            "scheduled_task.created created",
            "scheduled_task.refused other_project run_now",
            "scheduled_task.refused other_project delete",
            "scheduled_task.refused other_project update",
          ],
        });
      }).pipe(Effect.provide(threadLines(logged)), Effect.scoped);
    },
    OPS_LIMIT
  );

  it.live(
    "applies a create or an update replayed under its command id only once",
    () =>
      Effect.gen(function* () {
        const world = yield* twoProjects();
        const request = createRequest(GARDEN_THREAD, "garden-task");
        const created = yield* world.ops.create(request);
        const createdAgain = yield* Effect.result(world.ops.create(request));
        const update = (
          commandId: string,
          title: string,
          enabled: boolean
        ) => ({
          callerThreadId: GARDEN_THREAD,
          taskId: created.taskId,
          commandId: RequestId.make(commandId),
          title: Option.some(Title.make(title)),
          prompt: Option.none(),
          schedule: Option.none(),
          enabled: Option.some(enabled),
        });
        const first = update("schedule-update:first", "Water once", false);

        yield* world.ops.update(first);
        yield* world.ops.update(
          update("schedule-update:second", "Water twice", true)
        );

        const replayed = yield* world.ops.update(first);

        expect({
          createdAgain: Result.isSuccess(createdAgain),
          title: replayed.task.title,
          enabled: replayed.task.enabled,
        }).toStrictEqual({
          createdAgain: true,
          title: "Water twice",
          enabled: true,
        });
      }).pipe(Effect.scoped),
    OPS_LIMIT
  );

  it.live(
    "edits, pauses and deletes its own task, sends a repeated run now once, and refuses a scratch thread",
    () => {
      const logged: Array<string> = [];

      return Effect.gen(function* () {
        const world = yield* twoProjects();

        yield* addScratchThread(world);

        const created = yield* world.ops.create(
          createRequest(GARDEN_THREAD, "garden-task")
        );
        const paused = yield* world.ops.update({
          callerThreadId: GARDEN_THREAD,
          taskId: created.taskId,
          commandId: RequestId.make("schedule-update:pause"),
          title: Option.some(Title.make("Water twice")),
          prompt: Option.none(),
          schedule: Option.some({ _tag: "Interval", minutes: 720 }),
          enabled: Option.some(false),
        });
        const target = {
          callerThreadId: GARDEN_THREAD,
          taskId: created.taskId,
          commandId: RequestId.make("schedule-run_now:once"),
        };

        yield* world.ops.runNow(target);
        yield* world.ops.runNow(target);
        yield* eventually(
          "the run-now occurrence to be recorded",
          taskState(world, created.taskId),
          (state) => state._tag === "Active" && Option.isSome(state.lastRun)
        );
        yield* world.pi.waitForIdle(GARDEN_THREAD);

        const inputs = yield* scheduledInputs(world, GARDEN_THREAD);
        const deleteTarget = {
          ...target,
          commandId: RequestId.make("schedule-delete:one"),
        };
        const removed = yield* world.ops.remove(deleteTarget);
        const removedAgain = yield* world.ops.remove(deleteTarget);
        const afterDelete = yield* Effect.flip(world.ops.runNow(target));
        const scratch = yield* Effect.flip(
          world.ops.create(createRequest(SCRATCH_THREAD, "scratch-task"))
        );
        const unknown = yield* Effect.flip(
          world.ops.list(ThreadId.make("t-sched-nobody"))
        );

        expect({
          title: paused.task.title,
          schedule: paused.task.schedule,
          enabled: paused.task.enabled,
          nextDue: Option.isSome(paused.task.nextDueAt),
          inputs,
          removed: removed.alreadyDeleted,
          removedAgain: removedAgain.alreadyDeleted,
          afterDelete: afterDelete._tag,
          scratch:
            scratch._tag === "NoProjectThreadToSchedule"
              ? { _tag: scratch._tag, scratch: scratch.scratch }
              : { _tag: scratch._tag, scratch: false },
          unknown: unknown._tag,
          logged,
        }).toStrictEqual({
          title: "Water twice",
          schedule: { _tag: "Interval", minutes: 720 },
          enabled: false,
          nextDue: false,
          inputs: [`Scheduled task Water twice: ${PROMPT}`],
          removed: false,
          removedAgain: true,
          afterDelete: "ScheduledTaskDeletedError",
          scratch: { _tag: "NoProjectThreadToSchedule", scratch: true },
          unknown: "ThreadNotFound",
          logged: [
            "scheduled_task.created created",
            "scheduled_task.updated edited_and_paused",
            "scheduled_task.run_now requested",
            "scheduled_task.run_now requested",
            "scheduled_task.deleted deleted",
            "scheduled_task.refused no_project_thread create",
          ],
        });
      }).pipe(Effect.provide(threadLines(logged)), Effect.scoped);
    },
    OPS_LIMIT
  );
});
