import type { RequestedApproval } from "@cairn/domain/aggregates/Approval";
import { ThreadId } from "@cairn/domain/Ids";
import {
  ApprovalLine,
  ThreadDetail,
} from "@cairn/domain/views/ThreadDetailView";
import { assert, describe, it } from "@effect/vitest";
import {
  DateTime,
  Effect,
  Exit,
  Layer,
  Option,
  Predicate,
  Queue,
  Redacted,
  Schema,
  Stream,
} from "effect";
import { UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import { answeredSummaryOf } from "../src/features/thread/AnsweredRequest.ts";
import {
  ApprovalCardEvents,
  ApprovalCardNoDeps,
} from "../src/features/thread/ApprovalCard.ts";
import {
  requestCard,
  ThreadRequestsEvents,
  ThreadRequestsNoDeps,
} from "../src/features/thread/ThreadRequests.ts";
import { ThreadViewNoDeps } from "../src/features/thread/ThreadView.ts";
import {
  deriveFromItems,
  deriveTimelineRows,
} from "../src/features/thread/TranscriptModel.ts";
import type {
  DeriveContext,
  TimelineRow,
} from "../src/features/thread/TranscriptModel.ts";
import { CairnUi, mountBrainUi } from "../src/queries/CairnUi.ts";
import { MintId } from "../src/queries/ClientCommands.ts";
import { TranscriptQuery } from "../src/queries/TranscriptQuery.ts";
import {
  applyEvent,
  emptyTranscript,
  NO_LIVE_TEXT,
} from "../src/queries/TranscriptState.ts";
import type { TranscriptItem } from "../src/queries/TranscriptWire.ts";
import { ObserveList } from "../src/timeline/list/Place.ts";
import type { Dial, SeenRequest } from "./FakeBrain.ts";
import { fakeBrainsLayer, holdReply, serverOf, urlOf } from "./FakeBrain.ts";
import {
  AT,
  approvalLine,
  approvalOf,
  BRAIN_A,
  detailOf,
  NO_GOAL,
  NOT_ANSWERED,
  RECEIPT,
  THREAD,
  threadRecord,
} from "./Fixtures.ts";
import { focusTarget } from "./FocusTarget.ts";

const CHILD = ThreadId.make("thread-seedlings");

const GRANDCHILD = ThreadId.make("thread-trays");

const PARENT = ThreadId.make("thread-parent");

const DOMAIN_PATH = "/api/domain/";

const button = (name: string) => HtmlLocator.role("button", { name });

const answerField = HtmlLocator.role("textbox", { name: "Your answer" });

const asking = Locator.attr("data-slot", "descendant-requests");

const askingStatus = Locator.attr("data-slot", "descendant-requests-status");

const nodesUnder = (node: Locator.Node): ReadonlyArray<Locator.Node> => [
  node,
  ...(node.children ?? []).flatMap(nodesUnder),
];

const placedCards = (root: Locator.Node): ReadonlyArray<unknown> =>
  nodesUnder(root).flatMap((node) =>
    Predicate.hasProperty(node, "component") &&
    node.component === ApprovalCardNoDeps
      ? [node.props]
      : []
  );

const cardProps = (line: ApprovalLine) => ({
  threadId: line.approval.threadId,
  approvalId: line.approvalId,
  approval: line.approval,
});

const toolGate = (id: string, fields: Partial<RequestedApproval>) =>
  approvalLine(
    id,
    approvalOf(
      { _tag: "tool_gate", toolName: "write_file", summary: "write beds.md" },
      { parentThreadId: Option.some(THREAD), rootThreadId: THREAD, ...fields }
    )
  );

const question = (id: string, fields: Partial<RequestedApproval>) =>
  approvalLine(
    id,
    approvalOf(
      {
        _tag: "question",
        question: "Which bed gets the tomatoes?",
        options: ["North", "South"],
        reasonFor: [],
        questions: Option.none(),
        blocking: true,
      },
      { parentThreadId: Option.some(THREAD), rootThreadId: THREAD, ...fields }
    )
  );

const seedlings = {
  threadId: CHILD,
  thread: threadRecord({
    title: Option.some("Seedlings"),
    lineage: Option.some({
      parentThreadId: THREAD,
      rootThreadId: THREAD,
      relation: "subagent",
    }),
  }),
};

const childAsk = toolGate("tool.t7", { threadId: CHILD });

const parentDetail = (descendantRequests: ReadonlyArray<ApprovalLine>) =>
  detailOf(threadRecord(), { children: [seedlings], descendantRequests });

const context = (approvals: ReadonlyArray<ApprovalLine>): DeriveContext => ({
  phase: "idle",
  runStartedAtMs: Option.none(),
  live: NO_LIVE_TEXT,
  approvals,
  children: [],
  visibility: "showAll",
  expandedTurns: new Set(),
  expandedGroups: new Set(),
  expandAll: false,
  outbox: [],
});

describe("a subagent's request in its parent thread", () => {
  it.effect(
    "shows each request a subagent puts to the user as its full card, headed with the child's title",
    () =>
      Effect.gen(function* () {
        const ownAsk = toolGate("tool.t1", { threadId: THREAD });
        const answered = toolGate("tool.t2", {
          threadId: CHILD,
          status: "answered",
        });
        const parentRouted = question("approval-held", {
          threadId: CHILD,
          route: "parent",
        });
        const s = yield* HtmlScene.make(ThreadRequestsNoDeps, {
          threadId: THREAD,
        });

        s.loaded("detail", parentDetail([]))
          .expect(Locator.attr("data-slot", "descendant-requests"))
          .toBeAbsent()
          .expect(askingStatus)
          .toHaveText("")
          .loaded(
            "detail",
            parentDetail([childAsk, ownAsk, answered, parentRouted])
          )
          .expect(asking)
          .toHaveAttribute("aria-label", "A subagent is asking you")
          .expect(askingStatus)
          .toHaveAttributes({ role: "status" })
          .expect(askingStatus)
          .toHaveText("A subagent is asking you")
          .expect(Locator.attr("data-slot", "descendant-request"))
          .toHaveAttribute("aria-label", "From Seedlings");

        assert.deepStrictEqual(placedCards(s.root), [cardProps(childAsk)]);

        const trays = toolGate("tool.t9", { threadId: GRANDCHILD });

        s.click(button("Open thread Seedlings"))
          .emitted(ThreadRequestsEvents.OpenedThread({ threadId: CHILD }))
          .loaded("detail", parentDetail([childAsk, trays]))
          .expect(asking)
          .toHaveAttribute("aria-label", "2 subagents are asking you")
          .expect(askingStatus)
          .toHaveText("2 subagents are asking you")
          .expect(Locator.attr("data-slot", "waiting-ask"))
          .toHaveText("Allow a tool?From a subagent");

        assert.deepStrictEqual(placedCards(s.root), [cardProps(childAsk)]);

        s.click(Locator.attr("data-slot", "waiting-ask"));
        assert.strictEqual(focusTarget(s), "From a subagent");
        s.resolve(HtmlCommand.Focus, { found: true })
          .expect(button("Open thread a subagent"))
          .toExist()
          .expect(Locator.attr("aria-label", "From a subagent"))
          .toExist()
          .expect(Locator.attr("data-slot", "waiting-ask"))
          .toHaveText("Allow a tool?From Seedlings");

        assert.deepStrictEqual(placedCards(s.root), [cardProps(trays)]);

        s.loaded(
          "detail",
          parentDetail([childAsk, toolGate("tool.t8", { threadId: CHILD })])
        )
          .expect(asking)
          .toHaveAttribute("aria-label", "A subagent is asking you")
          .expect(askingStatus)
          .toHaveText("A subagent is asking you");
      })
  );

  it.effect(
    "keeps its cards in a region at most half the screen tall, so a long request leaves the composer in reach",
    () =>
      Effect.gen(function* () {
        const long = question("approval-long", {
          threadId: CHILD,
          payload: {
            _tag: "question",
            question: "Which bed? ".repeat(372),
            options: ["North", "South"],
            reasonFor: [],
            questions: Option.none(),
            blocking: true,
          },
        });
        const s = yield* HtmlScene.make(ThreadRequestsNoDeps, {
          threadId: THREAD,
        });

        s.loaded("detail", parentDetail([long]));

        assert.deepStrictEqual(
          Locator.all(
            s.root,
            Locator.inside(
              Locator.attr("data-slot", "descendant-requests"),
              Locator.className("overflow-y-auto")
            )
          ).flatMap(placedCards),
          [cardProps(long)]
        );
      })
  );

  it.effect(
    "says when an answer did not reach the brain and lets the user answer again",
    () =>
      Effect.gen(function* () {
        const card = yield* HtmlScene.make(
          ApprovalCardNoDeps,
          cardProps(childAsk)
        );

        card
          .click(button("Allow once"))
          .expectExact(CairnUi.AnswerToolApproval)
          .fail(CairnUi.AnswerToolApproval, NOT_ANSWERED)
          .expect(HtmlLocator.role("alert"))
          .toHaveText("The brain did not answer. Try again.")
          .expect(button("Allow once"))
          .toBeDisabled(false)
          .click(button("Allow once"))
          .expectExact(CairnUi.AnswerToolApproval)
          .resolve(CairnUi.AnswerToolApproval, RECEIPT)
          .emitted(
            ApprovalCardEvents.Answered({ approvalId: childAsk.approvalId })
          );
      })
  );
});

const RequestLine = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.Union([Schema.String, Schema.Finite]),
    tag: Schema.String,
  })
);

const decodeRequest = Schema.decodeUnknownOption(RequestLine);

const encodeDetailExit = Schema.encodeEffect(
  Schema.toCodecJson(
    Schema.Exit(
      Schema.Struct({
        state: Schema.NullOr(ThreadDetail),
        cursor: Schema.Finite,
        position: Schema.Null,
      }),
      Schema.Never,
      Schema.Defect()
    )
  )
);

const detailRoute =
  (exit: unknown) =>
  (request: SeenRequest): Option.Option<Response> =>
    request.method === "POST" && request.path === DOMAIN_PATH
      ? Option.flatMap(
          Option.flatMap(request.body, decodeRequest),
          ({ id, tag }) =>
            tag === "ThreadDetailView.snapshot"
              ? Option.some(
                  new Response(
                    `${JSON.stringify({ _tag: "Exit", requestId: id, exit })}\n`,
                    { headers: { "content-type": "application/x-ndjson" } }
                  )
                )
              : Option.none()
        )
      : Option.none();

const brainLayer = Effect.fn("ParentApprovals.brainLayer")(function* (
  detail: ThreadDetail
) {
  const attic = serverOf("attic.example.test", "Attic", "attic-token");
  const dials = yield* Queue.unbounded<Dial>();

  attic.routes.push(
    detailRoute(
      yield* encodeDetailExit(
        Exit.succeed({ state: detail, cursor: 1, position: null })
      )
    )
  );

  return {
    attic,
    layer: mountBrainUi({
      baseUrl: urlOf(`http://${attic.host}`),
      token: Option.some(Redacted.make(attic.token)),
    }).pipe(
      Layer.provideMerge(fakeBrainsLayer([attic], [], dials, false)),
      Layer.provideMerge(
        MintId.toLayer(
          Effect.succeed(({ prefix }) => Effect.succeed(`${prefix}-minted`))
        )
      ),
      Layer.provideMerge(TranscriptQuery.toLayer(() => Stream.never)),
      Layer.provideMerge(TestHost.layer())
    ),
  };
});

describe("answering a subagent's request from its parent", () => {
  it.effect(
    "offers Allow in the parent thread and answers the child's approval in the child's thread",
    () =>
      Effect.gen(function* () {
        const detail = Option.getOrThrow(parentDetail([childAsk]).state);
        const { attic, layer } = yield* brainLayer(detail);

        const sent = yield* Effect.scoped(
          Effect.gen(function* () {
            const play = yield* HtmlPlay.make(ThreadRequestsNoDeps, {
              threadId: THREAD,
            });

            yield* play
              .expect(HtmlLocator.role("heading", { name: "Allow a tool?" }))
              .toExist();

            const held = yield* holdReply(attic, "POST", DOMAIN_PATH);

            yield* play.click(button("Allow once"));

            return yield* held.arrived;
          })
        ).pipe(Effect.provide(layer));
        const body = Option.getOrElse(sent.body, () => "");

        assert.include(body, "AnswerToolApproval");
        assert.include(body, `"approvalId":"${childAsk.approvalId}"`);
        assert.include(body, `"threadId":"${CHILD}"`);
        assert.include(body, `"decision":"accept_once"`);
      })
  );
});

const TranscriptRequests = Html.component({
  name: "TranscriptRequests",
  props: Schema.Struct({ approvals: Schema.Array(ApprovalLine) }),
  model: Schema.Struct({}),
  message: UiSchema.TaggedEnum({}),
}).make({
  init: () => ({}),
  update: {},
  view: (h) =>
    h.div.children(
      deriveTimelineRows([], context(h.props.approvals)).map((row) =>
        h.div
          .key(row.key)
          .children(row._tag === "Approval" && requestCard(h, row.line))
      )
    ),
});

const heldQuestion = question("approval-held", {
  threadId: THREAD,
  route: "parent",
});

const escalated = question("approval-held", {
  threadId: THREAD,
  route: "user",
  escalation: Option.some("timed_out"),
});

const approvalKeys = (rows: ReadonlyArray<TimelineRow>) =>
  rows.flatMap((row) => (row._tag === "Approval" ? [row.key] : []));

describe("a question a subagent's parent holds, in the subagent's own thread", () => {
  it("is one transcript row for its whole pending life, wherever it is routed", () => {
    const gateForParent = toolGate("tool.t3", {
      threadId: THREAD,
      route: "parent",
    });
    const answered = question("approval-answered", {
      threadId: THREAD,
      route: "parent",
      status: "answered",
    });
    const before = deriveTimelineRows(
      [],
      context([heldQuestion, gateForParent, answered])
    );
    const after = deriveTimelineRows(
      [],
      context([escalated, gateForParent, answered])
    );

    assert.deepStrictEqual(approvalKeys(before), [
      `approval:${heldQuestion.approvalId}`,
    ]);
    assert.deepStrictEqual(approvalKeys(after), approvalKeys(before));
  });

  it.effect(
    "keeps what the user typed into it when it escalates to the user",
    () =>
      Effect.gen(function* () {
        const { layer } = yield* brainLayer(
          Option.getOrThrow(detailOf(threadRecord()).state)
        );

        yield* Effect.scoped(
          Effect.gen(function* () {
            const play = yield* HtmlPlay.make(TranscriptRequests, {
              approvals: [heldQuestion],
            });

            yield* play
              .expect(HtmlLocator.role("heading", { name: "Asked its parent" }))
              .toExist();
            yield* play.type(answerField, "The south bed");

            play.root.setProps({ approvals: [escalated] });

            yield* play
              .expect(
                HtmlLocator.role("heading", { name: "A question for you" })
              )
              .toExist();
            yield* play.expect(answerField).toHaveValue("The south bed");
          })
        ).pipe(Effect.provide(layer));
      })
  );
});

const STARTED = DateTime.toEpochMillis(AT);

const item = (
  entryId: number,
  role: TranscriptItem["role"],
  content: TranscriptItem["content"]
): TranscriptItem => ({
  offset: entryId,
  entryId,
  kind: role === "user" ? "cairn.user" : "message",
  role,
  from: role === "user" ? "user" : null,
  content,
  data: null,
  truncated: false,
});

const userAt = (entryId: number, text: string, atMs: number) =>
  item(entryId, "user", [{ role: "user", content: text, timestamp: atMs }]);

const assistantAt = (
  entryId: number,
  blocks: TranscriptItem["content"],
  atMs: number,
  stopReason = "stop"
) =>
  item(entryId, "assistant", [
    {
      role: "assistant",
      content: blocks,
      timestamp: atMs,
      model: "claude-sonnet-5-5",
      stopReason,
      usage: { input: 10, output: 10, cost: { total: 0 } },
    },
  ]);

const toolResultAt = (
  entryId: number,
  callId: string,
  toolName: string,
  atMs: number
) =>
  item(entryId, "tool_result", [
    {
      role: "toolResult",
      toolCallId: callId,
      toolName,
      content: [{ type: "text", text: "done" }],
      isError: false,
      durationMs: 1500,
      timestamp: atMs,
    },
  ]);

const askedAt = (atMs: number) => DateTime.makeUnsafe(atMs);

const twoTurns: ReadonlyArray<TranscriptItem> = [
  userAt(1, "Plan the raised beds", STARTED),
  assistantAt(
    2,
    [
      {
        type: "toolCall",
        id: "call-ask",
        name: "ask_user",
        arguments: { question: "Which bed gets the tomatoes?" },
      },
    ],
    STARTED + 1000,
    "toolUse"
  ),
  toolResultAt(3, "call-ask", "ask_user", STARTED + 9000),
  assistantAt(
    4,
    [{ type: "text", text: "Tomatoes go in the south bed." }],
    STARTED + 10_000
  ),
  userAt(5, "And the beans?", STARTED + 60_000),
  assistantAt(6, [{ type: "text", text: "North." }], STARTED + 61_000),
];

const answeredRows = (rows: ReadonlyArray<TimelineRow>) =>
  rows.flatMap((row) =>
    row._tag === "AnsweredRequest"
      ? [
          {
            subject: row.summary.subject,
            answer: row.summary.answer,
            by: row.summary.by,
          },
        ]
      : []
  );

const allowWords = (refusedReadOnly: boolean) =>
  (["accept_once", "accept_for_thread", "accept_always"] as const).map(
    (decision) => {
      const summary = answeredSummaryOf(
        toolGate(`tool.${decision}`, {
          threadId: THREAD,
          status: "answered",
          answer: Option.some({
            _tag: "tool_gate",
            decision,
            note: Option.none(),
            refusedReadOnly,
          }),
          decider: Option.some({ _tag: "User", deviceId: Option.none() }),
          requestedAt: askedAt(STARTED + 62_000),
        }).approval
      );

      return [summary.answer, summary.outcome];
    }
  );

describe("an answered request in the transcript", () => {
  const tomatoes = question("approval-tomatoes", {
    threadId: THREAD,
    route: "user",
    status: "answered",
    answer: Option.some({
      _tag: "question",
      decision: "answer",
      text: "The south bed",
      reason: Option.none(),
      answers: Option.none(),
    }),
    decider: Option.some({ _tag: "User", deviceId: Option.none() }),
    requestedAt: askedAt(STARTED + 2000),
    settledAt: Option.some(askedAt(STARTED + 8000)),
  });

  it("stays as its own row with the chosen answer and who gave it, outside the turn's fold", () => {
    const rows = deriveFromItems(twoTurns, context([tomatoes]));
    const tags = rows.map((row) => row._tag);
    const placed = tags.indexOf("AnsweredRequest");

    assert.deepStrictEqual(answeredRows(rows), [
      {
        subject: "Which bed gets the tomatoes?",
        answer: "The south bed",
        by: Option.some("you"),
      },
    ]);
    assert.isTrue(tags.includes("TurnFold"));
    assert.deepStrictEqual(
      rows[placed]?.turnKey,
      Option.none(),
      "the answered row is not hidden by the fold"
    );
    assert.isBelow(placed, tags.indexOf("Assistant"));
    assert.isAbove(placed, tags.indexOf("TurnFold"));
  });

  it("names its parent as the one who answered a question it held, and says when one was declined or lapsed", () => {
    const byParent = question("approval-by-parent", {
      threadId: THREAD,
      route: "parent",
      status: "answered",
      answer: Option.some({
        _tag: "question",
        decision: "answer",
        text: "North",
        reason: Option.none(),
        answers: Option.none(),
      }),
      decider: Option.some({ _tag: "ParentThread", threadId: PARENT }),
      requestedAt: askedAt(STARTED + 61_500),
    });
    const declined = toolGate("tool.t4", {
      threadId: THREAD,
      status: "answered",
      answer: Option.some({
        _tag: "tool_gate",
        decision: "decline",
        note: Option.some("Not that file"),
        refusedReadOnly: false,
      }),
      decider: Option.some({ _tag: "User", deviceId: Option.none() }),
      requestedAt: askedAt(STARTED + 62_000),
    });
    const cancelled = toolGate("tool.t5", {
      threadId: THREAD,
      status: "cancelled",
      cancelReason: Option.some("run_stopped"),
      requestedAt: askedAt(STARTED + 63_000),
    });
    const rows = deriveFromItems(
      twoTurns,
      context([cancelled, declined, byParent])
    );

    assert.deepStrictEqual(answeredRows(rows), [
      {
        subject: "Which bed gets the tomatoes?",
        answer: "North",
        by: Option.some("its parent"),
      },
      {
        subject: "write beds.md",
        answer: "Declined",
        by: Option.some("you"),
      },
      {
        subject: "write beds.md",
        answer: "Cancelled when the run stopped",
        by: Option.none(),
      },
    ]);
  });

  it("shows an allow given while the thread was read only as refused, not allowed", () => {
    const refused = ["Refused because the thread was read only", "declined"];

    assert.deepStrictEqual(
      { readOnly: allowWords(true), writable: allowWords(false) },
      {
        readOnly: [refused, refused, refused],
        writable: [
          ["Allowed once", "accepted"],
          ["Allowed for this thread", "accepted"],
          ["Always allowed", "accepted"],
        ],
      }
    );
  });

  it("leaves out a request older than every turn the transcript holds", () => {
    const older = question("approval-older", {
      ...tomatoes.approval,
      requestedAt: askedAt(STARTED - 60_000),
    });

    assert.deepStrictEqual(
      answeredRows(deriveFromItems(twoTurns, context([older]))),
      []
    );
  });

  it("keeps a request asked before a window that starts mid-turn out of that window's first turn", () => {
    const midTurn: ReadonlyArray<TranscriptItem> = [
      assistantAt(
        40,
        [
          {
            type: "toolCall",
            id: "call-ask",
            name: "ask_user",
            arguments: { question: "Which bed gets the tomatoes?" },
          },
        ],
        STARTED + 1000,
        "toolUse"
      ),
      toolResultAt(41, "call-ask", "ask_user", STARTED + 9000),
      assistantAt(42, [{ type: "text", text: "South." }], STARTED + 10_000),
      userAt(43, "And the beans?", STARTED + 60_000),
      assistantAt(44, [{ type: "text", text: "North." }], STARTED + 61_000),
    ];
    const yesterday = [1, 2, 3].map((index) =>
      question(`approval-yesterday-${String(index)}`, {
        ...tomatoes.approval,
        requestedAt: askedAt(STARTED - 86_400_000 + index),
      })
    );
    const rows = deriveFromItems(midTurn, context([...yesterday, tomatoes]));

    assert.deepStrictEqual(answeredRows(rows), [
      {
        subject: "Which bed gets the tomatoes?",
        answer: "The south bed",
        by: Option.some("you"),
      },
    ]);
  });
});

const workItems = (rows: ReadonlyArray<TimelineRow>) =>
  rows.flatMap((row) =>
    row._tag === "WorkItem"
      ? [
          {
            status: row.item.status,
            summary: row.item.summary,
            diffStat: row.item.diffStat,
          },
        ]
      : []
  );

const writeCall = (name: string) => ({
  type: "toolCall" as const,
  id: `call-${name}`,
  name: "write_file",
  arguments: { path: name, content: "tomatoes\n" },
});

const gateFor = (name: string, atMs: number) =>
  approvalLine(
    `tool.${name}`,
    approvalOf(
      {
        _tag: "tool_gate",
        toolName: "write_file",
        summary: `write ${name}`,
      },
      { threadId: THREAD, requestedAt: askedAt(atMs) }
    )
  );

const workSummaries = (rows: ReadonlyArray<TimelineRow>) =>
  rows.flatMap((row) => {
    if (row._tag === "WorkGroup") {
      return row.items.map((shown) => shown.summary);
    }

    return row._tag === "WorkItem" ? [row.item.summary] : [];
  });

const parallel = (names: ReadonlyArray<string>) => [
  userAt(1, "Write the bed notes", STARTED),
  assistantAt(2, names.map(writeCall), STARTED + 1000, "toolUse"),
];

describe("a gated tool call waiting for its approval", () => {
  const writing: ReadonlyArray<TranscriptItem> = [
    userAt(1, "Write the bed notes", STARTED),
    assistantAt(
      2,
      [
        {
          type: "toolCall",
          id: "call-write",
          name: "write_file",
          arguments: { path: "beds.md", content: "south: tomatoes\n" },
        },
      ],
      STARTED + 1000,
      "toolUse"
    ),
  ];

  it("reads as waiting, not as written, until it is allowed", () => {
    const working = context([toolGate("tool.t6", { threadId: THREAD })]);

    assert.deepStrictEqual(
      workItems(deriveFromItems(writing, { ...working, phase: "working" })),
      [
        {
          status: "waiting",
          summary: "Waiting for approval: write beds.md",
          diffStat: Option.none(),
        },
      ]
    );

    const allowed = deriveFromItems(
      [...writing, toolResultAt(3, "call-write", "write_file", STARTED + 5000)],
      {
        ...context([
          toolGate("tool.t6", {
            threadId: THREAD,
            status: "answered",
            answer: Option.some({
              _tag: "tool_gate",
              decision: "accept_once",
              note: Option.none(),
              refusedReadOnly: false,
            }),
            decider: Option.some({ _tag: "User", deviceId: Option.none() }),
          }),
        ]),
        phase: "working",
      }
    );

    assert.deepStrictEqual(
      workItems(allowed).map((shown) => shown.status),
      ["done"]
    );
    assert.include(workItems(allowed)[0]?.summary ?? "", "Wrote beds.md");
  });

  it("names each of two gated calls of one tool by its own gate", () => {
    const rows = deriveFromItems(parallel(["a.md", "b.md"]), {
      ...context([
        gateFor("b.md", STARTED + 2100),
        gateFor("a.md", STARTED + 2000),
      ]),
      phase: "working",
    });

    assert.deepStrictEqual(workSummaries(rows), [
      "Waiting for approval: write a.md",
      "Waiting for approval: write b.md",
    ]);
  });

  it("names the tool alone when its gates and its waiting calls do not pair up", () => {
    const rows = deriveFromItems(parallel(["a.md", "b.md", "c.md"]), {
      ...context([
        gateFor("a.md", STARTED + 2000),
        gateFor("b.md", STARTED + 2100),
      ]),
      phase: "working",
    });

    assert.deepStrictEqual(workSummaries(rows), [
      "Waiting for approval: write_file",
      "Waiting for approval: write_file",
      "Waiting for approval: write_file",
    ]);
  });
});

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

const transcriptOf = (items: ReadonlyArray<TranscriptItem>) =>
  applyEvent(emptyTranscript({ brainId: BRAIN_A, threadId: THREAD }), {
    _tag: "Snapshot",
    window: { entriesOffset: 0, activeEntries: items.length, items },
  });

const threadShowing = (
  record: ReturnType<typeof threadRecord>,
  approvals: ReadonlyArray<ApprovalLine>,
  items: ReadonlyArray<TranscriptItem>
) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(ThreadViewNoDeps, threadProps);

    return s
      .loaded("detail", detailOf(record, { approvals }))
      .loaded("goal", NO_GOAL)
      .keepPending("sidebar")
      .loaded("transcript", transcriptOf(items))
      .expectMount(ObserveList({ id: `transcript-${THREAD}` }));
  });

describe("a thread's transcript showing its requests", () => {
  it.effect("shows an answered question with its answer and who gave it", () =>
    Effect.gen(function* () {
      const answered = question("approval-tomatoes", {
        threadId: THREAD,
        status: "answered",
        answer: Option.some({
          _tag: "question",
          decision: "answer",
          text: "The south bed",
          reason: Option.none(),
          answers: Option.none(),
        }),
        decider: Option.some({ _tag: "User", deviceId: Option.none() }),
        requestedAt: askedAt(STARTED + 2000),
      });
      const s = yield* threadShowing(threadRecord(), [answered], twoTurns);

      s.expect(Locator.attr("data-slot", "answered-request-subject"))
        .toHaveText("Question · Which bed gets the tomatoes?")
        .expect(Locator.attr("data-slot", "answered-request-answer"))
        .toHaveText("The south bed · by you");
    })
  );

  it.effect("shows a gated write as waiting, in the waiting tone", () =>
    Effect.gen(function* () {
      const working = threadRecord({
        run: {
          activity: "working",
          runId: Option.none(),
          errorClass: Option.none(),
          errorDetail: Option.none(),
          startedAt: Option.none(),
          endedAt: Option.none(),
        },
      });
      const s = yield* threadShowing(
        working,
        [toolGate("tool.t6", { threadId: THREAD })],
        [
          userAt(1, "Write the bed notes", STARTED),
          assistantAt(
            2,
            [
              {
                type: "toolCall",
                id: "call-write",
                name: "write_file",
                arguments: { path: "beds.md", content: "south: tomatoes\n" },
              },
            ],
            STARTED + 1000,
            "toolUse"
          ),
        ]
      );

      s.expect(
        Locator.inside(
          Locator.attr("data-status", "waiting"),
          Locator.and(
            Locator.tag("button"),
            Locator.className("text-tone-waiting")
          )
        )
      ).toHaveText("Waiting for approval: write beds.md");
    })
  );
});
