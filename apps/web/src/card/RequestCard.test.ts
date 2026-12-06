// Scene and story tests for the request card (plan 6A): what it shows for an approval, a question
// and a brief; that a question advances only after its pause and only for the pick that armed it;
// that Send waits out the undo window and Undo sends nothing; that one answer is in flight at a
// time and an answered request hides until the stream settles it; that a request settled elsewhere
// closes with its line and keeps what the user typed, carrying it to the parent once; that an
// answer's lifecycle survives a dropped connection, a thread switch and another request answered
// during its undo window; and that the card hears its context and the composer's activity through
// its props.

import { ApprovalId, ThreadId } from "@cairn/protocol/Ids";
import { assert, describe, it } from "@effect/vitest";
import { Array, Option } from "effect";
import type { Schema } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import {
  argsOf,
  cardScene,
  cardStory,
  contextFor,
  expectClass,
  expectContains,
  expectDisabled,
  nothingYet,
  propsFor,
  resolvedCheck,
  run,
  showing,
  step,
  threadId,
  unreadyCheck,
} from "./CardFixtures.ts";
import type { CardScene } from "./CardFixtures.ts";
import {
  CheckModels,
  RespondToRequest,
  RespondToRequestArgs,
  WaitToAdvance,
  WaitToAdvanceArgs,
  WaitToSend,
  WaitTypingPause,
  WaitTypingPauseArgs,
} from "./Command.ts";
import { RequestCardEvents, RequestCardMessage as Message } from "./Message.ts";
import type { RequestCardModel as Model } from "./Model.ts";
import {
  composerBlurred,
  composerFocused,
  composerSent,
  composerTyped,
  inform,
  questionIndexOf,
  shownRequest,
} from "./Update.ts";
import type { CardStep } from "./Update.ts";
import { composerSubscriptionKey, contextSubscriptionKey } from "./View.ts";

type Json = Schema.Json;

const record = (fields: { readonly [key: string]: Json }): Json => ({
  id: "call-1",
  toolTaskId: 1,
  tool: "gate",
  kind: "tool-call",
  summary: "Open the gate",
  status: "pending",
  askedAt: 1000,
  expiresAt: 9000,
  answeredAt: null,
  run: null,
  executorRequestId: null,
  payload: null,
  answer: null,
  decidedBy: null,
  reason: null,
  route: "user",
  escalatedAt: null,
  supersedes: null,
  started: null,
  briefHash: null,
  mirrorOf: null,
  ...fields,
});

const doc = (...records: ReadonlyArray<Json>): Json => ({
  items: Object.fromEntries(
    records.map((found, index) => [`r${index}`, found])
  ),
});

const option = (label: string, recommended = false): Json => ({
  label,
  description: null,
  recommended,
});

const questionFields = {
  id: "q-1",
  kind: "user-input",
  tool: "ask_user",
  summary: "Two questions",
  askedAt: 2000,
  payload: {
    type: "questions",
    questions: [
      {
        header: "Database",
        question: "Which database?",
        options: [option("Postgres", true), option("SQLite")],
        multiSelect: false,
        allowCustomAnswer: true,
      },
      {
        header: "Name",
        question: "What should it be called?",
        options: [option("heron"), option("wren")],
        multiSelect: false,
        allowCustomAnswer: true,
      },
    ],
  },
};

const question = record(questionFields);

const approval = record({ id: "a-1" });

const brief = record({
  id: "b-1",
  kind: "brief",
  tool: "subagent_spawn",
  summary: "Count the files",
  askedAt: 3000,
  payload: {
    type: "brief",
    title: "Count the files",
    task: "Count the TypeScript files under src.",
    why: "To size the port.",
    avoid: [],
    doneWhen: [
      { text: "The parent accepts the result.", judge: { kind: "user" } },
    ],
    workspace: "shared",
    base: null,
    writes: [],
    model: "claude-bridge/claude-sonnet-5-5:high",
    thinking: null,
    mode: "approval-required",
    mayCommit: false,
    budget: {
      maxListMicros: 2_000_000,
      maxTokens: null,
      maxTurns: null,
      maxMinutes: null,
      planGuard: null,
      warnAt: 0.8,
    },
    resultSchema: null,
    wake: "answer",
    decisions: [],
  },
});

const qId = ApprovalId.make("q-1");

const aId = ApprovalId.make("a-1");

const card = Locator.testId("request-card");

const button = (name: string) => HtmlLocator.role("button", { name });

/** The option at `index` (1-based) on the question shown. */
const optionAt = (index: number) =>
  Locator.attr("data-option-index", String(index));

describe("the request card", () => {
  it("shows an approval with its tool and detail, and approves it once", () => {
    cardScene(showing(doc(approval, question)), (s) => {
      s.expect(card).toHaveAttribute("data-request-kind", "tool-call");
      // No left rule on a request (the user, 2026-11-10).
      expectClass(s, card, "border-l-3", false);
      s.expect(Locator.testId("request-card-position")).toHaveText("1/2");
      expectContains(s, Locator.testId("request-card-tool"), "gate");
      s.expect(Locator.testId("request-card-detail"))
        .toHaveText("Open the gate")
        .click(button("Approve"))
        .expectExact(RespondToRequest)
        .expect(button("Approve"))
        .toHaveAttribute("aria-busy", "true")
        .resolve(
          RespondToRequest.make({
            threadId,
            approvalId: aId,
            decision: "accept",
            reason: Option.none(),
            answers: Option.none(),
            launch: Option.none(),
          }),
          Message.SucceededRespondToRequest({ approvalId: aId })
        )
        // Hidden at once, though the stream still shows it pending: the question is next.
        .expect(card)
        .toHaveAttribute("data-request-kind", "user-input");
      assert.lengthOf(s.pending, 0);
    });
  });

  it("asks for a reason on Decline and sends it", () => {
    cardScene(showing(doc(approval)), (s) => {
      s.click(button("Decline"))
        .type(
          HtmlLocator.label("Why not? (optional)"),
          "  not before the review "
        )
        .click(button("Decline"))
        .resolve(
          RespondToRequest.make({
            threadId,
            approvalId: aId,
            decision: "decline",
            reason: Option.some("not before the review"),
            answers: Option.none(),
            launch: Option.none(),
          }),
          Message.SucceededRespondToRequest({ approvalId: aId })
        )
        .expect(card)
        .toBeAbsent();
      assert.lengthOf(s.pending, 0);
    });
  });

  it("advances a question after the pause, picks by digit, and sends after the undo window", () => {
    cardScene(showing(doc(question)), (s) => {
      s.expect(Locator.testId("request-card-question-position")).toHaveText(
        "1/2"
      );
      expectContains(s, Locator.testId("request-card-options"), "Recommended");
      s.keydown(Locator.testId("request-card-options"), "2")
        .expect(optionAt(2))
        .toHaveAttribute("aria-pressed", "true")
        // Not yet: the card moves only when the pause ends.
        .expect(Locator.testId("request-card-header"))
        .toHaveText("Database")
        .resolve(
          WaitToAdvance.make({ approvalId: qId, index: 0, timer: 1 }),
          Message.CompletedWaitToAdvance({
            approvalId: qId,
            index: 0,
            timer: 1,
          })
        )
        .expect(Locator.testId("request-card-header"))
        .toHaveText("Name")
        .type(HtmlLocator.label("Something else"), "kestrel")
        .click(button("Send"))
        .expect(Locator.testId("request-card-undo"))
        .toExist()
        .expectExact(WaitToSend)
        .resolve(
          WaitToSend.make({ approvalId: qId, timer: 4 }),
          Message.CompletedWaitToSend({ approvalId: qId, timer: 4 })
        )
        .expectHas(
          RespondToRequest.make({
            threadId,
            approvalId: qId,
            decision: "accept",
            reason: Option.none(),
            answers: Option.some([
              { index: 0, picks: ["SQLite"], custom: null },
              { index: 1, picks: [], custom: "kestrel" },
            ]),
            launch: Option.none(),
          })
        )
        .resolve(
          RespondToRequest,
          Message.SucceededRespondToRequest({ approvalId: qId })
        )
        .expect(card)
        .toBeAbsent();
      assert.lengthOf(s.pending, 0);
    });
  });

  it("sends nothing when Undo is pressed, and a stale pause does not advance", () => {
    cardScene(showing(doc(question)), (s) => {
      s.click(optionAt(1)).click(optionAt(2));
      // The second pick's pause switches the first one's out.
      s.check(({ interrupted }) => {
        assert.deepStrictEqual(interrupted.map(argsOf(WaitToAdvanceArgs)), [
          { approvalId: qId, index: 0, timer: 1 },
        ]);
      });
      s.expect(Locator.testId("request-card-header"))
        .toHaveText("Database")
        .resolve(
          WaitToAdvance.make({ approvalId: qId, index: 0, timer: 2 }),
          Message.CompletedWaitToAdvance({
            approvalId: qId,
            index: 0,
            timer: 2,
          })
        )
        .expect(Locator.testId("request-card-header"))
        .toHaveText("Name")
        .click(optionAt(1))
        .resolve(
          WaitToAdvance.make({ approvalId: qId, index: 1, timer: 4 }),
          Message.CompletedWaitToAdvance({
            approvalId: qId,
            index: 1,
            timer: 4,
          })
        )
        // The last question's advance opens the undo window.
        .expect(Locator.testId("request-card-undo"))
        .toExist()
        .click(button("Undo"))
        .expect(Locator.testId("request-card-undo"))
        .toBeAbsent()
        .resolve(
          WaitToSend.make({ approvalId: qId, timer: 5 }),
          Message.CompletedWaitToSend({ approvalId: qId, timer: 5 })
        )
        .expectNone()
        .expect(card)
        .toExist();
    });

    // Should the first pick's pause end anyway, after the second pick, it is stale.
    const stale = run(
      showing(doc(question)),
      Message.PickedOption({ approvalId: qId, index: 0, label: "Postgres" }),
      Message.PickedOption({ approvalId: qId, index: 0, label: "SQLite" }),
      Message.CompletedWaitToAdvance({ approvalId: qId, index: 0, timer: 1 })
    );

    assert.strictEqual(questionIndexOf(stale.model, qId), 0);
    assert.lengthOf(stale.commands, 0);
  });

  it("draws a brief's fields in reading order with Go", () => {
    // Its model resolves (6B holds Go until `models.check` says so: `BriefCard.test.ts`).
    const checked = step(
      showing(doc(brief)),
      Message.SucceededCheckModels({
        approvalId: ApprovalId.make("b-1"),
        generation: 1,
        checks: resolvedCheck(
          "claude-bridge/claude-sonnet-5-5:high",
          { provider: "claude-bridge", modelId: "claude-sonnet-5-5" },
          "high"
        ),
      })
    ).model;

    const lines = Locator.inside(card, Locator.tag("dl"));

    cardScene(checked, (s) => {
      s.expect(card).toHaveAttribute("data-request-body", "Brief");
      expectContains(
        s,
        lines,
        "DoCount the TypeScript files under src.WhyTo size the port.Judged byNo outside judge; the parent accepts the result"
      );
      expectContains(s, lines, "Budget$2.00 at API list price");
      s.click(button("Go"))
        .expectHas(
          RespondToRequest.make({
            threadId,
            approvalId: ApprovalId.make("b-1"),
            decision: "accept",
            reason: Option.none(),
            answers: Option.none(),
            launch: Option.none(),
          })
        )
        .resolve(
          RespondToRequest,
          Message.SucceededRespondToRequest({
            approvalId: ApprovalId.make("b-1"),
          })
        );
      assert.lengthOf(s.pending, 0);
    });
  });

  it("closes a request answered elsewhere with its line, keeping what was typed", () => {
    const typed = step(
      showing(doc(question)),
      Message.ChangedCustom({
        approvalId: qId,
        index: 0,
        value: "MariaDB, please",
      })
    ).model;

    const informed = inform(
      typed,
      contextFor(
        doc(
          record({
            ...questionFields,
            status: "accepted",
            answeredAt: 2500,
            decidedBy: { kind: "user" },
            answer: {
              decision: "accept",
              answers: [{ index: 0, picks: ["Postgres"], custom: null }],
              note: null,
              launch: null,
            },
          })
        )
      )
    );

    const settled = informed.model;

    // The typed words go back into the thread's composer draft, once (look track L7).
    assert.deepStrictEqual(informed.events, [
      RequestCardEvents.CarriedTypedWords({
        threadId,
        text: "MariaDB, please",
      }),
    ]);
    assert.lengthOf(
      inform(settled, contextFor(settled.approvals, false)).events,
      0
    );

    cardScene(settled, (s) => {
      s.expect(card).toBeAbsent();
      expectContains(
        s,
        Locator.testId("request-card-closed"),
        "Answered by you"
      );
      s.expect(Locator.testId("request-card-closed-typed"))
        .toHaveText("MariaDB, please")
        .click(button("Dismiss"))
        .expect(Locator.testId("request-card-closed"))
        .toBeAbsent()
        .expectNone();
    });
  });

  it("closes with the winning line when another device's different answer landed first", () => {
    const declined = run(
      showing(doc(approval)),
      Message.ClickedDecline({ approvalId: aId }),
      Message.ClickedConfirmDecline({ approvalId: aId }),
      Message.SucceededRespondToRequest({ approvalId: aId })
    ).model;

    const settled = inform(
      declined,
      contextFor(
        doc(
          record({
            id: "a-1",
            status: "accepted",
            answeredAt: 1500,
            decidedBy: { kind: "user" },
            answer: {
              decision: "accept",
              answers: null,
              note: null,
              launch: null,
            },
          })
        )
      )
    ).model;

    assert.deepStrictEqual(
      Option.map(settled.closed, (closed) => closed.text),
      Option.some("Approved by you")
    );

    const own = inform(
      declined,
      contextFor(
        doc(
          record({
            id: "a-1",
            status: "declined",
            answeredAt: 1500,
            decidedBy: { kind: "user" },
            answer: {
              decision: "decline",
              answers: null,
              note: null,
              launch: null,
            },
          })
        )
      )
    ).model;

    assert.isTrue(Option.isNone(own.closed));
  });

  it.each([
    ["cancelled", "Stopped", { kind: "system", why: "run-stopped" }],
    ["expired", "Expired", null],
  ] as const)(
    "closes a shown request that went %s with no answer, keeping what was typed",
    (status, line, decidedBy) => {
      const typed = run(
        showing(doc(question)),
        Message.ChangedCustom({ approvalId: qId, index: 0, value: "MariaDB" }),
        Message.ClickedDecline({ approvalId: qId }),
        Message.ChangedReason({ approvalId: qId, value: "not yet" })
      ).model;

      const settled = inform(
        typed,
        contextFor(
          doc(
            record({
              ...questionFields,
              status,
              answeredAt: 2500,
              decidedBy,
            })
          )
        )
      ).model;

      assert.deepStrictEqual(
        Option.map(settled.closed, (closed) => closed.text),
        Option.some(line)
      );

      cardScene(settled, (s) => {
        s.expect(card).toBeAbsent();
        expectContains(s, Locator.testId("request-card-closed"), line);
        // Each typed field keeps its own paragraph.
        assert.strictEqual(
          Locator.textOf(s.get(Locator.testId("request-card-closed-typed"))),
          "MariaDB\n\nnot yet"
        );
      });
    }
  );

  it("declines a question with a reason and no answers", () => {
    cardScene(showing(doc(question)), (s) => {
      s.click(button("Decline"))
        .expect(Locator.testId("request-card-options"))
        .toBeAbsent()
        .type(HtmlLocator.label("Why not? (optional)"), "ask me later")
        .click(button("Decline"))
        .expectHas(
          RespondToRequest.make({
            threadId,
            approvalId: qId,
            decision: "decline",
            reason: Option.some("ask me later"),
            answers: Option.none(),
            launch: Option.none(),
          })
        )
        .resolve(
          RespondToRequest,
          Message.SucceededRespondToRequest({ approvalId: qId })
        )
        .expect(card)
        .toBeAbsent();
      assert.lengthOf(s.pending, 0);
    });
  });

  it("takes no second answer while one is in flight", () => {
    const sending = step(
      showing(doc(approval)),
      Message.ClickedAccept({ approvalId: aId, decision: "accept" })
    );

    assert.lengthOf(sending.commands, 1);

    const again = step(
      sending.model,
      Message.ClickedAccept({ approvalId: aId, decision: "accept_for_thread" })
    );

    assert.lengthOf(again.commands, 0);
  });

  it("starts over on another thread", () => {
    const typed = step(
      showing(doc(approval)),
      Message.ClickedDecline({ approvalId: aId })
    ).model;

    const moved = inform(
      typed,
      contextFor(
        null,
        true,
        ThreadId.make("01890a5d-ac96-774b-bcce-b302099a0002")
      )
    ).model;

    assert.isTrue(Option.isNone(moved.declining));
    assert.isTrue(Option.isNone(moved.closed));
  });
});

const oneQuestion = record({
  ...questionFields,
  payload: {
    type: "questions",
    questions: [questionFields.payload.questions[0] ?? null],
  },
});

const threadY = ThreadId.make("01890a5d-ac96-774b-bcce-b302099a0002");

const informed = (
  model: Model,
  approvals: Json,
  hasClient = true,
  thread = threadId
): CardStep => inform(model, contextFor(approvals, hasClient, thread));

const respondArgs = argsOf(RespondToRequestArgs);

const responds = (result: CardStep) =>
  result.commands.filter((command) => command.name === RespondToRequest.key);

/** A one-question card picked "SQLite", with its undo window open (timer 2). */
const inUndoWindow = (approvals: Json): Model =>
  run(
    showing(approvals),
    Message.PickedOption({ approvalId: qId, index: 0, label: "SQLite" }),
    Message.CompletedWaitToAdvance({ approvalId: qId, index: 0, timer: 1 })
  ).model;

describe("the request card's answer lifecycle", () => {
  it("sends the answers once the connection is back when the undo window ended while it was down", () => {
    const opened = inUndoWindow(doc(oneQuestion));

    assert.isTrue(Option.isSome(opened.undo));

    const offline = informed(opened, opened.approvals, false);

    const elapsed = step(
      offline.model,
      Message.CompletedWaitToSend({ approvalId: qId, timer: 2 })
    );

    assert.lengthOf(responds(elapsed), 0);

    // The bar says when they go now, and Undo still takes them back.
    cardScene(elapsed.model, (s) => {
      expectContains(
        s,
        Locator.testId("request-card-undo"),
        "Sending your answers once Cairn is back."
      );
      s.expect(button("Undo")).toExist();
    });

    const back = informed(elapsed.model, elapsed.model.approvals, true);

    assert.deepStrictEqual(
      responds(back).map(respondArgs),
      [
        {
          threadId,
          approvalId: qId,
          decision: "accept",
          reason: Option.none(),
          answers: Option.some([{ index: 0, picks: ["SQLite"], custom: null }]),
          launch: Option.none(),
        },
      ],
      "the answers go once Cairn is back"
    );
  });

  it("says the answers wait for the answer on its way, not for Cairn, while connected", () => {
    const opened = inUndoWindow(doc(oneQuestion));

    const elapsed = step(
      { ...opened, sending: Option.some(aId) },
      Message.CompletedWaitToSend({ approvalId: qId, timer: 2 })
    );

    assert.lengthOf(responds(elapsed), 0);

    cardScene(elapsed.model, (s) => {
      expectContains(
        s,
        Locator.testId("request-card-undo"),
        "Sending your answers after the ones on their way."
      );
    });
  });

  it("does not let an undo window's timer from before a thread switch end a later window", () => {
    const opened = inUndoWindow(doc(oneQuestion));
    const away = informed(opened, null, true, threadY).model;
    const back = informed(away, doc(oneQuestion)).model;

    const reopened = step(
      back,
      Message.PickedOption({ approvalId: qId, index: 0, label: "Postgres" })
    );

    const advanced = step(
      reopened.model,
      Message.CompletedWaitToAdvance({
        approvalId: qId,
        index: 0,
        timer: reopened.model.timer,
      })
    ).model;

    // The first window's wait, which no thread switch stops, ends now.
    const early = step(
      advanced,
      Message.CompletedWaitToSend({ approvalId: qId, timer: 2 })
    );

    assert.lengthOf(
      responds(early),
      0,
      "the earlier window's timer sent the new answers"
    );
    assert.isTrue(Option.isSome(early.model.undo));
  });

  it("applies a respond answer only to the request it was for", () => {
    const bId = ApprovalId.make("a-2");

    const sentA = step(
      showing(doc(approval)),
      Message.ClickedAccept({ approvalId: aId, decision: "accept" })
    ).model;

    const onY = informed(sentA, doc(record({ id: "a-2" })), true, threadY);

    const sentB = step(
      onY.model,
      Message.ClickedAccept({ approvalId: bId, decision: "accept" })
    );

    assert.lengthOf(responds(sentB), 1);

    const failedA = step(
      sentB.model,
      Message.FailedRespondToRequest({
        approvalId: aId,
        message: "The answer did not reach Cairn. Try again.",
      })
    ).model;

    assert.deepStrictEqual(
      [failedA.failure, failedA.sending],
      [Option.none(), Option.some(bId)],
      "A's failure landed on B's card"
    );

    const succeededA = step(
      sentB.model,
      Message.SucceededRespondToRequest({ approvalId: aId })
    ).model;

    assert.deepStrictEqual(succeededA.sending, Option.some(bId));
  });

  it.each(["after", "before"] as const)(
    "sends a question's answers when an approval that arrived in its undo window is answered %s the window ends",
    (order) => {
      const opened = inUndoWindow(doc(oneQuestion));
      const withApproval = informed(opened, doc(approval, oneQuestion)).model;

      const approved = step(
        withApproval,
        Message.ClickedAccept({ approvalId: aId, decision: "accept" })
      );

      assert.lengthOf(responds(approved), 1);

      const settled =
        order === "after"
          ? run(
              approved.model,
              Message.SucceededRespondToRequest({ approvalId: aId }),
              Message.CompletedWaitToSend({ approvalId: qId, timer: 2 })
            )
          : run(
              approved.model,
              Message.CompletedWaitToSend({ approvalId: qId, timer: 2 }),
              Message.SucceededRespondToRequest({ approvalId: aId })
            );

      assert.deepStrictEqual(
        responds(settled).map((command) => respondArgs(command).approvalId),
        [qId],
        "the question's answers were never sent"
      );
    }
  );
});

/** Runs the composer's reports (`composerFocused`, `composerTyped`, ...) on the card from `model`. */
const report = (
  model: Model,
  ...reports: ReadonlyArray<(card: Model) => CardStep>
): CardStep =>
  Array.reduce(reports, nothingYet(model), (last, told) => told(last.model));

/** The card with the composer focused and typed in once (its pause timer 1), and no request. */
const typingInComposer = (): CardStep =>
  report(showing(null), composerFocused, composerTyped);

/** The request the card shows, by id; what `data-request-card-up` and the card draw from. */
const shownId = (model: Model) =>
  Option.map(shownRequest(model), (request) => request.record.id);

const cardIsUp = (model: Model, approvalId: ApprovalId) => {
  assert.deepStrictEqual(shownId(model), Option.some(approvalId));
  cardScene(model, (s) => {
    s.expect(card)
      .toHaveAttribute("data-approval-id", approvalId)
      .expect(Locator.attr("data-request-card-up", "true"))
      .toExist();
  });
};

const cardWaits = (model: Model) => {
  assert.isTrue(Option.isNone(shownId(model)), "the card did not wait");
  cardScene(model, (s) => {
    s.expect(card)
      .toBeAbsent()
      .expect(Locator.attr("data-request-card-up", "false"))
      .toExist();
  });
};

describe("the request card while the user types in the composer (W-1)", () => {
  it("waits for the typing to pause before it takes the composer's slot", () => {
    const typing = typingInComposer();

    assert.deepStrictEqual(
      typing.commands.map((command) => command.name),
      [WaitTypingPause.name]
    );

    const arrived = informed(typing.model, doc(approval));

    cardWaits(arrived.model);

    // Another keystroke starts the pause over, so the first one's end is stale.
    const more = report(arrived.model, composerTyped);

    assert.deepStrictEqual(more.commands.map(argsOf(WaitTypingPauseArgs)), [
      { timer: 2 },
    ]);

    const stale = step(
      more.model,
      Message.CompletedWaitTypingPause({ timer: 1 })
    );

    cardWaits(stale.model);

    const paused = step(
      stale.model,
      Message.CompletedWaitTypingPause({ timer: 2 })
    );

    cardIsUp(paused.model, aId);
    assert.deepStrictEqual(paused.model.shown, Option.some(aId));
  });

  it.each([
    ["sends", composerSent],
    ["leaves the composer", composerBlurred],
  ] as const)(
    "shows a waiting request at once when the user %s",
    (_name, release) => {
      const arrived = informed(typingInComposer().model, doc(approval));

      assert.deepStrictEqual(arrived.model.typing.held, [aId]);
      cardWaits(arrived.model);

      const released = report(arrived.model, release).model;

      assert.deepStrictEqual(released.typing.held, []);
      cardIsUp(released, aId);
    }
  );

  it("shows a request at once while the composer is focused but idle, or typed in and left", () => {
    const idle = informed(
      report(showing(null), composerFocused).model,
      doc(approval)
    ).model;

    const left = informed(
      report(typingInComposer().model, composerBlurred).model,
      doc(approval)
    ).model;

    assert.deepStrictEqual([idle.typing.held, left.typing.held], [[], []]);
    cardIsUp(idle, aId);
    cardIsUp(left, aId);
  });

  it("keeps a request that already showed when typing starts, and holds only the new one", () => {
    const shown = report(
      showing(doc(question)),
      composerFocused,
      composerTyped
    ).model;

    cardIsUp(shown, qId);

    // An approval sorts first, but it arrived mid-word: the question stays until the pause.
    const arrived = informed(shown, doc(approval, question)).model;

    assert.deepStrictEqual(shownId(arrived), Option.some(qId));
    cardScene(arrived, (s) => {
      s.expect(card)
        .toHaveAttribute("data-request-kind", "user-input")
        .expect(Locator.testId("request-card-position"))
        .toBeAbsent();
    });

    const paused = step(
      arrived,
      Message.CompletedWaitTypingPause({ timer: 1 })
    ).model;

    assert.deepStrictEqual(shownId(paused), Option.some(aId));
    cardScene(paused, (s) => {
      s.expect(card)
        .toHaveAttribute("data-request-kind", "tool-call")
        .expect(Locator.testId("request-card-position"))
        .toHaveText("1/2");
    });
  });

  it("holds a request in a second thread whose id repeats one shown in the first", () => {
    // A budget raise is keyed `budget-raise-<epoch>` in its own thread's approvals, from epoch 0 in
    // every thread, so two threads' first raises share an id.
    const raiseId = ApprovalId.make("budget-raise-0");
    const raise = record({ id: raiseId });

    // Thread A's raise shows while the user is idle.
    const shownInA = informed(showing(null), doc(raise)).model;

    cardIsUp(shownInA, raiseId);

    // The user opens thread B, focuses the composer and types; B's first raise lands mid-word.
    const typingInB = report(
      informed(shownInA, null, true, threadY).model,
      composerFocused,
      composerTyped
    ).model;

    const arrivedInB = informed(typingInB, doc(raise), true, threadY);

    assert.deepStrictEqual(arrivedInB.model.typing.held, [raiseId]);
    cardWaits(arrivedInB.model);

    const paused = step(
      arrivedInB.model,
      Message.CompletedWaitTypingPause({ timer: typingInB.typingTimer })
    );

    cardIsUp(paused.model, raiseId);
  });

  it("forgets the requests it saw on a thread switch, and keeps the composer's focus and typing", () => {
    const typingInA = informed(typingInComposer().model, doc(approval)).model;

    const moved = informed(typingInA, null, true, threadY).model;

    assert.deepStrictEqual(
      [
        moved.typing.seen,
        moved.typing.held,
        moved.typing.focused,
        moved.typing.lastTypedAt,
      ],
      [[], [], true, typingInA.typing.lastTypedAt]
    );
  });

  it("checks a held brief's models only once it shows", () => {
    const arrived = informed(typingInComposer().model, doc(brief));

    assert.lengthOf(arrived.commands, 0);

    const paused = step(
      arrived.model,
      Message.CompletedWaitTypingPause({ timer: 1 })
    );

    assert.deepStrictEqual(
      paused.commands.map((command) => command.name),
      [CheckModels.key]
    );
  });
});

describe("the card's props: its context and the composer's activity", () => {
  it("tells the parent the words typed on a request settled elsewhere, once its props show it settled", () => {
    const typed = step(
      showing(doc(question)),
      Message.ChangedCustom({
        approvalId: qId,
        index: 0,
        value: "MariaDB, please",
      })
    ).model;

    const settledProps = {
      ...propsFor(typed),
      approvals: doc(
        record({
          ...questionFields,
          status: "accepted",
          answeredAt: 2500,
          decidedBy: { kind: "user" },
          answer: {
            decision: "accept",
            answers: [{ index: 0, picks: ["Postgres"], custom: null }],
            note: null,
            launch: null,
          },
        })
      ),
    };

    cardStory(typed, (s) => {
      s.props(settledProps)
        .subscription(
          contextSubscriptionKey(settledProps),
          Message.ChangedContext()
        )
        .emitted(
          RequestCardEvents.CarriedTypedWords({
            threadId,
            text: "MariaDB, please",
          })
        );

      assert.deepStrictEqual(
        Option.map(s.model.closed, (closed) => closed.text),
        Option.some("Answered by you")
      );

      // The same context again, as the subscription's start delivers it: nothing new.
      s.subscription(
        contextSubscriptionKey(settledProps),
        Message.ChangedContext()
      ).expectNone();
    });
  });

  it("asks for a brief's models when its props say the connection is back", () => {
    const offline = showing(doc(brief), false);
    const live = { ...propsFor(offline), hasClient: true };

    cardStory(offline, (s) => {
      s.props(live)
        .subscription(contextSubscriptionKey(live), Message.ChangedContext())
        .expectExact(
          CheckModels.make({
            approvalId: ApprovalId.make("b-1"),
            generation: 1,
            specs: ["claude-bridge/claude-sonnet-5-5:high"],
          })
        )
        .resolve(
          CheckModels,
          Message.SucceededCheckModels({
            approvalId: ApprovalId.make("b-1"),
            generation: 1,
            checks: unreadyCheck(
              "claude-bridge/claude-sonnet-5-5:high",
              "unknown_model"
            ),
          })
        );
      assert.lengthOf(s.pending, 0);
    });
  });

  it("hears the composer focused, typed in, sent from and left through its props", () => {
    const idle = showing(null);
    const base = propsFor(idle);

    const focused = { ...base, composer: { ...base.composer, focused: true } };

    const typed = {
      ...focused,
      composer: { ...focused.composer, keystrokes: 1 },
    };

    const sent = { ...typed, composer: { ...typed.composer, sends: 1 } };

    const left = { ...sent, composer: { ...sent.composer, focused: false } };

    cardStory(idle, (s) => {
      const tell = (next: typeof base) =>
        s
          .props(next)
          .subscription(
            composerSubscriptionKey(next),
            Message.ChangedComposer()
          );

      const read = () => [
        s.model.typing.focused,
        Option.isSome(s.model.typing.lastTypedAt),
      ];

      tell(focused);
      const afterFocus = read();

      tell(typed).expectExact(WaitTypingPause.make({ timer: 1 }));
      const afterType = read();

      tell(sent);
      const afterSend = read();

      tell(left);
      const afterLeave = read();

      // The typing pause still runs; its end, after the send, changes nothing.
      s.resolve(
        WaitTypingPause,
        Message.CompletedWaitTypingPause({ timer: 1 })
      ).expectNone();

      assert.deepStrictEqual(
        [afterFocus, afterType, afterSend, afterLeave],
        [
          [true, false],
          [true, true],
          [true, false],
          [false, false],
        ]
      );
    });
  });

  it("holds a request that arrives mid-word through its props, and shows it once the typing pauses", () => {
    const typing = typingInComposer().model;
    const arrived = { ...propsFor(typing), approvals: doc(approval) };

    cardStory(typing, (s) => {
      s.props(arrived).subscription(
        contextSubscriptionKey(arrived),
        Message.ChangedContext()
      );

      assert.deepStrictEqual(s.model.typing.held, [aId]);
      assert.isTrue(Option.isNone(s.model.shown));

      // The same keystroke count again, as the subscription's start delivers it: no new pause.
      s.subscription(
        composerSubscriptionKey(arrived),
        Message.ChangedComposer()
      ).expectNone();

      s.send(Message.CompletedWaitTypingPause({ timer: 1 }));

      assert.deepStrictEqual(s.model.shown, Option.some(aId));
    });
  });
});

const inBody = (testId: string) =>
  Locator.inside(Locator.testId("request-card-body"), Locator.testId(testId));

const inStatus = (testId: string) =>
  Locator.inside(Locator.testId("request-card-status"), Locator.testId(testId));

describe("the card's status, pinned with its actions (U-5)", () => {
  it("keeps why Go is blocked out of the scrolling body", () => {
    const blocked = step(
      showing(doc(brief)),
      Message.SucceededCheckModels({
        approvalId: ApprovalId.make("b-1"),
        generation: 1,
        checks: unreadyCheck(
          "claude-bridge/claude-sonnet-5-5:high",
          "unknown_model"
        ),
      })
    ).model;

    cardScene(blocked, (s) => {
      s.expect(
        Locator.and(
          Locator.testId("request-card-body"),
          Locator.attr("data-scroll-edges")
        )
      )
        .toExist()
        .expect(inStatus("request-card-go-blocked"))
        .toExist()
        .expect(inBody("request-card-go-blocked"))
        .toBeAbsent();
      assert.lengthOf(s.pending, 0);
    });
  });

  it("keeps the undo bar and a failed answer out of the scrolling body", () => {
    const opened = inUndoWindow(doc(oneQuestion));

    assert.isTrue(Option.isSome(opened.undo));
    cardScene(opened, (s) => {
      s.expect(inStatus("request-card-undo"))
        .toExist()
        .expect(inBody("request-card-undo"))
        .toBeAbsent();
    });

    const failed = run(
      showing(doc(approval)),
      Message.ClickedAccept({ approvalId: aId, decision: "accept" }),
      Message.FailedRespondToRequest({
        approvalId: aId,
        message: "The answer did not reach Cairn. Try again.",
      })
    ).model;

    cardScene(failed, (s) => {
      expectContains(
        s,
        inStatus("request-card-failure"),
        "The answer did not reach Cairn."
      );
      s.expect(inBody("request-card-failure")).toBeAbsent().expectNone();
    });
  });

  it("keeps why Go waits on the budget out of the scrolling body", () => {
    const bId = ApprovalId.make("b-1");

    const typed = run(
      showing(doc(brief)),
      Message.ClickedChangeBudget({ approvalId: bId }),
      Message.ChangedBudgetDollars({ approvalId: bId, value: "abc" })
    ).model;

    cardScene(typed, (s: CardScene) => {
      expectContains(
        s,
        inStatus("request-card-budget-blocked"),
        "Dollars must be an amount above zero"
      );
      s.expect(inBody("request-card-budget-blocked")).toBeAbsent();
      expectDisabled(s, button("Go"));
      assert.lengthOf(s.pending, 0);
    });
  });

  it("draws no status area when there is nothing to say", () => {
    cardScene(showing(doc(approval)), (s) => {
      s.expect(card)
        .toExist()
        .expect(Locator.testId("request-card-status"))
        .toBeAbsent();
      assert.lengthOf(s.pending, 0);
    });
  });
});

const multiQuestion = record({
  ...questionFields,
  payload: {
    type: "questions",
    questions: [
      {
        header: "Checks",
        question: "Which checks should run?",
        options: [option("lint"), option("test")],
        multiSelect: true,
        allowCustomAnswer: false,
      },
    ],
  },
});

/** The mark (`radio` or `check`) of the option at `index`, picked or not. */
const markOf = (index: number, mark: "radio" | "check", picked: boolean) =>
  Locator.inside(
    optionAt(index),
    Locator.and(
      Locator.attr("data-option-mark", mark),
      Locator.attr("data-picked", String(picked))
    )
  );

describe("the card's options, marked as choices (U-17)", () => {
  it("leads a one-answer question's options with a radio, filled once picked", () => {
    cardScene(showing(doc(question)), (s) => {
      s.expect(markOf(1, "radio", false))
        .toExist()
        .click(optionAt(1))
        .expect(markOf(1, "radio", true))
        .toExist()
        .expect(markOf(2, "radio", false))
        .toExist()
        .resolve(
          WaitToAdvance.make({ approvalId: qId, index: 0, timer: 1 }),
          Message.CompletedWaitToAdvance({
            approvalId: qId,
            index: 0,
            timer: 1,
          })
        );
      assert.lengthOf(s.pending, 0);
    });
  });

  it("leads a question of several answers' options with a check box", () => {
    cardScene(showing(doc(multiQuestion)), (s) => {
      s.click(optionAt(2))
        .expect(markOf(1, "check", false))
        .toExist()
        .expect(markOf(2, "check", true))
        .toExist();
      // Several answers: a pick toggles and waits for Send, with no pause to advance.;
      assert.lengthOf(s.pending, 0);
    });
  });
});
