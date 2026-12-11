import { setTimeout as delay } from "node:timers/promises";

import {
  InvalidSchedule,
  ScheduledTaskDeletedError,
  ScheduledTaskNotFound,
} from "@cairn/domain/aggregates/ScheduledTask";
import type {
  ActiveScheduledTask,
  TaskSchedule,
} from "@cairn/domain/aggregates/ScheduledTask";
import { ProjectId, ScheduledTaskId, ThreadId } from "@cairn/domain/Ids";
import {
  DELETE_SCHEDULED_TASK_TOOL,
  LIST_SCHEDULED_TASKS_TOOL,
  RUN_SCHEDULED_TASK_NOW_TOOL,
  SCHEDULE_TASK_TOOL,
  SCHEDULE_TOOLS,
  UPDATE_SCHEDULED_TASK_TOOL,
} from "@cairn/domain/SubagentTools";
import { Title } from "@cairn/domain/Types";
import type { ThreadRole } from "@cairn/domain/Types";
import type { ScheduledTaskLine } from "@cairn/domain/views/ScheduledTasksView";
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
  Harness,
  MemoryStorage,
} from "@earendil-works/pi-durable";
import type {
  Conversation,
  Extension,
  JsonObject,
  Storage,
} from "@earendil-works/pi-durable";
import { assert, describe, it } from "@effect/vitest";
import {
  Context,
  DateTime,
  Effect,
  Layer,
  Option,
  Predicate,
  Ref,
} from "effect";

import { ThreadDoc } from "../src/pi/ThreadDoc.ts";
import {
  listOfDetails,
  NoProjectThreadToSchedule,
  NotThisProjectsTask,
  removalOfDetails,
  SCHEDULE_REFUSED_TEXT,
  SCHEDULED_TASK_PREFIX,
  scheduledTaskOfDetails,
  ScheduleOperations,
  SchedulesUnavailable,
  ScheduleTools,
} from "../src/tools/ScheduleTools.ts";
import type {
  CreateScheduledTaskRequest,
  ScheduledTaskTarget,
  UpdateScheduledTaskRequest,
} from "../src/tools/ScheduleTools.ts";
import { UNBOUND_TEXT } from "../src/tools/SubagentTools.ts";
import { crashable } from "./PiTestKit.ts";
import { testLimit } from "./TestKit.ts";

const PROJECT_THREAD = ThreadId.make("thread-project");

const CHILD = ThreadId.make("subagent-child");

const PROJECT = ProjectId.make("project-garden");

const TASK = ScheduledTaskId.make("scheduled-known");

const CREATED_AT = DateTime.makeUnsafe("2026-12-10T08:00:00Z");

const NEXT_DUE = DateTime.makeUnsafe("2026-12-11T08:00:00Z");

type Operations = ScheduleOperations["Service"];

interface Calls {
  readonly create: ReadonlyArray<CreateScheduledTaskRequest>;
  readonly list: ReadonlyArray<ThreadId>;
  readonly update: ReadonlyArray<UpdateScheduledTaskRequest>;
  readonly remove: ReadonlyArray<ScheduledTaskTarget>;
  readonly runNow: ReadonlyArray<ScheduledTaskTarget>;
}

const NO_CALLS: Calls = {
  create: [],
  list: [],
  update: [],
  remove: [],
  runNow: [],
};

const totalOf = (calls: Calls): number =>
  Object.values(calls).reduce<number>(
    (count, list: ReadonlyArray<unknown>) => count + list.length,
    0
  );

const targetsOf = (
  requests: ReadonlyArray<ScheduledTaskTarget>
): ReadonlyArray<ScheduledTaskTarget> =>
  requests.map(({ callerThreadId, taskId, commandId }) => ({
    callerThreadId,
    taskId,
    commandId,
  }));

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

const activeTask = (
  overrides: Partial<ActiveScheduledTask> = {}
): ActiveScheduledTask => ({
  _tag: "Active",
  projectId: PROJECT,
  title: Title.make("Morning digest"),
  prompt: "Summarise what changed overnight.",
  schedule: { _tag: "Interval", minutes: 30 },
  enabled: true,
  nextDueAt: Option.some(NEXT_DUE),
  lastRun: Option.none(),
  lastSentAt: Option.none(),
  runCount: 0,
  createdAt: CREATED_AT,
  ...overrides,
});

const lineOf = (
  taskId: ScheduledTaskId,
  overrides: Partial<ActiveScheduledTask> = {}
): ScheduledTaskLine => ({ taskId, task: activeTask(overrides) });

const defaults: Operations = {
  create: (request) =>
    Effect.succeed(
      lineOf(request.taskId, {
        title: request.title,
        prompt: request.prompt,
        schedule: request.schedule,
      })
    ),
  list: () => Effect.succeed([]),
  update: (request) => Effect.succeed(lineOf(request.taskId)),
  remove: (target) =>
    Effect.succeed({
      taskId: target.taskId,
      title: Title.make("Morning digest"),
      alreadyDeleted: false,
    }),
  runNow: (target) => Effect.succeed(lineOf(target.taskId)),
};

interface Rig {
  readonly calls: Ref.Ref<Calls>;
  readonly extension: Extension;
  readonly faux: FauxProviderHandle;
  readonly harness: Harness;
}

const closeHarness = (harness: Harness) =>
  Effect.ignore(
    Effect.tryPromise(async () => {
      await harness.close(BACKGROUND_CONTEXT);
    })
  );

const openHarness = (
  extension: Extension,
  faux: FauxProviderHandle,
  storage: Storage
) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const models = createModels();
      const registry = createRegistry();

      models.setProvider(faux.provider);
      registry.install(extension);

      const harness = await Harness.open(
        storage,
        { models, registry },
        BACKGROUND_CONTEXT
      );

      harness.resume();

      return harness;
    }),
    closeHarness
  );

const rigWith = Effect.fnUntraced(function* (
  overrides: Partial<Operations> = {},
  storage: Storage = new MemoryStorage()
) {
  const calls = yield* Ref.make<Calls>(NO_CALLS);
  const impl: Operations = { ...defaults, ...overrides };
  const note = (change: (all: Calls) => Calls) => Ref.update(calls, change);
  const fake = Layer.succeed(
    ScheduleOperations,
    ScheduleOperations.of({
      create: (request) =>
        Effect.andThen(
          note((all) => ({ ...all, create: [...all.create, request] })),
          impl.create(request)
        ),
      list: (threadId) =>
        Effect.andThen(
          note((all) => ({ ...all, list: [...all.list, threadId] })),
          impl.list(threadId)
        ),
      update: (request) =>
        Effect.andThen(
          note((all) => ({ ...all, update: [...all.update, request] })),
          impl.update(request)
        ),
      remove: (target) =>
        Effect.andThen(
          note((all) => ({ ...all, remove: [...all.remove, target] })),
          impl.remove(target)
        ),
      runNow: (target) =>
        Effect.andThen(
          note((all) => ({ ...all, runNow: [...all.runNow, target] })),
          impl.runNow(target)
        ),
    })
  );
  const services = yield* Layer.build(
    ScheduleTools.layerNoDeps.pipe(Layer.provide(fake))
  );
  const { extension } = Context.get(services, ScheduleTools);
  const faux = fauxProvider();
  const harness = yield* openHarness(extension, faux, storage);

  return { calls, extension, faux, harness } satisfies Rig;
});

interface Binding {
  readonly threadId: ThreadId | null;
  readonly role: ThreadRole | null;
}

const projectThread: Binding = { threadId: PROJECT_THREAD, role: "project" };

const toolTurn = (
  name: string,
  args: ToolCall["arguments"]
): AssistantMessage =>
  fauxAssistantMessage([fauxToolCall(name, args, { id: "call_0" })], {
    stopReason: "toolUse",
  });

const textTurn = (text: string): AssistantMessage =>
  fauxAssistantMessage([fauxText(text)]);

const openThread = (rig: Rig, binding: Binding) =>
  Effect.promise(async () => {
    const model = rig.faux.getModel();

    return await rig.harness.createConversation(
      {
        ownership: { kind: "ownerless" },
        agent: { model: { provider: model.provider, modelId: model.id } },
        init: async (tx, conversationId) => {
          const doc = await tx.doc(ThreadDoc, conversationId);

          doc.threadId = binding.threadId;
          doc.role = binding.role;
        },
      },
      BACKGROUND_CONTEXT
    );
  });

interface Seen {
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

const callTool = Effect.fnUntraced(function* (
  rig: Rig,
  binding: Binding,
  name: string,
  args: JsonObject
) {
  const conversation = yield* openThread(rig, binding);

  rig.faux.setResponses([toolTurn(name, args), textTurn("done")]);
  yield* Effect.promise(async () => {
    await conversation.submit(
      { type: "input", content: "go" },
      BACKGROUND_CONTEXT
    );
    await conversation.waitForIdle(BACKGROUND_CONTEXT);
  });

  const results = yield* resultsOf(conversation);

  assert.strictEqual(results.length, 1);

  const [first] = results;

  assert.isDefined(first);

  return first ?? { text: "", details: null, isError: true };
});

const scheduled = (args: JsonObject) =>
  Effect.gen(function* () {
    const rig = yield* rigWith();
    const seen = yield* callTool(rig, projectThread, SCHEDULE_TASK_TOOL, {
      title: "Morning digest",
      prompt: "Summarise what changed overnight.",
      ...args,
    });
    const requests = (yield* Ref.get(rig.calls)).create;

    return { seen, requests };
  });

const onlySchedule = (
  requests: ReadonlyArray<CreateScheduledTaskRequest>
): TaskSchedule => {
  assert.strictEqual(requests.length, 1);

  const [request] = requests;

  assert.isDefined(request);

  return request?.schedule ?? { _tag: "Interval", minutes: 1 };
};

const EVERY_TOOL_CALL: ReadonlyArray<readonly [string, JsonObject]> = [
  [
    SCHEDULE_TASK_TOOL,
    {
      title: "Later",
      prompt: "Check again.",
      schedule: { kind: "interval", minutes: 10 },
    },
  ],
  [LIST_SCHEDULED_TASKS_TOOL, {}],
  [UPDATE_SCHEDULED_TASK_TOOL, { task_id: TASK, enabled: false }],
  [DELETE_SCHEDULED_TASK_TOOL, { task_id: TASK }],
  [RUN_SCHEDULED_TASK_NOW_TOOL, { task_id: TASK }],
];

describe(ScheduleTools, () => {
  it.effect("registers the five schedule tools, every one replay-safe", () =>
    Effect.gen(function* () {
      const rig = yield* rigWith();
      const tools = rig.extension.tools ?? [];

      assert.sameMembers(
        tools.map((tool) => tool.name),
        [...SCHEDULE_TOOLS]
      );
      assert.isTrue(tools.every((tool) => tool.replay === "safe"));
      assert.isTrue(
        tools
          .filter((tool) =>
            [SCHEDULE_TASK_TOOL, LIST_SCHEDULED_TASKS_TOOL].includes(tool.name)
          )
          .every((tool) =>
            tool.description.includes(
              "0 for Sunday, 1 for Monday, through 6 for Saturday"
            )
          )
      );
    }).pipe(Effect.scoped)
  );

  it.effect(
    "gives every schedule tool an object schema with properties, and list_scheduled_tasks an empty one",
    () =>
      Effect.gen(function* () {
        const rig = yield* rigWith();
        const tools = rig.extension.tools ?? [];

        for (const tool of tools) {
          assert.isTrue(
            Predicate.hasProperty(tool.parameters, "properties") &&
              Predicate.isObject(tool.parameters.properties),
            tool.name
          );
          assert.isFalse(Predicate.hasProperty(tool.parameters, "not"));
        }

        assert.deepStrictEqual(
          tools.find((tool) => tool.name === LIST_SCHEDULED_TASKS_TOOL)
            ?.parameters,
          { type: "object", properties: {} }
        );
      }).pipe(Effect.scoped)
  );

  describe("replay after a crash", () => {
    const cases: ReadonlyArray<
      readonly [string, JsonObject, Exclude<keyof Calls, "list">, string]
    > = [
      [
        SCHEDULE_TASK_TOOL,
        {
          title: "Morning digest",
          prompt: "Summarise what changed overnight.",
          schedule: { kind: "interval", minutes: 30 },
        },
        "create",
        "schedule-create:",
      ],
      [
        UPDATE_SCHEDULED_TASK_TOOL,
        { task_id: TASK, enabled: false },
        "update",
        "schedule-update:",
      ],
      [
        DELETE_SCHEDULED_TASK_TOOL,
        { task_id: TASK },
        "remove",
        "schedule-delete:",
      ],
      [
        RUN_SCHEDULED_TASK_NOW_TOOL,
        { task_id: TASK },
        "runNow",
        "schedule-run_now:",
      ],
    ];

    for (const [name, args, operation, prefix] of cases) {
      it.effect(
        `${name} sends the same task id and command id when it replays`,
        () =>
          Effect.gen(function* () {
            const memory = new MemoryStorage();
            const first = crashable(memory);
            const attempts = { count: 0 };
            const crashOnFirst = <A, E>(effect: Effect.Effect<A, E>) =>
              Effect.tap(effect, () =>
                Effect.sync(() => {
                  attempts.count += 1;

                  if (attempts.count === 1) {
                    first.crash();
                  }
                })
              );
            const rig = yield* rigWith(
              {
                create: (request) => crashOnFirst(defaults.create(request)),
                update: (request) => crashOnFirst(defaults.update(request)),
                remove: (target) => crashOnFirst(defaults.remove(target)),
                runNow: (target) => crashOnFirst(defaults.runNow(target)),
              },
              first.storage
            );
            const conversation = yield* openThread(rig, projectThread);

            rig.faux.setResponses([toolTurn(name, args), textTurn("done")]);
            yield* Effect.promise(async () => {
              await conversation.submit(
                { type: "input", content: "go" },
                BACKGROUND_CONTEXT
              );
            });
            yield* settle(Ref.get(rig.calls), (calls) => totalOf(calls) > 0);
            yield* closeHarness(rig.harness);

            const after = yield* openHarness(
              rig.extension,
              rig.faux,
              crashable(memory).storage
            );
            const reopened = yield* Effect.promise(
              async () =>
                await after.conversation(conversation.id, BACKGROUND_CONTEXT)
            );

            assert.isDefined(reopened);

            if (reopened === undefined) {
              return;
            }

            yield* Effect.promise(async () => {
              await reopened.waitForIdle(BACKGROUND_CONTEXT);
            });

            const calls = yield* Ref.get(rig.calls);
            const targets = targetsOf(calls[operation]);
            const results = yield* resultsOf(reopened);

            assert.strictEqual(totalOf(calls), 2);
            assert.strictEqual(targets.length, 2);
            assert.isTrue(targets[0]?.commandId.startsWith(prefix));
            assert.deepStrictEqual(targets[0], targets[1]);
            assert.strictEqual(results.length, 1);
            assert.isFalse(results[0]?.isError);
          }).pipe(Effect.scoped),
        testLimit(20_000)
      );
    }
  });

  describe("schedule_task", () => {
    it.effect(
      "decodes an interval schedule and creates the task under a minted id",
      () =>
        Effect.gen(function* () {
          const { seen, requests } = yield* scheduled({
            schedule: { kind: "interval", minutes: 45 },
          });
          const [request] = requests;
          const details = Option.getOrThrow(
            scheduledTaskOfDetails(seen.details)
          );

          assert.isFalse(seen.isError);
          assert.deepStrictEqual(onlySchedule(requests), {
            _tag: "Interval",
            minutes: 45,
          });
          assert.strictEqual(request?.callerThreadId, PROJECT_THREAD);
          assert.isTrue(request?.taskId.startsWith(SCHEDULED_TASK_PREFIX));
          assert.isTrue(request?.commandId.startsWith("schedule-create:"));
          assert.strictEqual(details.taskId, request?.taskId);
          assert.isTrue(
            Option.exists(
              details.nextDueAt,
              (at) =>
                DateTime.toEpochMillis(at) === DateTime.toEpochMillis(NEXT_DUE)
            )
          );
          assert.include(seen.text, `(${request?.taskId ?? ""})`);
          assert.include(seen.text, "every 45 minutes");
          assert.include(seen.text, "next run 2026-12-11T08:00:00.000Z");
        }).pipe(Effect.scoped)
    );

    it.effect(
      "decodes a daily schedule with its weekdays and time zone, and names the days by number",
      () =>
        Effect.gen(function* () {
          const { seen, requests } = yield* scheduled({
            schedule: {
              kind: "daily",
              time: "09:30",
              weekdays: [1, 5],
              time_zone: "Europe/Madrid",
            },
          });
          const schedule = onlySchedule(requests);

          assert.isFalse(seen.isError);
          assert.strictEqual(schedule._tag, "Daily");

          if (schedule._tag !== "Daily") {
            return;
          }

          assert.strictEqual(schedule.time, "09:30");
          assert.deepStrictEqual(schedule.weekdays, [1, 5]);
          assert.strictEqual(schedule.timeZone.id, "Europe/Madrid");
          assert.include(
            seen.text,
            "at 09:30 Europe/Madrid time, on Monday (1), Friday (5)"
          );
          assert.include(seen.text, "next run 2026-12-11T09:00:00.000+01:00");
        }).pipe(Effect.scoped)
    );

    it.effect(
      "runs a daily schedule every day when no weekdays are given",
      () =>
        Effect.gen(function* () {
          const { seen, requests } = yield* scheduled({
            schedule: {
              kind: "daily",
              time: "07:00",
              time_zone: "America/New_York",
            },
          });
          const schedule = onlySchedule(requests);

          assert.strictEqual(schedule._tag, "Daily");
          assert.deepStrictEqual(
            schedule._tag === "Daily" ? schedule.weekdays : [],
            [0, 1, 2, 3, 4, 5, 6]
          );
          assert.include(seen.text, "every day");
        }).pipe(Effect.scoped)
    );

    it.effect(
      "decodes a one-off time with its offset to the instant it names",
      () =>
        Effect.gen(function* () {
          const { seen, requests } = yield* scheduled({
            schedule: { kind: "once", at: "2026-12-11T09:00:00+01:00" },
          });
          const schedule = onlySchedule(requests);

          assert.isFalse(seen.isError);
          assert.strictEqual(schedule._tag, "Once");
          assert.strictEqual(
            schedule._tag === "Once" ? DateTime.formatIso(schedule.at) : "",
            "2026-12-11T08:00:00.000Z"
          );
        }).pipe(Effect.scoped)
    );

    it.effect(
      "refuses a one-off time with no offset, an unknown time zone, a weekday past 6 and a zero interval, calling nothing",
      () =>
        Effect.gen(function* () {
          const shapes: ReadonlyArray<JsonObject> = [
            { kind: "once", at: "2026-12-11T09:00:00" },
            { kind: "daily", time: "09:00", time_zone: "Mars/Olympus_Mons" },
            {
              kind: "daily",
              time: "09:00",
              weekdays: [7],
              time_zone: "Europe/Madrid",
            },
            { kind: "daily", time: "9am", time_zone: "Europe/Madrid" },
            { kind: "interval", minutes: 0 },
            { kind: "weekly", day: 1 },
          ];

          for (const schedule of shapes) {
            const { seen, requests } = yield* scheduled({ schedule });

            assert.isTrue(seen.isError, JSON.stringify(schedule));
            assert.include(seen.text, "schedule");
            assert.strictEqual(requests.length, 0);
          }
        }).pipe(Effect.scoped)
    );

    it.effect(
      "says why nothing was scheduled when the project has no project thread",
      () =>
        Effect.gen(function* () {
          const rig = yield* rigWith({
            create: () =>
              Effect.fail(
                new NoProjectThreadToSchedule({
                  projectId: PROJECT,
                  scratch: false,
                })
              ),
          });
          const seen = yield* callTool(rig, projectThread, SCHEDULE_TASK_TOOL, {
            title: "Later",
            prompt: "Check again.",
            schedule: { kind: "interval", minutes: 10 },
          });

          assert.isTrue(seen.isError);
          assert.include(seen.text, "the project has none now");
        }).pipe(Effect.scoped)
    );

    it.effect("says a one-off time already passed", () =>
      Effect.gen(function* () {
        const rig = yield* rigWith({
          create: (request) =>
            Effect.fail(
              new InvalidSchedule({
                taskId: request.taskId,
                reason: "once_in_past",
              })
            ),
        });
        const seen = yield* callTool(rig, projectThread, SCHEDULE_TASK_TOOL, {
          title: "Late",
          prompt: "Too late.",
          schedule: { kind: "once", at: "2020-01-01T00:00:00Z" },
        });

        assert.isTrue(seen.isError);
        assert.include(seen.text, "has passed, so nothing was scheduled");
      }).pipe(Effect.scoped)
    );
  });

  describe("role checks", () => {
    for (const role of ["subagent", "workflow_node", "judge"] as const) {
      it.effect(`refuses a ${role} caller for every schedule tool`, () =>
        Effect.gen(function* () {
          const rig = yield* rigWith();

          for (const [name, args] of EVERY_TOOL_CALL) {
            const seen = yield* callTool(
              rig,
              { threadId: CHILD, role },
              name,
              args
            );

            assert.isTrue(seen.isError);
            assert.strictEqual(seen.text, SCHEDULE_REFUSED_TEXT(name, role));
          }

          assert.strictEqual(totalOf(yield* Ref.get(rig.calls)), 0);
        }).pipe(Effect.scoped)
      );
    }

    it.effect(
      "refuses a scratch caller for every schedule tool, since its runs would have no project thread",
      () =>
        Effect.gen(function* () {
          const rig = yield* rigWith();

          for (const [name, args] of EVERY_TOOL_CALL) {
            const seen = yield* callTool(
              rig,
              { threadId: PROJECT_THREAD, role: "scratch" },
              name,
              args
            );

            assert.isTrue(seen.isError);
            assert.strictEqual(
              seen.text,
              `${name} is for project threads. A scheduled task sends its prompt into a project's project thread, and a scratch thread has none, so it did nothing. Tell the user to schedule it from a project.`
            );
          }

          assert.strictEqual(totalOf(yield* Ref.get(rig.calls)), 0);
        }).pipe(Effect.scoped),
      testLimit(20_000)
    );

    it.effect("refuses a conversation bound to no thread", () =>
      Effect.gen(function* () {
        const rig = yield* rigWith();
        const seen = yield* callTool(
          rig,
          { threadId: null, role: null },
          LIST_SCHEDULED_TASKS_TOOL,
          {}
        );

        assert.isTrue(seen.isError);
        assert.strictEqual(seen.text, UNBOUND_TEXT(LIST_SCHEDULED_TASKS_TOOL));
        assert.strictEqual(totalOf(yield* Ref.get(rig.calls)), 0);
      }).pipe(Effect.scoped)
    );
  });

  describe("list_scheduled_tasks", () => {
    it.effect(
      "lists the caller's project's tasks with their schedule, state, last run and weekday numbering",
      () =>
        Effect.gen(function* () {
          const rig = yield* rigWith({
            list: () =>
              Effect.succeed([
                lineOf(TASK, {
                  runCount: 2,
                  lastRun: Option.some({
                    at: CREATED_AT,
                    slot: CREATED_AT,
                    status: "failed",
                    error: Option.some("harness_failed"),
                  }),
                }),
                lineOf(ScheduledTaskId.make("scheduled-paused"), {
                  title: Title.make("Weekly review"),
                  enabled: false,
                  nextDueAt: Option.none(),
                }),
              ]),
          });
          const seen = yield* callTool(
            rig,
            projectThread,
            LIST_SCHEDULED_TASKS_TOOL,
            {}
          );

          assert.isFalse(seen.isError);
          assert.deepStrictEqual((yield* Ref.get(rig.calls)).list, [
            PROJECT_THREAD,
          ]);
          assert.include(seen.text, "This project has 2 scheduled tasks.");
          assert.include(
            seen.text,
            "Weekdays are numbered 0 for Sunday, 1 for Monday, through 6 for Saturday."
          );
          assert.include(
            seen.text,
            '- "Morning digest" (scheduled-known): every 30 minutes; on; next run 2026-12-11T08:00:00.000Z; last run failed at 2026-12-10T08:00:00.000Z (harness_failed); sent 2 times.'
          );
          assert.include(
            seen.text,
            "Prompt: Summarise what changed overnight."
          );
          assert.include(
            seen.text,
            '"Weekly review" (scheduled-paused): every 30 minutes; paused; it is paused, so nothing is due; it has not run yet'
          );
          assert.strictEqual(
            Option.getOrThrow(listOfDetails(seen.details)).count,
            2
          );
        }).pipe(Effect.scoped)
    );
  });

  describe("update_scheduled_task", () => {
    it.effect("passes only the fields given, with a decoded schedule", () =>
      Effect.gen(function* () {
        const rig = yield* rigWith();
        const seen = yield* callTool(
          rig,
          projectThread,
          UPDATE_SCHEDULED_TASK_TOOL,
          {
            task_id: ` ${TASK} `,
            schedule: { kind: "interval", minutes: 90 },
            enabled: true,
          }
        );
        const [request] = (yield* Ref.get(rig.calls)).update;

        assert.isFalse(seen.isError);
        assert.strictEqual(request?.taskId, TASK);
        assert.isTrue(Option.isNone(request?.title ?? Option.some("x")));
        assert.isTrue(Option.isNone(request?.prompt ?? Option.some("x")));
        assert.deepStrictEqual(
          request?.schedule,
          Option.some({ _tag: "Interval" as const, minutes: 90 })
        );
        assert.deepStrictEqual(request?.enabled, Option.some(true));
        assert.include(seen.text, "Updated scheduled task");
      }).pipe(Effect.scoped)
    );

    it.effect("refuses an update that changes nothing, calling nothing", () =>
      Effect.gen(function* () {
        const rig = yield* rigWith();
        const seen = yield* callTool(
          rig,
          projectThread,
          UPDATE_SCHEDULED_TASK_TOOL,
          { task_id: TASK }
        );

        assert.isTrue(seen.isError);
        assert.include(seen.text, "nothing was changed");
        assert.strictEqual(totalOf(yield* Ref.get(rig.calls)), 0);
      }).pipe(Effect.scoped)
    );

    it.effect("leaves another project's task alone and says so", () =>
      Effect.gen(function* () {
        const rig = yield* rigWith({
          update: (request) =>
            Effect.fail(
              new NotThisProjectsTask({
                taskId: request.taskId,
                callerThreadId: request.callerThreadId,
              })
            ),
        });
        const seen = yield* callTool(
          rig,
          projectThread,
          UPDATE_SCHEDULED_TASK_TOOL,
          { task_id: TASK, title: "Mine now" }
        );

        assert.isTrue(seen.isError);
        assert.include(seen.text, "belongs to another project");
      }).pipe(Effect.scoped)
    );
  });

  describe("delete_scheduled_task and run_scheduled_task_now", () => {
    it.effect("deletes by id and reports it", () =>
      Effect.gen(function* () {
        const rig = yield* rigWith();
        const seen = yield* callTool(
          rig,
          projectThread,
          DELETE_SCHEDULED_TASK_TOOL,
          { task_id: TASK }
        );
        const [target] = (yield* Ref.get(rig.calls)).remove;

        assert.isFalse(seen.isError);
        assert.strictEqual(target?.taskId, TASK);
        assert.isTrue(target?.commandId.startsWith("schedule-delete:"));
        assert.isFalse(
          Option.getOrThrow(removalOfDetails(seen.details)).alreadyDeleted
        );
        assert.include(seen.text, "it will not run again");
      }).pipe(Effect.scoped)
    );

    it.effect("runs a task now under its own command id", () =>
      Effect.gen(function* () {
        const rig = yield* rigWith();
        const seen = yield* callTool(
          rig,
          projectThread,
          RUN_SCHEDULED_TASK_NOW_TOOL,
          { task_id: TASK }
        );
        const [target] = (yield* Ref.get(rig.calls)).runNow;

        assert.isFalse(seen.isError);
        assert.strictEqual(target?.callerThreadId, PROJECT_THREAD);
        assert.isTrue(target?.commandId.startsWith("schedule-run_now:"));
        assert.include(seen.text, "arrives after your turn ends");
      }).pipe(Effect.scoped)
    );

    it.effect("names a missing, a deleted and an unreachable task", () =>
      Effect.gen(function* () {
        const outcomes = [
          [new ScheduledTaskNotFound({ taskId: TASK }), "No scheduled task"],
          [new ScheduledTaskDeletedError({ taskId: TASK }), "was deleted"],
          [
            new SchedulesUnavailable({
              operation: "run_now",
              retryable: true,
              cause: null,
            }),
            "could not run the scheduled task just now. Try once more",
          ],
        ] as const;

        for (const [error, text] of outcomes) {
          const rig = yield* rigWith({ runNow: () => Effect.fail(error) });
          const seen = yield* callTool(
            rig,
            projectThread,
            RUN_SCHEDULED_TASK_NOW_TOOL,
            { task_id: TASK }
          );

          assert.isTrue(seen.isError);
          assert.include(seen.text, text);
        }
      }).pipe(Effect.scoped)
    );
  });
});
