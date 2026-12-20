import { RunId } from "@cairn/domain/Ids";
import type { ThreadId } from "@cairn/domain/Ids";
import type { HarnessNote, TurnInputKind } from "@cairn/domain/Ports";
import type {
  AssistantMessage,
  FauxResponseStep,
  Message,
} from "@earendil-works/pi-ai";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Predicate, Stream } from "effect";

import { WITHDRAWN_WAKE_TEXT } from "../src/pi/InboxQueue.ts";
import type { PiHarness } from "../src/pi/PiHarness.ts";
import { piSubmissionId } from "../src/pi/PiIds.ts";
import type { QueuedRow } from "../src/transcript/TranscriptQueue.ts";
import {
  request,
  specOf,
  startKit,
  textTurn,
  thread,
  toolTurn,
} from "./PiTestKit.ts";
import { testLimit } from "./TestKit.ts";

const QUEUE_LIMIT = testLimit(30_000);

const SPARE_TURNS = 6;

const textOf = (message: Message): string => {
  if (message.role === "system") {
    return "";
  }

  if (Predicate.isString(message.content)) {
    return message.content;
  }

  return message.content
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n");
};

const contextText = (messages: ReadonlyArray<Message>): string =>
  messages.map(textOf).join("\n");

interface HeldModel {
  readonly requests: Array<ReadonlyArray<Message>>;
  readonly release: () => void;
  readonly steps: Array<FauxResponseStep>;
}

const heldModel = (
  first: AssistantMessage,
  rest: ReadonlyArray<AssistantMessage> = []
): HeldModel => {
  const gate = Promise.withResolvers<undefined>();
  const requests: Array<ReadonlyArray<Message>> = [];
  const record =
    (answer: AssistantMessage, held: boolean): FauxResponseStep =>
    async (context) => {
      requests.push([...context.messages]);

      if (held) {
        await gate.promise;
      }

      return answer;
    };

  return {
    requests,
    release: () => {
      gate.resolve(undefined);
    },
    steps: [
      record(first, true),
      ...rest.map((answer) => record(answer, false)),
      ...Array.from({ length: SPARE_TURNS }, () =>
        record(textTurn("spare"), false)
      ),
    ],
  };
};

const send = (
  pi: PiHarness["Service"],
  threadId: ThreadId,
  requestId: string,
  text: string,
  inputKind: TurnInputKind = "user"
) =>
  Effect.map(
    pi.submitTurn({
      threadId,
      requestId: request(requestId),
      kind: "follow_up",
      inputKind,
      text: Option.some(text),
      attachments: [],
    }),
    (submitted) => Option.getOrThrow(submitted.submissionId)
  );

const inputTexts = (entries: ReadonlyArray<EntryRecord>) =>
  entries.flatMap((entry) =>
    entry.kind === "cairn.user" || entry.kind === "pi.user"
      ? [contextText(entry.model ?? [])]
      : []
  );

const noteTexts = (entries: ReadonlyArray<EntryRecord>) =>
  entries.flatMap((entry) =>
    entry.kind === "cairn.note" ? [contextText(entry.model ?? [])] : []
  );

const settlement = (childThreadId: ThreadId): HarnessNote => ({
  _tag: "Settlement",
  childThreadId,
  runId: RunId.make("run_1"),
  outcome: "completed",
  errorClass: Option.none(),
  handEnding: Option.none(),
  corrects: Option.none(),
  check: Option.none(),
  title: Option.none(),
  workspace: Option.none(),
  summary: Option.none(),
  result: Option.none(),
  resultMissing: false,
  changes: Option.none(),
  errorDetail: Option.none(),
  wakesPaused: false,
  parentStop: Option.none(),
});

const rowsOf = (rows: ReadonlyArray<QueuedRow>) =>
  rows.map((row) => ({
    from: row.from,
    mode: row.mode,
    text: row.text,
    requestId: row.requestId,
  }));

describe("queued inputs", () => {
  it.effect(
    "list in submission order, name the brain's inputs as from the brain, and stream as they change",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = thread("thr_queue_list");
        const model = heldModel(textTurn("First answer."));

        yield* pi.createConversation(specOf(threadId, kit.dir));
        kit.faux.setResponses(model.steps);
        yield* send(pi, threadId, "req_list_first", "first");
        yield* send(pi, threadId, "req_list_a", "follow-up a");
        yield* send(pi, threadId, "req_list_brief", "the brain says", "brain");
        yield* send(pi, threadId, "req_list_b", "follow-up b");

        const listed = yield* pi.listQueued(threadId);
        const streamed = yield* Effect.flatMap(pi.queueOf(threadId), (rows) =>
          Stream.runHead(rows)
        );
        const brainRow = Option.flatMap(
          Option.fromUndefinedOr(listed.find((row) => row.from === "brain")),
          (row) => piSubmissionId(row.submissionId)
        );
        const withdrawn = yield* pi.withdrawQueued(
          threadId,
          Option.getOrThrow(brainRow)
        );

        model.release();
        yield* pi.waitForIdle(threadId);

        assert.deepStrictEqual(rowsOf(listed), [
          {
            from: "user",
            mode: "followUp",
            text: "follow-up a",
            requestId: Option.some("req_list_a"),
          },
          {
            from: "brain",
            mode: "followUp",
            text: "the brain says",
            requestId: Option.none(),
          },
          {
            from: "user",
            mode: "followUp",
            text: "follow-up b",
            requestId: Option.some("req_list_b"),
          },
        ]);
        assert.deepStrictEqual(
          Option.map(streamed, (state) =>
            rowsOf(state.items).map((row) => row.text)
          ),
          Option.some(["follow-up a", "the brain says", "follow-up b"])
        );
        assert.deepStrictEqual(
          {
            withdrawn,
            left: yield* pi.listQueued(threadId),
            inputs: inputTexts(yield* pi.readEntries(threadId)),
          },
          {
            withdrawn: "aborted",
            left: [],
            inputs: ["first", "follow-up a", "follow-up b"],
          }
        );
      }).pipe(Effect.scoped),
    QUEUE_LIMIT
  );

  it.effect(
    "carry the request id of the user's message, and mark a steer as steered",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = thread("thr_queue_stamp");
        const model = heldModel(toolTurn([["no_such_tool", {}]]), [
          textTurn("Steered."),
        ]);

        yield* pi.createConversation(specOf(threadId, kit.dir));
        kit.faux.setResponses(model.steps);
        yield* send(pi, threadId, "req_stamp_first", "first");
        yield* pi.steer({
          threadId,
          requestId: request("req_stamp_steer"),
          text: "go left",
          attachments: [],
        });
        model.release();
        yield* pi.waitForIdle(threadId);

        const stamps = (yield* pi.readEntries(threadId)).flatMap((entry) =>
          entry.kind === "cairn.user" ? [entry.data] : []
        );

        assert.deepStrictEqual(stamps, [
          { from: "user", requestId: "req_stamp_first" },
          { from: "user", requestId: "req_stamp_steer", steered: true },
        ]);
      }).pipe(Effect.scoped),
    QUEUE_LIMIT
  );

  it.effect(
    "withdraw one so it never reaches the model, and report a placed input as already placed",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = thread("thr_queue_withdraw");
        const model = heldModel(textTurn("First answer."));

        yield* pi.createConversation(specOf(threadId, kit.dir));
        kit.faux.setResponses(model.steps);

        const first = yield* send(pi, threadId, "req_wd_first", "first");
        const dropped = yield* send(pi, threadId, "req_wd_a", "never sent");

        yield* send(pi, threadId, "req_wd_b", "kept");

        const withdrawn = yield* pi.withdrawQueued(threadId, dropped);
        const placed = yield* pi.withdrawQueued(threadId, first);
        const again = yield* pi.withdrawQueued(threadId, dropped);

        model.release();
        yield* pi.waitForIdle(threadId);

        const seen = model.requests.map(contextText).join("\n");

        assert.deepStrictEqual(
          {
            withdrawn,
            placed,
            again,
            reachedModel: seen.includes("never sent"),
            inputs: inputTexts(yield* pi.readEntries(threadId)),
          },
          {
            withdrawn: "aborted",
            placed: "already_placed",
            again: "settled",
            reachedModel: false,
            inputs: ["first", "kept"],
          }
        );
      }).pipe(Effect.scoped),
    QUEUE_LIMIT
  );

  it.effect(
    "withdraw only queued inputs, and land a withdrawn wake's note without waking the thread",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = thread("thr_queue_withdraw_wake");
        const model = heldModel(textTurn("First answer."));

        yield* pi.createConversation(specOf(threadId, kit.dir));
        kit.faux.setResponses(model.steps);
        yield* send(pi, threadId, "req_ww_first", "first");

        const wake = yield* pi.deliverNote({
          threadId,
          requestId: request("settle:kid_a:run_1"),
          note: settlement(thread("thr_kid_a")),
          wake: true,
        });
        const later = yield* pi.deliverNote({
          threadId,
          requestId: request("settle:kid_b:run_1"),
          note: settlement(thread("thr_kid_b")),
          wake: true,
        });
        const passive = yield* pi.deliverNote({
          threadId,
          requestId: request("settle:kid_c:run_1"),
          note: settlement(thread("thr_kid_c")),
          wake: false,
        });
        const laterWithdrawn = yield* pi.withdrawQueued(threadId, later);
        const passiveWithdrawn = yield* pi.withdrawQueued(threadId, passive);
        const wakeWithdrawn = yield* pi.withdrawQueued(threadId, wake);
        const queued = yield* pi.listQueued(threadId);

        model.release();
        yield* pi.waitForIdle(threadId);

        assert.deepStrictEqual(
          {
            laterWithdrawn,
            passiveWithdrawn,
            wakeWithdrawn,
            queued,
            requests: model.requests.length,
            notes: noteTexts(yield* pi.readEntries(threadId)).map((text) => ({
              kidA: text.includes("thr_kid_a"),
              kidB: text.includes("thr_kid_b"),
              kidC: text.includes("thr_kid_c"),
              saysWithdrawn: text.includes(WITHDRAWN_WAKE_TEXT),
            })),
          },
          {
            laterWithdrawn: "aborted",
            passiveWithdrawn: "not_found",
            wakeWithdrawn: "aborted",
            queued: [],
            requests: 1,
            notes: [
              { kidA: false, kidB: false, kidC: true, saysWithdrawn: false },
              { kidA: false, kidB: true, kidC: false, saysWithdrawn: true },
              { kidA: true, kidB: false, kidC: false, saysWithdrawn: true },
            ],
          }
        );
      }).pipe(Effect.scoped),
    QUEUE_LIMIT
  );

  it.effect(
    "refuse to edit the brain's input or empty a message, and report a move that changes nothing or names no queued target",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = thread("thr_queue_refusals");
        const model = heldModel(textTurn("First answer."));

        yield* pi.createConversation(specOf(threadId, kit.dir));
        kit.faux.setResponses(model.steps);

        const first = yield* send(pi, threadId, "req_rf_first", "first");
        const a = yield* send(pi, threadId, "req_rf_a", "a");
        const brain = yield* send(pi, threadId, "req_rf_x", "brain", "brain");
        const b = yield* send(pi, threadId, "req_rf_b", "b");
        const outcomes = {
          editBrain: yield* pi.editQueued(threadId, brain, "changed"),
          editEmpty: yield* pi.editQueued(threadId, a, ""),
          moveInPlace: yield* pi.moveQueued(threadId, a, Option.some(brain)),
          movePastPlaced: yield* pi.moveQueued(threadId, b, Option.some(first)),
        };
        const rows = yield* pi.listQueued(threadId);

        model.release();
        yield* pi.waitForIdle(threadId);

        assert.deepStrictEqual(
          { outcomes, order: rows.map((row) => row.text) },
          {
            outcomes: {
              editBrain: "not_user",
              editEmpty: "empty",
              moveInPlace: "unchanged",
              movePastPlaced: "target_not_queued",
            },
            order: ["a", "brain", "b"],
          }
        );
      }).pipe(Effect.scoped),
    QUEUE_LIMIT
  );

  it.effect(
    "promote a follow-up into the running turn at its next boundary, ahead of the one queued before it",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = thread("thr_queue_promote");
        const model = heldModel(toolTurn([["no_such_tool", {}]]), [
          textTurn("Read the steer."),
        ]);

        yield* pi.createConversation(specOf(threadId, kit.dir));
        kit.faux.setResponses(model.steps);
        yield* send(pi, threadId, "req_pr_first", "first");
        yield* send(pi, threadId, "req_pr_a", "waits its turn");

        const later = yield* send(pi, threadId, "req_pr_b", "steer me in");
        const promoted = yield* pi.promoteQueued(threadId, later);
        const rows = yield* pi.listQueued(threadId);

        model.release();
        yield* pi.waitForIdle(threadId);

        const afterTools = contextText(model.requests[1] ?? []);
        const steered = (yield* pi.readEntries(threadId)).find(
          (entry) =>
            entry.kind === "cairn.user" &&
            contextText(entry.model ?? []) === "steer me in"
        );

        assert.deepStrictEqual(
          {
            promoted,
            modes: rows.map((row) => row.mode),
            afterToolsSawSteer: afterTools.includes("steer me in"),
            afterToolsSawFollowUp: afterTools.includes("waits its turn"),
            steeredData: Predicate.isObject(steered?.data)
              ? steered.data.steered
              : undefined,
            inputs: inputTexts(yield* pi.readEntries(threadId)),
          },
          {
            promoted: "promoted",
            modes: ["followUp", "steer"],
            afterToolsSawSteer: true,
            afterToolsSawFollowUp: false,
            steeredData: true,
            inputs: ["first", "steer me in", "waits its turn"],
          }
        );
      }).pipe(Effect.scoped),
    QUEUE_LIMIT
  );

  it.effect(
    "edit and move change what each queued follow-up says and the order they are placed in",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = thread("thr_queue_edit_move");
        const model = heldModel(textTurn("First answer."));

        yield* pi.createConversation(specOf(threadId, kit.dir));
        kit.faux.setResponses(model.steps);
        yield* send(pi, threadId, "req_em_first", "first");

        const a = yield* send(pi, threadId, "req_em_a", "a as typed");

        yield* send(pi, threadId, "req_em_b", "b");

        const c = yield* send(pi, threadId, "req_em_c", "c");
        const edited = yield* pi.editQueued(threadId, a, "a as edited");
        const moved = yield* pi.moveQueued(threadId, c, Option.some(a));
        const rows = yield* pi.listQueued(threadId);

        model.release();
        yield* pi.waitForIdle(threadId);

        assert.deepStrictEqual(
          {
            edited,
            moved,
            queued: rowsOf(rows).map((row) => [row.text, row.requestId]),
            inputs: inputTexts(yield* pi.readEntries(threadId)),
          },
          {
            edited: "edited",
            moved: "moved",
            queued: [
              ["c", Option.some("req_em_c")],
              ["a as edited", Option.some("req_em_a")],
              ["b", Option.some("req_em_b")],
            ],
            inputs: ["first", "c", "a as edited", "b"],
          }
        );
      }).pipe(Effect.scoped),
    QUEUE_LIMIT
  );

  it.effect(
    "refuse a move whose rebuilt tail would hold the brain's input, and move freely behind it",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = thread("thr_queue_brain_tail");
        const model = heldModel(textTurn("First answer."));

        yield* pi.createConversation(specOf(threadId, kit.dir));
        kit.faux.setResponses(model.steps);
        yield* send(pi, threadId, "req_bt_first", "first");

        const a = yield* send(pi, threadId, "req_bt_a", "a");

        yield* send(pi, threadId, "req_bt_brief", "brain input", "brain");

        const b = yield* send(pi, threadId, "req_bt_b", "b");
        const c = yield* send(pi, threadId, "req_bt_c", "c");
        const refused = yield* pi.moveQueued(threadId, b, Option.some(a));
        const behind = yield* pi.moveQueued(threadId, c, Option.some(b));
        const rows = yield* pi.listQueued(threadId);
        const movedC = rows.find((row) => row.text === "c");

        model.release();
        yield* pi.waitForIdle(threadId);

        assert.deepStrictEqual(
          {
            refused,
            behind,
            order: rows.map((row) => row.text),
            movedGotNewId: movedC !== undefined && movedC.submissionId !== c,
            inputs: inputTexts(yield* pi.readEntries(threadId)),
          },
          {
            refused: "brain_in_tail",
            behind: "moved",
            order: ["a", "brain input", "c", "b"],
            movedGotNewId: true,
            inputs: ["first", "a", "brain input", "c", "b"],
          }
        );
      }).pipe(Effect.scoped),
    QUEUE_LIMIT
  );
});
