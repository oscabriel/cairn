import {
  MAX_INTERVAL_MINUTES,
  ScheduledPrompt,
  TimeOfDay,
} from "@cairn/domain/aggregates/ScheduledTask";
import type {
  ActiveScheduledTask,
  ScheduledRun,
  ScheduledRunFailure,
  TaskSchedule,
} from "@cairn/domain/aggregates/ScheduledTask";
import { BRAIN_KEY, ProjectId, ScheduledTaskId } from "@cairn/domain/Ids";
import { Title } from "@cairn/domain/Types";
import type {
  ScheduledTaskLine,
  ScheduledTasks,
} from "@cairn/domain/views/ScheduledTasksView";
import type {
  ShellSidebar,
  SidebarProject,
} from "@cairn/domain/views/ShellSidebarView";
import { DateTime, Option, Result, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Switch } from "effect/ui/kit";

import { commandFailureText } from "../features/Describe.ts";
import type { CommandFailure } from "../features/Describe.ts";
import type { Status } from "../kit/Badge.ts";
import { StatusBadge } from "../kit/Badge.ts";
import { Button, buttonDefaults } from "../kit/Button.ts";
import { Card, RecordLines } from "../kit/Card.ts";
import { ToggleChip } from "../kit/Chip.ts";
import {
  classNames,
  FEEDBACK_MOTION,
  FOCUS_RING,
  HIT_TARGET,
  TOUCH_INPUT_TEXT,
  TYPE,
  WEIGHT_MEDIUM,
  WEIGHT_STRONG,
} from "../kit/Classes.ts";
import { fieldDefaults, TextField } from "../kit/Field.ts";
import { Sheet } from "../kit/Sheet.ts";
import { CairnUi } from "../queries/CairnUi.ts";
import { MintId } from "../queries/ClientCommands.ts";

export const ScheduleKind = Schema.Literals(["Interval", "Daily", "Once"]);

export type ScheduleKind = typeof ScheduleKind.Type;

export const TaskForm = Schema.Struct({
  taskId: Schema.Option(ScheduledTaskId),
  title: Schema.String,
  projectId: Schema.Option(ProjectId),
  prompt: Schema.String,
  kind: ScheduleKind,
  minutes: Schema.String,
  time: Schema.String,
  weekdays: Schema.Array(Schema.Int),
  onceAt: Schema.String,
  dailyZone: Schema.String,
  scheduleTouched: Schema.Boolean,
});

export type TaskForm = typeof TaskForm.Type;

export const ScheduledPageProps = Schema.Struct({
  timeZone: Schema.String,
});

export const ScheduledPageMessage = UiSchema.TaggedEnum({
  ClickedNew: {},
  ClickedEdit: { taskId: ScheduledTaskId },
  ClosedForm: {},
  UpdatedTitle: { text: Schema.String },
  PickedProject: { value: Schema.String },
  UpdatedPrompt: { text: Schema.String },
  PickedKind: { kind: ScheduleKind },
  UpdatedMinutes: { text: Schema.String },
  UpdatedTime: { text: Schema.String },
  ToggledWeekday: { day: Schema.Int },
  UpdatedOnceAt: { text: Schema.String },
  ClickedSave: {},
  MintedTask: { taskId: Schema.String },
  SaveFailed: { reason: Schema.String },
  ToggledEnabled: { taskId: ScheduledTaskId, enabled: Schema.Boolean },
  ClickedRunNow: { taskId: ScheduledTaskId },
  ClickedDelete: { taskId: ScheduledTaskId },
  CancelledDelete: {},
  ConfirmedDelete: {},
  Saved: { notice: Schema.String },
  Acted: { notice: Schema.String },
  Failed: { reason: Schema.String },
});

export type ScheduledPageMessage = typeof ScheduledPageMessage.Type;

export const ScheduledPageModel = Schema.Struct({
  form: Schema.Option(TaskForm),
  formError: Schema.Option(Schema.String),
  saving: Schema.Boolean,
  deleting: Schema.Option(ScheduledTaskId),
  notice: Schema.Option(Schema.String),
  error: Schema.Option(Schema.String),
});

export type ScheduledPageModel = typeof ScheduledPageModel.Type;

const ScheduledPageDef = Html.component({
  name: "ScheduledPage",
  props: ScheduledPageProps,
  model: ScheduledPageModel,
  message: ScheduledPageMessage,
  queries: {
    tasks: {
      query: CairnUi.ScheduledTasksView,
      args: () => ({ key: BRAIN_KEY }),
    },
    sidebar: {
      query: CairnUi.ShellSidebarView,
      args: () => ({ key: BRAIN_KEY }),
    },
  },
});

type H = Html.H<ScheduledPageMessage>;

const EVERY_DAY: ReadonlyArray<number> = [0, 1, 2, 3, 4, 5, 6];

const WEEKDAY_ORDER: ReadonlyArray<number> = [1, 2, 3, 4, 5, 6, 0];

const WEEKDAY_NAME: ReadonlyArray<string> = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

const weekdayName = (day: number): string => WEEKDAY_NAME[day] ?? "";

const weekdayShort = (day: number): string => weekdayName(day).slice(0, 3);

const MONTHS: ReadonlyArray<string> = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

const twoDigits = (value: number): string => String(value).padStart(2, "0");

const zoneOf = (id: string): DateTime.TimeZone =>
  Option.getOrElse(DateTime.zoneMakeNamed(id), () => DateTime.zoneMakeLocal());

const partsIn = (at: DateTime.Utc, zone: DateTime.TimeZone) =>
  DateTime.toParts(DateTime.setZone(at, zone));

const whenText = (at: DateTime.Utc, zone: DateTime.TimeZone): string => {
  const parts = partsIn(at, zone);

  return `${MONTHS[parts.month - 1] ?? ""} ${String(parts.day)}, ${String(parts.year)}, ${twoDigits(parts.hour)}:${twoDigits(parts.minute)}`;
};

const localInputOf = (at: DateTime.Utc, zone: DateTime.TimeZone): string => {
  const parts = partsIn(at, zone);

  return `${String(parts.year)}-${twoDigits(parts.month)}-${twoDigits(parts.day)}T${twoDigits(parts.hour)}:${twoDigits(parts.minute)}`;
};

const LOCAL_INPUT =
  /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})T(?<hour>\d{2}):(?<minute>\d{2})$/u;

const instantOf = (
  text: string,
  zone: DateTime.TimeZone
): Option.Option<DateTime.Utc> => {
  const groups = LOCAL_INPUT.exec(text.trim())?.groups;

  if (groups === undefined) {
    return Option.none();
  }

  const year = Number(groups.year);
  const month = Number(groups.month);
  const day = Number(groups.day);
  const hour = Number(groups.hour);
  const minute = Number(groups.minute);

  return Option.map(
    DateTime.makeZoned(
      { year, month, day, hour, minute, second: 0, millisecond: 0 },
      { timeZone: zone, adjustForTimeZone: true }
    ),
    DateTime.toUtc
  );
};

const unitText = (count: number, unit: string): string =>
  count === 1 ? `Every ${unit}` : `Every ${String(count)} ${unit}s`;

const intervalText = (minutes: number): string => {
  if (minutes % (24 * 60) === 0) {
    return unitText(minutes / (24 * 60), "day");
  }

  return minutes % 60 === 0
    ? unitText(minutes / 60, "hour")
    : unitText(minutes, "minute");
};

const listText = (names: ReadonlyArray<string>): string =>
  names.length <= 1
    ? names.join("")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;

const daysText = (weekdays: ReadonlyArray<number>): string => {
  const days = WEEKDAY_ORDER.filter((day) => weekdays.includes(day));

  if (days.length === 7) {
    return "Every day";
  }

  if (days.length === 5 && days.every((day) => day >= 1 && day <= 5)) {
    return "Monday to Friday";
  }

  if (days.length === 2 && days.includes(0) && days.includes(6)) {
    return "Saturday and Sunday";
  }

  return listText(days.map(weekdayName));
};

const scheduleText = (
  schedule: TaskSchedule,
  zone: DateTime.TimeZone
): string => {
  if (schedule._tag === "Interval") {
    return intervalText(schedule.minutes);
  }

  if (schedule._tag === "Daily") {
    return `${daysText(schedule.weekdays)} at ${schedule.time} (${schedule.timeZone.id})`;
  }

  return `Once, ${whenText(schedule.at, zone)}`;
};

const FAILURE_TEXT: Readonly<Record<ScheduledRunFailure, string>> = {
  project_missing: "Its project is gone.",
  no_project_thread: "Its project has no project thread.",
  thread_archived: "Its project thread is archived.",
  harness_failed: "The brain could not send the prompt.",
};

const RUN_STATUS: Readonly<Record<ScheduledRun["status"], Status>> = {
  sent: { tone: "done", mark: "done", word: "Sent" },
  failed: { tone: "failed", mark: "failed", word: "Failed" },
  skipped: { tone: "neutral", mark: "info", word: "Skipped" },
  missed: { tone: "waiting", mark: "warning", word: "Missed" },
};

const statusOf = (task: ActiveScheduledTask): Status => {
  if (!task.enabled) {
    return { tone: "neutral", mark: "idle", word: "Paused" };
  }

  return Option.match(task.lastRun, {
    onNone: (): Status => ({
      tone: "neutral",
      mark: "todo",
      word: "Not run yet",
    }),
    onSome: (run) => RUN_STATUS[run.status],
  });
};

const resultText = (run: ScheduledRun): Option.Option<string> => {
  if (run.status === "skipped") {
    return Option.some("Skipped: the last prompt it sent was still waiting.");
  }

  if (run.status === "missed") {
    return Option.some("Missed: the brain was down when it fell due.");
  }

  return Option.map(
    run.error,
    (failure) => `${RUN_STATUS[run.status].word}: ${FAILURE_TEXT[failure]}`
  );
};

const nextRunText = (
  task: ActiveScheduledTask,
  zone: DateTime.TimeZone
): string => {
  if (!task.enabled) {
    return "Paused";
  }

  return Option.match(task.nextDueAt, {
    onNone: () => "None",
    onSome: (at) => whenText(at, zone),
  });
};

const runsText = (count: number): string =>
  count === 1 ? "1 sent" : `${String(count)} sent`;

const projectsOf = <E>(
  sidebar: AsyncResult.AsyncResult<
    { readonly state: Option.Option<ShellSidebar> },
    E
  >
): ReadonlyArray<SidebarProject> =>
  AsyncResult.isSuccess(sidebar)
    ? Option.match(sidebar.value.state, {
        onNone: () => [],
        onSome: (shown) =>
          shown.projects.filter((project) => !project.isScratch),
      })
    : [];

const projectTitle = (
  projects: ReadonlyArray<SidebarProject>,
  projectId: ProjectId
): string =>
  projects.find((project) => project.projectId === projectId)?.title ??
  "A removed project";

const linesOf = <E>(
  tasks: AsyncResult.AsyncResult<
    { readonly state: Option.Option<ScheduledTasks> },
    E
  >
): ReadonlyArray<ScheduledTaskLine> =>
  AsyncResult.isSuccess(tasks)
    ? Option.match(tasks.value.state, {
        onNone: () => [],
        onSome: (shown) => shown.tasks,
      })
    : [];

const formOfTask = (line: ScheduledTaskLine, pageZone: string): TaskForm => {
  const { schedule } = line.task;

  return {
    taskId: Option.some(line.taskId),
    title: line.task.title,
    projectId: Option.some(line.task.projectId),
    prompt: line.task.prompt,
    kind: schedule._tag,
    minutes: schedule._tag === "Interval" ? String(schedule.minutes) : "60",
    time: schedule._tag === "Daily" ? schedule.time : "09:00",
    weekdays: schedule._tag === "Daily" ? schedule.weekdays : EVERY_DAY,
    onceAt:
      schedule._tag === "Once"
        ? localInputOf(schedule.at, zoneOf(pageZone))
        : "",
    dailyZone: schedule._tag === "Daily" ? schedule.timeZone.id : pageZone,
    scheduleTouched: false,
  };
};

const newForm = (pageZone: string): TaskForm => ({
  taskId: Option.none(),
  title: "",
  projectId: Option.none(),
  prompt: "",
  kind: "Daily",
  minutes: "60",
  time: "09:00",
  weekdays: EVERY_DAY,
  onceAt: "",
  dailyZone: pageZone,
  scheduleTouched: false,
});

const projectOf = (
  form: TaskForm,
  projects: ReadonlyArray<SidebarProject>
): Option.Option<ProjectId> =>
  Option.orElse(form.projectId, () =>
    Option.fromNullishOr(projects[0]?.projectId)
  );

const isTitle = Schema.is(Title);

const isPrompt = Schema.is(ScheduledPrompt);

const isTimeOfDay = Schema.is(TimeOfDay);

const WHOLE_NUMBER = /^\d+$/u;

const scheduleOfForm = (
  form: TaskForm,
  pageZone: string
): Result.Result<TaskSchedule, string> => {
  if (form.kind === "Interval") {
    const minutes = Number(form.minutes.trim());

    return WHOLE_NUMBER.test(form.minutes.trim()) &&
      minutes >= 1 &&
      minutes <= MAX_INTERVAL_MINUTES
      ? Result.succeed({ _tag: "Interval", minutes })
      : Result.fail(
          `Write how many minutes apart it runs, from 1 to ${String(MAX_INTERVAL_MINUTES)}.`
        );
  }

  const zoneName = form.kind === "Daily" ? form.dailyZone : pageZone;
  const zone = DateTime.zoneMakeNamed(zoneName);

  if (Option.isNone(zone)) {
    return Result.fail(`The time zone ${zoneName} is not one Cairn knows.`);
  }

  if (form.kind === "Daily") {
    if (!isTimeOfDay(form.time)) {
      return Result.fail("Write the time as hours and minutes, such as 09:00.");
    }

    if (form.weekdays.length === 0) {
      return Result.fail("Pick at least one day.");
    }

    return Result.succeed({
      _tag: "Daily",
      time: form.time,
      weekdays: EVERY_DAY.filter((day) => form.weekdays.includes(day)),
      timeZone: zone.value,
    });
  }

  return Option.match(instantOf(form.onceAt, zone.value), {
    onNone: () => Result.fail("Pick the date and time it runs."),
    onSome: (at) => Result.succeed({ _tag: "Once", at }),
  });
};

interface TaskDraft {
  readonly title: Title;
  readonly prompt: ScheduledPrompt;
  readonly schedule: TaskSchedule;
}

const draftOf = (
  form: TaskForm,
  current: Option.Option<ActiveScheduledTask>,
  pageZone: string
): Result.Result<TaskDraft, string> => {
  const title = form.title.trim();
  const prompt = form.prompt.trim();

  if (!isTitle(title)) {
    return Result.fail("Give the task a title of up to 200 characters.");
  }

  if (!isPrompt(prompt)) {
    return Result.fail("Write the prompt it sends.");
  }

  const kept = form.scheduleTouched
    ? Option.none()
    : Option.map(current, (task) => task.schedule);

  return Result.map(
    Option.match(kept, {
      onNone: () => scheduleOfForm(form, pageZone),
      onSome: (schedule) => Result.succeed(schedule),
    }),
    (schedule) => ({ title, prompt, schedule })
  );
};

const failureText = (failure: CommandFailure): string =>
  failure._tag === "Rejected" && failure.rejection._tag === "InvalidSchedule"
    ? "That time has already passed. Pick a later one."
    : commandFailureText(failure);

const acted = (notice: string) => ({
  onSuccess: () => ScheduledPageMessage.Acted({ notice }),
  onFailure: (failure: CommandFailure) =>
    ScheduledPageMessage.Failed({ reason: failureText(failure) }),
});

const savedForm = (notice: string) => ({
  onSuccess: () => ScheduledPageMessage.Saved({ notice }),
  onFailure: (failure: CommandFailure) =>
    ScheduledPageMessage.SaveFailed({ reason: failureText(failure) }),
});

const NO_PROJECT = "Add a project first, then schedule a task in it.";

const withForm = (
  model: ScheduledPageModel,
  change: (form: TaskForm) => Partial<TaskForm>
): Partial<ScheduledPageModel> => ({
  form: Option.map(model.form, (form) => ({ ...form, ...change(form) })),
  formError: Option.none(),
});

const handleSave = ScheduledPageDef.update("ClickedSave", ($) => {
  if (Option.isNone($.model.form) || $.model.saving) {
    return $.model;
  }

  const form = $.model.form.value;
  const current = Option.flatMap(form.taskId, (taskId) =>
    Option.fromNullishOr(
      linesOf($.queries.tasks).find((line) => line.taskId === taskId)?.task
    )
  );
  const draft = draftOf(form, current, $.props.timeZone);

  if (Result.isFailure(draft)) {
    return $.evolve({ formError: Option.some(draft.failure) });
  }

  if (Option.isSome(form.taskId)) {
    return $.evolve({ formError: Option.none(), saving: true }).run(
      CairnUi.UpdateScheduledTask.make({
        input: { taskId: form.taskId.value, ...draft.success },
      }).pipe(Command.match(savedForm("Task saved.")))
    );
  }

  if (Option.isNone(projectOf(form, projectsOf($.queries.sidebar)))) {
    return $.evolve({ formError: Option.some(NO_PROJECT) });
  }

  return $.evolve({ formError: Option.none(), saving: true }).run(
    MintId.make({ prefix: "task" }).pipe(
      Command.map((taskId) => ScheduledPageMessage.MintedTask({ taskId }))
    )
  );
});

const handleMinted = ScheduledPageDef.update("MintedTask", ($, { taskId }) => {
  if (Option.isNone($.model.form) || Option.isSome($.model.form.value.taskId)) {
    return $.evolve({ saving: false });
  }

  const form = $.model.form.value;
  const draft = draftOf(form, Option.none(), $.props.timeZone);
  const projectId = projectOf(form, projectsOf($.queries.sidebar));

  if (Result.isFailure(draft)) {
    return $.evolve({ formError: Option.some(draft.failure), saving: false });
  }

  if (Option.isNone(projectId)) {
    return $.evolve({ formError: Option.some(NO_PROJECT), saving: false });
  }

  return $.run(
    CairnUi.CreateScheduledTask.make({
      input: {
        taskId: ScheduledTaskId.make(taskId),
        projectId: projectId.value,
        ...draft.success,
      },
    }).pipe(Command.match(savedForm("Task scheduled.")))
  );
});

const handleConfirmedDelete = ScheduledPageDef.update("ConfirmedDelete", ($) =>
  Option.match($.model.deleting, {
    onNone: () => $.model,
    onSome: (taskId) =>
      $.evolve({ deleting: Option.none() }).run(
        CairnUi.DeleteScheduledTask.make({ input: { taskId } }).pipe(
          Command.match(acted("Task deleted."))
        )
      ),
  })
);

const sectionLabel = (h: H, text: string) =>
  h.span.class("text-ink-1", TYPE.ui, WEIGHT_MEDIUM).children(text);

const PICKER = classNames(
  "h-9 w-full rounded-(--radius-medium) bg-select-2 px-3 text-ink-1 hover:bg-select-3 disabled:cursor-not-allowed disabled:opacity-45",
  TYPE.ui,
  FOCUS_RING,
  FEEDBACK_MOTION
);

const PROMPT_BOX = classNames(
  "min-h-28 w-full resize-y rounded-(--radius-small) bg-select-2 px-(--space-2-5,0.625rem) py-(--space-2) text-ink-1 placeholder:text-ink-3 hover:bg-select-3",
  TYPE.ui,
  TOUCH_INPUT_TEXT,
  FOCUS_RING,
  FEEDBACK_MOTION
);

const KINDS: ReadonlyArray<readonly [ScheduleKind, string]> = [
  ["Interval", "Every few minutes"],
  ["Daily", "At a time on chosen days"],
  ["Once", "Once"],
];

const projectPicker = (
  h: H,
  form: TaskForm,
  projects: ReadonlyArray<SidebarProject>
) => {
  const chosen: string = Option.getOrElse(projectOf(form, projects), () => "");

  return h.label.class("flex flex-col gap-(--space-1)").children(
    sectionLabel(h, "Project"),
    h.select
      .attrs({ "aria-label": "Project", name: "project" })
      .class(PICKER)
      .disabled(Option.isSome(form.taskId))
      .value(chosen)
      .on("change", ({ value }) =>
        ScheduledPageMessage.PickedProject({ value })
      )
      .children(
        projects.length === 0 &&
          h.option.key("none").attr("value", "").children("No projects yet"),
        projects.map((project) =>
          h.option
            .key(project.projectId)
            .attr("value", project.projectId)
            .selected(project.projectId === chosen)
            .children(project.title)
        )
      )
  );
};

const scheduleFields = (h: H, form: TaskForm, pageZone: string) => {
  if (form.kind === "Interval") {
    return TextField(h, {
      ...fieldDefaults("task-minutes", "Minutes apart", form.minutes, (text) =>
        ScheduledPageMessage.UpdatedMinutes({ text })
      ),
      kind: "number",
    });
  }

  if (form.kind === "Once") {
    return TextField(h, {
      ...fieldDefaults("task-once", "Date and time", form.onceAt, (text) =>
        ScheduledPageMessage.UpdatedOnceAt({ text })
      ),
      kind: "datetime-local",
      hint: Option.some(`In ${pageZone}.`),
    });
  }

  return h.div.class("flex flex-col gap-(--space-3)").children(
    TextField(h, {
      ...fieldDefaults("task-time", "Time", form.time, (text) =>
        ScheduledPageMessage.UpdatedTime({ text })
      ),
      kind: "time",
      hint: Option.some(`In ${form.dailyZone}.`),
    }),
    h.div
      .attrs({ role: "group", "aria-label": "Days" })
      .class("flex flex-col gap-(--space-1)")
      .children(
        sectionLabel(h, "Days"),
        h.div.class("flex flex-wrap gap-(--space-1)").children(
          WEEKDAY_ORDER.map((day) =>
            ToggleChip(
              h,
              {
                isPressed: form.weekdays.includes(day),
                onPress: Option.some(
                  ScheduledPageMessage.ToggledWeekday({ day })
                ),
              },
              {
                glyph: Option.none(),
                label: weekdayShort(day),
                count: Option.none(),
              }
            ).attr("aria-label", weekdayName(day))
          )
        )
      )
  );
};

const taskFormView = (
  h: H,
  form: TaskForm,
  formError: Option.Option<string>,
  projects: ReadonlyArray<SidebarProject>,
  pageZone: string
) =>
  h.form
    .attr("aria-label", "Scheduled task")
    .class("flex flex-col gap-(--space-4)")
    .on("submit", ScheduledPageMessage.ClickedSave())
    .children(
      h.input.attrs({ type: "submit", hidden: "", tabindex: "-1" }),
      TextField(h, {
        ...fieldDefaults("task-title", "Title", form.title, (text) =>
          ScheduledPageMessage.UpdatedTitle({ text })
        ),
        placeholder: Option.some("Morning inbox"),
      }),
      projectPicker(h, form, projects),
      h.label.class("flex flex-col gap-(--space-1)").children(
        sectionLabel(h, "Prompt"),
        h.textarea
          .attrs({
            "aria-label": "Prompt",
            name: "prompt",
            rows: "4",
            placeholder: "What the project thread should do",
          })
          .class(PROMPT_BOX)
          .value(form.prompt)
          .on("input", ({ value }) =>
            ScheduledPageMessage.UpdatedPrompt({ text: value })
          )
      ),
      h.div
        .attrs({ role: "group", "aria-label": "Repeats" })
        .class("flex flex-col gap-(--space-1)")
        .children(
          sectionLabel(h, "Repeats"),
          h.div.class("flex flex-wrap gap-(--space-1)").children(
            KINDS.map(([kind, label]) =>
              ToggleChip(
                h,
                {
                  isPressed: form.kind === kind,
                  onPress: Option.some(
                    ScheduledPageMessage.PickedKind({ kind })
                  ),
                },
                { glyph: Option.none(), label, count: Option.none() }
              )
            )
          )
        ),
      scheduleFields(h, form, pageZone),
      Option.isSome(formError) &&
        h.p
          .attr("role", "alert")
          .class("text-tone-failed", TYPE.small)
          .children(formError.value)
    );

const SWITCH_ROOT = classNames(
  "relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-(--radius-round) bg-select-4 data-checked:bg-accent-fill disabled:cursor-not-allowed disabled:opacity-45",
  HIT_TARGET,
  FOCUS_RING,
  FEEDBACK_MOTION
);

const SWITCH_THUMB =
  "pointer-events-none block size-4 translate-x-0.5 rounded-(--radius-round) bg-ink-2 transition-transform duration-(--duration-feedback) ease-(--ease-motion) data-checked:translate-x-[18px] data-checked:bg-accent-ink";

const enabledSwitch = (h: H, line: ScheduledTaskLine, busy: boolean) =>
  h.label
    .class("me-auto flex items-center gap-(--space-2) text-ink-2", TYPE.small)
    .children(
      Switch(h, {
        props: { checked: line.task.enabled, disabled: busy },
        onToggle: ({ checked }) =>
          ScheduledPageMessage.ToggledEnabled({
            taskId: line.taskId,
            enabled: checked,
          }),
        view: (parts) =>
          parts
            .root(h.button)
            .attr("aria-label", `${line.task.title} runs on its schedule`)
            .class(SWITCH_ROOT)
            .children(parts.thumb(h.span).class(SWITCH_THUMB)),
      }),
      h.span
        .attr("aria-hidden", "true")
        .children(line.task.enabled ? "On" : "Paused")
    );

const taskCard = (
  h: H,
  line: ScheduledTaskLine,
  projects: ReadonlyArray<SidebarProject>,
  zone: DateTime.TimeZone,
  busy: boolean
) => {
  const { task } = line;
  const failed = Option.exists(task.lastRun, (run) => run.status === "failed");
  const result = Option.flatMap(task.lastRun, resultText);

  return h.li
    .key(line.taskId)
    .attrs({ "data-task": line.taskId, "data-enabled": String(task.enabled) })
    .children(
      Card(h, {
        tone: "neutral",
        rule: true,
        pinsActions: false,
        notice: [],
        title: task.title,
        aside: [StatusBadge(h, statusOf(task))],
        body: [
          h.div.class("flex flex-col gap-(--space-3)").children(
            h.p
              .attr("data-slot", "task-prompt")
              .class("line-clamp-3 whitespace-pre-wrap text-ink-2", TYPE.small)
              .children(task.prompt),
            RecordLines(h, [
              ["Project", projectTitle(projects, task.projectId)],
              ["Schedule", scheduleText(task.schedule, zone)],
              ["Next run", nextRunText(task, zone)],
              [
                "Last run",
                Option.match(task.lastRun, {
                  onNone: () => "Never",
                  onSome: (run) => whenText(run.at, zone),
                }),
              ],
              ["Runs", runsText(task.runCount)],
            ]),
            Option.isSome(result) &&
              h.p
                .attr("data-slot", "task-result")
                .class(failed ? "text-tone-failed" : "text-ink-2", TYPE.small)
                .children(result.value)
          ),
        ],
        actions: [
          enabledSwitch(h, line, busy),
          Button(
            h,
            {
              ...buttonDefaults<ScheduledPageMessage>(),
              size: "small",
              variant: "secondary",
              label: Option.some(`Run ${task.title} now`),
              onPress: Option.some(
                ScheduledPageMessage.ClickedRunNow({ taskId: line.taskId })
              ),
            },
            ["Run now"]
          ),
          Button(
            h,
            {
              ...buttonDefaults<ScheduledPageMessage>(),
              size: "small",
              variant: "ghost",
              label: Option.some(`Edit ${task.title}`),
              onPress: Option.some(
                ScheduledPageMessage.ClickedEdit({ taskId: line.taskId })
              ),
            },
            ["Edit"]
          ),
          Button(
            h,
            {
              ...buttonDefaults<ScheduledPageMessage>(),
              size: "small",
              variant: "ghost",
              label: Option.some(`Delete ${task.title}`),
              onPress: Option.some(
                ScheduledPageMessage.ClickedDelete({ taskId: line.taskId })
              ),
            },
            ["Delete"]
          ),
        ],
      })
    );
};

export const ScheduledPageNoDeps = ScheduledPageDef.make({
  init: () => ({
    form: Option.none(),
    formError: Option.none(),
    saving: false,
    deleting: Option.none(),
    notice: Option.none(),
    error: Option.none(),
  }),
  update: {
    ClickedNew: ($) =>
      $.evolve({
        form: Option.some(newForm($.props.timeZone)),
        formError: Option.none(),
        notice: Option.none(),
      }),
    ClickedEdit: ($, { taskId }) =>
      Option.match(
        Option.fromNullishOr(
          linesOf($.queries.tasks).find((line) => line.taskId === taskId)
        ),
        {
          onNone: () => $.model,
          onSome: (line) =>
            $.evolve({
              form: Option.some(formOfTask(line, $.props.timeZone)),
              formError: Option.none(),
              notice: Option.none(),
            }),
        }
      ),
    ClosedForm: ($) =>
      $.evolve({ form: Option.none(), formError: Option.none() }),
    UpdatedTitle: ($, { text }) =>
      $.evolve(withForm($.model, () => ({ title: text }))),
    PickedProject: ($, { value }) =>
      $.evolve(
        withForm($.model, () => ({
          projectId:
            value === "" ? Option.none() : Option.some(ProjectId.make(value)),
        }))
      ),
    UpdatedPrompt: ($, { text }) =>
      $.evolve(withForm($.model, () => ({ prompt: text }))),
    PickedKind: ($, { kind }) =>
      $.evolve(
        withForm($.model, (form) => ({
          kind,
          scheduleTouched: form.scheduleTouched || form.kind !== kind,
        }))
      ),
    UpdatedMinutes: ($, { text }) =>
      $.evolve(
        withForm($.model, () => ({ minutes: text, scheduleTouched: true }))
      ),
    UpdatedTime: ($, { text }) =>
      $.evolve(
        withForm($.model, () => ({ time: text, scheduleTouched: true }))
      ),
    ToggledWeekday: ($, { day }) =>
      $.evolve(
        withForm($.model, (form) => ({
          weekdays: form.weekdays.includes(day)
            ? form.weekdays.filter((shown) => shown !== day)
            : [...form.weekdays, day],
          scheduleTouched: true,
        }))
      ),
    UpdatedOnceAt: ($, { text }) =>
      $.evolve(
        withForm($.model, () => ({ onceAt: text, scheduleTouched: true }))
      ),
    ClickedSave: handleSave,
    MintedTask: handleMinted,
    SaveFailed: ($, { reason }) =>
      $.evolve({ formError: Option.some(reason), saving: false }),
    ToggledEnabled: ($, { taskId, enabled }) =>
      $.evolve({ notice: Option.none(), error: Option.none() }).run(
        CairnUi.SetScheduledTaskEnabled.make({
          input: { taskId, enabled },
        }).pipe(
          Command.match(acted(enabled ? "Task turned on." : "Task paused."))
        )
      ),
    ClickedRunNow: ($, { taskId }) =>
      $.evolve({ notice: Option.none(), error: Option.none() }).run(
        CairnUi.RunScheduledTaskNow.make({ input: { taskId } }).pipe(
          Command.match(acted("Run requested."))
        )
      ),
    ClickedDelete: ($, { taskId }) =>
      $.evolve({ deleting: Option.some(taskId), notice: Option.none() }),
    CancelledDelete: ($) => $.evolve({ deleting: Option.none() }),
    ConfirmedDelete: handleConfirmedDelete,
    Saved: ($, { notice }) =>
      $.evolve({
        form: Option.none(),
        formError: Option.none(),
        saving: false,
        notice: Option.some(notice),
        error: Option.none(),
      }),
    Acted: ($, { notice }) =>
      $.evolve({ notice: Option.some(notice), error: Option.none() }),
    Failed: ($, { reason }) => $.evolve({ error: Option.some(reason) }),
  },
  view: (h, model) => {
    const zone = zoneOf(h.props.timeZone);
    const projects = projectsOf(h.queries.sidebar);
    const lines = linesOf(h.queries.tasks);
    const acting =
      h.isRunning(CairnUi.SetScheduledTaskEnabled) ||
      h.isRunning(CairnUi.RunScheduledTaskNow) ||
      h.isRunning(CairnUi.DeleteScheduledTask);
    const deleting = Option.flatMap(model.deleting, (taskId) =>
      Option.fromNullishOr(lines.find((line) => line.taskId === taskId))
    );
    const editing = Option.exists(model.form, (form) =>
      Option.isSome(form.taskId)
    );

    return h.main
      .attrs({ "data-slot": "scheduled-page", "aria-label": "Scheduled" })
      .class(
        "mx-auto flex w-full max-w-3xl flex-col gap-(--space-4) overflow-y-auto px-(--space-4) py-(--space-6)"
      )
      .children(
        h.header.class("flex flex-wrap items-center gap-(--space-3)").children(
          h.h1
            .class("min-w-0 flex-1 text-ink-1", TYPE.title, WEIGHT_STRONG)
            .children("Scheduled"),
          Button(
            h,
            {
              ...buttonDefaults<ScheduledPageMessage>(),
              variant: "primary",
              onPress: Option.some(ScheduledPageMessage.ClickedNew()),
            },
            ["New task"]
          )
        ),
        h.p
          .class("text-ink-2", TYPE.small)
          .children(
            `Prompts the brain sends into a project's project thread on its own. Times show in ${h.props.timeZone}.`
          ),
        Option.isSome(model.notice) &&
          h.p
            .attr("role", "status")
            .class("text-tone-done", TYPE.small)
            .children(model.notice.value),
        Option.isSome(model.error) &&
          h.p
            .attr("role", "alert")
            .class("text-tone-failed", TYPE.small)
            .children(model.error.value),
        AsyncResult.match(h.queries.tasks, {
          onInitial: () =>
            h.p.class("text-ink-3").children("Reading scheduled tasks"),
          onFailure: () =>
            h.p
              .attr("role", "alert")
              .class("text-tone-failed")
              .children("Scheduled tasks could not be read."),
          onSuccess: () =>
            lines.length === 0
              ? h.p
                  .class("text-ink-3")
                  .children(
                    "No scheduled tasks yet. Add one here, or ask a project thread to schedule one."
                  )
              : h.ul
                  .attr("aria-label", "Scheduled tasks")
                  .class("flex flex-col gap-(--space-3)")
                  .children(
                    lines.map((line) =>
                      taskCard(h, line, projects, zone, acting)
                    )
                  ),
        }),
        Sheet(h, {
          id: "scheduled-task-form",
          title: editing ? "Edit scheduled task" : "New scheduled task",
          kind: "dialog",
          layout: "text",
          role: "dialog",
          open: Option.isSome(model.form),
          closeLabel: "Close",
          onClose: () => ScheduledPageMessage.ClosedForm(),
          body: Option.match(model.form, {
            onNone: () => [],
            onSome: (form) => [
              taskFormView(
                h,
                form,
                model.formError,
                projects,
                h.props.timeZone
              ),
            ],
          }),
          actions: [
            Button(
              h,
              {
                ...buttonDefaults<ScheduledPageMessage>(),
                variant: "ghost",
                onPress: Option.some(ScheduledPageMessage.ClosedForm()),
              },
              ["Cancel"]
            ),
            Button(
              h,
              {
                ...buttonDefaults<ScheduledPageMessage>(),
                variant: "primary",
                isBusy: model.saving,
                onPress: Option.some(ScheduledPageMessage.ClickedSave()),
              },
              [editing ? "Save task" : "Schedule task"]
            ),
          ],
        }),
        Sheet(h, {
          id: "scheduled-task-delete",
          title: "Delete this task?",
          kind: "dialog",
          layout: "text",
          role: "alertdialog",
          open: Option.isSome(deleting),
          closeLabel: "Keep it",
          onClose: () => ScheduledPageMessage.CancelledDelete(),
          body: Option.match(deleting, {
            onNone: () => [],
            onSome: (line) => [
              h.p.children(
                `${line.task.title} stops and leaves this list. What it already sent stays in its project thread.`
              ),
            ],
          }),
          actions: [
            Button(
              h,
              {
                ...buttonDefaults<ScheduledPageMessage>(),
                variant: "ghost",
                onPress: Option.some(ScheduledPageMessage.CancelledDelete()),
              },
              ["Keep"]
            ),
            Button(
              h,
              {
                ...buttonDefaults<ScheduledPageMessage>(),
                variant: "danger",
                onPress: Option.some(ScheduledPageMessage.ConfirmedDelete()),
              },
              ["Delete task"]
            ),
          ],
        })
      );
  },
});
