import { AlreadySettled } from "@cairn/domain/aggregates/Approval";
import type { RequestedApproval } from "@cairn/domain/aggregates/Approval";
import { checkpointRefOf, CommitId } from "@cairn/domain/aggregates/Checkpoint";
import { ApprovalId, ThreadId } from "@cairn/domain/Ids";
import { requestPath, threadPath } from "@cairn/domain/ThreadAddress";
import { WorkspacePath } from "@cairn/domain/Types";
import type { ChangedFiles } from "@cairn/domain/views/ChangedFilesView";
import { shellSidebarOf } from "@cairn/domain/views/ShellSidebarView";
import type { ApprovalLine } from "@cairn/domain/views/ThreadDetailView";
import { afterEach, assert, describe, it } from "@effect/vitest";
import {
  DateTime,
  Duration,
  Effect,
  Fiber,
  Option,
  Queue,
  Schema,
  Stream,
} from "effect";
import { TestClock } from "effect/testing";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, Story, TestHost } from "effect/ui/testing";

import { App, AppMessage, openedLinkOf } from "../src/App.ts";
import { DEFAULT_SETTINGS } from "../src/domain/ClientSettings.ts";
import { Navigation } from "../src/domain/Navigation.ts";
import {
  listenForOpenRequests,
  openPathOf,
  openRequested,
} from "../src/domain/PushRegistrar.ts";
import { ALREADY_SETTLED_TEXT } from "../src/features/Describe.ts";
import {
  ShellFrameEvents,
  ShellFrameNoDeps,
} from "../src/features/shell/ShellFrame.ts";
import { ApprovalCardNoDeps } from "../src/features/thread/ApprovalCard.ts";
import { focusOpenedComposer } from "../src/features/thread/ComposerFocus.ts";
import {
  FOCUS_HOLD_POLLS,
  FocusLinkedRequest,
  focusLinkedRequest,
  NARROW_VIEWPORT,
  OpenedLinkKey,
  otherRequestsOf,
  REQUEST_CARD_POLL,
  RequestLander,
  RequestLanderMessage,
  UNKNOWN_REQUEST_TEXT,
} from "../src/features/thread/LinkedRequest.ts";
import type { OpenedLink } from "../src/features/thread/LinkedRequest.ts";
import {
  PanelRequest,
  RequestPanel,
} from "../src/features/thread/PanelRequests.ts";
import type { RememberedThread } from "../src/features/thread/ThreadMemory.ts";
import {
  composerSelector,
  linkedStripSelector,
  ThreadViewEvents,
  ThreadViewMessage,
  ThreadViewNoDeps,
} from "../src/features/thread/ThreadView.ts";
import { MinimapGestures } from "../src/features/thread/TimelineMinimap.ts";
import { DelayedStatus } from "../src/kit/DelayedStatus.ts";
import { ConnectBrains, SelectBrain } from "../src/queries/BrainCommands.ts";
import { CairnUi } from "../src/queries/CairnUi.ts";
import {
  LoadClient,
  NavigateTo,
  RedirectTo,
} from "../src/queries/ClientCommands.ts";
import { applyEvent, emptyTranscript } from "../src/queries/TranscriptState.ts";
import { Message as ListMessage } from "../src/timeline/list/Message.ts";
import { Place } from "../src/timeline/list/Model.ts";
import { ObserveList, ROW_KEY } from "../src/timeline/list/Place.ts";
import {
  approvalLine,
  approvalOf,
  BRAIN_A,
  BRAIN_B,
  detailOf,
  NO_GOAL,
  PROJECT,
  THREAD,
  threadRecord,
  viewOf,
} from "./Fixtures.ts";

const ROOT = ThreadId.make("thread-project");

const OTHER = ThreadId.make("thread-orchard");

const WATER = ApprovalId.make("approval-water");

const FENCE = ApprovalId.make("approval-fence");

const GATE = ApprovalId.make("approval-gate");

const gate = (
  id: ApprovalId,
  summary: string,
  fields: Partial<RequestedApproval> = {}
): ApprovalLine =>
  approvalLine(
    id,
    approvalOf({ _tag: "tool_gate", toolName: "bash", summary }, fields)
  );

const WATER_LINE = gate(WATER, "Open the water valve");

const FENCE_LINE = gate(FENCE, "Paint the fence");

const transcript = applyEvent(
  emptyTranscript({ brainId: BRAIN_A, threadId: THREAD }),
  {
    _tag: "Snapshot",
    window: {
      entriesOffset: 0,
      activeEntries: 1,
      items: [
        {
          offset: 0,
          entryId: 1,
          kind: "message",
          role: "user",
          from: null,
          content: "Plan the raised beds",
          data: null,
          truncated: false,
        },
      ],
    },
  }
);

const linkTo = (
  approvalId: ApprovalId,
  fields: Partial<OpenedLink> = {}
): OpenedLink => ({
  opened: 0,
  live: true,
  request: Option.some({ brainId: BRAIN_A, threadId: THREAD, approvalId }),
  ...fields,
});

const REMEMBERED: RememberedThread = {
  place: Place.Row({ key: "entry:1", offset: -40 }),
  expandedTurns: [],
  expandedGroups: [],
  expandedItems: [],
  expandedMessages: [],
  wrapped: [],
  findQuery: "",
};

const threadProps = {
  brainId: BRAIN_A,
  threadId: THREAD,
  sendShortcut: "enter",
  followUp: "queue",
  timestampFormat: "relative",
  toolVisibility: "showAll",
  panel: "none",
  keyboardScope: "page",
  overlayActive: false,
  isProjectThread: false,
  projectRoot: Option.none(),
} as const;

const requestOf = (approvalId: ApprovalId, threadId: ThreadId) => ({
  approvalId,
  threadId,
  rootThreadId: ROOT,
  kind: "tool_gate" as const,
});

const sidebarOf = (requests: ReadonlyArray<ReturnType<typeof requestOf>>) =>
  shellSidebarOf({
    projects: [
      {
        projectId: PROJECT,
        title: "Garden",
        root: "/home/garden",
        isScratch: false,
        projectThreadId: Option.some(ROOT),
        earlierThreadIds: [],
      },
    ],
    threads: [],
    requests,
    goals: [],
    visits: [],
  });

const childThread = threadRecord({
  lineage: Option.some({
    parentThreadId: ROOT,
    rootThreadId: ROOT,
    relation: "subagent",
  }),
});

const linkedCard = Locator.attr("data-linked-request");

const outcome = Locator.attr("data-slot", "linked-request-outcome");

const strip = Locator.attr("data-slot", "linked-request-strip");

const notice = Locator.attr("data-slot", "linked-request-notice");

const pinnedRequests = Locator.attr("data-slot", "thread-requests");

const scrollToEnd = Locator.attr("data-slot", "scroll-to-end");

const moreWaiting = HtmlLocator.role("button", { name: /more waiting/u });

const buttons = HtmlLocator.role("button");

const opened = (
  link: OpenedLink,
  approvals: ReadonlyArray<ApprovalLine>,
  requests: ReadonlyArray<ReturnType<typeof requestOf>> = [],
  narrow: Option.Option<boolean> = Option.some(true)
) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(ThreadViewNoDeps, threadProps);

    s.shared(OpenedLinkKey, link)
      .loaded("detail", detailOf(childThread, { approvals }))
      .loaded("goal", NO_GOAL)
      .loaded("sidebar", viewOf(sidebarOf(requests)))
      .loaded("transcript", transcript)
      .expectMount(ObserveList({ id: `transcript-${THREAD}` }));

    if (Option.isSome(narrow)) {
      s.mediaQuery(NARROW_VIEWPORT, narrow.value);
    }

    s.subscription(
      s.subscriptions.find((key) => key.startsWith("thread-recall:")) ?? "",
      ThreadViewMessage.Restored({
        remembered: Option.some(REMEMBERED),
      })
    );

    return s;
  });

const reached = (approvalId: ApprovalId, landing: string) =>
  RequestLanderMessage.Reached({ approvalId, landing });

const landingOffered = (root: Locator.Node): unknown => {
  if (
    root.props !== undefined &&
    "landing" in root.props &&
    root.tag === undefined
  ) {
    return root.props.landing;
  }

  for (const child of root.children ?? []) {
    const found = landingOffered(child);

    if (found !== undefined) {
      return found;
    }
  }

  return undefined;
};

const panelTogglesOnLanding = (narrow: boolean) =>
  Effect.gen(function* () {
    const s = yield* Story.make(ThreadViewNoDeps, threadProps);

    s.keepPending("detail")
      .keepPending("goal")
      .keepPending("sidebar")
      .keepPending("transcript")
      .send(ThreadViewMessage.ChangedNarrow({ narrow }))
      .send(
        ThreadViewMessage.ChangedSidePanel({
          panel: "none",
          maximised: false,
          open: true,
          terminal: false,
        })
      )
      .send(
        ThreadViewMessage.ReachedLinkedRequest({
          approvalId: WATER,
          landing: `${WATER}:0`,
        })
      )
      .resolve(FocusLinkedRequest, undefined);

    const toggled = s.pending.length;

    if (toggled > 0) {
      s.expectExact(
        RequestPanel.make({
          threadId: THREAD,
          request: PanelRequest.ToggleVisibility(),
        })
      ).resolve(RequestPanel, Component.noop);
    }

    return toggled;
  });

describe("a linked request that is waiting", () => {
  it.effect(
    "is the one request marked, scrolled to and focused, and nothing is answered",
    () =>
      Effect.gen(function* () {
        const s = yield* opened(linkTo(FENCE), [WATER_LINE, FENCE_LINE]);

        s.expect(linkedCard).toHaveCount(1);
        s.expect(linkedCard).toHaveAttributes({
          "data-linked-request": FENCE,
          tabindex: "-1",
          role: "group",
        });
        assert.deepStrictEqual(s.pending, []);

        s.childEmit(RequestLander, THREAD, reached(FENCE, `${FENCE}:0`));

        assert.deepStrictEqual(
          s.pending.map((held) => held.command.args),
          [{ threadId: THREAD, approvalId: FENCE }]
        );
        s.resolve(FocusLinkedRequest, undefined);
        assert.deepStrictEqual(s.pending, []);
      })
  );

  it.effect(
    "wins over the remembered place, and closes what covers it on its thread",
    () =>
      Effect.gen(function* () {
        const s = yield* Story.make(ThreadViewNoDeps, threadProps);

        s.keepPending("detail")
          .keepPending("goal")
          .keepPending("sidebar")
          .keepPending("transcript")
          .send(
            ThreadViewMessage.Restored({ remembered: Option.some(REMEMBERED) })
          )
          .send(
            ThreadViewMessage.OpenedUrlImage({ url: "/plot.png", alt: "Plot" })
          )
          .send(ThreadViewMessage.OpenedFind())
          .send(
            ThreadViewMessage.ReachedLinkedRequest({
              approvalId: WATER,
              landing: `${WATER}:0`,
            })
          );

        assert.deepStrictEqual(s.model.list.place, Place.End());
        assert.deepStrictEqual(s.model.pendingPlace, Option.none());
        assert.deepStrictEqual(s.model.lightbox, Option.none());
        assert.isFalse(s.model.findOpen);
        s.expectExact(FocusLinkedRequest).resolve(
          FocusLinkedRequest,
          undefined
        );
      })
  );

  it.effect("closes the side panel only where the panel covers it", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(
        [
          yield* panelTogglesOnLanding(true),
          yield* panelTogglesOnLanding(false),
        ],
        [1, 0]
      );
    })
  );

  it.effect(
    "lands once for each time its link is opened, and again after a remount",
    () =>
      Effect.gen(function* () {
        const s = yield* opened(linkTo(WATER), [WATER_LINE]);
        const offered = () => landingOffered(s.root);

        assert.deepInclude(offered(), {
          value: { approvalId: WATER, landing: `${WATER}:0`, live: true },
        });

        s.childEmit(
          RequestLander,
          THREAD,
          reached(WATER, `${WATER}:0`)
        ).resolve(FocusLinkedRequest, undefined);
        assert.deepStrictEqual(offered(), Option.none());

        s.shared(OpenedLinkKey, linkTo(WATER, { live: false }));
        s.shared(OpenedLinkKey, linkTo(WATER));
        assert.deepStrictEqual(offered(), Option.none());

        s.shared(OpenedLinkKey, linkTo(WATER, { opened: 1 }));
        assert.isTrue(Option.isOption(offered()));
        assert.notDeepEqual(offered(), Option.none());

        const remounted = yield* opened(linkTo(WATER), [WATER_LINE]);

        assert.notDeepEqual(landingOffered(remounted.root), Option.none());
      })
  );

  it.effect("lands only once the page knows how wide it is", () =>
    Effect.gen(function* () {
      const s = yield* opened(linkTo(WATER), [WATER_LINE], [], Option.none());

      assert.deepStrictEqual(landingOffered(s.root), Option.none());
      s.mediaQuery(NARROW_VIEWPORT, true);
      assert.notDeepEqual(landingOffered(s.root), Option.none());
    })
  );

  it.effect("is not marked on a thread or brain the link does not name", () =>
    Effect.gen(function* () {
      for (const request of [
        { brainId: BRAIN_B, threadId: THREAD, approvalId: WATER },
        { brainId: BRAIN_A, threadId: OTHER, approvalId: WATER },
      ]) {
        const s = yield* opened(
          linkTo(WATER, { request: Option.some(request) }),
          [WATER_LINE]
        );

        s.expect(linkedCard).toBeAbsent();
        s.expect(strip).toBeAbsent();
      }
    })
  );

  it.effect("turns into its outcome when it is answered elsewhere", () =>
    Effect.gen(function* () {
      const s = yield* opened(linkTo(WATER), [WATER_LINE]);

      s.expect(outcome).toBeAbsent();
      s.loaded(
        "detail",
        detailOf(childThread, {
          approvals: [
            gate(WATER, "Open the water valve", {
              status: "answered",
              decider: Option.some({ _tag: "User", deviceId: Option.none() }),
              answer: Option.some({
                _tag: "tool_gate",
                decision: "accept_once",
                note: Option.none(),
                refusedReadOnly: false,
              }),
            }),
          ],
        })
      );

      s.expect(linkedCard).toBeAbsent();
      s.expect(outcome).toHaveText(/Allowed once · by you/u);
      assert.deepStrictEqual(s.pending, []);
    })
  );
});

describe("a linked request that has settled", () => {
  const settled: ReadonlyArray<
    readonly [string, Partial<RequestedApproval>, RegExp]
  > = [
    [
      "answered",
      {
        status: "answered",
        decider: Option.some({ _tag: "User", deviceId: Option.none() }),
        answer: Option.some({
          _tag: "tool_gate",
          decision: "decline",
          note: Option.none(),
          refusedReadOnly: false,
        }),
      },
      /Settled: Declined · by you.*Open the water valve/u,
    ],
    [
      "cancelled",
      { status: "cancelled", cancelReason: Option.some("run_stopped") },
      /Settled: Cancelled when the run stopped/u,
    ],
    ["expired", { status: "expired" }, /Settled: Expired/u],
  ];

  it.effect.each(settled)(
    "shows how it was %s, with nothing to press",
    ([, fields, words]) =>
      Effect.gen(function* () {
        const s = yield* opened(linkTo(WATER), [
          gate(WATER, "Open the water valve", fields),
        ]);

        s.expect(outcome).toHaveText(words);
        s.expect(buttons.pipe(Locator.inside(strip))).toBeAbsent();
        assert.notDeepEqual(landingOffered(s.root), Option.none());
        assert.deepStrictEqual(s.pending, []);
      })
  );

  it.effect("is announced, and takes focus without moving the thread", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadViewNoDeps, threadProps);

      s.shared(OpenedLinkKey, linkTo(WATER));
      s.expect(notice).toHaveAttribute("role", "status");
      s.expect(notice).toHaveText("");
      s.loaded(
        "detail",
        detailOf(childThread, {
          approvals: [
            gate(WATER, "Open the water valve", { status: "expired" }),
          ],
        })
      )
        .loaded("goal", NO_GOAL)
        .keepPending("sidebar")
        .loaded("transcript", transcript)
        .expectMount(ObserveList({ id: `transcript-${THREAD}` }));
      s.expect(notice).toHaveText(/Settled: Expired/u);
      s.expect(notice).toHaveAttributes({
        role: "status",
        tabindex: "-1",
        "data-settled-request": WATER,
      });

      s.childEmit(RequestLander, THREAD, reached(WATER, `${WATER}:0`))
        .expectExact(
          FocusLinkedRequest.make({ threadId: THREAD, approvalId: WATER })
        )
        .resolve(FocusLinkedRequest, undefined);
      s.expect(Locator.attr("data-following", "true")).toExist();
    })
  );

  it.effect("says so plainly when the thread does not hold it", () =>
    Effect.gen(function* () {
      const s = yield* opened(linkTo(WATER), [FENCE_LINE]);

      s.givenChild(DelayedStatus, "linked-request-unknown", {
        phase: "held",
        shown: Option.some(UNKNOWN_REQUEST_TEXT),
      });
      s.expect(strip).toHaveText(UNKNOWN_REQUEST_TEXT);
      s.expect(buttons.pipe(Locator.inside(strip))).toBeAbsent();
      s.expect(outcome).toBeAbsent();

      s.shared(OpenedLinkKey, linkTo(WATER, { live: false }));
      s.expect(strip).toHaveText("");
    })
  );

  it.effect("says nothing before the thread has loaded", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadViewNoDeps, threadProps);

      s.shared(OpenedLinkKey, linkTo(WATER)).expect(strip).toHaveText("");
      s.keepPending("detail")
        .keepPending("goal")
        .keepPending("sidebar")
        .keepPending("transcript");
    })
  );

  it.effect("explains a late answer in a sentence", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ApprovalCardNoDeps, {
        threadId: THREAD,
        approvalId: WATER,
        approval: WATER_LINE.approval,
      });

      s.click(HtmlLocator.role("button", { name: "Allow once" })).fail(
        CairnUi.AnswerToolApproval,
        {
          _tag: "Rejected" as const,
          commandId: "command-1",
          rejection: new AlreadySettled({
            approvalId: WATER,
            status: "answered",
          }),
        }
      );
      s.expect(HtmlLocator.role("alert")).toHaveText(ALREADY_SETTLED_TEXT);
    })
  );
});

const transcriptList = ObserveList({ id: `transcript-${THREAD}` });

const measuredRows = (
  height: number,
  rows: Readonly<Record<string, number>>
) => [
  ListMessage.Resized({ width: 390, height }),
  ListMessage.MeasuredRows({
    width: 390,
    offScreen: false,
    rows: Object.entries(rows).map(([key, rowHeight]) => ({
      key,
      revision: "",
      height: rowHeight,
    })),
  }),
];

const waterRow = `approval:${WATER}`;

const fenceRow = `approval:${FENCE}`;

const childAsk = approvalLine(
  GATE,
  approvalOf(
    { _tag: "tool_gate", toolName: "bash", summary: "Open the gate" },
    { threadId: OTHER, parentThreadId: Option.some(THREAD) }
  )
);

const nodeWith = (
  node: Locator.Node,
  name: string,
  value: string
): ReadonlyArray<Locator.Node> => [
  ...(node.attrs?.[name] === value ? [node] : []),
  ...(node.children ?? []).flatMap((child) => nodeWith(child, name, value)),
];

const childRequests = [requestOf(WATER, THREAD), requestOf(GATE, OTHER)];

const withChild = (
  water: ApprovalLine,
  narrow = true,
  requests: ReadonlyArray<ReturnType<typeof requestOf>> = childRequests,
  link = linkTo(WATER)
) =>
  Effect.gen(function* () {
    const s = yield* opened(link, [water], requests, Option.some(narrow));

    return s.loaded(
      "detail",
      detailOf(childThread, {
        approvals: [water],
        descendantRequests: [childAsk],
      })
    );
  });

const scrolledTo = (
  place: Place,
  byUser: boolean,
  jumpSeq: number,
  viewportHeight = 240
) =>
  ListMessage.Scrolled({
    scrollTop: 200,
    viewportHeight,
    place,
    byUser,
    jumpSeq,
  });

const hidesPinned = (root: Locator.Node): boolean =>
  nodeWith(root, "data-slot", "thread-requests")[0]?.attrs?.hidden === "";

const AT = 1_765_000_000_000;

const repliedTranscript = applyEvent(
  emptyTranscript({ brainId: BRAIN_A, threadId: THREAD }),
  {
    _tag: "Snapshot",
    window: {
      entriesOffset: 0,
      activeEntries: 2,
      items: [
        {
          offset: 1,
          entryId: 1,
          kind: "cairn.user",
          role: "user",
          from: "user",
          content: [
            { role: "user", content: "Plan the raised beds", timestamp: AT },
          ],
          data: null,
          truncated: false,
        },
        {
          offset: 2,
          entryId: 2,
          kind: "message",
          role: "assistant",
          from: null,
          content: [
            {
              role: "assistant",
              stopReason: "stop",
              timestamp: AT + 1000,
              content: [{ type: "text", text: "Three beds." }],
            },
          ],
          data: null,
          truncated: false,
        },
      ],
    },
  }
);

const BEDS_CHANGED: ChangedFiles = {
  origin: Option.none(),
  baseline: Option.none(),
  turns: [
    {
      turn: 1,
      runId: Option.none(),
      at: DateTime.makeUnsafe(AT + 5000),
      capture: {
        _tag: "Captured",
        ref: checkpointRefOf(THREAD, 1),
        commit: CommitId.make("a".repeat(40)),
        since: Option.none(),
        files: [
          {
            path: "beds/south.ts",
            added: Option.some(4),
            removed: Option.some(1),
          },
        ],
        omittedFiles: 0,
      },
    },
  ],
};

describe("the room a linked request has on its thread", () => {
  it.effect(
    "is not shared with the pinned requests of subagents, which one press still opens",
    () =>
      Effect.gen(function* () {
        const s = yield* withChild(WATER_LINE);

        s.expect(pinnedRequests).toHaveAttribute("hidden", "");
        s.click(HtmlLocator.role("button", { name: "1 more waiting" })).emitted(
          ThreadViewEvents.OpenedRequest({ threadId: OTHER, approvalId: GATE })
        );
      })
  );

  it.effect(
    "is shared with them on a wide page, and they are not counted twice",
    () =>
      Effect.gen(function* () {
        const s = yield* withChild(WATER_LINE, false);

        assert.isFalse(hidesPinned(s.root));
        s.expect(moreWaiting).toBeAbsent();
        s.mediaQuery(NARROW_VIEWPORT, true);
        assert.isTrue(hidesPinned(s.root));
        s.expect(moreWaiting).toExist();
      })
  );

  it.effect("goes back to them once it settles, or its link is over", () =>
    Effect.gen(function* () {
      const settled = yield* withChild(
        gate(WATER, "Open the water valve", { status: "expired" })
      );
      const offline = yield* withChild(
        WATER_LINE,
        true,
        childRequests,
        linkTo(WATER, { live: false })
      );
      const left = yield* withChild(WATER_LINE);

      assert.isTrue(hidesPinned(left.root));
      left.shared(OpenedLinkKey, linkTo(WATER, { request: Option.none() }));

      for (const s of [settled, offline, left]) {
        assert.isFalse(hidesPinned(s.root));
        s.expect(moreWaiting).toBeAbsent();
      }
    })
  );

  it.effect("is taken from them only once the strip can open each", () =>
    Effect.gen(function* () {
      const s = yield* withChild(WATER_LINE, true, [requestOf(WATER, THREAD)]);

      assert.isFalse(hidesPinned(s.root));
      s.expect(moreWaiting).toBeAbsent();
      s.loaded("sidebar", viewOf(sidebarOf(childRequests)));
      assert.isTrue(hidesPinned(s.root));
      s.expect(moreWaiting).toHaveText(/1 more waiting/u);
    })
  );

  it.effect(
    "counts another request on the thread only while it is out of view",
    () =>
      Effect.gen(function* () {
        const s = yield* opened(
          linkTo(FENCE),
          [WATER_LINE, FENCE_LINE],
          [requestOf(WATER, THREAD), requestOf(FENCE, THREAD)]
        );
        const rows = { "entry:1": 100, [waterRow]: 220, [fenceRow]: 220 };

        for (const message of measuredRows(600, rows)) {
          s.mounted(transcriptList, message);
        }

        s.expect(moreWaiting).toBeAbsent();

        for (const message of [
          ...measuredRows(340, rows),
          scrolledTo(Place.End(), false, 1, 340),
        ]) {
          s.mounted(transcriptList, message);
        }

        s.expect(moreWaiting).toHaveText(/1 more waiting/u);
      })
  );

  it.effect("counts with every row the transcript draws", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadViewNoDeps, {
        ...threadProps,
        projectRoot: Option.some("/home/gardener/garden"),
      });

      s.shared(OpenedLinkKey, linkTo(WATER))
        .loaded(
          "detail",
          detailOf(
            {
              ...childThread,
              workspace: {
                _tag: "ProjectCheckout",
                branch: Option.none(),
                path: Option.some(WorkspacePath.make("/home/gardener/garden")),
              },
            },
            { approvals: [WATER_LINE, FENCE_LINE] }
          )
        )
        .loaded("goal", NO_GOAL)
        .loaded(
          "sidebar",
          viewOf(
            sidebarOf([requestOf(WATER, THREAD), requestOf(FENCE, THREAD)])
          )
        )
        .loaded("transcript", repliedTranscript)
        .expectMount(transcriptList);

      for (const message of [
        ...measuredRows(600, {
          "entry:1": 50,
          "entry:2": 50,
          [waterRow]: 220,
          [fenceRow]: 220,
        }),
        scrolledTo(Place.Row({ key: "entry:1", offset: 0 }), true, 0),
        ListMessage.Resized({ width: 390, height: 600 }),
      ]) {
        s.mounted(transcriptList, message);
      }

      s.expect(moreWaiting).toBeAbsent();
      s.loaded("checkpoints", { state: Option.some(BEDS_CHANGED), cursor: 1 });
      s.expect(Locator.attr("data-row-tag", "ChangedFiles")).toExist();
      s.expect(moreWaiting).toHaveText(/1 more waiting/u);
    })
  );

  it.effect("has nothing floating over it until the user scrolls away", () =>
    Effect.gen(function* () {
      const s = yield* opened(linkTo(WATER), [WATER_LINE, FENCE_LINE]);

      for (const message of measuredRows(300, {
        "entry:1": 400,
        [waterRow]: 220,
        [fenceRow]: 220,
      })) {
        s.mounted(transcriptList, message);
      }

      s.childEmit(RequestLander, THREAD, reached(WATER, `${WATER}:0`)).resolve(
        FocusLinkedRequest,
        undefined
      );
      s.expect(scrollToEnd).toBeAbsent();
      s.mounted(
        transcriptList,
        scrolledTo(Place.Row({ key: "entry:1", offset: -200 }), true, 2, 300)
      );
      s.expect(scrollToEnd).toExist();
    })
  );

  it.effect("offers no way to the end to a list with nothing to scroll", () =>
    Effect.gen(function* () {
      for (const [key, height] of [
        [waterRow, 600],
        ["gone", 600],
        [waterRow, 300],
      ] as const) {
        const s = yield* opened(linkTo(WATER), [WATER_LINE]);

        for (const message of [
          ...measuredRows(height, { "entry:1": 100, [waterRow]: 220 }),
          scrolledTo(Place.Row({ key, offset: 0 }), false, 1),
          ListMessage.Resized({ width: 390, height }),
        ]) {
          s.mounted(transcriptList, message);
        }

        assert.lengthOf(
          nodeWith(s.root, "data-slot", "scroll-to-end"),
          height === 600 ? 0 : 1
        );
      }
    })
  );
});

const landedStory = (rows: Readonly<Record<string, number>>, height: number) =>
  Effect.gen(function* () {
    const s = yield* Story.make(ThreadViewNoDeps, threadProps);

    s.loaded(
      "detail",
      detailOf(childThread, { approvals: [WATER_LINE, FENCE_LINE] })
    )
      .keepPending("goal")
      .keepPending("sidebar")
      .loaded("transcript", transcript)
      .send(
        ThreadViewMessage.ReachedLinkedRequest({
          approvalId: WATER,
          landing: `${WATER}:0`,
        })
      )
      .resolve(FocusLinkedRequest, undefined);

    const hear = (...messages: ReadonlyArray<ListMessage>) => {
      for (const message of messages) {
        s.send(ThreadViewMessage.GotList({ message }));
      }

      return s.model.list;
    };

    hear(...measuredRows(height, rows));

    return { s, hear };
  });

const HEIGHTS = { "entry:1": 900, [waterRow]: 200, [fenceRow]: 60 };

const onWater = (offset: number): Place => Place.Row({ key: waterRow, offset });

describe("where a linked request lands", () => {
  it.effect("is the thread's end while the card shows there in full", () =>
    Effect.gen(function* () {
      const { s } = yield* landedStory(HEIGHTS, 300);

      assert.deepStrictEqual(s.model.list.place, Place.End());
      assert.strictEqual(s.model.list.jumpSeq, 0);
    })
  );

  it.effect("is the card itself where the end would cut it", () =>
    Effect.gen(function* () {
      const { hear, s } = yield* landedStory(HEIGHTS, 240);

      assert.deepStrictEqual(s.model.list.place, onWater(24));
      assert.deepStrictEqual(
        [205, 120, 300].map(
          (height) => hear(ListMessage.Resized({ width: 390, height })).place
        ),
        [onWater(5), onWater(4), Place.End()]
      );
    })
  );

  it.effect("is the same whatever the list reports late", () =>
    Effect.gen(function* () {
      const { hear, s } = yield* landedStory(HEIGHTS, 240);
      const late = scrolledTo(Place.End(), true, 0);

      assert.deepStrictEqual(hear(late).place, onWater(24));
      assert.deepStrictEqual(
        hear(
          scrolledTo(
            Place.Row({ key: "entry:1", offset: -400 }),
            false,
            s.model.list.jumpSeq
          ),
          ListMessage.Resized({ width: 390, height: 240 })
        ).place,
        onWater(24)
      );
    })
  );

  it.effect("is found again when the text wraps anew", () =>
    Effect.gen(function* () {
      const { hear, s } = yield* landedStory(HEIGHTS, 240);

      for (const message of [
        ListMessage.Resized({ width: 290, height: 240 }),
        ListMessage.InvalidatedHeights(),
      ]) {
        const { jumpSeq } = s.model.list;

        assert.isAbove(hear(message).jumpSeq, jumpSeq);
      }

      const { jumpSeq } = s.model.list;

      assert.strictEqual(
        hear(ListMessage.Resized({ width: 290, height: 238 })).jumpSeq,
        jumpSeq
      );
    })
  );

  it.effect("holds through a touch, and lets go once the user scrolls", () =>
    Effect.gen(function* () {
      const { hear, s } = yield* landedStory(HEIGHTS, 240);
      const { jumpSeq } = s.model.list;
      const away = Place.Row({ key: "entry:1", offset: -100 });

      hear(scrolledTo(onWater(24), true, jumpSeq));
      assert.deepStrictEqual(
        hear(ListMessage.Resized({ width: 390, height: 205 })).place,
        onWater(5)
      );
      hear(scrolledTo(away, true, s.model.list.jumpSeq));
      assert.deepStrictEqual(
        hear(ListMessage.Resized({ width: 390, height: 240 })).place,
        away
      );
    })
  );

  it.effect.each<readonly [string, ThreadViewMessage, (place: Place) => void]>([
    [
      "a jump to another row",
      ThreadViewMessage.JumpedTo({ key: "entry:1" }),
      (place) => {
        assert.deepInclude(place, { _tag: "Row", key: "entry:1" });
      },
    ],
    [
      "a search",
      ThreadViewMessage.ChangedFind({ query: "raised" }),
      (place) => {
        assert.deepInclude(place, { _tag: "Row", key: "entry:1" });
      },
    ],
    [
      "a return to the end",
      ThreadViewMessage.ClickedScrollToEnd(),
      (place) => {
        assert.deepStrictEqual(place, Place.End());
      },
    ],
    [
      "a sent message",
      ThreadViewMessage.GotOutbox({
        requestId: "req-1",
        text: "Use cedar",
        attachments: [],
        steer: false,
        state: "sending",
      }),
      (place) => {
        assert.strictEqual(place._tag, "Anchored");
      },
    ],
  ])("gives way to %s", ([, message, expectPlace]) =>
    Effect.gen(function* () {
      const { hear, s } = yield* landedStory(HEIGHTS, 240);

      s.send(message);
      expectPlace(
        hear(...measuredRows(230, { ...HEIGHTS, "outbox:req-1": 40 })).place
      );
    })
  );
});

const longTranscript = applyEvent(
  emptyTranscript({ brainId: BRAIN_A, threadId: THREAD }),
  {
    _tag: "Snapshot",
    window: {
      entriesOffset: 0,
      activeEntries: 90,
      items: Array.from({ length: 90 }, (_, index) => ({
        offset: index,
        entryId: index + 1,
        kind: "message",
        role: "user",
        from: null,
        content: `Bed ${String(index + 1)}`,
        data: null,
        truncated: false,
      })),
    },
  }
);

describe("the linked request's row", () => {
  it.effect("is marked where it shows and never in the measuring copy", () =>
    Effect.gen(function* () {
      const s = yield* opened(linkTo(WATER), [WATER_LINE]);

      s.loaded("transcript", longTranscript);

      for (const message of [
        ListMessage.Resized({ width: 390, height: 300 }),
        ListMessage.Scrolled({
          scrollTop: 0,
          viewportHeight: 300,
          place: Place.Row({ key: "entry:74", offset: 0 }),
          byUser: false,
          jumpSeq: 1,
        }),
      ]) {
        s.mounted(transcriptList, message);
      }

      s.expectMount(MinimapGestures({ listId: `transcript-${THREAD}` }));
      assert.lengthOf(nodeWith(s.root, "data-probe-key", waterRow), 1);
      s.expect(
        linkedCard.pipe(Locator.inside(Locator.attr("data-list-probe")))
      ).toBeAbsent();
    })
  );

  it.effect("is drawn and measured anew when the link moves to it", () =>
    Effect.gen(function* () {
      const s = yield* opened(linkTo(WATER), [WATER_LINE, FENCE_LINE]);
      const revision = () =>
        nodeWith(s.root, `data-${ROW_KEY}`, fenceRow)[0]?.attrs?.[
          "data-virtual-list-item-revision"
        ];
      const before = revision();

      s.shared(OpenedLinkKey, linkTo(FENCE));
      s.expect(linkedCard).toHaveCount(1);
      s.expect(linkedCard).toHaveAttribute("data-linked-request", FENCE);
      assert.isString(before);
      assert.notStrictEqual(revision(), before);
    })
  );
});

const landingAt = (at: string) => ({
  landing: Option.some({ approvalId: WATER, landing: at }),
});

describe(RequestLander, () => {
  it.effect("reports a landing once, and each new opening of it again", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(RequestLander, {
        landing: Option.none(),
      });
      const heard = () => play.root.emitted.map((event) => event.landing);

      yield* TestHost.settle;
      assert.deepStrictEqual(heard(), []);

      for (const at of ["first", "first"]) {
        play.root.setProps(landingAt(at));
        yield* TestHost.settle;
      }

      assert.deepStrictEqual(heard(), ["first"]);
      play.root.setProps(landingAt("second"));
      yield* TestHost.settle;
      assert.deepStrictEqual(heard(), ["first", "second"]);
    }).pipe(Effect.provide(TestHost.layer()))
  );
});

describe("the other requests under the same root", () => {
  it.effect("are counted and one press opens the next on its own thread", () =>
    Effect.gen(function* () {
      const s = yield* opened(
        linkTo(WATER),
        [WATER_LINE],
        [
          requestOf(GATE, ROOT),
          requestOf(WATER, THREAD),
          requestOf(FENCE, OTHER),
        ]
      );

      s.click(HtmlLocator.role("button", { name: "2 more waiting" })).emitted(
        ThreadViewEvents.OpenedRequest({ threadId: OTHER, approvalId: FENCE })
      );
      assert.deepStrictEqual(s.pending, []);
    })
  );

  it("are reached in turn, starting over after the last", () => {
    const sidebar = Option.some(
      sidebarOf([
        requestOf(GATE, ROOT),
        requestOf(WATER, THREAD),
        requestOf(FENCE, OTHER),
      ])
    );
    const nextAfter = (approvalId: ApprovalId) =>
      Option.map(
        otherRequestsOf(sidebar, ROOT, approvalId, new Set()),
        (others) => [others.count, others.next.approvalId]
      );

    assert.deepStrictEqual(nextAfter(GATE), Option.some([2, WATER]));
    assert.deepStrictEqual(nextAfter(FENCE), Option.some([2, GATE]));
    assert.deepStrictEqual(
      nextAfter(ApprovalId.make("approval-settled")),
      Option.some([3, GATE])
    );
    assert.deepStrictEqual(
      otherRequestsOf(sidebar, OTHER, GATE, new Set()),
      Option.some({ count: 1, next: { threadId: OTHER, approvalId: FENCE } })
    );
    assert.deepStrictEqual(
      Option.map(
        otherRequestsOf(sidebar, ROOT, GATE, new Set([WATER])),
        (others) => [others.count, others.next.approvalId]
      ),
      Option.some([1, FENCE])
    );
  });

  it.effect("open at their own address, and a plain thread at its own", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ShellFrameNoDeps, {
        brainId: BRAIN_A,
        brains: [],
        route: {
          _tag: "Thread",
          brainId: BRAIN_A,
          threadId: THREAD,
          approvalId: Option.some(WATER),
        },
        panel: "none",
        overlay: "none",
        clientSettings: DEFAULT_SETTINGS,
        brainUrl: "https://attic.example",
      });

      s.loaded("sidebar", viewOf(sidebarOf([])))
        .childEmit(
          ThreadViewNoDeps,
          THREAD,
          ThreadViewEvents.OpenedRequest({ threadId: OTHER, approvalId: FENCE })
        )
        .emitted(
          ShellFrameEvents.Navigate({
            path: requestPath(BRAIN_A, OTHER, FENCE),
          })
        )
        .childEmit(
          ThreadViewNoDeps,
          THREAD,
          ThreadViewEvents.OpenedThread({ threadId: OTHER })
        )
        .emitted(
          ShellFrameEvents.Navigate({ path: threadPath(BRAIN_A, OTHER) })
        );
    })
  );
});

const lineOf = (brainId: typeof BRAIN_A) => ({
  brainId,
  name: "Attic",
  url: "https://attic.example",
  state: "live" as const,
  problem: Option.none(),
  mount: 1,
});

const startedAt = (path: string, pairedBrains = 2) =>
  Effect.gen(function* () {
    const s = yield* Story.make(App, {});

    s.resolve(LoadClient, {
      path,
      activeBrainId: pairedBrains > 0 ? Option.some(BRAIN_A) : Option.none(),
      pairedBrains,
      pageAddress: Option.none(),
      settings: DEFAULT_SETTINGS,
    }).resolve(ConnectBrains, Component.noop);

    if (pairedBrains > 0) {
      s.subscription(
        "connections",
        AppMessage.ChangedConnections({
          brains: [lineOf(BRAIN_A), lineOf(BRAIN_B)],
        })
      );
    }

    return s;
  });

describe("opening a request link", () => {
  it.effect("a cold start lands on the request the address names", () =>
    Effect.gen(function* () {
      const s = yield* startedAt(requestPath(BRAIN_A, THREAD, WATER));

      assert.deepStrictEqual(openedLinkOf(s.model), linkTo(WATER));
      assert.deepStrictEqual(s.pending, []);
    })
  );

  it.effect.each(["scratch", "palette", "add-brain", "add-project"] as const)(
    "over %s from another thread closes it and lands, again for the same link",
    (overlay) =>
      Effect.gen(function* () {
        const path = requestPath(BRAIN_A, THREAD, WATER);
        const s = yield* startedAt(threadPath(BRAIN_A, OTHER));

        s.send(AppMessage.ChangedOverlay({ overlay })).subscription(
          "navigation",
          AppMessage.OpenedLink({ path })
        );
        assert.strictEqual(s.model.overlay, "none");
        assert.deepStrictEqual(
          openedLinkOf(s.model),
          linkTo(WATER, { opened: 1 })
        );

        s.send(AppMessage.ChangedOverlay({ overlay })).subscription(
          "navigation",
          AppMessage.OpenedLink({ path })
        );
        assert.strictEqual(s.model.overlay, "none");
        assert.strictEqual(openedLinkOf(s.model).opened, 2);
        assert.deepStrictEqual(s.pending, []);
      })
  );

  it.effect("switches to the brain the link names", () =>
    Effect.gen(function* () {
      const s = yield* startedAt(threadPath(BRAIN_A, OTHER));

      s.subscription(
        "navigation",
        AppMessage.OpenedLink({ path: requestPath(BRAIN_B, THREAD, WATER) })
      )
        .expectExact(SelectBrain.make({ brainId: BRAIN_B }))
        .resolve(SelectBrain, Component.noop);
      assert.deepStrictEqual(s.model.activeBrainId, Option.some(BRAIN_B));
    })
  );

  it.effect("is over once another thread is opened", () =>
    Effect.gen(function* () {
      const s = yield* startedAt(requestPath(BRAIN_A, THREAD, WATER));

      s.send(
        AppMessage.Navigated({ path: threadPath(BRAIN_A, THREAD) })
      ).resolve(NavigateTo, Component.noop);
      assert.deepStrictEqual(openedLinkOf(s.model).request, Option.none());
    })
  );

  it.effect("from an earlier notification goes to the brain's home", () =>
    Effect.gen(function* () {
      const s = yield* startedAt(threadPath(BRAIN_A, OTHER));

      s.subscription("navigation", AppMessage.OpenedLink({ path: "/" }))
        .expectExact(RedirectTo.make({ path: "/b/brain-attic" }))
        .resolve(RedirectTo, Component.noop);
    })
  );

  it.effect("keeps its place while its brain is being paired", () =>
    Effect.gen(function* () {
      const s = yield* startedAt(requestPath(BRAIN_A, THREAD, WATER), 0);

      s.send(AppMessage.AskedAddBrain()).send(
        AppMessage.AddedBrain({ brainId: BRAIN_A })
      );
      assert.strictEqual(s.model.overlay, "none");
      assert.deepStrictEqual(
        openedLinkOf(s.model).request,
        linkTo(WATER).request
      );
      assert.deepStrictEqual(s.pending, []);

      s.send(AppMessage.AddedBrain({ brainId: BRAIN_B })).resolve(
        NavigateTo,
        Component.noop
      );
      assert.strictEqual(s.model.route._tag, "BrainHome");
    })
  );

  it.effect("lands again when Back returns to its address", () =>
    Effect.gen(function* () {
      const path = requestPath(BRAIN_A, THREAD, WATER);
      const s = yield* startedAt(path);

      s.send(
        AppMessage.Navigated({ path: threadPath(BRAIN_A, THREAD) })
      ).resolve(NavigateTo, Component.noop);
      s.subscription("navigation", AppMessage.ChangedLocation({ path }));
      assert.deepStrictEqual(
        openedLinkOf(s.model),
        linkTo(WATER, { opened: 1 })
      );
    })
  );

  it.effect("lands once when the page itself goes to it", () =>
    Effect.gen(function* () {
      const path = requestPath(BRAIN_A, THREAD, WATER);
      const s = yield* startedAt(threadPath(BRAIN_A, OTHER));

      s.send(AppMessage.Navigated({ path })).resolve(
        NavigateTo,
        Component.noop
      );
      s.subscription("navigation", AppMessage.ChangedLocation({ path }));
      assert.strictEqual(openedLinkOf(s.model).opened, 1);
    })
  );

  it.effect("wins over the address the page was loading", () =>
    Effect.gen(function* () {
      const s = yield* Story.make(App, {});

      s.keepPending(LoadClient)
        .keepPending(ConnectBrains)
        .subscription(
          "navigation",
          AppMessage.OpenedLink({ path: requestPath(BRAIN_A, THREAD, WATER) })
        )
        .resolve(LoadClient, {
          path: threadPath(BRAIN_B, OTHER),
          activeBrainId: Option.some(BRAIN_B),
          pairedBrains: 2,
          pageAddress: Option.none(),
          settings: DEFAULT_SETTINGS,
        })
        .resolve(ConnectBrains, Component.noop);

      assert.deepStrictEqual(
        openedLinkOf(s.model).request,
        linkTo(WATER).request
      );
      assert.deepStrictEqual(s.model.activeBrainId, Option.some(BRAIN_A));
      assert.deepStrictEqual(s.pending, []);
    })
  );

  it.effect("is heard as one opening, not also as a change of address", () =>
    Effect.gen(function* () {
      const path = requestPath(BRAIN_A, THREAD, WATER);
      const navigation = yield* Navigation;
      const changes = yield* navigation.changes.pipe(
        Stream.runHead,
        Effect.forkChild({ startImmediately: true })
      );

      yield* navigation.open(path);
      yield* navigation.push(threadPath(BRAIN_A, OTHER));

      assert.deepStrictEqual(
        yield* Fiber.join(changes),
        Option.some(threadPath(BRAIN_A, OTHER))
      );
      assert.deepStrictEqual(
        yield* Stream.runHead(navigation.opened),
        Option.some(path)
      );
    }).pipe(Effect.provide(Navigation.layerMemory("/")))
  );

  it.effect("tells the page each time, even at the same address", () =>
    Effect.gen(function* () {
      const path = requestPath(BRAIN_A, THREAD, WATER);
      const navigation = yield* Navigation;
      const twice = yield* navigation.opened.pipe(
        Stream.take(2),
        Stream.runCollect,
        Effect.forkChild({ startImmediately: true })
      );

      yield* navigation.open(path);
      yield* navigation.open(path);

      assert.deepStrictEqual(yield* Fiber.join(twice), [path, path]);
      assert.strictEqual(yield* navigation.current, path);
    }).pipe(Effect.provide(Navigation.layerBrowser))
  );

  it("takes only an address on this origin", () => {
    const path = requestPath(BRAIN_A, THREAD, WATER);

    assert.deepStrictEqual(
      openPathOf({ type: "open", url: path }),
      Option.some(path)
    );

    for (const url of [
      "https://elsewhere.test/b/brain-attic",
      "//elsewhere.test/b/brain-attic",
      "//cairn.invalid/b/brain-attic",
      String.raw`/\elsewhere.test/b/brain-attic`,
      "/\t/elsewhere.test",
      "/.//elsewhere.test",
      "/a/..//elsewhere.test",
      "/..//elsewhere.test",
      "data:text/html,hello",
      "",
      7,
    ]) {
      assert.deepStrictEqual(
        openPathOf({ type: "open", url }),
        Option.none(),
        String(url)
      );
    }
  });
});

const workerMessages = Effect.acquireRelease(
  Effect.sync(() => {
    const worker = new EventTarget();

    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: worker,
    });

    return (url: string, ports: Array<MessagePort> = []) =>
      worker.dispatchEvent(
        new MessageEvent("message", { data: { type: "open", url }, ports })
      );
  }),
  () =>
    Effect.sync(() => {
      Reflect.deleteProperty(navigator, "serviceWorker");
      globalThis.history.replaceState(null, "", "/");
    })
);

const locationReplaced = Effect.acquireRelease(
  Effect.sync(() => {
    const loaded: Array<string> = [];

    Object.defineProperty(globalThis.location, "replace", {
      configurable: true,
      value: (path: string) => {
        loaded.push(path);
      },
    });

    return loaded;
  }),
  () =>
    Effect.sync(() => {
      Reflect.deleteProperty(globalThis.location, "replace");
    })
);

interface AnswerPort {
  readonly port: MessagePort;
  readonly answers: ReadonlyArray<{
    readonly answer: unknown;
    readonly at: string;
  }>;
}

const answerPort = (): AnswerPort => {
  const { port2 } = new MessageChannel();
  const answers: Array<{ readonly answer: unknown; readonly at: string }> = [];

  port2.postMessage = (answer: unknown) => {
    answers.push({
      answer,
      at: `${globalThis.location.pathname}${globalThis.location.search}`,
    });
  };

  return { port: port2, answers };
};

const waterPath = requestPath(BRAIN_A, THREAD, WATER);

const fencePath = requestPath(BRAIN_A, THREAD, FENCE);

describe("a notification tapped while the page loads", () => {
  it.effect("is kept until the app is ready, and the last tap wins", () =>
    Effect.gen(function* () {
      const tap = yield* workerMessages;
      const requests = yield* listenForOpenRequests();
      const navigation = yield* Navigation;
      const opens = yield* navigation.opened.pipe(
        Stream.take(2),
        Stream.runCollect,
        Effect.forkChild({ startImmediately: true })
      );

      tap(fencePath);
      tap(waterPath);
      tap("/..//elsewhere.test");
      yield* Effect.forkChild(openRequested(requests), {
        startImmediately: true,
      });
      assert.strictEqual(
        yield* Effect.andThen(
          Stream.runHead(navigation.opened),
          navigation.current
        ),
        waterPath
      );
      tap(fencePath);
      assert.deepStrictEqual(yield* Fiber.join(opens), [waterPath, fencePath]);
    }).pipe(Effect.provide(Navigation.layerBrowser))
  );

  it.effect("is answered only once its address is the page's own", () =>
    Effect.gen(function* () {
      const tap = yield* workerMessages;
      const requests = yield* listenForOpenRequests();
      const { answers, port } = answerPort();

      tap(waterPath, [port]);
      yield* Effect.yieldNow;
      assert.deepStrictEqual(answers, []);

      const navigation = yield* Navigation;

      yield* Effect.forkChild(openRequested(requests));
      yield* Stream.runHead(navigation.opened);
      yield* Effect.yieldNow;
      assert.deepStrictEqual(answers, [
        { answer: { type: "opened" }, at: waterPath },
      ]);
    }).pipe(Effect.provide(Navigation.layerBrowser))
  );

  it.effect("loads the address when the page is already unloading", () =>
    Effect.gen(function* () {
      const tap = yield* workerMessages;
      const loaded = yield* locationReplaced;
      const requests = yield* listenForOpenRequests();
      const { answers, port } = answerPort();

      globalThis.dispatchEvent(new Event("beforeunload"));
      tap(waterPath, [port]);
      yield* Effect.forkChild(openRequested(requests));
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      assert.deepStrictEqual(loaded, [waterPath]);
      assert.deepStrictEqual(answers, []);
      assert.strictEqual(globalThis.location.pathname, "/");
    }).pipe(Effect.provide(Navigation.layerBrowser))
  );

  it.effect("is not answered, and stops nothing, if its address fails", () =>
    Effect.gen(function* () {
      const tap = yield* workerMessages;
      const requests = yield* listenForOpenRequests();
      const navigation = yield* Navigation;
      const refused = answerPort();
      const accepted = answerPort();
      const pushState = globalThis.history.pushState.bind(globalThis.history);

      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          Reflect.deleteProperty(globalThis.history, "pushState");
        })
      );
      Object.defineProperty(globalThis.history, "pushState", {
        configurable: true,
        value: () => {
          throw new Error("too many history changes");
        },
      });
      yield* Effect.forkChild(openRequested(requests), {
        startImmediately: true,
      });
      tap(fencePath, [refused.port]);

      for (let turn = 0; turn < 5; turn += 1) {
        yield* Effect.yieldNow;
      }

      Object.defineProperty(globalThis.history, "pushState", {
        configurable: true,
        value: pushState,
      });
      tap(waterPath, [accepted.port]);
      assert.deepStrictEqual(
        yield* Stream.runHead(navigation.opened),
        Option.some(waterPath)
      );
      yield* Effect.yieldNow;
      assert.lengthOf(refused.answers, 0);
      assert.lengthOf(accepted.answers, 1);
    }).pipe(Effect.provide(Navigation.layerBrowser))
  );

  it.effect("is heard only while the page listens", () =>
    Effect.gen(function* () {
      const tap = yield* workerMessages;
      const requests = yield* Effect.scoped(listenForOpenRequests());

      tap(waterPath);
      globalThis.dispatchEvent(new Event("beforeunload"));
      assert.deepStrictEqual(yield* Queue.poll(requests.taps), Option.none());
      assert.isFalse(yield* requests.unloading);
    })
  );
});

describe("leaving the start page", () => {
  it.effect("leaves no entry that Back would bounce off", () =>
    Effect.gen(function* () {
      const navigation = yield* Navigation;

      yield* navigation.open("/");

      const entries = globalThis.history.length;

      yield* navigation.replace("/b/brain-attic");
      assert.strictEqual(globalThis.history.length, entries);
      assert.strictEqual(yield* navigation.current, "/b/brain-attic");
    }).pipe(Effect.provide(Navigation.layerBrowser))
  );
});

const cardNode = (approvalId: ApprovalId) => {
  const card = document.createElement("div");

  card.dataset.linkedRequest = approvalId;
  card.tabIndex = -1;
  card.append(document.createElement("button"));

  return card;
};

const drawThread = (approvalIds: ReadonlyArray<ApprovalId> = [WATER]) => {
  const view = document.createElement("div");

  view.dataset.slot = "thread-view";
  view.dataset.thread = THREAD;

  const cards = approvalIds.map((approvalId) => {
    const row = document.createElement("div");
    const card = cardNode(approvalId);

    row.setAttribute(`data-${ROW_KEY}`, `approval:${approvalId}`);
    row.append(card);
    view.append(row);

    return card;
  });
  const header = document.createElement("button");
  const settings = document.createElement("button");

  view.prepend(header);
  document.body.append(view, settings);

  return { cards, header, settings, view };
};

const polls = (count: number) =>
  TestClock.adjust(Duration.times(REQUEST_CARD_POLL, count));

const holding = Effect.forkChild(focusLinkedRequest(THREAD, WATER), {
  startImmediately: true,
});

const FocusTwice = Html.component({
  name: "FocusTwice",
  model: Schema.Struct({}),
  message: UiSchema.TaggedEnum({
    Opened: { approvalId: ApprovalId },
  }),
});

describe("focusing a linked request", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it.effect("focuses the card and no button in it, once it is drawn", () =>
    Effect.gen(function* () {
      const focusing = yield* holding;

      yield* polls(1);
      const { cards } = drawThread();

      yield* polls(1 + FOCUS_HOLD_POLLS + 1);
      yield* Fiber.join(focusing);
      assert.strictEqual(document.activeElement, cards[0]);
    })
  );

  it.effect("passes over the list's hidden measuring copy", () =>
    Effect.gen(function* () {
      const { cards, view } = drawThread();
      const probe = document.createElement("div");

      probe.dataset.listProbe = "true";
      probe.append(cardNode(WATER));
      view.prepend(probe);

      yield* holding;
      assert.strictEqual(document.activeElement, cards[0]);
    })
  );

  it.effect("focuses the outcome of a request that has settled", () =>
    Effect.gen(function* () {
      const { view } = drawThread([]);
      const settled = document.createElement("div");

      settled.dataset.settledRequest = WATER;
      settled.tabIndex = -1;
      view.prepend(settled);

      yield* holding;
      assert.strictEqual(document.activeElement, settled);
    })
  );

  it.effect(
    "takes focus back when a closing sheet or panel hands it to its button, or drops it",
    () =>
      Effect.gen(function* () {
        const { cards, header } = drawThread();

        yield* holding;
        header.focus();
        yield* polls(1);
        assert.strictEqual(document.activeElement, cards[0]);

        cards[0]?.blur();
        assert.strictEqual(document.activeElement, document.body);
        yield* polls(1);
        assert.strictEqual(document.activeElement, cards[0]);
      })
  );

  it.effect.each(["pointerdown", "touchstart", "keydown"])(
    "leaves focus where the user puts it after a %s",
    (act) =>
      Effect.gen(function* () {
        const { header, settings } = drawThread();

        yield* holding;

        for (const chosen of [settings, header]) {
          chosen.dispatchEvent(new Event(act, { bubbles: true }));
          chosen.focus();
          yield* polls(1);
          assert.strictEqual(document.activeElement, chosen);
        }
      })
  );

  it.effect("stops holding one request when another is opened", () =>
    Effect.gen(function* () {
      const { cards } = drawThread([WATER, FENCE]);
      const [water, fence] = cards;
      const play = yield* HtmlPlay.make(
        FocusTwice.make({
          init: () => ({}),
          update: {
            Opened: ($, { approvalId }) =>
              $.run(
                FocusLinkedRequest.make({ threadId: THREAD, approvalId }).pipe(
                  Command.map(() => Component.noop)
                )
              ),
          },
          view: (h) => h.span,
        }),
        {}
      );

      let returns = 0;

      water?.addEventListener("focus", () => {
        returns += 1;
      });
      play.root.send({ _tag: "Opened", approvalId: WATER });
      yield* TestHost.settle;
      assert.strictEqual(returns, 1);
      play.root.send({ _tag: "Opened", approvalId: FENCE });
      yield* TestHost.settle;
      yield* polls(FOCUS_HOLD_POLLS);
      assert.strictEqual(returns, 1);
      assert.strictEqual(document.activeElement, fence);
    }).pipe(Effect.provide(TestHost.layer()))
  );

  it.effect("goes before the composer when its link arrives mid-load", () =>
    Effect.gen(function* () {
      const opening = yield* Effect.forkChild(
        focusOpenedComposer(
          composerSelector(THREAD),
          linkedStripSelector(THREAD)
        ),
        { startImmediately: true }
      );

      yield* polls(1);

      const { view } = drawThread();
      const linked = document.createElement("div");
      const composer = document.createElement("textarea");

      linked.dataset.slot = "linked-request-strip";
      composer.setAttribute("aria-label", "Message");
      view.append(linked, composer);

      yield* polls(1);
      assert.isFalse(yield* Fiber.join(opening));
      assert.strictEqual(document.activeElement, document.body);
    })
  );
});
