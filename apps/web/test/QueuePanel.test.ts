import { RequestId } from "@cairn/domain/Ports";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Queue, Redacted } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Dismissal } from "effect/ui/kit";
import { Locator } from "effect/ui/testing";

import {
  FocusDraft,
  moveTargetsOf,
  QueuePanelEvents,
  QueuePanelMessage,
  QueuePanelNoDeps,
} from "../src/features/thread/QueuePanel.ts";
import type {
  QueuePanelProps,
  QueuePanelRow,
} from "../src/features/thread/QueuePanel.ts";
import {
  ChangeQueuedMessage,
  ClearQueue,
  SubmitTurn,
} from "../src/queries/BrainCommands.ts";
import { BrainHttp, BrainRequestFailed } from "../src/queries/BrainHttp.ts";
import { MintId } from "../src/queries/ClientCommands.ts";
import type { Dial, SeenRequest } from "./FakeBrain.ts";
import { fakeBrainsLayer, jsonRoute, serverOf, urlOf } from "./FakeBrain.ts";
import { BRAIN_A, THREAD } from "./Fixtures.ts";

const WATER = "Water the beds";

const MULCH = "Mulch the paths";

const STAKE = "Stake the beans";

const LONG =
  "Read every file under the garden plan folder, then list the beds that need water this week, and say which ones can wait until the rain on Thursday";

const row = (
  submissionId: number,
  text: string,
  fields: Partial<QueuePanelRow> = {}
): QueuePanelRow => ({
  key: `request:msg-${String(submissionId)}`,
  requestId: Option.some(`msg-${String(submissionId)}`),
  submissionId: Option.some(submissionId),
  from: "user",
  steer: false,
  text,
  attachments: [],
  label: "Queued",
  pending: false,
  ...fields,
});

const panelProps = (
  rows: ReadonlyArray<QueuePanelRow>,
  held = false,
  phase: QueuePanelProps["phase"] = held ? "stopped" : "working"
): QueuePanelProps => ({
  brainId: BRAIN_A,
  threadId: THREAD,
  held,
  phase,
  rows,
  keys: "page",
});

const queuedRow = Locator.attr("data-slot", "queued-row");

const rowOf = (text: string) =>
  Locator.make(`queued row holding ${JSON.stringify(text)}`, (root) =>
    Locator.all(root, queuedRow).filter((node) =>
      Locator.textOf(node).includes(text)
    )
  );

const inRow = (text: string, name: string) =>
  Locator.inside(rowOf(text), HtmlLocator.role("button", { name }));

const button = (name: string) => HtmlLocator.role("button", { name });

const draft = Locator.attr("data-slot", "queued-draft");

const editForm = Locator.attr("data-slot", "queued-edit");

const queueError = Locator.attr("data-slot", "queue-error");

const SEND_OLDEST = {
  key: "Enter",
  code: "Enter",
  ctrl: true,
  shift: true,
};

const changeOf = (s: {
  readonly pending: ReadonlyArray<{
    readonly command: { readonly args: unknown };
  }>;
}) => s.pending[0]?.command.args;

const refused = (code: string, detail: string) =>
  new BrainRequestFailed({
    operation: "changeQueued",
    reason: "refused",
    status: Option.some(409),
    code: Option.some(code),
    detail: Option.some(detail),
  });

describe("the queue panel's actions", () => {
  it.effect(
    "offers Send now, Edit and Remove on each submitted row, Edit only on the user's own, and nothing on a row not sent yet",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(
          QueuePanelNoDeps,
          panelProps([
            row(4, WATER),
            row(5, MULCH, {
              from: "brain",
              key: "submission:5",
              requestId: Option.none(),
            }),
            row(6, STAKE, { steer: true, label: "Steering" }),
            row(7, LONG, {
              submissionId: Option.none(),
              pending: true,
              label: "Not sent yet",
            }),
          ])
        );

        s.expect(queuedRow)
          .toHaveCount(4)
          .expect(button("Send now"))
          .toHaveCount(2)
          .expect(inRow(STAKE, "Send now"))
          .toBeAbsent()
          .expect(button("Edit"))
          .toHaveCount(2)
          .expect(inRow(MULCH, "Edit"))
          .toBeAbsent()
          .expect(button("Remove from queue"))
          .toHaveCount(3)
          .expect(inRow(LONG, "Remove from queue"))
          .toBeAbsent()
          .expect(button("Move up"))
          .toBeAbsent();
      })
  );

  it.effect("sends each row action to its brain call", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        QueuePanelNoDeps,
        panelProps([row(4, WATER), row(5, MULCH), row(6, STAKE)])
      );
      const calls: Array<unknown> = [];

      s.click(inRow(MULCH, "Send now")).expectExact(ChangeQueuedMessage);
      calls.push(changeOf(s));
      s.resolve(ChangeQueuedMessage, { outcome: "steered" })
        .click(inRow(WATER, "Remove from queue"))
        .expectExact(ChangeQueuedMessage);
      calls.push(changeOf(s));
      s.emitted(QueuePanelEvents.Withdrew({ requestIds: ["msg-4"] }))
        .resolve(ChangeQueuedMessage, { outcome: "removed" })
        .click(inRow(STAKE, "Move up"))
        .expectExact(ChangeQueuedMessage);
      calls.push(changeOf(s));
      s.resolve(ChangeQueuedMessage, { outcome: "moved" })
        .click(inRow(MULCH, "Move down"))
        .expectExact(ChangeQueuedMessage);
      calls.push(changeOf(s));
      s.resolve(ChangeQueuedMessage, { outcome: "moved" });

      const target = { brainId: BRAIN_A, threadId: THREAD };

      assert.deepStrictEqual(calls, [
        { ...target, submissionId: 5, change: { action: "steer" } },
        { ...target, submissionId: 4, change: { action: "remove" } },
        {
          ...target,
          submissionId: 6,
          change: { action: "move", before: Option.some(5) },
        },
        {
          ...target,
          submissionId: 5,
          change: { action: "move", before: Option.none() },
        },
      ]);
    })
  );

  it.effect(
    "edits a queued message inline, keeps the draft when the brain refuses, and closes on save",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(
          QueuePanelNoDeps,
          panelProps([row(4, WATER), row(5, MULCH)])
        );

        s.click(inRow(MULCH, "Edit"))
          .expectMount(FocusDraft({ key: "request:msg-5" }))
          .expectMount(Dismissal.TrackDismissal({ reasons: ["escape-key"] }))
          .expect(draft)
          .toHaveValue(MULCH)
          .expect(queuedRow)
          .toHaveCount(2)
          .type(draft, "Mulch the paths with bark")
          .submit(editForm)
          .expectExact(ChangeQueuedMessage);

        const edit = changeOf(s);

        s.fail(
          ChangeQueuedMessage,
          refused(
            "queue_item_placed",
            "This message has already reached the model, so it can no longer be changed."
          )
        )
          .expect(queueError)
          .toHaveText(
            "This message has already reached the model, so it can no longer be changed."
          )
          .expect(draft)
          .toHaveValue("Mulch the paths with bark")
          .submit(editForm)
          .expectExact(ChangeQueuedMessage)
          .resolve(ChangeQueuedMessage, { outcome: "edited" })
          .expect(draft)
          .toBeAbsent()
          .expect(queueError)
          .toBeAbsent();

        assert.deepStrictEqual(edit, {
          brainId: BRAIN_A,
          threadId: THREAD,
          submissionId: 5,
          change: { action: "edit", text: "Mulch the paths with bark" },
        });
      })
  );

  it.effect(
    "saves an inline edit on Enter, keeps Shift+Enter for a new line, and cancels it on Escape",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(
          QueuePanelNoDeps,
          panelProps([row(4, WATER), row(5, MULCH)])
        );

        s.click(inRow(MULCH, "Edit"))
          .expectMount(FocusDraft({ key: "request:msg-5" }))
          .expectMount(Dismissal.TrackDismissal({ reasons: ["escape-key"] }))
          .type(draft, "Mulch the paths with bark")
          .keydown(draft, "Enter", { shift: true })
          .expectIgnored()
          .expect(draft)
          .toExist()
          .keydown(draft, "Enter")
          .expectExact(ChangeQueuedMessage);

        const saved = changeOf(s);

        s.resolve(ChangeQueuedMessage, { outcome: "edited" })
          .expect(draft)
          .toBeAbsent()
          .click(inRow(WATER, "Edit"))
          .expectMount(FocusDraft({ key: "request:msg-4" }))
          .expectMount(Dismissal.TrackDismissal({ reasons: ["escape-key"] }))
          .type(draft, "Water the beds at dusk")
          .mounted(Dismissal.TrackDismissal({ reasons: ["escape-key"] }), {
            reason: "escape-key",
            pointerType: "",
          })
          .expectNone()
          .expect(draft)
          .toBeAbsent()
          .expect(rowOf(WATER))
          .toExist();

        assert.deepStrictEqual(saved, {
          brainId: BRAIN_A,
          threadId: THREAD,
          submissionId: 5,
          change: { action: "edit", text: "Mulch the paths with bark" },
        });
      })
  );

  it.effect("shows a refusal's own words under the queue", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        QueuePanelNoDeps,
        panelProps([row(4, WATER)])
      );

      s.click(inRow(WATER, "Send now"))
        .expectExact(ChangeQueuedMessage)
        .fail(
          ChangeQueuedMessage,
          refused(
            "queue_item_gone",
            "This message has already left the queue, so nothing changed."
          )
        )
        .expect(queueError)
        .toHaveText(
          "This message has already left the queue, so nothing changed."
        )
        .expect(HtmlLocator.role("alert"))
        .toExist();
    })
  );

  it.effect(
    "sends the oldest follow-up now on Mod+Shift+Enter, passing over a steer",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(
          QueuePanelNoDeps,
          panelProps([
            row(4, WATER, { steer: true, label: "Steering" }),
            row(5, MULCH),
            row(6, STAKE),
          ])
        );

        s.fireDocument("keydown", SEND_OLDEST)
          .expectDefaultPrevented()
          .expectExact(ChangeQueuedMessage);

        const oldest = changeOf(s);

        s.resolve(ChangeQueuedMessage, { outcome: "steered" });

        assert.deepStrictEqual(oldest, {
          brainId: BRAIN_A,
          threadId: THREAD,
          submissionId: 5,
          change: { action: "steer" },
        });
      })
  );

  it.effect("leaves Mod+Shift+Enter alone while a row is being edited", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        QueuePanelNoDeps,
        panelProps([row(4, WATER)])
      );

      s.click(inRow(WATER, "Edit"))
        .expectMount(FocusDraft({ key: "request:msg-4" }))
        .expectMount(Dismissal.TrackDismissal({ reasons: ["escape-key"] }))
        .fireDocument("keydown", SEND_OLDEST)
        .expectIgnored();
    })
  );

  it.effect(
    "closes an edit whose row the run placed, says it left the queue, and frees Mod+Shift+Enter",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(
          QueuePanelNoDeps,
          panelProps([row(4, WATER), row(5, MULCH)])
        );

        s.click(inRow(WATER, "Edit"))
          .expectMount(FocusDraft({ key: "request:msg-4" }))
          .expectMount(Dismissal.TrackDismissal({ reasons: ["escape-key"] }))
          .type(draft, "Water the beds at dusk")
          .props(panelProps([row(5, MULCH)]));

        const left = s.subscriptions.filter((key) =>
          key.startsWith("edit-left-queue")
        );

        assert.strictEqual(left.length, 1);

        s.subscription(left[0] ?? "", QueuePanelMessage.EditLeftQueue())
          .expect(draft)
          .toBeAbsent()
          .expect(queueError)
          .toHaveText(
            "This message has already left the queue, so nothing changed."
          )
          .fireDocument("keydown", SEND_OLDEST)
          .expectExact(ChangeQueuedMessage);

        assert.deepStrictEqual(changeOf(s), {
          brainId: BRAIN_A,
          threadId: THREAD,
          submissionId: 5,
          change: { action: "steer" },
        });

        s.resolve(ChangeQueuedMessage, { outcome: "steered" });
      })
  );

  it.effect(
    "resumes a held queue with a continue, by button or by Mod+Shift+Enter, and removes it all",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(
          QueuePanelNoDeps,
          panelProps([row(4, WATER), row(5, MULCH)], true)
        );

        s.expect(Locator.attr("data-slot", "queue-heading"))
          .toHaveText("Held after Stop2")
          .expect(button("Send now"))
          .toBeAbsent()
          .click(button("Resume"))
          .expectExact(MintId)
          .resolve(MintId, "msg-resume")
          .expectExact(SubmitTurn);

        const resumed = changeOf(s);

        s.resolve(SubmitTurn, {
          accepted: true,
          requestId: RequestId.make("msg-resume"),
        })
          .fireDocument("keydown", SEND_OLDEST)
          .expectExact(MintId)
          .resolve(MintId, "msg-resume-key")
          .expectExact(SubmitTurn)
          .resolve(SubmitTurn, {
            accepted: true,
            requestId: RequestId.make("msg-resume-key"),
          })
          .click(button("Remove all"))
          .expectExact(ClearQueue);

        const cleared = changeOf(s);

        s.emitted(
          QueuePanelEvents.Withdrew({ requestIds: ["msg-4", "msg-5"] })
        ).resolve(ClearQueue, { removed: 2 });

        assert.deepStrictEqual(
          { resumed, cleared },
          {
            resumed: {
              brainId: BRAIN_A,
              threadId: THREAD,
              text: "",
              requestId: "msg-resume",
              continue: true,
            },
            cleared: { brainId: BRAIN_A, threadId: THREAD },
          }
        );
      })
  );
});

const hasClass = (token: string) =>
  new RegExp(`(^|\\s)${RegExp.escape(token)}(\\s|$)`, "u");

const rowTextLine = Locator.make("a queued row's text line", (root) =>
  Locator.elements(root).filter(
    (node) =>
      node.children?.some(
        (child) => child.attrs?.["data-slot"] === "queued-text"
      ) === true
  )
);

const sendNowWord = Locator.make("the Send now button's word", (root) =>
  Locator.all(
    root,
    Locator.inside(button("Send now"), Locator.tag("span"))
  ).filter((node) => Locator.textOf(node) === "Send now")
);

describe("the queue panel on a phone", () => {
  it.effect(
    "gives a row's text its own line so the actions wrap below it, and shows Send now as its icon",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(
          QueuePanelNoDeps,
          panelProps([row(4, LONG)])
        );

        s.expect(queuedRow)
          .toHaveAttribute("class", hasClass("flex-wrap"))
          .expect(rowTextLine)
          .toHaveAttribute("class", hasClass("max-sm:basis-full"))
          .expect(sendNowWord)
          .toHaveAttribute("class", hasClass("max-sm:hidden"))
          .expect(Locator.attr("data-slot", "queued-label"))
          .toHaveAttribute("class", hasClass("max-sm:ms-auto"));
      })
  );
});

describe("a held queue's heading", () => {
  it.effect("names a failed run, not a Stop, when the run failed", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        QueuePanelNoDeps,
        panelProps([row(4, WATER)], true, "failed")
      );

      s.expect(Locator.attr("data-slot", "queue-heading"))
        .toHaveText("Held after a failed run1")
        .expect(Locator.attr("aria-label", "Held after a failed run"))
        .toExist()
        .expect(Locator.text("Held after Stop", { exact: true }))
        .toBeAbsent();
    })
  );

  it.effect("draws nothing for an empty queue", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(QueuePanelNoDeps, panelProps([]));

      s.expect(Locator.attr("data-slot", "queue-panel")).toBeAbsent();
    })
  );
});

describe("moving a queued message", () => {
  it("moves only among the user's own rows at the end of the queue", () => {
    const rows = [
      row(4, WATER, { from: "brain", key: "submission:4" }),
      row(5, MULCH),
      row(6, STAKE),
      row(7, LONG),
    ];

    assert.deepStrictEqual(
      rows.map((shown) => moveTargetsOf(rows, shown.key)),
      [
        { up: Option.none(), down: Option.none() },
        { up: Option.none(), down: Option.some(Option.some("request:msg-7")) },
        {
          up: Option.some(Option.some("request:msg-5")),
          down: Option.some(Option.none()),
        },
        { up: Option.some(Option.some("request:msg-6")), down: Option.none() },
      ]
    );
  });

  it("leaves a message already sent as a steer where it is", () => {
    const rows = [
      row(4, WATER),
      row(5, MULCH, { steer: true, label: "Steering" }),
    ];

    assert.deepStrictEqual(moveTargetsOf(rows, "request:msg-5"), {
      up: Option.none(),
      down: Option.none(),
    });
  });
});

describe("the queue's brain calls", () => {
  it.effect(
    "post each change to the message's queue path and read a refusal's code and words",
    () =>
      Effect.gen(function* () {
        const attic = serverOf("attic.example.test", "Attic", "attic-token");
        const seen: Array<SeenRequest> = [];
        const dials = yield* Queue.unbounded<Dial>();
        const itemPath = `/api/threads/${THREAD}/queue/7`;
        const target = {
          baseUrl: urlOf("http://attic.example.test"),
          token: Option.some(Redacted.make("attic-token")),
        };

        attic.routes.push(
          jsonRoute(attic, "POST", itemPath, () => ({ outcome: "moved" })),
          jsonRoute(attic, "POST", `/api/threads/${THREAD}/queue`, () => ({
            removed: 3,
          })),
          jsonRoute(
            attic,
            "POST",
            `/api/threads/${THREAD}/queue/8`,
            () => ({
              code: "queue_item_placed",
              message:
                "This message has already reached the model, so it can no longer be changed.",
            }),
            409
          )
        );

        const answers = yield* Effect.gen(function* () {
          const http = yield* BrainHttp;
          const moved = yield* http.changeQueued(target, THREAD, 7, {
            action: "move",
            before: Option.none(),
          });
          const cleared = yield* http.clearQueue(target, THREAD);
          const placed = yield* Effect.flip(
            http.changeQueued(target, THREAD, 8, { action: "remove" })
          );

          return { moved, cleared, code: placed.code, detail: placed.detail };
        }).pipe(Effect.provide(fakeBrainsLayer([attic], seen, dials, false)));

        assert.deepStrictEqual(
          {
            answers,
            sent: seen.map((request) => [
              request.path,
              Option.getOrUndefined(request.body),
            ]),
          },
          {
            answers: {
              moved: { outcome: "moved" },
              cleared: { removed: 3 },
              code: Option.some("queue_item_placed"),
              detail: Option.some(
                "This message has already reached the model, so it can no longer be changed."
              ),
            },
            sent: [
              [itemPath, '{"action":"move","before":null}'],
              [`/api/threads/${THREAD}/queue`, '{"action":"remove_all"}'],
              [`/api/threads/${THREAD}/queue/8`, '{"action":"remove"}'],
            ],
          }
        );
      })
  );
});
