import * as Domain from "@alchemy.run/domain";
import { Cron, DateTime, Duration, Effect, Option, Schema } from "effect";

import { AuthMiddleware, Forbidden } from "../Auth.ts";
import { commandBrainWide } from "../CommandAccess.ts";
import { ProjectId, ScheduledTaskId } from "../Ids.ts";
import {
  BRIEF_TEXT_MAX_LENGTH,
  Title,
  TrimmedNonEmptyString,
} from "../Types.ts";

export const SCHEDULED_PROMPT_MAX_LENGTH = BRIEF_TEXT_MAX_LENGTH - 1024;

export const ScheduledPrompt = TrimmedNonEmptyString.check(
  Schema.isMaxLength(SCHEDULED_PROMPT_MAX_LENGTH)
);

export type ScheduledPrompt = typeof ScheduledPrompt.Type;

export const MAX_INTERVAL_MINUTES = 366 * 24 * 60;

export const IntervalMinutes = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: MAX_INTERVAL_MINUTES })
);

export const TimeOfDay = Schema.String.check(
  Schema.isPattern(/^(?:[01]\d|2[0-3]):[0-5]\d$/u)
);

export type TimeOfDay = typeof TimeOfDay.Type;

export const Weekday = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: 6 })
);

export const Weekdays = Schema.Array(Weekday).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(7)
);

export const TaskSchedule = Schema.Union([
  Schema.TaggedStruct("Interval", { minutes: IntervalMinutes }),
  Schema.TaggedStruct("Daily", {
    time: TimeOfDay,
    weekdays: Weekdays,
    timeZone: Schema.TimeZoneNamed,
  }),
  Schema.TaggedStruct("Once", { at: Schema.DateTimeUtc }),
]);

export type TaskSchedule = typeof TaskSchedule.Type;

export type DailySchedule = Extract<TaskSchedule, { readonly _tag: "Daily" }>;

export const ScheduledRunStatus = Schema.Literals([
  "sent",
  "skipped",
  "failed",
  "missed",
]);

export type ScheduledRunStatus = typeof ScheduledRunStatus.Type;

export const RecordedRunStatus = Schema.Literals(["sent", "skipped", "failed"]);

export type RecordedRunStatus = typeof RecordedRunStatus.Type;

export const ScheduledRunFailure = Schema.Literals([
  "project_missing",
  "no_project_thread",
  "thread_archived",
  "harness_failed",
]);

export type ScheduledRunFailure = typeof ScheduledRunFailure.Type;

export const ScheduledRun = Schema.Struct({
  at: Schema.DateTimeUtc,
  slot: Schema.DateTimeUtc,
  status: ScheduledRunStatus,
  error: Schema.OptionFromNullOr(ScheduledRunFailure),
});

export type ScheduledRun = typeof ScheduledRun.Type;

export const RunCount = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const ActiveScheduledTask = Schema.TaggedStruct("Active", {
  projectId: ProjectId,
  title: Title,
  prompt: ScheduledPrompt,
  schedule: TaskSchedule,
  enabled: Schema.Boolean,
  nextDueAt: Schema.OptionFromNullOr(Schema.DateTimeUtc),
  lastRun: Schema.OptionFromNullOr(ScheduledRun),
  lastSentAt: Schema.OptionFromNullOr(Schema.DateTimeUtc),
  runCount: RunCount,
  createdAt: Schema.DateTimeUtc,
});

export type ActiveScheduledTask = typeof ActiveScheduledTask.Type;

export const ScheduledTaskState = Schema.Union([
  Schema.TaggedStruct("Absent", {}),
  ActiveScheduledTask,
  Schema.TaggedStruct("Deleted", {
    projectId: ProjectId,
    title: Title,
    deletedAt: Schema.DateTimeUtc,
  }),
]);

export type ScheduledTaskState = typeof ScheduledTaskState.Type;

export class ScheduledTaskCreated extends Domain.Event("ScheduledTaskCreated", {
  projectId: ProjectId,
  title: Title,
  prompt: ScheduledPrompt,
  schedule: TaskSchedule,
  nextDueAt: Schema.OptionFromNullOr(Schema.DateTimeUtc),
}) {}

export class ScheduledTaskUpdated extends Domain.Event("ScheduledTaskUpdated", {
  title: Title,
  prompt: ScheduledPrompt,
  schedule: TaskSchedule,
  nextDueAt: Schema.OptionFromNullOr(Schema.DateTimeUtc),
}) {}

export class ScheduledTaskEnabled extends Domain.Event("ScheduledTaskEnabled", {
  nextDueAt: Schema.OptionFromNullOr(Schema.DateTimeUtc),
}) {}

export class ScheduledTaskDisabled extends Domain.Event(
  "ScheduledTaskDisabled",
  {}
) {}

export class ScheduledTaskDeleted extends Domain.Event(
  "ScheduledTaskDeleted",
  {}
) {}

export class ScheduledTaskDue extends Domain.Event("ScheduledTaskDue", {
  slot: Schema.DateTimeUtc,
  projectId: ProjectId,
  title: Title,
  prompt: ScheduledPrompt,
  manual: Schema.Boolean,
  lastSentAt: Schema.OptionFromNullOr(Schema.DateTimeUtc),
  nextDueAt: Schema.OptionFromNullOr(Schema.DateTimeUtc),
}) {}

export class ScheduledSlotMissed extends Domain.Event("ScheduledSlotMissed", {
  slot: Schema.DateTimeUtc,
  nextDueAt: Schema.OptionFromNullOr(Schema.DateTimeUtc),
}) {}

export class ScheduledRunRecorded extends Domain.Event("ScheduledRunRecorded", {
  slot: Schema.DateTimeUtc,
  status: RecordedRunStatus,
  error: Schema.OptionFromNullOr(ScheduledRunFailure),
}) {}

export class ScheduledTaskExists extends Domain.Rejection(
  "ScheduledTaskExists",
  { taskId: ScheduledTaskId },
  { httpApiStatus: 409 }
) {}

export class ScheduledTaskNotFound extends Domain.Rejection(
  "ScheduledTaskNotFound",
  { taskId: ScheduledTaskId },
  { httpApiStatus: 404 }
) {}

export class ScheduledTaskDeletedError extends Domain.Rejection(
  "ScheduledTaskDeletedError",
  { taskId: ScheduledTaskId },
  { httpApiStatus: 409 }
) {}

export const InvalidScheduleReason = Schema.Literals(["once_in_past"]);

export class InvalidSchedule extends Domain.Rejection(
  "InvalidSchedule",
  { taskId: ScheduledTaskId, reason: InvalidScheduleReason },
  { httpApiStatus: 400 }
) {}

export class CreateScheduledTask extends Domain.Command("CreateScheduledTask", {
  middleware: [AuthMiddleware],
  input: {
    taskId: ScheduledTaskId,
    projectId: ProjectId,
    title: Title,
    prompt: ScheduledPrompt,
    schedule: TaskSchedule,
  },
  events: [ScheduledTaskCreated],
  rejects: [ScheduledTaskExists, InvalidSchedule, Forbidden],
}) {}

export class UpdateScheduledTask extends Domain.Command("UpdateScheduledTask", {
  middleware: [AuthMiddleware],
  input: {
    taskId: ScheduledTaskId,
    title: Title,
    prompt: ScheduledPrompt,
    schedule: TaskSchedule,
  },
  events: [ScheduledTaskUpdated],
  rejects: [
    ScheduledTaskNotFound,
    ScheduledTaskDeletedError,
    InvalidSchedule,
    Forbidden,
  ],
}) {}

export class SetScheduledTaskEnabled extends Domain.Command(
  "SetScheduledTaskEnabled",
  {
    middleware: [AuthMiddleware],
    input: { taskId: ScheduledTaskId, enabled: Schema.Boolean },
    events: [ScheduledTaskEnabled, ScheduledTaskDisabled],
    rejects: [ScheduledTaskNotFound, ScheduledTaskDeletedError, Forbidden],
  }
) {}

export class DeleteScheduledTask extends Domain.Command("DeleteScheduledTask", {
  middleware: [AuthMiddleware],
  input: { taskId: ScheduledTaskId },
  events: [ScheduledTaskDeleted],
  rejects: [ScheduledTaskNotFound, Forbidden],
}) {}

export class RunScheduledTaskNow extends Domain.Command("RunScheduledTaskNow", {
  middleware: [AuthMiddleware],
  input: { taskId: ScheduledTaskId },
  events: [ScheduledTaskDue],
  rejects: [ScheduledTaskNotFound, ScheduledTaskDeletedError, Forbidden],
}) {}

export class FireScheduledTask extends Domain.Command("FireScheduledTask", {
  input: { taskId: ScheduledTaskId, slot: Schema.DateTimeUtc },
  events: [ScheduledTaskDue, ScheduledSlotMissed],
}) {}

export class RecordScheduledRun extends Domain.Command("RecordScheduledRun", {
  input: {
    taskId: ScheduledTaskId,
    slot: Schema.DateTimeUtc,
    status: RecordedRunStatus,
    error: Schema.OptionFromNullOr(ScheduledRunFailure),
  },
  events: [ScheduledRunRecorded],
}) {}

export class RetireScheduledTask extends Domain.Command("RetireScheduledTask", {
  input: { taskId: ScheduledTaskId },
  events: [ScheduledTaskDeleted],
}) {}

export const MISSED_SLOT_GRACE = Duration.minutes(10);

const millisOf = DateTime.toEpochMillis;

const dailyCron = (daily: DailySchedule): Cron.Cron => {
  const [hour, minute] = daily.time.split(":").map(Number);

  return Cron.make({
    minutes: [minute ?? 0],
    hours: [hour ?? 0],
    days: [],
    months: [],
    weekdays: daily.weekdays,
    tz: daily.timeZone,
  });
};

const nextDailySlot = (
  daily: DailySchedule,
  after: DateTime.Utc
): DateTime.Utc => DateTime.fromDateUnsafe(Cron.next(dailyCron(daily), after));

export const firstSlotAfter = (
  schedule: TaskSchedule,
  now: DateTime.Utc
): Option.Option<DateTime.Utc> => {
  if (schedule._tag === "Interval") {
    return Option.some(
      DateTime.addDuration(now, Duration.minutes(schedule.minutes))
    );
  }

  if (schedule._tag === "Daily") {
    return Option.some(nextDailySlot(schedule, now));
  }

  return millisOf(schedule.at) > millisOf(now)
    ? Option.some(schedule.at)
    : Option.none();
};

export const slotAfterFiring = (
  schedule: TaskSchedule,
  slot: DateTime.Utc,
  now: DateTime.Utc
): Option.Option<DateTime.Utc> => {
  if (schedule._tag === "Interval") {
    const every = Duration.toMillis(Duration.minutes(schedule.minutes));
    const passed = Math.max(0, millisOf(now) - millisOf(slot));
    const steps = Math.floor(passed / every) + 1;

    return Option.some(DateTime.makeUnsafe(millisOf(slot) + steps * every));
  }

  if (schedule._tag === "Daily") {
    const stillOnTime =
      millisOf(now) - Duration.toMillis(MISSED_SLOT_GRACE) - 1;

    return Option.some(
      nextDailySlot(
        schedule,
        DateTime.makeUnsafe(Math.max(millisOf(slot), stillOnTime))
      )
    );
  }

  return Option.none();
};

export const isMissedSlot = (
  schedule: TaskSchedule,
  slot: DateTime.Utc,
  now: DateTime.Utc
): boolean =>
  schedule._tag !== "Interval" &&
  millisOf(now) - millisOf(slot) > Duration.toMillis(MISSED_SLOT_GRACE);

const sameWeekdays = (
  left: ReadonlyArray<number>,
  right: ReadonlyArray<number>
): boolean => {
  const leftSet = new Set(left);
  const rightSet = new Set(right);

  return (
    leftSet.size === rightSet.size &&
    [...leftSet].every((day) => rightSet.has(day))
  );
};

export const sameSchedule = (
  left: TaskSchedule,
  right: TaskSchedule
): boolean => {
  if (left._tag === "Interval") {
    return right._tag === "Interval" && left.minutes === right.minutes;
  }

  if (left._tag === "Daily") {
    return (
      right._tag === "Daily" &&
      left.time === right.time &&
      left.timeZone.id === right.timeZone.id &&
      sameWeekdays(left.weekdays, right.weekdays)
    );
  }

  return right._tag === "Once" && millisOf(left.at) === millisOf(right.at);
};

const sameSlot = (
  due: Option.Option<DateTime.Utc>,
  slot: DateTime.Utc
): boolean => Option.exists(due, (at) => millisOf(at) === millisOf(slot));

export const scheduledTaskOf = (
  state: ScheduledTaskState,
  taskId: ScheduledTaskId
): ActiveScheduledTask | ScheduledTaskNotFound | ScheduledTaskDeletedError => {
  if (state._tag === "Absent") {
    return new ScheduledTaskNotFound({ taskId });
  }

  return state._tag === "Deleted"
    ? new ScheduledTaskDeletedError({ taskId })
    : state;
};

const onceInPast = (
  taskId: ScheduledTaskId,
  schedule: TaskSchedule,
  now: DateTime.Utc
): Option.Option<InvalidSchedule> =>
  schedule._tag === "Once" && millisOf(schedule.at) <= millisOf(now)
    ? Option.some(new InvalidSchedule({ taskId, reason: "once_in_past" }))
    : Option.none();

export const fireCommandIdOf = (taskId: ScheduledTaskId): string =>
  `scheduled-fire:${taskId}`;

export class ScheduledTask extends Domain.Aggregate(
  "ScheduledTask",
  {
    id: ScheduledTaskId,
    state: ScheduledTaskState,
    initial: { _tag: "Absent" },
    invariants: {
      DisabledHasNothingDue: (task) =>
        task._tag !== "Active" || task.enabled || Option.isNone(task.nextDueAt),
    },
    commands: [
      CreateScheduledTask,
      UpdateScheduledTask,
      SetScheduledTaskEnabled,
      DeleteScheduledTask,
      RunScheduledTaskNow,
      FireScheduledTask,
      RecordScheduledRun,
      RetireScheduledTask,
    ],
    keyOf: (command) => command.taskId,
    decide: {
      CreateScheduledTask: Effect.fn("ScheduledTask.CreateScheduledTask")(
        function* (task, command, context) {
          yield* commandBrainWide();

          if (task._tag !== "Absent") {
            return yield* new ScheduledTaskExists({ taskId: command.taskId });
          }

          const invalid = onceInPast(
            command.taskId,
            command.schedule,
            context.now
          );

          if (Option.isSome(invalid)) {
            return yield* invalid.value;
          }

          return [
            new ScheduledTaskCreated({
              projectId: command.projectId,
              title: command.title,
              prompt: command.prompt,
              schedule: command.schedule,
              nextDueAt: firstSlotAfter(command.schedule, context.now),
            }),
          ];
        }
      ),
      UpdateScheduledTask: Effect.fn("ScheduledTask.UpdateScheduledTask")(
        function* (task, command, context) {
          yield* commandBrainWide();

          const active = scheduledTaskOf(task, command.taskId);

          if (active._tag !== "Active") {
            return yield* active;
          }

          const keepsSchedule = sameSchedule(active.schedule, command.schedule);

          if (
            keepsSchedule &&
            active.title === command.title &&
            active.prompt === command.prompt
          ) {
            return [];
          }

          const invalid = keepsSchedule
            ? Option.none()
            : onceInPast(command.taskId, command.schedule, context.now);

          if (Option.isSome(invalid)) {
            return yield* invalid.value;
          }

          const nextDueAt =
            keepsSchedule || !active.enabled
              ? active.nextDueAt
              : firstSlotAfter(command.schedule, context.now);

          return [
            new ScheduledTaskUpdated({
              title: command.title,
              prompt: command.prompt,
              schedule: command.schedule,
              nextDueAt,
            }),
          ];
        }
      ),
      SetScheduledTaskEnabled: Effect.fn(
        "ScheduledTask.SetScheduledTaskEnabled"
      )(function* (task, command, context) {
        yield* commandBrainWide();

        const active = scheduledTaskOf(task, command.taskId);

        if (active._tag !== "Active") {
          return yield* active;
        }

        if (active.enabled === command.enabled) {
          return [];
        }

        return command.enabled
          ? [
              new ScheduledTaskEnabled({
                nextDueAt: firstSlotAfter(active.schedule, context.now),
              }),
            ]
          : [new ScheduledTaskDisabled({})];
      }),
      DeleteScheduledTask: Effect.fn("ScheduledTask.DeleteScheduledTask")(
        function* (task, command) {
          yield* commandBrainWide();

          if (task._tag === "Absent") {
            return yield* new ScheduledTaskNotFound({ taskId: command.taskId });
          }

          return task._tag === "Deleted" ? [] : [new ScheduledTaskDeleted({})];
        }
      ),
      RunScheduledTaskNow: Effect.fn("ScheduledTask.RunScheduledTaskNow")(
        function* (task, command, context) {
          yield* commandBrainWide();

          const active = scheduledTaskOf(task, command.taskId);

          if (active._tag !== "Active") {
            return yield* active;
          }

          return [
            new ScheduledTaskDue({
              slot: context.now,
              projectId: active.projectId,
              title: active.title,
              prompt: active.prompt,
              manual: true,
              lastSentAt: active.lastSentAt,
              nextDueAt: active.nextDueAt,
            }),
          ];
        }
      ),
      FireScheduledTask: (task, command, context) => {
        if (
          task._tag !== "Active" ||
          !task.enabled ||
          !sameSlot(task.nextDueAt, command.slot)
        ) {
          return [];
        }

        const nextDueAt = slotAfterFiring(
          task.schedule,
          command.slot,
          context.now
        );

        return isMissedSlot(task.schedule, command.slot, context.now)
          ? [new ScheduledSlotMissed({ slot: command.slot, nextDueAt })]
          : [
              new ScheduledTaskDue({
                slot: command.slot,
                projectId: task.projectId,
                title: task.title,
                prompt: task.prompt,
                manual: false,
                lastSentAt: task.lastSentAt,
                nextDueAt,
              }),
            ];
      },
      RecordScheduledRun: (task, command) => {
        if (task._tag !== "Active") {
          return [];
        }

        const recorded = Option.exists(
          task.lastRun,
          (run) => millisOf(run.slot) >= millisOf(command.slot)
        );

        return recorded
          ? []
          : [
              new ScheduledRunRecorded({
                slot: command.slot,
                status: command.status,
                error: command.error,
              }),
            ];
      },
      RetireScheduledTask: (task) =>
        task._tag === "Active" ? [new ScheduledTaskDeleted({})] : [],
    },
    evolve: {
      ScheduledTaskCreated: (_, event, envelope) => ({
        _tag: "Active" as const,
        projectId: event.projectId,
        title: event.title,
        prompt: event.prompt,
        schedule: event.schedule,
        enabled: true,
        nextDueAt: event.nextDueAt,
        lastRun: Option.none(),
        lastSentAt: Option.none(),
        runCount: 0,
        createdAt: envelope.at,
      }),
      ScheduledTaskUpdated: (task, event) =>
        task._tag === "Active"
          ? {
              ...task,
              title: event.title,
              prompt: event.prompt,
              schedule: event.schedule,
              nextDueAt: event.nextDueAt,
            }
          : task,
      ScheduledTaskEnabled: (task, event) =>
        task._tag === "Active"
          ? { ...task, enabled: true, nextDueAt: event.nextDueAt }
          : task,
      ScheduledTaskDisabled: (task) =>
        task._tag === "Active"
          ? { ...task, enabled: false, nextDueAt: Option.none() }
          : task,
      ScheduledTaskDeleted: (task, _, envelope) =>
        task._tag === "Active"
          ? {
              _tag: "Deleted" as const,
              projectId: task.projectId,
              title: task.title,
              deletedAt: envelope.at,
            }
          : task,
      ScheduledTaskDue: (task, event) =>
        task._tag === "Active" ? { ...task, nextDueAt: event.nextDueAt } : task,
      ScheduledSlotMissed: (task, event, envelope) =>
        task._tag === "Active"
          ? {
              ...task,
              nextDueAt: event.nextDueAt,
              lastRun: Option.some({
                at: envelope.at,
                slot: event.slot,
                status: "missed" as const,
                error: Option.none(),
              }),
            }
          : task,
      ScheduledRunRecorded: (task, event, envelope) =>
        task._tag === "Active"
          ? {
              ...task,
              lastRun: Option.some({
                at: envelope.at,
                slot: event.slot,
                status: event.status,
                error: event.error,
              }),
              ...(event.status === "sent"
                ? {
                    lastSentAt: Option.some(event.slot),
                    runCount: task.runCount + 1,
                  }
                : {}),
            }
          : task,
    },
  },
  {
    description:
      "A prompt the brain sends into a project's project thread on its own, every so many minutes, at a local time on chosen weekdays, or once: its schedule, whether it is on, when it is next due and how its last occurrence went.",
  }
) {}
