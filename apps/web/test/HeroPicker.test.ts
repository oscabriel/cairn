import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import { NonNegativeInt, Title } from "@cairn/domain/Types";
import type {
  ProjectRow,
  ShellSidebar,
  ThreadRow,
} from "@cairn/domain/views/ShellSidebarView";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator, Scene } from "effect/ui/testing";

import { DEFAULT_SETTINGS } from "../src/domain/ClientSettings.ts";
import { formatRoute, Route } from "../src/domain/Route.ts";
import {
  scratchShortcutHint,
  ShellFrameEvents,
  ShellFrameNoDeps,
} from "../src/features/shell/ShellFrame.ts";
import {
  HeroProjectPickerEvents,
  HeroProjectPickerNoDeps,
} from "../src/features/thread/HeroProjectPicker.ts";
import type { HeroProjectPickerProps } from "../src/features/thread/HeroProjectPicker.ts";
import {
  HeroViewEvents,
  HeroViewNoDeps,
} from "../src/features/thread/HeroView.ts";
import type { HeroViewProps } from "../src/features/thread/HeroView.ts";
import { AT, BRAIN_A, SONNET, viewOf } from "./Fixtures.ts";

const GARDEN = ProjectId.make("project-garden");

const WORKSHOP = ProjectId.make("project-workshop");

const GREENHOUSE = ProjectId.make("project-greenhouse");

const SCRATCH = ProjectId.make("project-scratch");

const WORKSHOP_THREAD = ThreadId.make("thread-workshop");

const button = (name: string | RegExp) => HtmlLocator.role("button", { name });

const option = (name: string | RegExp) => HtmlLocator.role("option", { name });

const textbox = (name: string) => HtmlLocator.role("textbox", { name });

const slot = (name: string) => Locator.attr("data-slot", name);

const popover = slot("hero-project-popover");

const pressed = (name: string) =>
  ({
    key: name,
    shift: false,
    ctrl: false,
    meta: false,
    composing: false,
  }) as const;

const PROJECTS = [
  { projectId: WORKSHOP, title: "Workshop" },
  { projectId: GARDEN, title: "Garden" },
  { projectId: GREENHOUSE, title: "Greenhouse" },
];

const pickerProps: HeroProjectPickerProps = {
  projectId: GARDEN,
  projectTitle: "Garden",
  projects: PROJECTS,
};

const heroProps = (
  canStartScratch = true,
  scratchShortcut: Option.Option<string> = Option.some("Ctrl+Shift+S")
): HeroViewProps => ({
  brainId: BRAIN_A,
  projectId: GARDEN,
  projectTitle: "Garden",
  projects: PROJECTS,
  canStartScratch,
  scratchShortcut,
  sendShortcut: "enter",
});

const threadLine = (threadId: ThreadId): ThreadRow => ({
  threadId,
  title: Option.some(Title.make("Workshop")),
  model: Option.some(SONNET),
  relation: Option.none(),
  run: {
    activity: "idle",
    runId: Option.none(),
    errorClass: Option.none(),
    errorDetail: Option.none(),
    startedAt: Option.none(),
    endedAt: Option.none(),
  },
  lastActivityAt: AT,
  branch: Option.none(),
  spent: { tokens: 0, listMicros: 0, unpricedTokens: 0 },
  resting: true,
  pendingRequests: NonNegativeInt.make(0),
  requestKinds: [],
  liveChildren: 0,
  unseen: false,
  goal: Option.none(),
});

const rowOf = (
  projectId: ProjectId,
  title: string,
  projectThread: Option.Option<ThreadId>,
  isScratch = false
): ProjectRow => ({
  projectId,
  title,
  isScratch,
  projectThread: Option.map(projectThread, threadLine),
  managed: [],
  topLevel: [],
  liveCount: 0,
  restingCount: 0,
  earlierCount: 0,
  pendingRequests: 0,
  needsYou: false,
});

const sidebarOf = (rows: ReadonlyArray<ProjectRow>) =>
  viewOf<ShellSidebar>({
    projects: rows.map((row) => ({
      projectId: row.projectId,
      title: row.title,
      root: `/home/projects/${row.title.toLowerCase()}`,
      isScratch: row.isScratch,
      projectThreadId: Option.map(row.projectThread, (line) => line.threadId),
      earlierThreadIds: [],
    })),
    threads: [],
    requests: [],
    goals: [],
    visits: [],
    rows,
    needsYouCount: 0,
  });

const SIDEBAR = sidebarOf([
  rowOf(GARDEN, "Garden", Option.none()),
  rowOf(WORKSHOP, "Workshop", Option.some(WORKSHOP_THREAD)),
  rowOf(GREENHOUSE, "Greenhouse", Option.none()),
  rowOf(SCRATCH, "Scratch", Option.none(), true),
]);

const shellProps = {
  brainId: BRAIN_A,
  brains: [],
  route: Route.BrainHome({ brainId: BRAIN_A }),
  panel: "none" as const,
  overlay: "none" as const,
  clientSettings: DEFAULT_SETTINGS,
  brainUrl: "https://attic.example",
};

describe("the hero's project picker", () => {
  it.effect(
    "lists the hero's project first, then the others and Add project",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(HeroProjectPickerNoDeps, pickerProps);

        s.expect(button(/Project: Garden/u))
          .toHaveAttribute("aria-expanded", "false")
          .click(button(/Project: Garden/u))
          .resolve(HtmlCommand.Focus, { found: true })
          .expect(HtmlLocator.role("listbox", { name: "Projects" }))
          .toHaveText(/^Garden.*Workshop.*Greenhouse.*Add project$/u)
          .expect(option("Garden"))
          .toHaveAttribute("aria-selected", "true")
          .expect(option("Workshop"))
          .toHaveAttribute("aria-selected", "false");
      })
  );

  it.effect("searches by name and picks with the keyboard", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(HeroProjectPickerNoDeps, pickerProps);

      s.click(button(/Project: Garden/u))
        .resolve(HtmlCommand.Focus, { found: true })
        .type(textbox("Search projects"), "GREEN")
        .expect(option("Greenhouse"))
        .toExist()
        .expect(option("Workshop"))
        .toBeAbsent()
        .expect(option("Add project"))
        .toBeAbsent()
        .fire(popover, "keydown", pressed("Enter"))
        .emitted(HeroProjectPickerEvents.Picked({ projectId: GREENHOUSE }))
        .resolve(HtmlCommand.Focus, { found: true })
        .expect(popover)
        .toBeAbsent();
    })
  );

  it.effect(
    "moves the highlight with the arrow keys, wrapping at both ends, and picks Add project with Enter",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(HeroProjectPickerNoDeps, pickerProps);
        const highlighted = Locator.attr("data-highlighted", "true");
        const arrow = (key: string) => {
          s.fire(popover, "keydown", pressed(key)).resolve(
            HtmlCommand.ScrollIntoView,
            { found: true }
          );
        };

        s.click(button(/Project: Garden/u))
          .resolve(HtmlCommand.Focus, { found: true })
          .expect(highlighted)
          .toHaveText("Garden");
        arrow("ArrowUp");
        s.expect(highlighted).toHaveText("Add project");
        arrow("ArrowDown");
        s.expect(highlighted).toHaveText("Garden");
        arrow("ArrowDown");
        s.expect(highlighted).toHaveText("Workshop");
        arrow("ArrowDown");
        s.expect(highlighted).toHaveText("Greenhouse");
        arrow("ArrowDown");
        s.expect(highlighted)
          .toHaveText("Add project")
          .fire(popover, "keydown", pressed("Enter"))
          .emitted(HeroProjectPickerEvents.AddProject())
          .expect(popover)
          .toBeAbsent();
      })
  );

  it.effect("sets its own weight and tracking rather than the headline's", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(HeroProjectPickerNoDeps, pickerProps);

      s.click(button(/Project: Garden/u))
        .resolve(HtmlCommand.Focus, { found: true })
        .expect(popover)
        .toHaveAttribute(
          "class",
          /(?:^|\s)font-\(--weight-regular\) tracking-normal(?:\s|$)/u
        );
    })
  );

  it.effect("says when no project matches", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(HeroProjectPickerNoDeps, pickerProps);

      s.click(button(/Project: Garden/u))
        .resolve(HtmlCommand.Focus, { found: true })
        .type(textbox("Search projects"), "cellar")
        .expect(Locator.text("No matching projects."))
        .toExist();
    })
  );

  it.effect("picks another project with a click and asks to add one", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(HeroProjectPickerNoDeps, pickerProps);

      s.click(button(/Project: Garden/u))
        .resolve(HtmlCommand.Focus, { found: true })
        .click(option("Workshop"))
        .emitted(HeroProjectPickerEvents.Picked({ projectId: WORKSHOP }))
        .resolve(HtmlCommand.Focus, { found: true })
        .click(button(/Project: Garden/u))
        .resolve(HtmlCommand.Focus, { found: true })
        .click(option("Add project"))
        .emitted(HeroProjectPickerEvents.AddProject());
    })
  );

  it.effect("closes without a pick on the hero's own project or Escape", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(HeroProjectPickerNoDeps, pickerProps);

      s.click(button(/Project: Garden/u))
        .resolve(HtmlCommand.Focus, { found: true })
        .click(option("Garden"))
        .resolve(HtmlCommand.Focus, { found: true })
        .expect(popover)
        .toBeAbsent()
        .click(button(/Project: Garden/u))
        .resolve(HtmlCommand.Focus, { found: true })
        .fire(popover, "keydown", pressed("Escape"))
        .resolve(HtmlCommand.Focus, { found: true })
        .expect(popover)
        .toBeAbsent();

      assert.deepStrictEqual(s.current.emitted, []);
    })
  );

  it.effect("opens as a sheet from the bottom on a phone", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(HeroProjectPickerNoDeps, pickerProps);

      s.click(button(/Project: Garden/u))
        .resolve(HtmlCommand.Focus, { found: true })
        .expect(popover)
        .toHaveAttribute(
          "class",
          /max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 .*sm:absolute/u
        );
    })
  );
});

describe("the hero headline", () => {
  it.effect(
    "puts the picker in the headline and the scratch link under it",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(HeroViewNoDeps, heroProps());

        assert.deepStrictEqual(
          Scene.children(s.view, HeroProjectPickerNoDeps).map(
            (child) => child.props
          ),
          [pickerProps]
        );

        s.childEmit(
          HeroProjectPickerNoDeps,
          "hero-project-picker",
          HeroProjectPickerEvents.Picked({ projectId: WORKSHOP })
        )
          .emitted(HeroViewEvents.PickedProject({ projectId: WORKSHOP }))
          .childEmit(
            HeroProjectPickerNoDeps,
            "hero-project-picker",
            HeroProjectPickerEvents.AddProject()
          )
          .emitted(HeroViewEvents.AddProject())
          .expect(button("or start without a project"))
          .toHaveAttribute("title", "Start a scratch thread (Ctrl+Shift+S)")
          .click(button("or start without a project"))
          .emitted(HeroViewEvents.StartWithoutProject());
      })
  );

  it.effect("offers no scratch link on a brain without a scratch project", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(HeroViewNoDeps, heroProps(false));

      s.expect(button("or start without a project")).toBeAbsent();
    })
  );

  it.effect(
    "reads 'What should we build?' over the project on a phone and inline from sm up",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(HeroViewNoDeps, heroProps());

        s.expect(slot("hero-heading"))
          .toHaveAttribute("class", /flex-col .*sm:flex-row/u)
          .expect(slot("hero-heading-narrow"))
          .toHaveText("What should we build?")
          .expect(slot("hero-heading-narrow"))
          .toHaveAttribute("class", "sm:hidden")
          .expect(slot("hero-heading-wide"))
          .toHaveText("What should we build in")
          .expect(slot("hero-heading-wide"))
          .toHaveAttribute("class", /^hidden .*sm:inline$/u)
          .expect(slot("hero-heading-project"))
          .toHaveText("?");
      })
  );
});

describe("the hero in the shell", () => {
  it.effect("hands the hero every folder project and the scratch hint", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ShellFrameNoDeps, shellProps);

      s.loaded("sidebar", SIDEBAR);

      assert.deepStrictEqual(
        Scene.children(s.view, HeroViewNoDeps).map((child) => child.props),
        [
          {
            brainId: BRAIN_A,
            projectId: GARDEN,
            projectTitle: "Garden",
            projects: [
              { projectId: GARDEN, title: "Garden" },
              { projectId: WORKSHOP, title: "Workshop" },
              { projectId: GREENHOUSE, title: "Greenhouse" },
            ],
            canStartScratch: true,
            scratchShortcut: scratchShortcutHint(
              globalThis.navigator.userAgent
            ),
            sendShortcut: DEFAULT_SETTINGS.sendShortcut,
          },
        ]
      );
    })
  );

  it.effect("selects another project picked in the hero", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ShellFrameNoDeps, shellProps);

      s.loaded("sidebar", SIDEBAR)
        .childEmit(
          HeroViewNoDeps,
          `hero:${GARDEN}`,
          HeroViewEvents.PickedProject({ projectId: GREENHOUSE })
        )
        .emitted(
          ShellFrameEvents.Navigate({
            path: formatRoute(Route.BrainHome({ brainId: BRAIN_A })),
          })
        );

      assert.deepStrictEqual(
        Scene.children(s.view, HeroViewNoDeps).map((child) => child.key),
        [`hero:${GREENHOUSE}`]
      );
    })
  );

  it.effect("opens the project thread of a project that has one", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ShellFrameNoDeps, shellProps);

      s.loaded("sidebar", SIDEBAR)
        .childEmit(
          HeroViewNoDeps,
          `hero:${GARDEN}`,
          HeroViewEvents.PickedProject({ projectId: WORKSHOP })
        )
        .emitted(
          ShellFrameEvents.Navigate({
            path: formatRoute(
              Route.Thread({
                brainId: BRAIN_A,
                threadId: WORKSHOP_THREAD,
                approvalId: Option.none(),
              })
            ),
          })
        );
    })
  );

  it.effect("opens the scratch overlay and the add-project picker", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ShellFrameNoDeps, shellProps);

      s.loaded("sidebar", SIDEBAR)
        .childEmit(
          HeroViewNoDeps,
          `hero:${GARDEN}`,
          HeroViewEvents.StartWithoutProject()
        )
        .emitted(ShellFrameEvents.ChangedOverlay({ overlay: "scratch" }))
        .childEmit(
          HeroViewNoDeps,
          `hero:${GARDEN}`,
          HeroViewEvents.AddProject()
        )
        .emitted(ShellFrameEvents.ChangedOverlay({ overlay: "add-project" }));
    })
  );
});
