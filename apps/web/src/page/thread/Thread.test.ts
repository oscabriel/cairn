// The thread page: its pure update over stream frames, parking, reconnects and resubscribes; the
// component's props, Subscriptions, Events and diff panel through a Story; and what it draws through
// an HtmlScene. The root's side (the launch it marks `launching`, the draft a failed launch goes
// back to) is the root's to test.

import { prependHistory } from "@cairn/client-logic/ThreadView";
import { EntryId, ProjectId, RequestId, ThreadId } from "@cairn/protocol/Ids";
import { BARE_ROW_FIELDS, ThreadShell } from "@cairn/protocol/Shell";
import { Entry, SendInput, ThreadStreamItem } from "@cairn/protocol/Thread";
import { assert, describe, it, layer } from "@effect/vitest";
import { DateTime, Effect, Option, Schema, Stream } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator, Story } from "effect/ui/testing";

import { CairnConnection } from "../../connection/Connection.ts";
import { OutboxItem } from "../../connection/Outbox.ts";
import { draftHref } from "../../Route.ts";
import { Events as TimelineEvents } from "../../timeline/Message.ts";
import { TimelineComponent } from "../../timeline/Timeline.ts";
import { resubscribeDelayMs, WaitToResubscribe } from "./Command.ts";
import { launchFailureOf } from "./LaunchFailure.ts";
import type { LaunchFailure } from "./LaunchFailure.ts";
import { ThreadPageEvents, ThreadPageMessage } from "./Message.ts";
import { PARKED_VIEW_LIMIT } from "./Model.ts";
import type { ThreadPageModel, ThreadPageProps } from "./Model.ts";
import {
  propsSubscriptionKey,
  streamSubscriptionKey,
  subscriptions,
} from "./Subscription.ts";
import { ThreadPageNoDeps } from "./ThreadPage.ts";
import { inform, init, threadStateOf, update } from "./Update.ts";

const threadId = Schema.decodeSync(ThreadId)(
  "01890a5d-ac96-774b-bcce-b302099a8057"
);

const otherThreadId = Schema.decodeSync(ThreadId)(
  "01890a5d-ac96-774b-bcce-b302099a80ff"
);

// Items arrive as JSON text, as the socket carries them.
const decodeItem = Schema.decodeSync(
  Schema.fromJsonString(Schema.toCodecJson(ThreadStreamItem))
);

const userEntry = {
  id: 1,
  conversationId: 1,
  kind: "message",
  model: [{ role: "user", content: "hello", timestamp: 1 }],
};

const snapshot = decodeItem(
  `{"_tag":"Snapshot","seq":0,"view":{"conversation":{"id":1},"entries":[${JSON.stringify(userEntry)}],"docs":{}},"entriesOffset":0,"hasMoreHistory":false}`
);

const checkpointEntry = {
  id: 3,
  conversationId: 1,
  kind: "cairn.checkpoint",
  data: {
    turn: 4,
    ref: "refs/cairn/checkpoints/x/turn/4",
    headOid: null,
    capturedAt: 1,
    files: [{ path: "src/a.ts", additions: 2, deletions: 1 }],
    moreFiles: 0,
    userEntryId: 1,
  },
};

/** A snapshot whose thread has a checkpoint at turn 4: the header's toggle can open its diff. */
const checkpointed = decodeItem(
  `{"_tag":"Snapshot","seq":0,"view":{"conversation":{"id":1},"entries":[${JSON.stringify(userEntry)},${JSON.stringify(checkpointEntry)}],"docs":{}},"entriesOffset":0,"hasMoreHistory":false}`
);

const assistantEntry = {
  id: 2,
  conversationId: 1,
  kind: "message",
  model: [
    {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "short" },
        { type: "text", text: "hi there" },
        { type: "toolCall", id: "t1", name: "read", arguments: {} },
        { type: "somethingNew" },
      ],
    },
  ],
};

const appendAssistant = decodeItem(
  `{"_tag":"Ops","seq":1,"ops":[["p",["entries"],1,0,[${JSON.stringify(assistantEntry)}]]]}`
);

/** A Retry's send, as the transcript hands it to the page. */
const retryOf = (text: string): OutboxItem =>
  OutboxItem.Send({
    input: SendInput.make({
      threadId,
      input: {
        requestId: RequestId.make("01890a5d-ac96-774b-bcce-b302099a8058"),
        text,
        attachments: [],
        skillRefs: [],
      },
      whenBusy: "followUp",
    }),
  });

/** What the root passes a live page routed to the thread, with `overrides`. */
const propsWith = (
  overrides: Partial<ThreadPageProps> = {}
): ThreadPageProps => ({
  threadId: Option.some(threadId),
  epoch: 2,
  hasClient: true,
  launching: false,
  workspaceRoot: Option.none(),
  launchFailure: Option.none(),
  subagents: Option.none(),
  queuedSends: [],
  toggleDiffSeq: 0,
  ...overrides,
});

const props = propsWith();

const launchingProps = propsWith({ launching: true });

const page = init(props).model;

/** The same page while the thread's launch is on its way to the brain. */
const launchingPage = inform(page, launchingProps);

const received = (
  model: ThreadPageModel,
  item: ThreadStreamItem,
  watch = model.watch
): ThreadPageModel =>
  update(
    model,
    ThreadPageMessage.ReceivedThreadItem({ epoch: 2, watch, item }),
    props
  ).model;

const missing = (watch: number) =>
  ThreadPageMessage.EndedThreadStream({
    epoch: 2,
    watch,
    missing: true,
    reason: "Thread does not exist in the brain.",
  });

const failed = (watch: number) =>
  ThreadPageMessage.EndedThreadStream({
    epoch: 2,
    watch,
    missing: false,
    reason: "The thread stream stopped. Resubscribe.",
  });

const elapsed = (watch: number, epoch = 2) =>
  ThreadPageMessage.ElapsedResubscribeWait({ epoch, watch });

const waitFor = (watch: number, attempt: number) =>
  WaitToResubscribe.make({ epoch: 2, watch, attempt });

const commandsOf = (model: ThreadPageModel, message: ThreadPageMessage) =>
  update(model, message, props).commands.map((command) => [
    command.name,
    command.args,
  ]);

describe("the thread page's update", () => {
  it("applies a snapshot, then ops, and holds both entries", () => {
    const current = received(received(page, snapshot), appendAssistant);

    assert.strictEqual(current.status._tag, "Ready");

    const { entries } = Option.getOrThrow(current.view).view;

    assert.lengthOf(entries, 2);
    assert.include(JSON.stringify(entries[0]?.model), "hello");
    assert.include(JSON.stringify(entries[1]?.model), "hi there");
  });

  it("asks for a fresh subscription when an op cannot be applied", () => {
    const pastTheEnd = decodeItem(
      '{"_tag":"Ops","seq":1,"ops":[["p",["entries"],5,1,[]]]}'
    );

    const current = received(received(page, snapshot), pastTheEnd);

    assert.strictEqual(current.watch, 1);
    assert.strictEqual(current.status._tag, "Loading");
    assert.lengthOf(Option.getOrThrow(current.view).view.entries, 1);
  });

  it("drops items from a closed subscription and says when the thread is missing", () => {
    const stale = update(
      page,
      ThreadPageMessage.ReceivedThreadItem({
        epoch: 1,
        watch: 0,
        item: snapshot,
      }),
      props
    );

    assert.isTrue(Option.isNone(stale.model.view));
    assert.deepStrictEqual(stale.events, []);

    const gone = update(page, missing(0), props);

    assert.strictEqual(gone.model.status._tag, "Missing");
    assert.deepStrictEqual(gone.commands, []);
  });

  it("starts over for another thread and keeps the view across a reconnect", () => {
    const ready = received(page, snapshot);

    const reconnected = inform(
      ready,
      propsWith({ epoch: 3, hasClient: false })
    );

    assert.strictEqual(reconnected.status._tag, "Loading");
    assert.isTrue(Option.isSome(reconnected.view));

    const other = inform(ready, propsWith({ threadId: Option.none() }));

    assert.isTrue(Option.isNone(other.view));
    assert.strictEqual(other.retries, 0);
  });

  it("is the same Model when the props change nothing it reads", () => {
    const ready = received(page, snapshot);

    assert.strictEqual(
      inform(ready, propsWith({ workspaceRoot: Option.some("/srv/a") })),
      ready
    );
  });

  it("keeps the history paged in across a look at another thread and back", () => {
    const windowed = decodeItem(
      `{"_tag":"Snapshot","seq":0,"view":{"conversation":{"id":1},"entries":[${JSON.stringify({ ...userEntry, id: 5 })}],"docs":{}},"entriesOffset":4,"hasMoreHistory":true}`
    );

    const ready = received(page, windowed);

    const paged: ThreadPageModel = {
      ...ready,
      view: Option.map(ready.view, (state) =>
        prependHistory(state, {
          entries: Schema.decodeSync(Schema.Array(Entry))(
            [1, 2, 3, 4].map((id) => ({ ...userEntry, id }))
          ),
          hasMore: false,
        })
      ),
    };

    const away = inform(paged, propsWith({ threadId: Option.none() }));
    const back = inform(away, props);

    assert.isTrue(Option.isNone(back.view));
    assert.lengthOf(back.parked, 1);

    const again = received(back, windowed);

    assert.deepStrictEqual(
      Option.map(again.view, (state) => [
        state.older.map((entry) => entry.id),
        state.hasMoreHistory,
      ]),
      Option.some([[1, 2, 3, 4], false])
    );
    assert.deepStrictEqual(again.parked, []);
  });

  it("parks at most PARKED_VIEW_LIMIT left threads, the least recently left going first", () => {
    const withOlder = (model: ThreadPageModel): ThreadPageModel => ({
      ...model,
      view: Option.some({
        seq: 0,
        view: Option.getOrThrow(received(page, snapshot).view).view,
        entriesOffset: 1,
        hasMoreHistory: false,
        older: Schema.decodeSync(Schema.Array(Entry))([userEntry]),
      }),
    });

    const ids = Array.from({ length: PARKED_VIEW_LIMIT + 2 }, (_, index) =>
      Schema.decodeSync(ThreadId)(
        `01890a5d-ac96-774b-bcce-b302099a80${String(10 + index)}`
      )
    );

    let left = page;

    for (const id of ids) {
      left = withOlder(inform(left, propsWith({ threadId: Option.some(id) })));
    }

    const { parked } = inform(left, propsWith({ threadId: Option.none() }));

    assert.deepStrictEqual(
      parked.map((entry) => entry.threadId),
      ids.slice(-PARKED_VIEW_LIMIT)
    );
  });

  it("stays Loading on NotFound while its launch is on the way, and subscribes again", () => {
    const first = update(launchingPage, missing(0), launchingProps);

    assert.strictEqual(first.model.status._tag, "Loading");
    assert.deepStrictEqual(
      first.commands.map((command) => command.args),
      [{ epoch: 2, watch: 0, attempt: 0 }]
    );

    const again = update(first.model, elapsed(0), launchingProps).model;

    assert.strictEqual(again.watch, 1);
    assert.strictEqual(again.status._tag, "Loading");

    const second = update(again, missing(1), launchingProps);

    assert.deepStrictEqual(
      second.commands.map((command) => command.args),
      [{ epoch: 2, watch: 1, attempt: 1 }]
    );

    const third = update(second.model, elapsed(1), launchingProps).model;

    assert.strictEqual(third.watch, 2);
    assert.strictEqual(third.retries, 2);

    // The launch landed: the third subscription's snapshot resets the waits.
    const ready = received(third, snapshot, 2);

    assert.strictEqual(ready.status._tag, "Ready");
    assert.strictEqual(ready.retries, 0);
  });

  it("says Missing once the launch is gone, and leaves Missing when the shell learns of the thread", () => {
    const gone = inform(
      update(launchingPage, elapsed(0), launchingProps).model,
      props
    );

    const shown = update(gone, missing(gone.watch), props);

    assert.strictEqual(shown.model.status._tag, "Missing");
    assert.deepStrictEqual(shown.commands, []);

    const known = inform(shown.model, launchingProps);

    assert.strictEqual(known.status._tag, "Loading");
    assert.strictEqual(known.watch, shown.model.watch + 1);
  });

  it("subscribes again after a failed stream, backing off until a snapshot", () => {
    const first = update(page, failed(0), props);

    assert.strictEqual(first.model.status._tag, "Failed");
    assert.deepStrictEqual(commandsOf(page, failed(0)), [
      [waitFor(0, 0).name, { epoch: 2, watch: 0, attempt: 0 }],
    ]);

    const again = update(first.model, elapsed(0), props).model;

    assert.strictEqual(again.watch, 1);
    assert.strictEqual(again.status._tag, "Loading");
    assert.deepStrictEqual(
      commandsOf(again, failed(1)).map(([, args]) => args),
      [{ epoch: 2, watch: 1, attempt: 1 }]
    );

    const ready = received(
      update(update(again, failed(1), props).model, elapsed(1), props).model,
      snapshot,
      2
    );

    // After a snapshot the next failure waits the shortest time again.
    assert.deepStrictEqual(
      commandsOf(ready, failed(2)).map(([, args]) => args),
      [{ epoch: 2, watch: 2, attempt: 0 }]
    );
  });

  it("drops a resubscribe wait from a closed subscription", () => {
    assert.strictEqual(
      update(launchingPage, elapsed(0, 1), props).model.watch,
      0
    );
  });

  it("waits longer for each attempt, up to the last wait", () => {
    assert.deepStrictEqual(
      [0, 1, 2, 3, 9].map(resubscribeDelayMs),
      [250, 1000, 5000, 5000, 5000]
    );
  });

  it("puts a page of history in front of the view, and drops one for a replaced window", () => {
    const windowed = decodeItem(
      `{"_tag":"Snapshot","seq":0,"view":{"conversation":{"id":1},"entries":[${JSON.stringify({ ...userEntry, id: 5 })}],"docs":{}},"entriesOffset":4,"hasMoreHistory":true}`
    );

    const ready = received(page, windowed);

    const page4 = {
      entries: Schema.decodeSync(Schema.Array(Entry))([
        { ...userEntry, id: 4 },
      ]),
      hasMore: true,
    };

    const paged = update(
      ready,
      ThreadPageMessage.ReceivedHistory({
        before: EntryId.make(5),
        page: page4,
      }),
      props
    );

    assert.deepStrictEqual(
      Option.map(paged.model.view, (state) =>
        state.older.map((entry) => entry.id)
      ),
      Option.some([4])
    );
    assert.deepStrictEqual(paged.events, [threadStateOf(paged.model)]);

    const stale = update(
      ready,
      ThreadPageMessage.ReceivedHistory({
        before: EntryId.make(9),
        page: page4,
      }),
      props
    );

    assert.strictEqual(stale.model.view, ready.view);
  });
});

describe("the thread page's diff panel", () => {
  const ready = received(page, checkpointed);

  it("opens at a changed-files card's turn and file, closes, and keeps the whitespace switch", () => {
    const opened = update(
      ready,
      ThreadPageMessage.RequestedDiff({
        turn: 2,
        path: Option.some("src/a.ts"),
      }),
      props
    );

    assert.deepStrictEqual(
      opened.model.diff.opening,
      Option.some({
        threadId,
        turn: 2,
        scope: "turn" as const,
        path: Option.some("src/a.ts"),
      })
    );
    assert.deepStrictEqual(opened.events, [threadStateOf(opened.model)]);

    const whitespace = update(
      opened.model,
      ThreadPageMessage.ChangedDiffWhitespace({ ignoreWhitespace: true }),
      props
    ).model;

    const closed = update(
      whitespace,
      ThreadPageMessage.ClosedDiffPanel(),
      props
    );

    assert.isTrue(Option.isNone(closed.model.diff.opening));
    assert.isTrue(closed.model.diff.ignoreWhitespace);
    assert.isFalse(
      Option.getOrThrow(
        Option.liftPredicate(
          closed.events[0],
          ThreadPageEvents.is("ChangedThreadState")
        )
      ).diffOpen
    );
  });

  it("toggles once per press of the header's toggle, opening the whole diff to the newest checkpoint", () => {
    const pressed = inform(ready, propsWith({ toggleDiffSeq: 1 }));

    assert.deepStrictEqual(
      pressed.diff.opening,
      Option.some({
        threadId,
        turn: 4,
        scope: "full" as const,
        path: Option.none(),
      })
    );
    assert.strictEqual(
      inform(pressed, propsWith({ toggleDiffSeq: 1 })),
      pressed
    );
    assert.isTrue(
      Option.isNone(
        inform(pressed, propsWith({ toggleDiffSeq: 2 })).diff.opening
      )
    );
  });

  it("stays closed on a press while the thread has no checkpoint", () => {
    const plain = received(page, snapshot);

    const pressed = inform(plain, propsWith({ toggleDiffSeq: 1 }));

    assert.isTrue(Option.isNone(pressed.diff.opening));
    assert.strictEqual(pressed.toggleDiffSeq, 1);
  });

  it("closes when the page moves to another thread", () => {
    const opened = inform(ready, propsWith({ toggleDiffSeq: 1 }));

    const moved = inform(
      opened,
      propsWith({ threadId: Option.some(otherThreadId), toggleDiffSeq: 1 })
    );

    assert.isTrue(Option.isNone(moved.diff.opening));
  });

  it("does not toggle for the press the props already carried at mount", () => {
    const mounted = init(propsWith({ toggleDiffSeq: 7 })).model;

    assert.isTrue(Option.isNone(mounted.diff.opening));
    assert.strictEqual(mounted.toggleDiffSeq, 7);
  });
});

describe("ThreadPageComponent", () => {
  it.effect("tells the root what it shows at mount and after every frame", () =>
    Effect.gen(function* () {
      const s = yield* Story.make(ThreadPageNoDeps, props);

      s.emitted(
        ThreadPageEvents.ChangedThreadState({
          threadId: Option.some(threadId),
          view: Option.none(),
          older: [],
          diffOpen: false,
        })
      );

      s.subscription(
        streamSubscriptionKey(s.model),
        ThreadPageMessage.ReceivedThreadItem({
          epoch: 2,
          watch: 0,
          item: snapshot,
        })
      );

      assert.strictEqual(s.model.status._tag, "Ready");
      s.emitted(threadStateOf(s.model));
    })
  );

  it.effect(
    "streams the shown thread and follows its props through ChangedProps",
    () =>
      Effect.gen(function* () {
        const s = yield* Story.make(ThreadPageNoDeps, props);

        s.emitted(threadStateOf(s.model));

        assert.deepStrictEqual(s.subscriptions, [
          streamSubscriptionKey(s.model),
          propsSubscriptionKey(props),
        ]);

        const moved = propsWith({ threadId: Option.some(otherThreadId) });

        s.props(moved);

        // The props key follows the props at once; the stream follows the Model, once it is told.
        assert.include(s.subscriptions, propsSubscriptionKey(moved));
        assert.isTrue(Option.contains(s.model.threadId, threadId));

        s.subscription(
          propsSubscriptionKey(moved),
          ThreadPageMessage.ChangedProps()
        );

        assert.isTrue(Option.contains(s.model.threadId, otherThreadId));
        assert.include(s.subscriptions, streamSubscriptionKey(s.model));
        s.emitted(threadStateOf(s.model));
      })
  );

  it.effect(
    "waits, then resubscribes on a new watch after a failed stream",
    () =>
      Effect.gen(function* () {
        const s = yield* Story.make(ThreadPageNoDeps, props);

        s.emitted(threadStateOf(s.model));

        const before = streamSubscriptionKey(s.model);

        s.subscription(before, failed(0)).expectExact(waitFor(0, 0));
        s.resolve(WaitToResubscribe, elapsed(0));

        assert.strictEqual(s.model.watch, 1);
        assert.notInclude(s.subscriptions, before);
        assert.include(s.subscriptions, streamSubscriptionKey(s.model));
      })
  );

  it.effect(
    "forwards the transcript's Retry and opens the diff panel at its card",
    () =>
      Effect.gen(function* () {
        const s = yield* Story.make(ThreadPageNoDeps, props);

        s.emitted(threadStateOf(s.model));

        const item = retryOf("req-1");

        s.send(ThreadPageMessage.RequestedSend({ item })).emitted(
          ThreadPageEvents.RequestedSend({ item })
        );

        s.send(
          ThreadPageMessage.RequestedDiff({ turn: 1, path: Option.none() })
        );

        assert.isTrue(Option.isSome(s.model.diff.opening));
        s.emitted(threadStateOf(s.model));
      })
  );
});

layer(CairnConnection.layerDisconnected)(
  "the thread stream Subscription",
  (test) => {
    test.effect(
      "opens nothing without the epoch's client, or while no connection is open",
      () =>
        Effect.gen(function* () {
          const offline = subscriptions({ ...page, hasClient: false }, props)[0]
            ?.stream;

          const unavailable = subscriptions(page, props)[0]?.stream;

          const collected = yield* Effect.forEach(
            [offline, unavailable],
            (stream) =>
              Stream.runCollect(stream ?? Stream.die("no stream Subscription"))
          );

          assert.deepStrictEqual(collected, [[], []]);
        })
    );

    test.effect("sends ChangedProps once per props change", () =>
      Effect.gen(function* () {
        const told = subscriptions(page, props)[1]?.stream;

        assert.deepStrictEqual(
          yield* Stream.runCollect(told ?? Stream.die("no props Subscription")),
          [ThreadPageMessage.ChangedProps()]
        );
      })
    );
  }
);

const created = DateTime.makeUnsafe("2026-10-22T11:00:00Z");

const shellRow = (
  activity: ThreadShell["activity"],
  lastError: Option.Option<string>
): ThreadShell =>
  ThreadShell.make({
    id: threadId,
    projectId: ProjectId.make("project-1"),
    title: "Start here",
    provider: "opencode-go",
    modelId: "small",
    thinkingLevel: "medium",
    runtimeMode: "full-access",
    branch: Option.none(),
    worktreePath: Option.none(),
    activity,
    activeRunId: Option.none(),
    latestRunRequestedAt: Option.none(),
    latestRunStartedAt: Option.none(),
    latestRunCompletedAt: Option.none(),
    queueLength: 0,
    lastError,
    lastErrorClass: Option.none(),
    usageLimitResetAt: Option.none(),
    waitingFor: "none",
    pendingRuntimeRequest: Option.none(),
    latestVisibleMessage: Option.none(),
    latestUserMessageAt: Option.none(),
    createdAt: created,
    updatedAt: created,
    archivedAt: Option.none(),
    settledOverride: Option.none(),
    settledAt: Option.none(),
    unsettledAt: Option.none(),
    snoozedUntil: Option.none(),
    snoozedAt: Option.none(),
    pinnedAt: Option.none(),
    pinOrderKey: Option.none(),
    activeOrderKey: Option.none(),
    autoSettleDisabledAt: Option.none(),
    lastVisitedAt: Option.none(),
    ...BARE_ROW_FIELDS,
  });

const retryDraftId = (id: string): string => `retry-${id}`;

const failureFrom = (row: ThreadShell, drafts: ReadonlyArray<string>) =>
  launchFailureOf({
    row: Option.some(row),
    retryDraftId,
    hasRetryDraft: (draftId) => drafts.includes(draftId),
  });

describe("why a launch failed", () => {
  const reason = Option.some("The worktree could not be made.");

  it("says why a failed launch failed, with the draft its first message went back to", () => {
    assert.deepStrictEqual(
      failureFrom(shellRow("failed", reason), [retryDraftId(threadId)]),
      Option.some({
        message: "The worktree could not be made.",
        retryUrl: Option.some(draftHref(retryDraftId(threadId))),
      })
    );
  });

  it("offers no link when no draft holds the first message", () => {
    assert.deepStrictEqual(
      failureFrom(shellRow("failed", reason), []),
      Option.some({
        message: "The worktree could not be made.",
        retryUrl: Option.none(),
      })
    );
  });

  it("is none for a thread that did not fail, or failed without a reason, or has no row", () => {
    assert.isTrue(
      Option.isNone(failureFrom(shellRow("preparing", reason), []))
    );
    assert.isTrue(
      Option.isNone(failureFrom(shellRow("failed", Option.none()), []))
    );
    assert.isTrue(
      Option.isNone(
        launchFailureOf({
          row: Option.none(),
          retryDraftId,
          hasRetryDraft: () => true,
        })
      )
    );
  });
});

const status = Locator.testId("thread-status");

describe("the thread page's view", () => {
  const failure: LaunchFailure = {
    message: "The worktree could not be made.",
    retryUrl: Option.some(draftHref(retryDraftId(threadId))),
  };

  it.effect(
    "says why a launch failed in place of 'does not exist', with a link to its draft",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(
          ThreadPageNoDeps,
          propsWith({ launchFailure: Option.some(failure) })
        );

        s.emitted(threadStateOf(page))
          .given((model) => ({
            ...model,
            status: { _tag: "Missing" as const },
          }))
          .expect(Locator.testId("thread-page"))
          .toExist()
          .expect(status)
          .toHaveText(
            "✕This thread did not start. The worktree could not be made.Your first message is in a new draft. Edit it and send again."
          )
          .expect(status)
          .toHaveAttribute("role", "status")
          .expect(Locator.testId("thread-launch-retry"))
          .toHaveAttribute("href", draftHref(retryDraftId(threadId)));
      })
  );

  it.effect(
    "draws the stream's status while loading, missing or failed, and nothing once ready",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ThreadPageNoDeps, props);

        s.emitted(threadStateOf(page))
          .expect(status)
          .toHaveText("Loading the thread...")
          .given((model) => ({
            ...model,
            status: { _tag: "Missing" as const },
          }))
          .expect(status)
          .toHaveText("This thread does not exist.")
          .given((model) => ({
            ...model,
            status: { _tag: "Failed" as const, message: "The stream failed." },
          }))
          .expect(status)
          .toHaveText("The stream failed.")
          .given((model) => ({ ...model, status: { _tag: "Ready" as const } }))
          .expect(status)
          .toBeAbsent()
          .expect(HtmlLocator.role("status"))
          .toBeAbsent();
      })
  );

  it.effect("passes the transcript's events up as its own Messages", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadPageNoDeps, props);

      const item = retryOf("req-2");

      s.emitted(threadStateOf(page))
        .childEmit(TimelineComponent, TimelineEvents.RequestedSend({ item }))
        .emitted(ThreadPageEvents.RequestedSend({ item }));
    })
  );
});
