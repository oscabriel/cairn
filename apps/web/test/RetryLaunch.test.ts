import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import { ProjectId, RunId, ThreadId } from "@cairn/domain/Ids";
import type { RunFailureClass } from "@cairn/domain/Types";
import { shellSidebarOf } from "@cairn/domain/views/ShellSidebarView";
import type {
  ProjectRow,
  ShellSidebar,
  ThreadRow,
} from "@cairn/domain/views/ShellSidebarView";
import { assert, describe, it } from "@effect/vitest";
import { DateTime, Effect, Option } from "effect";
import { Component } from "effect/ui";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { App } from "../src/App.ts";
import { DEFAULT_SETTINGS } from "../src/domain/ClientSettings.ts";
import { formatRoute, Route } from "../src/domain/Route.ts";
import { describeThreadRow } from "../src/features/Describe.ts";
import { ShellCacheOwner } from "../src/features/shell/CachedShells.ts";
import { ProjectThreadsNoDeps } from "../src/features/shell/ProjectThreads.ts";
import { RunBannerNoDeps } from "../src/features/thread/RunBanner.ts";
import { runStatus } from "../src/features/thread/WorkPanel.ts";
import { ConnectBrains, isCatchingUp } from "../src/queries/BrainCommands.ts";
import { BrainRequestFailed } from "../src/queries/BrainHttp.ts";
import { CairnUi } from "../src/queries/CairnUi.ts";
import { LoadClient } from "../src/queries/ClientCommands.ts";
import {
  AT,
  BRAIN_A,
  detailOf,
  RECEIPT,
  THREAD,
  threadRecord,
} from "./Fixtures.ts";

const SETUP_OUTPUT =
  "The worktree setup script exited with code 1.\npnpm install: lockfile is out of date";

const LATER_RUN = RunId.make("run-later");

const LATER = DateTime.makeUnsafe("2026-12-01T10:05:00Z");

const SHED = ProjectId.make("project-shed");

const SHED_THREAD = ThreadId.make("thread-shed");

const banner = Locator.attr("data-slot", "banner");

const alert = HtmlLocator.role("alert");

const tryAgain = HtmlLocator.role("button", { name: "Try again" });

const continueButton = HtmlLocator.role("button", { name: "Continue" });

const dismissButton = HtmlLocator.role("button", { name: "Dismiss" });

const refusal = Locator.attr("data-slot", "run-banner-error");

const failedRun = (
  runId: RunId,
  failure: RunFailureClass,
  detail: Option.Option<string>
): ThreadRecord["run"] => ({
  activity: "failed",
  runId: Option.some(runId),
  errorClass: Option.some(failure),
  errorDetail: detail,
  startedAt: Option.none(),
  endedAt: Option.some(AT),
});

const launchFailedRun = (detail: Option.Option<string>) =>
  failedRun(RunId.make(THREAD), "unknown", detail);

const couldNotStart = (fields: Partial<ThreadRecord> = {}): ThreadRecord =>
  threadRecord({
    launched: false,
    run: launchFailedRun(Option.some(SETUP_OUTPUT)),
    ...fields,
  });

const openBanner = HtmlScene.make(RunBannerNoDeps, {
  brainId: BRAIN_A,
  threadId: THREAD,
});

const NOT_ANSWERED = { _tag: "Unknown" as const, commandId: "command-1" };

const preparing: ThreadRecord["run"] = {
  activity: "preparing",
  runId: Option.none(),
  errorClass: Option.none(),
  errorDetail: Option.none(),
  startedAt: Option.none(),
  endedAt: Option.none(),
};

const shownSetupOutput = SETUP_OUTPUT.replace("\n", " ");

describe("the run banner on a thread that could not start", () => {
  it.effect(
    "says the thread could not start with the brain's words, and Try again sends RetryLaunch for it",
    () =>
      Effect.gen(function* () {
        const s = yield* openBanner;

        s.loaded("detail", detailOf(couldNotStart()))
          .expect(alert)
          .toHaveText(`This thread could not start. ${shownSetupOutput}`)
          .expect(continueButton)
          .toBeAbsent()
          .expect(dismissButton)
          .toBeAbsent()
          .click(tryAgain)
          .expectExact(CairnUi.RetryLaunch);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          input: { threadId: THREAD },
        });

        s.expect(tryAgain)
          .toHaveAttributes({ "aria-busy": "true" })
          .resolve(CairnUi.RetryLaunch, RECEIPT)
          .loaded("detail", detailOf(couldNotStart({ run: preparing })))
          .expect(banner)
          .toBeAbsent()
          .loaded("detail", detailOf(couldNotStart()))
          .click(tryAgain)
          .expectExact(CairnUi.RetryLaunch)
          .resolve(CairnUi.RetryLaunch, RECEIPT);
      })
  );

  it.effect(
    "names the launch when the brain kept no words, and says why a retry was refused",
    () =>
      Effect.gen(function* () {
        const s = yield* openBanner;

        s.loaded(
          "detail",
          detailOf(couldNotStart({ run: launchFailedRun(Option.none()) }))
        )
          .expect(alert)
          .toHaveText(
            "This thread could not start. The brain could not prepare this thread's folder or open its conversation."
          )
          .click(tryAgain)
          .expectExact(CairnUi.RetryLaunch)
          .fail(CairnUi.RetryLaunch, NOT_ANSWERED)
          .expect(refusal)
          .toHaveText("The brain did not answer. Try again.")
          .click(tryAgain)
          .expectExact(CairnUi.RetryLaunch)
          .expect(refusal)
          .toBeAbsent()
          .resolve(CairnUi.RetryLaunch, RECEIPT);
      })
  );

  it.effect(
    "keeps a refused Try again's reason to the failure it was refused on, not the launch's next failure",
    () =>
      Effect.gen(function* () {
        const s = yield* openBanner;

        s.loaded("detail", detailOf(couldNotStart()))
          .click(tryAgain)
          .expectExact(CairnUi.RetryLaunch)
          .fail(CairnUi.RetryLaunch, NOT_ANSWERED)
          .expect(refusal)
          .toHaveText("The brain did not answer. Try again.")
          .loaded("detail", detailOf(couldNotStart({ run: preparing })))
          .expect(banner)
          .toBeAbsent()
          .loaded(
            "detail",
            detailOf(
              couldNotStart({
                run: {
                  ...launchFailedRun(Option.some(SETUP_OUTPUT)),
                  endedAt: Option.some(LATER),
                },
              })
            )
          )
          .expect(alert)
          .toHaveText(`This thread could not start. ${shownSetupOutput}`)
          .expect(refusal)
          .toBeAbsent()
          .expect(tryAgain)
          .toExist();
      })
  );

  it.effect(
    "brings back a banner dismissed while the thread was archived, with Try again, once it is unarchived",
    () =>
      Effect.gen(function* () {
        const s = yield* openBanner;

        s.loaded("detail", detailOf(couldNotStart({ archived: true })))
          .expect(tryAgain)
          .toBeAbsent()
          .click(dismissButton)
          .expect(banner)
          .toBeAbsent()
          .loaded("detail", detailOf(couldNotStart()))
          .expect(alert)
          .toHaveText(`This thread could not start. ${shownSetupOutput}`)
          .expect(tryAgain)
          .toExist()
          .expect(dismissButton)
          .toBeAbsent();
      })
  );

  it.effect(
    "offers Try again only before launch: a launched thread's failed run offers Continue",
    () =>
      Effect.gen(function* () {
        const s = yield* openBanner;

        s.loaded(
          "detail",
          detailOf(
            threadRecord({
              run: failedRun(LATER_RUN, "provider_error", Option.none()),
            })
          )
        )
          .expect(alert)
          .toHaveText(
            "This thread's last run failed. The model provider refused the request. Check that the thread's model is still offered and that its provider is healthy."
          )
          .expect(tryAgain)
          .toBeAbsent()
          .expect(continueButton)
          .toExist()
          .loaded(
            "detail",
            detailOf(
              threadRecord({
                run: failedRun(
                  RunId.make(THREAD),
                  "transport_error",
                  Option.none()
                ),
              })
            )
          )
          .expect(alert)
          .toHaveText(
            "This thread could not start. The model provider could not be reached. Check the brain's network and try again."
          )
          .expect(tryAgain)
          .toBeAbsent()
          .expect(continueButton)
          .toBeAbsent()
          .expect(dismissButton)
          .toExist();
      })
  );

  it.effect(
    "offers no Try again on a subagent, a workflow node or an archived thread that could not start",
    () =>
      Effect.gen(function* () {
        const s = yield* openBanner;

        s.loaded(
          "detail",
          detailOf(
            couldNotStart({
              lineage: Option.some({
                parentThreadId: SHED_THREAD,
                rootThreadId: SHED_THREAD,
                relation: "subagent",
              }),
            })
          )
        )
          .expect(alert)
          .toHaveText(`This thread could not start. ${shownSetupOutput}`)
          .expect(tryAgain)
          .toBeAbsent()
          .loaded(
            "detail",
            detailOf(
              couldNotStart({
                lineage: Option.some({
                  parentThreadId: SHED_THREAD,
                  rootThreadId: SHED_THREAD,
                  relation: "workflow_node",
                }),
              })
            )
          )
          .expect(tryAgain)
          .toBeAbsent()
          .loaded("detail", detailOf(couldNotStart({ archived: true })))
          .expect(tryAgain)
          .toBeAbsent()
          .click(dismissButton)
          .expect(banner)
          .toBeAbsent();
      })
  );
});

const rowOf = (fields: Partial<ThreadRow> = {}): ThreadRow => ({
  threadId: THREAD,
  title: Option.some("Garden planner"),
  model: Option.none(),
  relation: Option.none(),
  run: launchFailedRun(Option.some(SETUP_OUTPUT)),
  resting: true,
  pendingRequests: 0,
  requestKinds: [],
  liveChildren: 0,
  unseen: false,
  goal: Option.none(),
  lastActivityAt: AT,
  branch: Option.none(),
  spent: { tokens: 0, listMicros: 0, unpricedTokens: 0 },
  ...fields,
});

const projectRowOf = (thread: ThreadRow): ProjectRow => ({
  projectId: SHED,
  title: "Shed",
  isScratch: false,
  projectThread: Option.some(thread),
  managed: [],
  topLevel: [],
  liveCount: 0,
  restingCount: 0,
  earlierCount: 0,
  pendingRequests: 0,
  needsYou: false,
});

const cachedSidebar: ShellSidebar = shellSidebarOf({
  projects: [
    {
      projectId: SHED,
      title: "Shed",
      root: "/home/shed",
      isScratch: false,
      projectThreadId: Option.some(SHED_THREAD),
      earlierThreadIds: [],
    },
  ],
  threads: [
    {
      threadId: SHED_THREAD,
      projectId: SHED,
      lineage: Option.none(),
      title: Option.some("Shed"),
      model: Option.none(),
      run: failedRun(RunId.make(SHED_THREAD), "unknown", Option.none()),
      requestedAt: AT,
      branch: Option.none(),
      spent: { tokens: 0, listMicros: 0, unpricedTokens: 0 },
    },
  ],
  requests: [],
  goals: [],
  visits: [],
});

const shedRow = Locator.and(
  Locator.attr("data-slot", "thread-row"),
  Locator.attr("data-thread", SHED_THREAD)
);

describe("the state of a thread that could not start", () => {
  it("is one word from the state table for a row and for the header", () => {
    assert.deepStrictEqual(
      [
        describeThreadRow(rowOf()),
        describeThreadRow(
          rowOf({ run: failedRun(LATER_RUN, "unknown", Option.none()) })
        ),
        runStatus(THREAD, couldNotStart()),
        runStatus(
          THREAD,
          threadRecord({
            run: failedRun(LATER_RUN, "provider_error", Option.none()),
          })
        ),
      ].map((state) => [state.word, state.tone]),
      [
        ["Could not start", "failed"],
        ["Failed", "failed"],
        ["Could not start", "failed"],
        ["Failed", "failed"],
      ]
    );
  });

  it.effect("names a sidebar row that could not start", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ProjectThreadsNoDeps, {
        brainId: BRAIN_A,
        row: projectRowOf(rowOf()),
        activeThreadId: Option.none(),
      });

      s.expect(Locator.attr("data-thread", THREAD))
        .toHaveAttributes({ "data-state": "could not start" })
        .expect(Locator.text("Could not start"))
        .toExist();
    })
  );

  it.effect("names a cached sidebar row that could not start", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(App, {});

      s.resolve(LoadClient, {
        path: formatRoute(Route.BrainHome({ brainId: BRAIN_A })),
        activeBrainId: Option.some(BRAIN_A),
        pairedBrains: 1,
        pageAddress: Option.none(),
        settings: DEFAULT_SETTINGS,
      })
        .givenChild(ShellCacheOwner, "shell-cache", {
          shells: [{ brainId: BRAIN_A, sidebar: cachedSidebar, savedAt: 0 }],
        })
        .expect(Locator.attr("data-slot", "brain-offline"))
        .toExist()
        .expect(Locator.inside(shedRow, Locator.text("Could not start")))
        .toExist()
        .resolve(ConnectBrains, Component.noop);
    })
  );
});

describe("a send refused because the thread could not start", () => {
  it("is final, not a brain catching up", () => {
    assert.isFalse(
      isCatchingUp(
        new BrainRequestFailed({
          operation: "submitTurn",
          reason: "refused",
          status: Option.some(409),
          code: Option.some("launch_failed"),
          detail: Option.none(),
        })
      )
    );
  });
});
