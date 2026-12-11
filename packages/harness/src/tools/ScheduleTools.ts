import {
  IntervalMinutes,
  ScheduledPrompt,
  TimeOfDay,
  Weekday,
} from "@cairn/domain/aggregates/ScheduledTask";
import type {
  ActiveScheduledTask,
  InvalidSchedule,
  ScheduledRun,
  ScheduledTaskDeletedError,
  ScheduledTaskExists,
  ScheduledTaskNotFound,
  TaskSchedule,
} from "@cairn/domain/aggregates/ScheduledTask";
import type { ThreadNotFound } from "@cairn/domain/aggregates/Thread";
import { ProjectId, ScheduledTaskId, ThreadId } from "@cairn/domain/Ids";
import { RequestId } from "@cairn/domain/Ports";
import {
  DELETE_SCHEDULED_TASK_TOOL,
  LIST_SCHEDULED_TASKS_TOOL,
  RUN_SCHEDULED_TASK_NOW_TOOL,
  SCHEDULE_TASK_TOOL,
  UPDATE_SCHEDULED_TASK_TOOL,
} from "@cairn/domain/SubagentTools";
import { NonNegativeInt, Title } from "@cairn/domain/Types";
import type { ThreadRole } from "@cairn/domain/Types";
import type { ScheduledTaskLine } from "@cairn/domain/views/ScheduledTasksView";
import type { Context as ChordContext } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type {
  Extension,
  ToolExecutionApi,
  ToolExecutionResult,
  ToolRegistration,
} from "@earendil-works/pi-durable";
import { defineExtension } from "@earendil-works/pi-durable";
import {
  Cause,
  Context,
  DateTime,
  Effect,
  Exit,
  Layer,
  Option,
  Random,
  Result,
  Schema,
  SchemaTransformation,
} from "effect";

import { durableRunner } from "../pi/Durable.ts";
import type { DurableRunner } from "../pi/Durable.ts";
import { readThreadBinding } from "../pi/ThreadDoc.ts";
import type { ThreadBinding } from "../pi/ThreadDoc.ts";
import { errorResult } from "./CodingTools.ts";
import {
  toJsonValue,
  toolArgumentsDecoder,
  toolParameters,
} from "./SchemaParams.ts";
import type { JsonSchemaObject } from "./SchemaParams.ts";
import { NO_ROLE_TEXT, UNBOUND_TEXT } from "./SubagentTools.ts";

export const SCHEDULE_TOOLS_EXTENSION = "cairn.schedule-tools";

export const SCHEDULE_KEY_MEMO = "cairn.schedule.key";

export const SCHEDULED_TASK_PREFIX = "scheduled-";

export const LISTED_PROMPT_LIMIT = 500;

export const EVERY_WEEKDAY: ReadonlyArray<number> = [0, 1, 2, 3, 4, 5, 6];

export const WEEKDAY_NAMES: ReadonlyArray<string> = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

export const WEEKDAY_NUMBERING_TEXT =
  "Weekdays are numbered 0 for Sunday, 1 for Monday, through 6 for Saturday.";

export interface CreateScheduledTaskRequest {
  readonly callerThreadId: ThreadId;
  readonly taskId: ScheduledTaskId;
  readonly commandId: RequestId;
  readonly title: Title;
  readonly prompt: ScheduledPrompt;
  readonly schedule: TaskSchedule;
}

export interface UpdateScheduledTaskRequest {
  readonly callerThreadId: ThreadId;
  readonly taskId: ScheduledTaskId;
  readonly commandId: RequestId;
  readonly title: Option.Option<Title>;
  readonly prompt: Option.Option<ScheduledPrompt>;
  readonly schedule: Option.Option<TaskSchedule>;
  readonly enabled: Option.Option<boolean>;
}

export interface ScheduledTaskTarget {
  readonly callerThreadId: ThreadId;
  readonly taskId: ScheduledTaskId;
  readonly commandId: RequestId;
}

export const ScheduledTaskRemoval = Schema.Struct({
  taskId: ScheduledTaskId,
  title: Title,
  alreadyDeleted: Schema.Boolean,
});

export type ScheduledTaskRemoval = typeof ScheduledTaskRemoval.Type;

export class NotThisProjectsTask extends Schema.TaggedError<NotThisProjectsTask>()(
  "NotThisProjectsTask",
  { taskId: ScheduledTaskId, callerThreadId: ThreadId }
) {}

export class NoProjectThreadToSchedule extends Schema.TaggedError<NoProjectThreadToSchedule>()(
  "NoProjectThreadToSchedule",
  { projectId: ProjectId, scratch: Schema.Boolean }
) {}

export const ScheduleOperation = Schema.Literals([
  "create",
  "list",
  "update",
  "delete",
  "run_now",
]);

export type ScheduleOperation = typeof ScheduleOperation.Type;

export class SchedulesUnavailable extends Schema.TaggedError<SchedulesUnavailable>()(
  "SchedulesUnavailable",
  {
    operation: ScheduleOperation,
    retryable: Schema.Boolean,
    cause: Schema.Defect(),
  }
) {}

export type CreateScheduledTaskError =
  | ThreadNotFound
  | NoProjectThreadToSchedule
  | ScheduledTaskExists
  | InvalidSchedule
  | SchedulesUnavailable;

export type ListScheduledTasksError = ThreadNotFound | SchedulesUnavailable;

export type OwnedTaskError =
  | ThreadNotFound
  | ScheduledTaskNotFound
  | ScheduledTaskDeletedError
  | NotThisProjectsTask
  | SchedulesUnavailable;

export type UpdateScheduledTaskError = OwnedTaskError | InvalidSchedule;

export type DeleteScheduledTaskError =
  | ThreadNotFound
  | ScheduledTaskNotFound
  | NotThisProjectsTask
  | SchedulesUnavailable;

export class ScheduleOperations extends Context.Service<
  ScheduleOperations,
  {
    create(
      request: CreateScheduledTaskRequest
    ): Effect.Effect<ScheduledTaskLine, CreateScheduledTaskError>;
    list(
      callerThreadId: ThreadId
    ): Effect.Effect<ReadonlyArray<ScheduledTaskLine>, ListScheduledTasksError>;
    update(
      request: UpdateScheduledTaskRequest
    ): Effect.Effect<ScheduledTaskLine, UpdateScheduledTaskError>;
    remove(
      target: ScheduledTaskTarget
    ): Effect.Effect<ScheduledTaskRemoval, DeleteScheduledTaskError>;
    runNow(
      target: ScheduledTaskTarget
    ): Effect.Effect<ScheduledTaskLine, OwnedTaskError>;
  }
>()("cairn/harness/tools/ScheduleTools/ScheduleOperations") {}

const trimmed = <A>(schema: Schema.Codec<A, string>, description: string) =>
  Schema.String.annotate({ description }).pipe(
    Schema.decodeTo(schema, SchemaTransformation.trim())
  );

const OFFSET_PATTERN = /(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/u;

const OnceAt = Schema.String.check(Schema.isPattern(OFFSET_PATTERN))
  .annotate({
    description:
      'When it runs, as an ISO 8601 date and time with its UTC offset, such as "2026-12-11T09:00:00+01:00" or "2026-12-11T08:00:00Z". It must be in the future.',
  })
  .pipe(Schema.decodeTo(Schema.DateTimeUtcFromString));

const TimeZoneArg = Schema.String.annotate({
  description:
    'The IANA time zone the time is read in, such as "Europe/Madrid". Ask the user when you do not know theirs.',
}).pipe(Schema.decodeTo(Schema.TimeZoneNamedFromString));

export const IntervalScheduleArg = Schema.Struct({
  kind: Schema.Literal("interval"),
  minutes: IntervalMinutes.annotate({
    description: "How many minutes apart its runs are, 1 at least.",
  }),
});

export const DailyScheduleArg = Schema.Struct({
  kind: Schema.Literal("daily"),
  time: TimeOfDay.annotate({
    description: 'The local time of day, 24-hour "HH:MM", such as "09:30".',
  }),
  weekdays: Schema.optionalKey(
    Schema.Array(Weekday)
      .check(Schema.isMinLength(1), Schema.isMaxLength(7))
      .annotate({
        description: `Optional, default every day. The days it runs on. ${WEEKDAY_NUMBERING_TEXT} Monday to Friday is [1, 2, 3, 4, 5].`,
      })
  ),
  time_zone: TimeZoneArg,
});

export const OnceScheduleArg = Schema.Struct({
  kind: Schema.Literal("once"),
  at: OnceAt,
});

export const ScheduleArg = Schema.Union([
  IntervalScheduleArg,
  DailyScheduleArg,
  OnceScheduleArg,
]).annotate({
  description:
    'When it runs: {"kind": "interval", "minutes": n} every n minutes; {"kind": "daily", "time": "HH:MM", "weekdays": [...], "time_zone": "Area/City"} at a local time on chosen weekdays; or {"kind": "once", "at": "<ISO date and time with offset>"} one time.',
});

export type ScheduleArg = typeof ScheduleArg.Type;

export const scheduleOf = (arg: ScheduleArg): TaskSchedule => {
  switch (arg.kind) {
    case "interval": {
      return { _tag: "Interval", minutes: arg.minutes };
    }
    case "daily": {
      return {
        _tag: "Daily",
        time: arg.time,
        weekdays: arg.weekdays ?? EVERY_WEEKDAY,
        timeZone: arg.time_zone,
      };
    }
    case "once": {
      return { _tag: "Once", at: arg.at };
    }
    default: {
      return arg satisfies never;
    }
  }
};

const TASK_ID_TEXT =
  "The scheduled task's id, as schedule_task or list_scheduled_tasks gave it.";

export const ScheduleTaskArgs = Schema.Struct({
  title: trimmed(Title, "A short name for the task, a few words."),
  prompt: trimmed(
    ScheduledPrompt,
    "The message this project's project thread receives each time the task runs. It is read later with no memory of this conversation beyond what the thread kept, so say everything the run needs."
  ),
  schedule: ScheduleArg,
});

export type ScheduleTaskArgs = typeof ScheduleTaskArgs.Type;

export const ListScheduledTasksArgs = Schema.Struct({});

const NO_PARAMETERS: JsonSchemaObject = { type: "object", properties: {} };

export const UpdateScheduledTaskArgs = Schema.Struct({
  task_id: trimmed(ScheduledTaskId, TASK_ID_TEXT),
  title: Schema.optionalKey(
    trimmed(Title, "Optional. A new short name for the task.")
  ),
  prompt: Schema.optionalKey(
    trimmed(ScheduledPrompt, "Optional. A new prompt for its runs.")
  ),
  schedule: Schema.optionalKey(ScheduleArg),
  enabled: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "Optional. false pauses the task and takes its next run away; true turns it back on from now.",
    })
  ),
});

export type UpdateScheduledTaskArgs = typeof UpdateScheduledTaskArgs.Type;

export const TaskIdArgs = Schema.Struct({
  task_id: trimmed(ScheduledTaskId, TASK_ID_TEXT),
});

export type TaskIdArgs = typeof TaskIdArgs.Type;

export const ScheduledTaskDetails = Schema.Struct({
  taskId: ScheduledTaskId,
  title: Title,
  enabled: Schema.Boolean,
  nextDueAt: Schema.OptionFromNullOr(Schema.DateTimeUtc),
});

export type ScheduledTaskDetails = typeof ScheduledTaskDetails.Type;

export const ScheduledTaskListDetails = Schema.Struct({
  count: NonNegativeInt,
});

export const SCHEDULE_TASK_DESCRIPTION = `Schedule a task for this project: Cairn sends its prompt into this project's project thread on its own, every so many minutes, at a local time on chosen weekdays, or once, and the thread answers it with its own model and modes. Use it when the user asks for something to happen later or again and again. It returns the task's id and its next run. ${WEEKDAY_NUMBERING_TEXT}`;

export const LIST_SCHEDULED_TASKS_DESCRIPTION = `List this project's scheduled tasks, each with its id, schedule, whether it is on, its next run, how its last run went and its prompt. ${WEEKDAY_NUMBERING_TEXT} When a run of a task brings you its prompt, do what it asks; do not call this to find the task.`;

export const UPDATE_SCHEDULED_TASK_DESCRIPTION =
  "Change one of this project's scheduled tasks: its title, prompt or schedule, or pause and resume it with enabled. Give only what changes. An edit that keeps the schedule keeps the next run where it was.";

export const DELETE_SCHEDULED_TASK_DESCRIPTION =
  "Delete one of this project's scheduled tasks for good: no run of it comes after this. To keep the task but hold its runs, call update_scheduled_task with enabled false.";

export const RUN_SCHEDULED_TASK_NOW_DESCRIPTION =
  "Run one of this project's scheduled tasks once now, without moving its next run: its prompt goes into this project's project thread as a brain input. When this is that thread, the prompt arrives after your turn ends.";

const encodeTask = toJsonValue(ScheduledTaskDetails);
const encodeRemoval = toJsonValue(ScheduledTaskRemoval);
const encodeList = toJsonValue(ScheduledTaskListDetails);

const decodeTaskDetails = Schema.decodeUnknownOption(
  Schema.toCodecJson(ScheduledTaskDetails)
);
const decodeRemovalDetails = Schema.decodeUnknownOption(
  Schema.toCodecJson(ScheduledTaskRemoval)
);
const decodeListDetails = Schema.decodeUnknownOption(
  Schema.toCodecJson(ScheduledTaskListDetails)
);

export const scheduledTaskOfDetails = (
  details: unknown
): Option.Option<ScheduledTaskDetails> => decodeTaskDetails(details);

export const removalOfDetails = (
  details: unknown
): Option.Option<ScheduledTaskRemoval> => decodeRemovalDetails(details);

export const listOfDetails = (
  details: unknown
): Option.Option<typeof ScheduledTaskListDetails.Type> =>
  decodeListDetails(details);

const json = JSON.stringify;

const ROLE_NAMES: Readonly<Record<ThreadRole, string>> = {
  project: "a project thread",
  scratch: "a scratch thread",
  subagent: "a subagent",
  workflow_node: "a workflow node",
  judge: "a judge",
};

export const SCHEDULE_REFUSED_TEXT = (tool: string, role: ThreadRole) => {
  if (role === "judge") {
    return `${tool} is not available to a judge, so it did nothing.`;
  }

  return role === "scratch"
    ? `${tool} is for project threads. A scheduled task sends its prompt into a project's project thread, and a scratch thread has none, so it did nothing. Tell the user to schedule it from a project.`
    : `${tool} is for project threads, and this thread is ${ROLE_NAMES[role]}, which cannot schedule tasks, so it did nothing. Mention the later work in your report instead.`;
};

interface Caller {
  readonly threadId: ThreadId;
}

const callerOf = (
  tool: string,
  binding: ThreadBinding
): Result.Result<Caller, string> => {
  if (Option.isNone(binding.threadId)) {
    return Result.fail(UNBOUND_TEXT(tool));
  }

  if (Option.isNone(binding.role)) {
    return Result.fail(NO_ROLE_TEXT(tool));
  }

  return binding.role.value === "project"
    ? Result.succeed({ threadId: binding.threadId.value })
    : Result.fail(SCHEDULE_REFUSED_TEXT(tool, binding.role.value));
};

const said = (text: string, details: JsonValue): ToolExecutionResult => ({
  output: [{ type: "text", text }],
  details,
});

const refuse = (text: string): Effect.Effect<ToolExecutionResult> =>
  Effect.succeed(errorResult(text));

const STOPPED_TEXT = "The tool call was stopped before it finished.";

const run = async (
  runner: DurableRunner,
  effect: Effect.Effect<ToolExecutionResult>,
  context: ChordContext
): Promise<ToolExecutionResult> =>
  Exit.match(await runner.exit(effect, context), {
    onSuccess: (result) => result,
    onFailure: (cause) =>
      errorResult(
        Cause.hasInterruptsOnly(cause) ? STOPPED_TEXT : Cause.pretty(cause)
      ),
  });

const mintKey = Effect.map(
  Effect.all([
    Random.nextIntBetween(0, Number.MAX_SAFE_INTEGER),
    Random.nextIntBetween(0, Number.MAX_SAFE_INTEGER),
  ]),
  ([high, low]) =>
    `${high.toString(36).padStart(11, "0")}${low.toString(36).padStart(11, "0")}`
);

const keyOf = async (
  api: ToolExecutionApi,
  runner: DurableRunner,
  context: ChordContext
): Promise<string> =>
  await api.memo<string>(SCHEDULE_KEY_MEMO, runner.sync(mintKey), context);

export const scheduledTaskIdOf = (key: string): ScheduledTaskId =>
  ScheduledTaskId.make(`${SCHEDULED_TASK_PREFIX}${key}`);

const commandIdOf = (operation: ScheduleOperation, key: string): RequestId =>
  RequestId.make(`schedule-${operation}:${key}`);

const plural = (count: number, word: string): string =>
  `${String(count)} ${word}${count === 1 ? "" : "s"}`;

const weekdayList = (weekdays: ReadonlyArray<number>): string => {
  const days = [...new Set(weekdays)].toSorted((left, right) => left - right);

  return days.length === EVERY_WEEKDAY.length
    ? "every day"
    : `on ${days.map((day) => `${WEEKDAY_NAMES[day] ?? String(day)} (${String(day)})`).join(", ")}`;
};

export const scheduleText = (schedule: TaskSchedule): string => {
  switch (schedule._tag) {
    case "Interval": {
      return `every ${plural(schedule.minutes, "minute")}`;
    }
    case "Daily": {
      return `at ${schedule.time} ${schedule.timeZone.id} time, ${weekdayList(schedule.weekdays)}`;
    }
    case "Once": {
      return `once, at ${DateTime.formatIso(schedule.at)}`;
    }
    default: {
      return schedule satisfies never;
    }
  }
};

const momentText = (at: DateTime.Utc, schedule: TaskSchedule): string =>
  schedule._tag === "Daily"
    ? `${DateTime.formatIsoOffset(DateTime.setZone(at, schedule.timeZone))} (${schedule.timeZone.id})`
    : DateTime.formatIso(at);

export const nextRunText = (task: ActiveScheduledTask): string => {
  if (!task.enabled) {
    return "it is paused, so nothing is due";
  }

  return Option.match(task.nextDueAt, {
    onNone: () => "nothing is due",
    onSome: (at) => `next run ${momentText(at, task.schedule)}`,
  });
};

const lastRunText = (lastRun: Option.Option<ScheduledRun>): string =>
  Option.match(lastRun, {
    onNone: () => "it has not run yet",
    onSome: (last) =>
      `last run ${last.status} at ${DateTime.formatIso(last.at)}${Option.match(
        last.error,
        { onNone: () => "", onSome: (reason) => ` (${reason})` }
      )}`,
  });

const nameOf = (taskId: ScheduledTaskId, title: string): string =>
  `${json(title)} (${taskId})`;

export const createdText = (line: ScheduledTaskLine): string =>
  `Scheduled task ${nameOf(line.taskId, line.task.title)} for this project, ${scheduleText(line.task.schedule)}; ${nextRunText(line.task)}. Each run sends its prompt into this project's project thread as a brain input.`;

export const updatedText = (line: ScheduledTaskLine): string =>
  `Updated scheduled task ${nameOf(line.taskId, line.task.title)}: ${scheduleText(line.task.schedule)}; ${nextRunText(line.task)}.`;

export const removedText = (removal: ScheduledTaskRemoval): string =>
  removal.alreadyDeleted
    ? `Scheduled task ${nameOf(removal.taskId, removal.title)} was already deleted.`
    : `Deleted scheduled task ${nameOf(removal.taskId, removal.title)}; it will not run again.`;

export const ranNowText = (line: ScheduledTaskLine): string =>
  `Running scheduled task ${nameOf(line.taskId, line.task.title)} once now: its prompt goes into this project's project thread as a brain input, and when this is that thread it arrives after your turn ends. Its schedule is unchanged; ${nextRunText(line.task)}.`;

const cutPrompt = (prompt: string): string =>
  prompt.length <= LISTED_PROMPT_LIMIT
    ? prompt
    : `${prompt.slice(0, LISTED_PROMPT_LIMIT)} [cut at ${String(LISTED_PROMPT_LIMIT)} of ${String(prompt.length)} characters]`;

const taskLines = (line: ScheduledTaskLine): ReadonlyArray<string> => [
  `- ${nameOf(line.taskId, line.task.title)}: ${scheduleText(line.task.schedule)}; ${line.task.enabled ? "on" : "paused"}; ${nextRunText(line.task)}; ${lastRunText(line.task.lastRun)}; sent ${plural(line.task.runCount, "time")}.`,
  `  Prompt: ${cutPrompt(line.task.prompt)}`,
];

export const listText = (lines: ReadonlyArray<ScheduledTaskLine>): string =>
  lines.length === 0
    ? "This project has no scheduled tasks."
    : [
        `This project has ${plural(lines.length, "scheduled task")}. ${WEEKDAY_NUMBERING_TEXT}`,
        ...lines.flatMap(taskLines),
      ].join("\n");

const detailsOf = (line: ScheduledTaskLine): JsonValue =>
  encodeTask({
    taskId: line.taskId,
    title: line.task.title,
    enabled: line.task.enabled,
    nextDueAt: line.task.enabled ? line.task.nextDueAt : Option.none(),
  });

const OPERATION_WORDS: Readonly<Record<ScheduleOperation, string>> = {
  create: "schedule the task",
  list: "list this project's scheduled tasks",
  update: "change the scheduled task",
  delete: "delete the scheduled task",
  run_now: "run the scheduled task",
};

export const unavailableText = (error: SchedulesUnavailable): string =>
  `Cairn could not ${OPERATION_WORDS[error.operation]} just now. ${error.retryable ? "Try once more; if it fails again, tell the user." : "Tell the user."}`;

const NO_RECORD_TEXT =
  "Cairn has no record of this thread, so it cannot manage scheduled tasks.";

const noProjectThreadText = (error: NoProjectThreadToSchedule): string =>
  error.scratch
    ? "A scheduled task sends its prompt into a project's project thread, and the scratch project has none, so nothing was scheduled. Tell the user to schedule it from a project."
    : "A scheduled task sends its prompt into this project's project thread, and the project has none now, so nothing was scheduled. Tell the user.";

const notFoundText = (error: ScheduledTaskNotFound): string =>
  `No scheduled task ${error.taskId} exists. Call list_scheduled_tasks for this project's task ids.`;

const deletedText = (error: ScheduledTaskDeletedError): string =>
  `Scheduled task ${error.taskId} was deleted, so it was left alone. Schedule a new one with schedule_task if it is still wanted.`;

const notThisProjectsText = (error: NotThisProjectsTask): string =>
  `Scheduled task ${error.taskId} belongs to another project, so it was left alone. A thread manages only its own project's tasks; call list_scheduled_tasks for them.`;

const onceInPastText = (what: string): string =>
  `The time given for a one-off task has passed, so ${what}. Pass a time in the future, with its UTC offset.`;

const NO_CHANGE_TEXT = `${UPDATE_SCHEDULED_TASK_TOOL} needs at least one of title, prompt, schedule or enabled, so nothing was changed.`;

interface ToolSpec<A> {
  readonly name: string;
  readonly description: string;
  readonly parameters: Schema.Codec<A, unknown>;
  readonly offered: JsonSchemaObject;
  run(
    args: A,
    caller: Caller,
    api: ToolExecutionApi,
    context: ChordContext
  ): Promise<ToolExecutionResult>;
}

const registrationOf = <A>(spec: ToolSpec<A>): ToolRegistration => {
  const decode = toolArgumentsDecoder(spec.name, spec.parameters);

  return {
    name: spec.name,
    description: spec.description,
    parameters: spec.offered,
    replay: "safe",
    execute: async (args: unknown, api, context) => {
      const binding = await readThreadBinding(api, api.conversationId, context);
      const caller = callerOf(spec.name, binding);

      if (Result.isFailure(caller)) {
        return errorResult(caller.failure);
      }

      const decoded = decode(args);

      if (Result.isFailure(decoded)) {
        return errorResult(decoded.failure.message);
      }

      return await spec.run(decoded.success, caller.success, api, context);
    },
  };
};

const hasChange = (args: UpdateScheduledTaskArgs): boolean =>
  args.title !== undefined ||
  args.prompt !== undefined ||
  args.schedule !== undefined ||
  args.enabled !== undefined;

export class ScheduleTools extends Context.Service<
  ScheduleTools,
  { readonly extension: Extension }
>()("cairn/harness/tools/ScheduleTools") {
  static readonly layerNoDeps = Layer.effect(
    ScheduleTools,
    Effect.gen(function* () {
      const operations = yield* ScheduleOperations;
      const runner = yield* durableRunner;

      const schedule = registrationOf({
        name: SCHEDULE_TASK_TOOL,
        description: SCHEDULE_TASK_DESCRIPTION,
        parameters: ScheduleTaskArgs,
        offered: toolParameters(ScheduleTaskArgs),
        run: async (args, caller, api, context) => {
          const key = await keyOf(api, runner, context);

          return await run(
            runner,
            operations
              .create({
                callerThreadId: caller.threadId,
                taskId: scheduledTaskIdOf(key),
                commandId: commandIdOf("create", key),
                title: args.title,
                prompt: args.prompt,
                schedule: scheduleOf(args.schedule),
              })
              .pipe(
                Effect.map((line) => said(createdText(line), detailsOf(line))),
                Effect.catchTags({
                  ThreadNotFound: () => refuse(NO_RECORD_TEXT),
                  NoProjectThreadToSchedule: (error) =>
                    refuse(noProjectThreadText(error)),
                  ScheduledTaskExists: () =>
                    refuse(
                      `The new task's id is already taken, so nothing was scheduled. Call ${SCHEDULE_TASK_TOOL} again.`
                    ),
                  InvalidSchedule: () =>
                    refuse(onceInPastText("nothing was scheduled")),
                  SchedulesUnavailable: (error) =>
                    refuse(unavailableText(error)),
                })
              ),
            context
          );
        },
      });

      const list = registrationOf({
        name: LIST_SCHEDULED_TASKS_TOOL,
        description: LIST_SCHEDULED_TASKS_DESCRIPTION,
        parameters: ListScheduledTasksArgs,
        offered: NO_PARAMETERS,
        run: async (_args, caller, _api, context) =>
          await run(
            runner,
            operations.list(caller.threadId).pipe(
              Effect.map((lines) =>
                said(listText(lines), encodeList({ count: lines.length }))
              ),
              Effect.catchTags({
                ThreadNotFound: () => refuse(NO_RECORD_TEXT),
                SchedulesUnavailable: (error) => refuse(unavailableText(error)),
              })
            ),
            context
          ),
      });

      const update = registrationOf({
        name: UPDATE_SCHEDULED_TASK_TOOL,
        description: UPDATE_SCHEDULED_TASK_DESCRIPTION,
        parameters: UpdateScheduledTaskArgs,
        offered: toolParameters(UpdateScheduledTaskArgs),
        run: async (args, caller, api, context) => {
          if (!hasChange(args)) {
            return errorResult(NO_CHANGE_TEXT);
          }

          const key = await keyOf(api, runner, context);

          return await run(
            runner,
            operations
              .update({
                callerThreadId: caller.threadId,
                taskId: args.task_id,
                commandId: commandIdOf("update", key),
                title: Option.fromUndefinedOr(args.title),
                prompt: Option.fromUndefinedOr(args.prompt),
                schedule: Option.map(
                  Option.fromUndefinedOr(args.schedule),
                  scheduleOf
                ),
                enabled: Option.fromUndefinedOr(args.enabled),
              })
              .pipe(
                Effect.map((line) => said(updatedText(line), detailsOf(line))),
                Effect.catchTags({
                  ThreadNotFound: () => refuse(NO_RECORD_TEXT),
                  ScheduledTaskNotFound: (error) => refuse(notFoundText(error)),
                  ScheduledTaskDeletedError: (error) =>
                    refuse(deletedText(error)),
                  NotThisProjectsTask: (error) =>
                    refuse(notThisProjectsText(error)),
                  InvalidSchedule: () =>
                    refuse(onceInPastText("nothing was changed")),
                  SchedulesUnavailable: (error) =>
                    refuse(unavailableText(error)),
                })
              ),
            context
          );
        },
      });

      const remove = registrationOf({
        name: DELETE_SCHEDULED_TASK_TOOL,
        description: DELETE_SCHEDULED_TASK_DESCRIPTION,
        parameters: TaskIdArgs,
        offered: toolParameters(TaskIdArgs),
        run: async (args, caller, api, context) => {
          const key = await keyOf(api, runner, context);

          return await run(
            runner,
            operations
              .remove({
                callerThreadId: caller.threadId,
                taskId: args.task_id,
                commandId: commandIdOf("delete", key),
              })
              .pipe(
                Effect.map((removal) =>
                  said(removedText(removal), encodeRemoval(removal))
                ),
                Effect.catchTags({
                  ThreadNotFound: () => refuse(NO_RECORD_TEXT),
                  ScheduledTaskNotFound: (error) => refuse(notFoundText(error)),
                  NotThisProjectsTask: (error) =>
                    refuse(notThisProjectsText(error)),
                  SchedulesUnavailable: (error) =>
                    refuse(unavailableText(error)),
                })
              ),
            context
          );
        },
      });

      const runNow = registrationOf({
        name: RUN_SCHEDULED_TASK_NOW_TOOL,
        description: RUN_SCHEDULED_TASK_NOW_DESCRIPTION,
        parameters: TaskIdArgs,
        offered: toolParameters(TaskIdArgs),
        run: async (args, caller, api, context) => {
          const key = await keyOf(api, runner, context);

          return await run(
            runner,
            operations
              .runNow({
                callerThreadId: caller.threadId,
                taskId: args.task_id,
                commandId: commandIdOf("run_now", key),
              })
              .pipe(
                Effect.map((line) => said(ranNowText(line), detailsOf(line))),
                Effect.catchTags({
                  ThreadNotFound: () => refuse(NO_RECORD_TEXT),
                  ScheduledTaskNotFound: (error) => refuse(notFoundText(error)),
                  ScheduledTaskDeletedError: (error) =>
                    refuse(deletedText(error)),
                  NotThisProjectsTask: (error) =>
                    refuse(notThisProjectsText(error)),
                  SchedulesUnavailable: (error) =>
                    refuse(unavailableText(error)),
                })
              ),
            context
          );
        },
      });

      return ScheduleTools.of({
        extension: defineExtension({
          name: SCHEDULE_TOOLS_EXTENSION,
          tools: [schedule, list, update, remove, runNow],
        }),
      });
    })
  );
}
