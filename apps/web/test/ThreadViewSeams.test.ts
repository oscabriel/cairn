import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import { ThreadId } from "@cairn/domain/Ids";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Predicate, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import {
  ApprovalCardEvents,
  ApprovalCardNoDeps,
} from "../src/features/thread/ApprovalCard.ts";
import { ComposerNoDeps } from "../src/features/thread/Composer.ts";
import { MakeProjectThreadNoDeps } from "../src/features/thread/MakeProjectThread.ts";
import { ReadOnlyBarNoDeps } from "../src/features/thread/ReadOnlyBar.ts";
import { RunBannerNoDeps } from "../src/features/thread/RunBanner.ts";
import {
  requestCard,
  ThreadRequestsEvents,
  ThreadRequestsNoDeps,
} from "../src/features/thread/ThreadRequests.ts";
import {
  ThreadViewEvents,
  ThreadViewNoDeps,
} from "../src/features/thread/ThreadView.ts";
import { CairnUi } from "../src/queries/CairnUi.ts";
import { emptyTranscript } from "../src/queries/TranscriptState.ts";
import {
  approvalLine,
  approvalOf,
  BRAIN_A,
  detailOf,
  NO_GOAL,
  PROJECT,
  RECEIPT,
  THREAD,
  threadRecord,
} from "./Fixtures.ts";

const PARENT = ThreadId.make("thread-parent");

const CHILD = ThreadId.make("thread-child");

const SIBLING = ThreadId.make("thread-sibling");

const threadProps = {
  brainId: BRAIN_A,
  threadId: THREAD,
  sendShortcut: "enter",
  followUp: "queue",
  timestampFormat: "relative",
  panel: "none",
  keyboardScope: "page",
  overlayActive: false,
  isProjectThread: false,
  projectRoot: Option.none(),
} as const;

const FAILED_RUN: ThreadRecord["run"] = {
  activity: "failed",
  runId: Option.none(),
  errorClass: Option.some("provider_error"),
  errorDetail: Option.none(),
  startedAt: Option.none(),
  endedAt: Option.none(),
};

const STOPPED_RUN: ThreadRecord["run"] = {
  ...FAILED_RUN,
  activity: "stopped",
};

const button = (name: string) => HtmlLocator.role("button", { name });

const banner = Locator.attr("data-slot", "banner");

const readOnlyBar = Locator.attr("data-slot", "read-only-bar");

const threadView = Locator.attr("data-slot", "thread-view");

const nodesUnder = (node: Locator.Node): ReadonlyArray<Locator.Node> => [
  node,
  ...(node.children ?? []).flatMap(nodesUnder),
];

const placedProps = (
  root: Locator.Node,
  component: unknown
): ReadonlyArray<unknown> =>
  nodesUnder(root).flatMap((node) =>
    Predicate.hasProperty(node, "component") && node.component === component
      ? [node.props]
      : []
  );

const toolGate = (id: string, fields: Parameters<typeof approvalOf>[1]) =>
  approvalLine(
    id,
    approvalOf(
      { _tag: "tool_gate", toolName: "bash", summary: "Run the test suite" },
      fields
    )
  );

const openThread = (thread: ThreadRecord) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(ThreadViewNoDeps, threadProps);

    return s
      .loaded("detail", detailOf(thread))
      .loaded("goal", NO_GOAL)
      .keepPending("sidebar")
      .loaded(
        "transcript",
        emptyTranscript({ brainId: BRAIN_A, threadId: THREAD })
      );
  });

describe("the thread view's regions", () => {
  it.effect(
    "places the run banner, the requests and, once archived, the read-only bar for its thread",
    () =>
      Effect.gen(function* () {
        const own = { threadId: THREAD };
        const current = yield* openThread(threadRecord());
        const currentView = current.get(threadView);

        assert.deepStrictEqual(placedProps(currentView, RunBannerNoDeps), [
          { brainId: BRAIN_A, ...own },
        ]);
        assert.deepStrictEqual(placedProps(currentView, ThreadRequestsNoDeps), [
          own,
        ]);
        assert.deepStrictEqual(placedProps(currentView, ReadOnlyBarNoDeps), []);
        assert.lengthOf(placedProps(currentView, ComposerNoDeps), 1);

        const archived = yield* openThread(threadRecord({ archived: true }));
        const archivedView = archived.get(threadView);

        assert.deepStrictEqual(placedProps(archivedView, ReadOnlyBarNoDeps), [
          own,
        ]);
        assert.deepStrictEqual(placedProps(archivedView, ComposerNoDeps), []);
        assert.deepStrictEqual(placedProps(archivedView, RunBannerNoDeps), [
          { brainId: BRAIN_A, ...own },
        ]);
      })
  );

  it.effect("opens the subagent whose ask the user picks", () =>
    Effect.gen(function* () {
      const s = yield* openThread(threadRecord());

      s.childEmit(
        ThreadRequestsNoDeps,
        THREAD,
        ThreadRequestsEvents.OpenedThread({ threadId: CHILD })
      ).emitted(ThreadViewEvents.OpenedThread({ threadId: CHILD }));
    })
  );
});

describe("the run banner", () => {
  it.effect("shows a failed banner only while the last run has failed", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(RunBannerNoDeps, {
        brainId: BRAIN_A,
        threadId: THREAD,
      });

      s.expect(banner)
        .toBeAbsent()
        .loaded("detail", detailOf(threadRecord()))
        .expect(banner)
        .toBeAbsent()
        .loaded("detail", detailOf(threadRecord({ run: STOPPED_RUN })))
        .expect(banner)
        .toBeAbsent()
        .loaded("detail", detailOf(threadRecord({ run: FAILED_RUN })))
        .expect(banner)
        .toHaveAttributes({ "data-tone": "failed" })
        .expect(HtmlLocator.role("alert"))
        .toHaveText(
          "This thread's last run failed. The model provider refused the request. Check that the thread's model is still offered and that its provider is healthy."
        );
    })
  );
});

describe("the thread's requests", () => {
  it.effect(
    "banners the subagents asking the user and opens the one picked",
    () =>
      Effect.gen(function* () {
        const childAsk = toolGate("approval-child", { threadId: CHILD });
        const ownAsk = toolGate("approval-own", { threadId: THREAD });
        const answered = toolGate("approval-answered", {
          threadId: CHILD,
          status: "answered",
        });
        const parentRouted = toolGate("approval-parent", {
          threadId: SIBLING,
          route: "parent",
        });
        const s = yield* HtmlScene.make(ThreadRequestsNoDeps, {
          threadId: THREAD,
        });

        s.loaded("detail", detailOf(threadRecord()))
          .expect(banner)
          .toBeAbsent()
          .loaded(
            "detail",
            detailOf(threadRecord(), {
              descendantRequests: [childAsk, ownAsk, answered, parentRouted],
            })
          )
          .expect(HtmlLocator.role("status"))
          .toHaveText("A subagent is asking you")
          .expect(HtmlLocator.role("button"))
          .toHaveCount(1)
          .click(button("Allow a tool?"))
          .emitted(ThreadRequestsEvents.OpenedThread({ threadId: CHILD }))
          .loaded(
            "detail",
            detailOf(threadRecord(), {
              descendantRequests: [
                childAsk,
                toolGate("approval-sibling", { threadId: SIBLING }),
              ],
            })
          )
          .expect(HtmlLocator.role("status"))
          .toHaveText("2 subagents are asking you");
      })
  );

  const gate = toolGate("approval-gate", {
    threadId: CHILD,
    parentThreadId: Option.some(PARENT),
  });

  const RequestCardHost = Html.component({
    name: "RequestCardHost",
    props: Schema.Struct({}),
    model: Schema.Struct({}),
    message: UiSchema.TaggedEnum({}),
  }).make({
    init: () => ({}),
    update: {},
    view: (h) => h.div.attr("data-slot", "host").children(requestCard(h, gate)),
  });

  it.effect(
    "places a pending request's card for the thread that asked, which answers it itself",
    () =>
      Effect.gen(function* () {
        const host = yield* HtmlScene.make(RequestCardHost, {});
        const placed = placedProps(
          host.get(Locator.attr("data-slot", "host")),
          ApprovalCardNoDeps
        );

        assert.deepStrictEqual(placed, [
          {
            threadId: CHILD,
            approvalId: gate.approvalId,
            approval: gate.approval,
          },
        ]);

        host
          .childEmit(
            ApprovalCardNoDeps,
            gate.approvalId,
            ApprovalCardEvents.Answered({ approvalId: gate.approvalId })
          )
          .expectNone();

        const card = yield* HtmlScene.make(ApprovalCardNoDeps, {
          threadId: CHILD,
          approvalId: gate.approvalId,
          approval: gate.approval,
        });

        card
          .click(button("Allow once"))
          .expectExact(CairnUi.AnswerToolApproval);

        assert.deepStrictEqual(card.pending[0]?.command.args, {
          input: {
            approvalId: gate.approvalId,
            threadId: CHILD,
            decision: "accept_once",
            note: Option.none(),
            decider: Option.none(),
          },
        });

        card
          .resolve(CairnUi.AnswerToolApproval, RECEIPT)
          .emitted(
            ApprovalCardEvents.Answered({ approvalId: gate.approvalId })
          );
      })
  );
});

describe("the read-only bar", () => {
  it.effect(
    "draws nothing until its thread is archived, then hands its project to the make-current button",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ReadOnlyBarNoDeps, {
          threadId: THREAD,
        });

        s.expect(readOnlyBar)
          .toBeAbsent()
          .loaded("detail", detailOf(threadRecord()))
          .expect(readOnlyBar)
          .toBeAbsent()
          .loaded("detail", detailOf(threadRecord({ archived: true })))
          .expect(readOnlyBar)
          .toExist();

        assert.deepStrictEqual(
          placedProps(s.get(readOnlyBar), MakeProjectThreadNoDeps),
          [{ projectId: PROJECT, threadId: THREAD }]
        );
      })
  );
});
