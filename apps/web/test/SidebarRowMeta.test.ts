import { ProjectId, RunId, ThreadId } from "@cairn/domain/Ids";
import { shellSidebarOf } from "@cairn/domain/views/ShellSidebarView";
import type {
  ProjectRow,
  ThreadRow,
} from "@cairn/domain/views/ShellSidebarView";
import { assert, describe, it } from "@effect/vitest";
import {
  DateTime,
  Effect,
  Layer,
  Option,
  Predicate,
  Queue,
  Redacted,
} from "effect";
import { HtmlScene } from "effect/ui/html/testing";
import { Tooltip, TooltipEvents } from "effect/ui/kit";
import { Locator } from "effect/ui/testing";

import { DEFAULT_SETTINGS } from "../src/domain/ClientSettings.ts";
import { Route } from "../src/domain/Route.ts";
import {
  ProjectThreadsEvents,
  ProjectThreadsMessage,
  ProjectThreadsNoDeps,
  ROW_CLOCK_INTERVAL_MS,
} from "../src/features/shell/ProjectThreads.ts";
import {
  FAVICON_HOVER_RING,
  FAVICON_SELECTED_RING,
  LoadProjectFavicon,
  RailFaviconNoDeps,
  showProjectFavicon,
  watchFaviconLoad,
} from "../src/features/shell/RailFavicon.ts";
import {
  ShellFrameNoDeps,
  WIDE_VIEWPORT,
} from "../src/features/shell/ShellFrame.ts";
import { compactAgeText } from "../src/features/shell/ThreadHoverCard.ts";
import { OpenedLinkKey } from "../src/features/thread/LinkedRequest.ts";
import { BrainAccess, BrainUnavailable } from "../src/queries/BrainAccess.ts";
import { SaveClientSettings } from "../src/queries/ClientCommands.ts";
import { ProjectFavicons } from "../src/queries/ProjectFavicons.ts";
import type { Dial, SeenRequest } from "./FakeBrain.ts";
import { fakeBrainsLayer, serverOf, urlOf } from "./FakeBrain.ts";
import {
  AT,
  BRAIN_A,
  handLine,
  handThread,
  machinesView,
  SONNET,
  viewOf,
} from "./Fixtures.ts";

const PROJECT = ProjectId.make("project-garden");

const SHED = ProjectId.make("project-shed");

const POND = ProjectId.make("project-pond");

const GARDEN_FAVICON = "/api/projects/project-garden/favicon";

const SHED_FAVICON = "/api/projects/project-shed/favicon";

const POND_FAVICON = "/api/projects/project-pond/favicon";

const placed = () => {
  const button = document.createElement("button");
  const img = document.createElement("img");

  button.append(img);

  return img;
};

const loadOf = (node: HTMLImageElement) => [
  node.dataset.imageLoad,
  node.parentElement?.dataset.imageLoad,
];

const escaped = (name: string) =>
  name.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);

const lookaheadsOf = (classes: string, present: boolean) =>
  classes
    .split(" ")
    .map(
      (name) => `(?${present ? "=" : "!"}.*(?:^|\\s)${escaped(name)}(?:\\s|$))`
    )
    .join("");

const classesIn = (classes: string) =>
  new RegExp(`^${lookaheadsOf(classes, true)}`, "u");

const classesNotIn = (classes: string) =>
  new RegExp(`^${lookaheadsOf(classes, false)}`, "u");

const GARDEN = ThreadId.make("thread-garden");

const SEEDLINGS = ThreadId.make("thread-seedlings");

const minutesAfter = (minutes: number) => DateTime.add(AT, { minutes });

const msAfter = (minutes: number) =>
  DateTime.toEpochMillis(minutesAfter(minutes));

const rowOf = (
  threadId: ThreadId,
  title: string,
  fields: Partial<ThreadRow> = {}
): ThreadRow => ({
  threadId,
  title: Option.some(title),
  model: Option.none(),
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
  resting: false,
  pendingRequests: 0,
  requestKinds: [],
  liveChildren: 0,
  unseen: false,
  goal: Option.none(),
  ...fields,
});

const gardenThread = rowOf(GARDEN, "Garden", {
  lastActivityAt: minutesAfter(-120),
  model: Option.some(SONNET),
  spent: { tokens: 4200, listMicros: 63_000, unpricedTokens: 0 },
  liveChildren: 1,
});

const seedlingsThread = rowOf(SEEDLINGS, "Seedlings", {
  relation: Option.some("subagent"),
  lastActivityAt: minutesAfter(-5),
  branch: Option.some("cairn/seedlings"),
  run: {
    activity: "working",
    runId: Option.none(),
    errorClass: Option.none(),
    errorDetail: Option.none(),
    startedAt: Option.some(minutesAfter(-5)),
    endedAt: Option.none(),
  },
});

const gardenRow: ProjectRow = {
  projectId: PROJECT,
  title: "Garden",
  isScratch: false,
  projectThread: Option.some(gardenThread),
  managed: [seedlingsThread],
  topLevel: [],
  liveCount: 1,
  restingCount: 0,
  earlierCount: 0,
  pendingRequests: 0,
  needsYou: false,
};

const props = {
  brainId: BRAIN_A,
  row: gardenRow,
  activeThreadId: Option.none<ThreadId>(),
};

const rowFor = (threadId: ThreadId) =>
  Locator.and(
    Locator.attr("data-slot", "thread-row"),
    Locator.attr("data-thread", threadId)
  );

const ageIn = (threadId: ThreadId) =>
  Locator.inside(rowFor(threadId), Locator.attr("data-slot", "row-age"));

const branchIn = (threadId: ThreadId) =>
  Locator.inside(rowFor(threadId), Locator.attr("data-slot", "row-branch"));

const card = Locator.attr("data-slot", "thread-hover-card");

const cardLine = (slot: string) =>
  Locator.inside(card, Locator.attr("data-slot", slot));

const CLOCK = `clock:${String(ROW_CLOCK_INTERVAL_MS)}`;

const tick = ProjectThreadsMessage.Ticked({ nowMs: msAfter(0) });

describe("a thread row's time and branch", () => {
  it("counts the age as T3 Code's sidebar does", () => {
    assert.deepStrictEqual(
      [0, 59_000, 60_000, 59 * 60_000, 3 * 3_600_000, 50 * 3_600_000].map(
        (age) => compactAgeText(1_000_000_000_000, 1_000_000_000_000 + age)
      ),
      ["now", "now", "1m", "59m", "3h", "2d"]
    );
  });

  it.effect(
    "shows each row's last activity once the clock has ticked, and the branch it works on",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ProjectThreadsNoDeps, props);

        s.loaded("machines", machinesView());

        s.expect(ageIn(GARDEN))
          .toBeAbsent()
          .subscription(CLOCK, tick)
          .expect(ageIn(GARDEN))
          .toHaveText("2h")
          .expect(ageIn(GARDEN))
          .toHaveAttribute("datetime", DateTime.formatIso(minutesAfter(-120)))
          .expect(ageIn(SEEDLINGS))
          .toHaveText("5m")
          .expect(branchIn(SEEDLINGS))
          .toHaveText("cairn/seedlings")
          .expect(branchIn(GARDEN))
          .toBeAbsent()
          .subscription(
            CLOCK,
            ProjectThreadsMessage.Ticked({ nowMs: msAfter(55) })
          )
          .expect(ageIn(SEEDLINGS))
          .toHaveText("1h");
      })
  );
});

describe("a thread row's hover card", () => {
  it.effect(
    "opens on the row it was asked for with its model, spend, live children and last activity, and closes",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ProjectThreadsNoDeps, props);

        s.loaded("machines", machinesView());

        s.subscription(CLOCK, tick)
          .expect(card)
          .toHaveCount(2)
          .expect(Locator.and(card, Locator.attr("data-open", "")))
          .toBeAbsent()
          .childEmit(
            Tooltip,
            `hover-card:${GARDEN}`,
            TooltipEvents.RequestedOpen()
          )
          .expect(Locator.and(card, Locator.attr("data-open", "")))
          .toHaveCount(1)
          .expect(Locator.inside(card, Locator.text("Garden")))
          .toExist()
          .expect(cardLine("card-model"))
          .toHaveText("Sonnet 4.6")
          .expect(cardLine("card-spend"))
          .toHaveText("$0.06 · 4.2k tokens")
          .expect(cardLine("card-children"))
          .toHaveText("1 subagent working")
          .expect(rowFor(GARDEN))
          .toHaveAttribute("data-popup-open", "")
          .childEmit(
            Tooltip,
            `hover-card:${GARDEN}`,
            TooltipEvents.RequestedClose()
          )
          .expect(Locator.and(card, Locator.attr("data-open", "")))
          .toBeAbsent();
      })
  );

  it.effect("names the branch in a subagent's card", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ProjectThreadsNoDeps, props);

      s.loaded("machines", machinesView());

      s.childEmit(
        Tooltip,
        `hover-card:${SEEDLINGS}`,
        TooltipEvents.RequestedOpen()
      )
        .expect(
          Locator.inside(
            Locator.and(card, Locator.attr("data-open", "")),
            Locator.attr("data-slot", "card-branch")
          )
        )
        .toHaveText("cairn/seedlings");
    })
  );

  it.effect(
    "says the same as its row for a thread on a hand that could not start",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ProjectThreadsNoDeps, {
          ...props,
          row: {
            ...gardenRow,
            managed: [
              rowOf(SEEDLINGS, "Seedlings", {
                relation: Option.some("subagent"),
                run: {
                  activity: "failed",
                  runId: Option.some(RunId.make(SEEDLINGS)),
                  errorClass: Option.some("unknown"),
                  errorDetail: Option.none(),
                  startedAt: Option.none(),
                  endedAt: Option.some(AT),
                },
              }),
            ],
          },
        });

        s.loaded(
          "machines",
          machinesView({
            hands: [handLine()],
            threads: [handThread({ threadId: SEEDLINGS })],
          })
        );

        s.childEmit(
          Tooltip,
          `hover-card:${SEEDLINGS}`,
          TooltipEvents.RequestedOpen()
        )
          .expect(rowFor(SEEDLINGS))
          .toHaveAttribute("data-state", "could not start")
          .expect(cardLine("card-place"))
          .toHaveText("On Potting shed Mac")
          .expect(Locator.inside(card, Locator.text("Outcome unknown")))
          .toBeAbsent();
      })
  );

  it.effect("keeps the row's own click and closes the card on it", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ProjectThreadsNoDeps, props);

      s.loaded("machines", machinesView());

      s.childEmit(
        Tooltip,
        `hover-card:${SEEDLINGS}`,
        TooltipEvents.RequestedOpen()
      )
        .click(rowFor(SEEDLINGS))
        .emitted(ProjectThreadsEvents.OpenedThread({ threadId: SEEDLINGS }))
        .expect(Locator.and(card, Locator.attr("data-open", "")))
        .toBeAbsent();
    })
  );
});

const SIDEBAR = shellSidebarOf({
  projects: [
    {
      projectId: PROJECT,
      title: "Garden",
      root: "/home/garden",
      isScratch: false,
      projectThreadId: Option.some(GARDEN),
      earlierThreadIds: [],
    },
  ],
  threads: [
    {
      threadId: GARDEN,
      projectId: PROJECT,
      lineage: Option.none(),
      title: Option.some("Garden"),
      model: Option.none(),
      run: gardenThread.run,
      requestedAt: AT,
      branch: Option.none(),
      spent: { tokens: 0, listMicros: 0, unpricedTokens: 0 },
    },
  ],
  requests: [],
  goals: [],
  visits: [],
});

const shellProps = {
  brainId: BRAIN_A,
  brains: [],
  route: Route.BrainHome({ brainId: BRAIN_A }),
  panel: "none",
  overlay: "none",
  clientSettings: DEFAULT_SETTINGS,
  brainUrl: "https://attic.example",
} as const;

const bubble = Locator.and(
  Locator.attr("data-slot", "project-bubble"),
  Locator.attr("data-project", PROJECT)
);

const modB = {
  key: "b",
  code: "KeyB",
  ctrl: true,
  meta: false,
  shift: false,
  alt: false,
  composing: false,
  repeat: false,
  editable: false,
  selectionStart: null,
  selectionEnd: null,
  defaultPrevented: false,
  timeStamp: 0,
  modal: false,
};

const drawer = Locator.attr("data-slot", "drawer");

describe("a rail bubble's favicon", () => {
  it.effect(
    "binds a favicon child for each folder project, over its initial",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ShellFrameNoDeps, shellProps);

        s.loaded("sidebar", viewOf(SIDEBAR))
          .expect(bubble)
          .toHaveText("G")
          .expect(bubble)
          .toHaveAttribute("class", /(?:^|\s)group\/bubble(?:\s|$)/u);

        assert.deepStrictEqual(
          (s.get(bubble).children ?? []).flatMap((child) =>
            Predicate.hasProperty(child, "component") &&
            child.component === RailFaviconNoDeps &&
            Predicate.hasProperty(child, "key") &&
            Predicate.hasProperty(child, "props")
              ? [{ key: child.key, props: child.props }]
              : []
          ),
          [
            {
              key: `favicon:desktop:${BRAIN_A}:${PROJECT}`,
              props: { brainId: BRAIN_A, projectId: PROJECT },
            },
          ]
        );
      })
  );

  it.effect(
    "loads the favicon into an image that shows only once it has loaded",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(RailFaviconNoDeps, {
          brainId: BRAIN_A,
          projectId: PROJECT,
        });
        const favicon = Locator.attr("data-slot", "project-favicon");

        s.expect(favicon)
          .toHaveAttributes({ alt: "", draggable: "false" })
          .expect(favicon)
          .toHaveAttribute(
            "class",
            /(?:^|\s)hidden\s(?:.*\s)?data-\[image-load=loaded\]:block$/u
          )
          .expectMount(
            favicon,
            LoadProjectFavicon({ brainId: BRAIN_A, projectId: PROJECT })
          );
      })
  );

  it.effect(
    "rings the selected bubble and a hovered one outside a loaded favicon",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ShellFrameNoDeps, {
          ...shellProps,
          route: Route.Thread({
            brainId: BRAIN_A,
            threadId: GARDEN,
            approvalId: Option.none(),
          }),
        });

        s.loaded("sidebar", viewOf(SIDEBAR))
          .expect(bubble)
          .toHaveAttribute("aria-current", "true")
          .expect(bubble)
          .toHaveAttribute("class", classesIn(FAVICON_SELECTED_RING))
          .expect(bubble)
          .toHaveAttribute("class", classesNotIn(FAVICON_HOVER_RING));
      })
  );

  it.effect(
    "fetches a favicon once with the device's token, keeps a miss, and asks again after an outage",
    () =>
      Effect.gen(function* () {
        const attic = serverOf("attic.example.test", "Attic", "attic-token");
        const seen: Array<SeenRequest> = [];
        const dials = yield* Queue.unbounded<Dial>();
        const target = {
          baseUrl: urlOf("http://attic.example.test"),
          token: Option.some(Redacted.make("attic-token")),
        };
        const access = Layer.succeed(
          BrainAccess,
          BrainAccess.of({
            targetOf: (brainId) =>
              brainId === BRAIN_A
                ? Effect.succeed(target)
                : Effect.fail(
                    new BrainUnavailable({ brainId, reason: "unknown_brain" })
                  ),
            report: () => Effect.void,
          })
        );

        attic.routes.push((request) =>
          request.path === GARDEN_FAVICON &&
          Option.contains(request.authorization, "Bearer attic-token")
            ? Option.some(
                new Response(new Uint8Array([137, 80, 78, 71]), {
                  headers: { "content-type": "image/png" },
                })
              )
            : Option.none()
        );

        const favicons = (path: string) =>
          seen.filter((request) => request.path === path).length;

        const shown = yield* Effect.gen(function* () {
          const first = placed();
          const again = placed();
          const missing = placed();
          const missingAgain = placed();
          const away = placed();
          const back = placed();

          yield* watchFaviconLoad(first);

          const firstLoad = yield* showProjectFavicon(first, {
            brainId: BRAIN_A,
            projectId: PROJECT,
          });
          const loading = loadOf(first);

          first.dispatchEvent(new Event("load"));

          const againLoad = yield* showProjectFavicon(again, {
            brainId: BRAIN_A,
            projectId: PROJECT,
          });
          const missingLoad = yield* showProjectFavicon(missing, {
            brainId: BRAIN_A,
            projectId: SHED,
          });

          yield* showProjectFavicon(missingAgain, {
            brainId: BRAIN_A,
            projectId: SHED,
          });
          attic.reachable = false;

          const awayLoad = yield* showProjectFavicon(away, {
            brainId: BRAIN_A,
            projectId: POND,
          });

          attic.reachable = true;

          const backLoad = yield* showProjectFavicon(back, {
            brainId: BRAIN_A,
            projectId: POND,
          });

          return {
            loads: [firstLoad, againLoad, missingLoad, awayLoad, backLoad],
            loading,
            loaded: loadOf(first),
            sameAddress:
              first.src.startsWith("blob:") && first.src === again.src,
            missing: [loadOf(missing), missing.hasAttribute("src")],
            away: [loadOf(away), away.hasAttribute("src")],
            requests: [
              favicons(GARDEN_FAVICON),
              favicons(SHED_FAVICON),
              favicons(POND_FAVICON),
            ],
          };
        }).pipe(
          Effect.scoped,
          Effect.provide(
            ProjectFavicons.layer.pipe(
              Layer.provide(access),
              Layer.provide(fakeBrainsLayer([attic], seen, dials, false))
            )
          )
        );

        assert.deepStrictEqual(shown, {
          loads: ["requested", "requested", "failed", "failed", "failed"],
          loading: ["loading", "loading"],
          loaded: ["loaded", "loaded"],
          sameAddress: true,
          missing: [["failed", "failed"], false],
          away: [["failed", "failed"], false],
          requests: [1, 1, 2],
        });
      })
  );
});

describe("the thread list key on a phone", () => {
  it.effect(
    "opens and closes the list's sheet instead of changing the desktop setting",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ShellFrameNoDeps, shellProps);

        s.loaded("sidebar", viewOf(SIDEBAR))
          .mediaQuery(WIDE_VIEWPORT, false)
          .expect(drawer)
          .toHaveAttribute("data-open", "false")
          .fireDocument("keydown", modB)
          .expectNone()
          .expect(drawer)
          .toHaveAttribute("data-open", "true")
          .fireDocument("keydown", modB)
          .expectNone()
          .expect(drawer)
          .toHaveAttribute("data-open", "false")
          .mediaQuery(WIDE_VIEWPORT, true)
          .fireDocument("keydown", modB)
          .expectExact(SaveClientSettings);
        assert.deepStrictEqual(s.pending[0]?.command.args, {
          patch: { sidebarHidden: true },
        });
        s.resolve(SaveClientSettings, {
          ...DEFAULT_SETTINGS,
          sidebarHidden: true,
        })
          .expect(drawer)
          .toHaveAttribute("data-open", "false");
      })
  );

  it.effect(
    "closes when a notification opens a link, and stays open else",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ShellFrameNoDeps, shellProps);
        const before = { opened: 1, live: false, request: Option.none() };

        s.shared(OpenedLinkKey, before)
          .loaded("sidebar", viewOf(SIDEBAR))
          .mediaQuery(WIDE_VIEWPORT, false)
          .fireDocument("keydown", modB)
          .expect(drawer)
          .toHaveAttribute("data-open", "true");
        s.shared(OpenedLinkKey, { ...before, live: true })
          .expect(drawer)
          .toHaveAttribute("data-open", "true");
        s.shared(OpenedLinkKey, { ...before, live: true, opened: 2 })
          .expect(drawer)
          .toHaveAttribute("data-open", "false");
      })
  );
});
