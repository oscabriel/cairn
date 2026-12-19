import { InvalidSchedule } from "@cairn/domain/aggregates/ScheduledTask";
import type {
  ActiveScheduledTask,
  TaskSchedule,
} from "@cairn/domain/aggregates/ScheduledTask";
import { ProjectId, ScheduledTaskId, ThreadId } from "@cairn/domain/Ids";
import type { ScheduledTasks } from "@cairn/domain/views/ScheduledTasksView";
import type { ShellSidebar } from "@cairn/domain/views/ShellSidebarView";
import { assert, describe, it } from "@effect/vitest";
import { DateTime, Effect, Option, Predicate } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { DEFAULT_SETTINGS } from "../src/domain/ClientSettings.ts";
import { formatRoute, parseRoute, Route } from "../src/domain/Route.ts";
import {
  ShellFrameEvents,
  ShellFrameNoDeps,
} from "../src/features/shell/ShellFrame.ts";
import { LOCAL_ZONE } from "../src/features/thread/TimeFormat.ts";
import { ScheduledPageNoDeps } from "../src/pages/ScheduledPage.ts";
import { CairnUi } from "../src/queries/CairnUi.ts";
import { MintId } from "../src/queries/ClientCommands.ts";
import { AT, BRAIN_A, PROJECT, RECEIPT, THREAD, viewOf } from "./Fixtures.ts";

const button = (name: string) => HtmlLocator.role("button", { name });
const textbox = (name: string) => HtmlLocator.role("textbox", { name });
const task = (taskId: ScheduledTaskId) => Locator.attr("data-task", taskId);

const MADRID = "Europe/Madrid";

const TOKYO = "Asia/Tokyo";

const tokyo = DateTime.zoneMakeNamedUnsafe(TOKYO);

const INBOX = ScheduledTaskId.make("task-inbox");

const LAUNCH = ScheduledTaskId.make("task-launch");

const NOTES = ProjectId.make("project-notes");

const utc = (iso: string): DateTime.Utc => DateTime.makeUnsafe(iso);

const weekdayMornings: TaskSchedule = {
  _tag: "Daily",
  time: "08:30",
  weekdays: [1, 3, 5],
  timeZone: tokyo,
};

const activeTask = (
  fields: Partial<ActiveScheduledTask> = {}
): ActiveScheduledTask => ({
  _tag: "Active",
  projectId: PROJECT,
  title: "Inbox",
  prompt: "Sort the inbox and say what needs me.",
  schedule: weekdayMornings,
  enabled: true,
  nextDueAt: Option.some(utc("2026-12-11T07:30:00Z")),
  lastRun: Option.some({
    at: utc("2026-12-09T07:30:04Z"),
    slot: utc("2026-12-09T07:30:00Z"),
    status: "sent",
    error: Option.none(),
  }),
  lastSentAt: Option.some(utc("2026-12-09T07:30:00Z")),
  runCount: 3,
  createdAt: AT,
  ...fields,
});

const launchAt = utc("2026-12-08T17:00:30Z");

const failedOnce = activeTask({
  title: "Launch notes",
  prompt: "Draft the launch notes.",
  schedule: { _tag: "Once", at: launchAt },
  nextDueAt: Option.none(),
  lastRun: Option.some({
    at: utc("2026-12-08T17:00:01Z"),
    slot: utc("2026-12-08T17:00:00Z"),
    status: "failed",
    error: Option.some("thread_archived"),
  }),
  lastSentAt: Option.none(),
  runCount: 0,
});

const tasksView = (
  tasks: ScheduledTasks["tasks"] = [
    { taskId: INBOX, task: activeTask() },
    { taskId: LAUNCH, task: failedOnce },
  ]
) => viewOf<ScheduledTasks>({ tasks });

const sidebar = viewOf<ShellSidebar>({
  projects: [
    {
      projectId: PROJECT,
      title: "Garden",
      root: "/srv/garden",
      isScratch: false,
      projectThreadId: Option.some(ThreadId.make("thread-garden")),
      earlierThreadIds: [],
    },
    {
      projectId: NOTES,
      title: "Notes",
      root: "/srv/notes",
      isScratch: false,
      projectThreadId: Option.some(ThreadId.make("thread-notes")),
      earlierThreadIds: [],
    },
    {
      projectId: ProjectId.make("project-scratch"),
      title: "Scratch",
      root: "/srv/scratch",
      isScratch: true,
      projectThreadId: Option.none(),
      earlierThreadIds: [],
    },
  ],
  threads: [],
  requests: [],
  goals: [],
  visits: [],
  rows: [],
  needsYouCount: 0,
});

const openPage = (tasks = tasksView()) =>
  Effect.map(HtmlScene.make(ScheduledPageNoDeps, { timeZone: MADRID }), (s) =>
    s.loaded("tasks", tasks).loaded("sidebar", sidebar)
  );

describe("the scheduled route", () => {
  it("lives at /b/<brain>/scheduled", () => {
    const route = Route.Scheduled({ brainId: BRAIN_A });

    assert.strictEqual(formatRoute(route), "/b/brain-attic/scheduled");
    assert.deepStrictEqual(parseRoute("/b/brain-attic/scheduled"), route);
    assert.deepStrictEqual(parseRoute("#/b/brain-attic/scheduled"), route);
  });
});

const shellProps = (route: Route) =>
  ({
    brainId: BRAIN_A,
    brains: [
      {
        brainId: BRAIN_A,
        name: "Attic",
        url: "https://attic.example",
        state: "live",
        problem: Option.none(),
        generation: 1,
      },
    ],
    route,
    panel: "none",
    overlay: "none",
    clientSettings: DEFAULT_SETTINGS,
    brainUrl: "https://attic.example",
  }) as const;

const placedProps = (
  node: Locator.Node,
  key: string
): ReadonlyArray<unknown> => [
  ...(node.tag === undefined &&
  Predicate.hasProperty(node, "key") &&
  node.key === key
    ? [node.props]
    : []),
  ...(node.children ?? []).flatMap((child) => placedProps(child, key)),
];

const footScheduled = Locator.and(
  Locator.attr("data-slot", "footer-link"),
  button("Scheduled")
);

describe("the shell's foot", () => {
  it.effect("opens the scheduled page from its Scheduled link", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        ShellFrameNoDeps,
        shellProps(
          Route.Thread({
            brainId: BRAIN_A,
            threadId: THREAD,
            approvalId: Option.none(),
          })
        )
      );

      s.loaded("sidebar", sidebar)
        .expect(footScheduled)
        .toHaveAttribute("aria-current", false)
        .click(footScheduled)
        .emitted(
          ShellFrameEvents.Navigate({ path: "/b/brain-attic/scheduled" })
        );
    })
  );

  it.effect(
    "shows the scheduled page in the browser's time zone on its route, with its link current",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(
          ShellFrameNoDeps,
          shellProps(Route.Scheduled({ brainId: BRAIN_A }))
        );

        s.loaded("sidebar", sidebar)
          .expect(footScheduled)
          .toHaveAttributes({ "aria-current": "page" });

        assert.deepStrictEqual(placedProps(s.root, "scheduled:brain-attic"), [
          { timeZone: DateTime.zoneToString(LOCAL_ZONE) },
        ]);
        assert.deepStrictEqual(placedProps(s.root, "usage:brain-attic"), []);
      })
  );
});

describe("the scheduled page", () => {
  it.effect(
    "lists each task with its schedule in weekday names, next and last run, status and runs",
    () =>
      Effect.gen(function* () {
        const s = yield* openPage();

        s.expect(task(INBOX))
          .toHaveText(/Sent/u)
          .expect(task(INBOX))
          .toHaveText(
            /ScheduleMonday, Wednesday and Friday at 08:30 \(Asia\/Tokyo\)/u
          )
          .expect(task(INBOX))
          .toHaveText(/Next runDec 11, 2026, 08:30/u)
          .expect(task(INBOX))
          .toHaveText(/Last runDec 9, 2026, 08:30/u)
          .expect(task(INBOX))
          .toHaveText(/Runs3 sent/u)
          .expect(task(INBOX))
          .toHaveText(/ProjectGarden/u)
          .expect(
            Locator.inside(
              task(INBOX),
              Locator.attr("data-slot", "task-result")
            )
          )
          .toBeAbsent();
      })
  );

  it.effect(
    "shows a one-off task that failed as failed with its reason, not as waiting",
    () =>
      Effect.gen(function* () {
        const s = yield* openPage();

        s.expect(
          Locator.inside(
            task(LAUNCH),
            Locator.attr("data-slot", "status-badge")
          )
        )
          .toHaveText("Failed")
          .expect(task(LAUNCH))
          .toHaveText(/ScheduleOnce, Dec 8, 2026, 18:00/u)
          .expect(task(LAUNCH))
          .toHaveText(/Next runNone/u)
          .expect(
            Locator.inside(
              task(LAUNCH),
              Locator.attr("data-slot", "task-result")
            )
          )
          .toHaveText("Failed: Its project thread is archived.");
      })
  );

  it.effect("says when there are no tasks yet", () =>
    Effect.gen(function* () {
      const s = yield* openPage(tasksView([]));

      s.expect(
        Locator.text(
          "No scheduled tasks yet. Add one here, or ask a project thread to schedule one."
        )
      ).toExist();
    })
  );

  it.effect(
    "creates a task on chosen weekdays at a time, in the browser's time zone",
    () =>
      Effect.gen(function* () {
        const s = yield* openPage(tasksView([]));

        s.click(button("New task"))
          .expect(HtmlLocator.role("dialog", { name: "New scheduled task" }))
          .toExist()
          .type(textbox("Title"), "Standup notes")
          .change(HtmlLocator.role("combobox", { name: "Project" }), NOTES)
          .type(textbox("Prompt"), "Collect yesterday's commits.")
          .type(HtmlLocator.label("Time"), "07:45")
          .click(button("Saturday"))
          .click(button("Sunday"))
          .click(button("Schedule task"))
          .expectExact(MintId)
          .resolve(MintId, "task-standup")
          .expectExact(CairnUi.CreateScheduledTask);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          input: {
            taskId: ScheduledTaskId.make("task-standup"),
            projectId: NOTES,
            title: "Standup notes",
            prompt: "Collect yesterday's commits.",
            schedule: {
              _tag: "Daily",
              time: "07:45",
              weekdays: [1, 2, 3, 4, 5],
              timeZone: DateTime.zoneMakeNamedUnsafe(MADRID),
            },
          },
        });

        s.resolve(CairnUi.CreateScheduledTask, RECEIPT)
          .expect(HtmlLocator.role("dialog", { name: "New scheduled task" }))
          .toBeAbsent()
          .expect(HtmlLocator.role("status"))
          .toHaveText("Task scheduled.");
      })
  );

  it.effect(
    "creates a one-off task at a local time read in the page's zone",
    () =>
      Effect.gen(function* () {
        const s = yield* openPage(tasksView([]));

        s.click(button("New task"))
          .type(textbox("Title"), "Renew domain")
          .type(textbox("Prompt"), "Remind me to renew the domain.")
          .click(button("Once"))
          .type(HtmlLocator.label("Date and time"), "2026-12-24T09:15")
          .click(button("Schedule task"))
          .resolve(MintId, "task-domain")
          .expectExact(CairnUi.CreateScheduledTask);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          input: {
            taskId: ScheduledTaskId.make("task-domain"),
            projectId: PROJECT,
            title: "Renew domain",
            prompt: "Remind me to renew the domain.",
            schedule: { _tag: "Once", at: utc("2026-12-24T08:15:00Z") },
          },
        });

        s.resolve(CairnUi.CreateScheduledTask, RECEIPT);
      })
  );

  it.effect(
    "makes one task however often the form is submitted while it saves",
    () =>
      Effect.gen(function* () {
        const s = yield* openPage(tasksView([]));

        s.click(button("New task"))
          .type(textbox("Title"), "Standup notes")
          .type(textbox("Prompt"), "Collect yesterday's commits.")
          .submit(textbox("Title"))
          .expectExact(MintId)
          .keepPending(MintId)
          .submit(textbox("Title"))
          .expectExact(MintId)
          .resolve(MintId, "task-one")
          .expectExact(CairnUi.CreateScheduledTask)
          .keepPending(CairnUi.CreateScheduledTask)
          .submit(textbox("Title"))
          .expectExact(CairnUi.CreateScheduledTask)
          .resolve(CairnUi.CreateScheduledTask, RECEIPT)
          .expectNone()
          .expect(HtmlLocator.role("status"))
          .toHaveText("Task scheduled.");
      })
  );

  it.effect(
    "refuses a daily task with no day picked, before asking the brain",
    () =>
      Effect.gen(function* () {
        const s = yield* openPage(tasksView([]));

        s.click(button("New task"))
          .type(textbox("Title"), "Never")
          .type(textbox("Prompt"), "Nothing.");

        for (const day of [
          "Monday",
          "Tuesday",
          "Wednesday",
          "Thursday",
          "Friday",
          "Saturday",
          "Sunday",
        ]) {
          s.click(button(day));
        }

        s.click(button("Schedule task"))
          .expect(HtmlLocator.role("alert"))
          .toHaveText("Pick at least one day.");

        assert.strictEqual(s.pending.length, 0);
      })
  );

  it.effect(
    "edits a task's prompt and sends its schedule unchanged, so the due run stays",
    () =>
      Effect.gen(function* () {
        const s = yield* openPage();

        s.click(button("Edit Inbox"))
          .expect(HtmlLocator.role("dialog", { name: "Edit scheduled task" }))
          .toExist()
          .expect(textbox("Prompt"))
          .toHaveValue("Sort the inbox and say what needs me.")
          .type(textbox("Prompt"), "Sort the inbox.")
          .click(button("Save task"))
          .expectExact(CairnUi.UpdateScheduledTask);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          input: {
            taskId: INBOX,
            title: "Inbox",
            prompt: "Sort the inbox.",
            schedule: weekdayMornings,
          },
        });

        s.resolve(CairnUi.UpdateScheduledTask, RECEIPT)
          .expect(HtmlLocator.role("status"))
          .toHaveText("Task saved.");
      })
  );

  it.effect("moves a daily task's time in the time zone it was made in", () =>
    Effect.gen(function* () {
      const s = yield* openPage();

      s.click(button("Edit Inbox"))
        .expect(Locator.text("In Asia/Tokyo."))
        .toExist()
        .type(HtmlLocator.label("Time"), "09:10")
        .click(button("Save task"))
        .expectExact(CairnUi.UpdateScheduledTask);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        input: {
          taskId: INBOX,
          title: "Inbox",
          prompt: "Sort the inbox and say what needs me.",
          schedule: {
            _tag: "Daily",
            time: "09:10",
            weekdays: [1, 3, 5],
            timeZone: DateTime.zoneMakeNamedUnsafe(TOKYO),
          },
        },
      });

      s.resolve(CairnUi.UpdateScheduledTask, RECEIPT);
    })
  );

  it.effect(
    "reads a daily task switched to once in the browser's time zone",
    () =>
      Effect.gen(function* () {
        const s = yield* openPage();

        s.click(button("Edit Inbox"))
          .click(button("Once"))
          .expect(Locator.text("In Europe/Madrid."))
          .toExist()
          .type(HtmlLocator.label("Date and time"), "2026-12-24T09:15")
          .click(button("Save task"))
          .expectExact(CairnUi.UpdateScheduledTask);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          input: {
            taskId: INBOX,
            title: "Inbox",
            prompt: "Sort the inbox and say what needs me.",
            schedule: { _tag: "Once", at: utc("2026-12-24T08:15:00Z") },
          },
        });

        s.resolve(CairnUi.UpdateScheduledTask, RECEIPT);
      })
  );

  it.effect("edits a one-off task's title and keeps its exact time", () =>
    Effect.gen(function* () {
      const s = yield* openPage();

      s.click(button("Edit Launch notes"))
        .expect(HtmlLocator.label("Date and time"))
        .toHaveValue("2026-12-08T18:00")
        .type(textbox("Title"), "Launch notes, second draft")
        .click(button("Save task"))
        .expectExact(CairnUi.UpdateScheduledTask);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        input: {
          taskId: LAUNCH,
          title: "Launch notes, second draft",
          prompt: "Draft the launch notes.",
          schedule: { _tag: "Once", at: launchAt },
        },
      });

      s.resolve(CairnUi.UpdateScheduledTask, RECEIPT);
    })
  );

  it.effect(
    "keeps a one-off task's exact time when its kind is picked again",
    () =>
      Effect.gen(function* () {
        const s = yield* openPage();

        s.click(button("Edit Launch notes"))
          .click(button("Once"))
          .type(textbox("Title"), "Launch notes, final")
          .click(button("Save task"))
          .expectExact(CairnUi.UpdateScheduledTask);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          input: {
            taskId: LAUNCH,
            title: "Launch notes, final",
            prompt: "Draft the launch notes.",
            schedule: { _tag: "Once", at: launchAt },
          },
        });

        s.resolve(CairnUi.UpdateScheduledTask, RECEIPT);
      })
  );

  it.effect(
    "schedules in the first project when the form opened before the projects were read",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ScheduledPageNoDeps, {
          timeZone: MADRID,
        });

        s.loaded("tasks", tasksView([]))
          .keepPending("sidebar")
          .click(button("New task"))
          .loaded("sidebar", sidebar)
          .type(textbox("Title"), "Weekly review")
          .type(textbox("Prompt"), "Review the week.")
          .click(button("Schedule task"))
          .resolve(MintId, "task-review")
          .expectExact(CairnUi.CreateScheduledTask);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          input: {
            taskId: ScheduledTaskId.make("task-review"),
            projectId: PROJECT,
            title: "Weekly review",
            prompt: "Review the week.",
            schedule: {
              _tag: "Daily",
              time: "09:00",
              weekdays: [0, 1, 2, 3, 4, 5, 6],
              timeZone: DateTime.zoneMakeNamedUnsafe(MADRID),
            },
          },
        });

        s.resolve(CairnUi.CreateScheduledTask, RECEIPT);
      })
  );

  it.effect(
    "shows the brain's refusal of a time already past in the form",
    () =>
      Effect.gen(function* () {
        const s = yield* openPage();

        s.click(button("Edit Launch notes"))
          .type(HtmlLocator.label("Date and time"), "2026-12-01T09:00")
          .click(button("Save task"))
          .expectExact(CairnUi.UpdateScheduledTask)
          .fail(CairnUi.UpdateScheduledTask, {
            _tag: "Rejected" as const,
            commandId: "cmd-update",
            rejection: new InvalidSchedule({
              taskId: LAUNCH,
              reason: "once_in_past",
            }),
          })
          .expect(HtmlLocator.role("alert"))
          .toHaveText("That time has already passed. Pick a later one.")
          .expect(HtmlLocator.role("dialog", { name: "Edit scheduled task" }))
          .toExist();
      })
  );

  it.effect("runs a task now", () =>
    Effect.gen(function* () {
      const s = yield* openPage();

      s.click(button("Run Inbox now")).expectExact(CairnUi.RunScheduledTaskNow);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        input: { taskId: INBOX },
      });

      s.resolve(CairnUi.RunScheduledTaskNow, RECEIPT)
        .expect(HtmlLocator.role("status"))
        .toHaveText("Run requested.");
    })
  );

  it.effect("keeps the open form when a task's action finishes", () =>
    Effect.gen(function* () {
      const s = yield* openPage();

      s.click(button("Run Inbox now"))
        .expectExact(CairnUi.RunScheduledTaskNow)
        .keepPending(CairnUi.RunScheduledTaskNow)
        .click(button("Edit Inbox"))
        .type(textbox("Prompt"), "Sort the inbox by sender.")
        .resolve(CairnUi.RunScheduledTaskNow, RECEIPT)
        .expect(HtmlLocator.role("dialog", { name: "Edit scheduled task" }))
        .toExist()
        .expect(textbox("Prompt"))
        .toHaveValue("Sort the inbox by sender.")
        .expect(HtmlLocator.role("status"))
        .toHaveText("Run requested.");
    })
  );

  it.effect("pauses a task from its switch", () =>
    Effect.gen(function* () {
      const s = yield* openPage();
      const toggle = HtmlLocator.role("switch", {
        name: "Inbox runs on its schedule",
      });

      s.expect(toggle)
        .toHaveAttributes({ "aria-checked": "true" })
        .click(toggle)
        .expectExact(CairnUi.SetScheduledTaskEnabled);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        input: { taskId: INBOX, enabled: false },
      });

      s.resolve(CairnUi.SetScheduledTaskEnabled, RECEIPT)
        .loaded(
          "tasks",
          tasksView([
            {
              taskId: INBOX,
              task: activeTask({ enabled: false, nextDueAt: Option.none() }),
            },
          ])
        )
        .expect(toggle)
        .toHaveAttributes({ "aria-checked": "false" })
        .expect(task(INBOX))
        .toHaveText(/Next runPaused/u);
    })
  );

  it.effect("deletes a task only after the user confirms", () =>
    Effect.gen(function* () {
      const s = yield* openPage();
      const confirm = HtmlLocator.role("alertdialog", {
        name: "Delete this task?",
      });

      s.click(button("Delete Inbox"))
        .expect(confirm)
        .toExist()
        .click(button("Keep"))
        .expect(confirm)
        .toBeAbsent();

      assert.strictEqual(s.pending.length, 0);

      s.click(button("Delete Inbox"))
        .click(button("Delete task"))
        .expectExact(CairnUi.DeleteScheduledTask);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        input: { taskId: INBOX },
      });

      s.resolve(CairnUi.DeleteScheduledTask, RECEIPT)
        .expect(HtmlLocator.role("status"))
        .toHaveText("Task deleted.");
    })
  );
});
