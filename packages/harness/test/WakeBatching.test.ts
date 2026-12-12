import { RunId } from "@cairn/domain/Ids";
import type { ThreadId } from "@cairn/domain/Ids";
import { HarnessNote } from "@cairn/domain/Ports";
import type { NoteDelivery } from "@cairn/domain/Ports";
import type {
  AssistantMessage,
  FauxResponseStep,
  Message,
} from "@earendil-works/pi-ai";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Predicate, Schema } from "effect";

import { NOTE_ENTRY_KIND } from "../src/transcript/TranscriptProjection.ts";
import {
  request,
  specOf,
  startKit,
  textTurn,
  thread,
  toolTurn,
} from "./PiTestKit.ts";
import { testLimit } from "./TestKit.ts";

const WAKE_LIMIT = testLimit(30_000);

const SPARE_TURNS = 4;

const settlement = (childThreadId: ThreadId, runId: string): HarnessNote => ({
  _tag: "Settlement",
  childThreadId,
  runId: RunId.make(runId),
  outcome: "completed",
  errorClass: Option.none(),
  check: Option.none(),
  title: Option.none(),
  workspace: Option.none(),
  summary: Option.none(),
  result: Option.none(),
  resultMissing: false,
  errorDetail: Option.none(),
  wakesPaused: false,
  parentStop: Option.none(),
});

const wakeOf = (
  threadId: ThreadId,
  childThreadId: ThreadId,
  runId: string
): NoteDelivery => ({
  threadId,
  requestId: request(`settle:${childThreadId}:${runId}`),
  note: settlement(childThreadId, runId),
  wake: true,
});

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
  rest: ReadonlyArray<AssistantMessage>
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

const decodeNote = Schema.decodeUnknownOption(HarnessNote);

const settlementEntries = (entries: ReadonlyArray<EntryRecord>) =>
  entries.flatMap((entry) =>
    entry.kind === NOTE_ENTRY_KIND
      ? Option.toArray(decodeNote(entry.data)).flatMap((note) =>
          note._tag === "Settlement"
            ? [
                {
                  childThreadId: note.childThreadId,
                  text: contextText(entry.model ?? []),
                },
              ]
            : []
        )
      : []
  );

const answersOf = (entries: ReadonlyArray<EntryRecord>) =>
  entries.flatMap((entry) =>
    entry.kind === "pi.assistant"
      ? (entry.model ?? []).flatMap((message) =>
          message.role === "assistant" && textOf(message) !== ""
            ? [textOf(message)]
            : []
        )
      : []
  );

describe("settlement wakes", () => {
  it.effect(
    "join the run an earlier settlement started while it takes a tool round, so three siblings take one run",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const parent = thread("thr_batch_idle");
        const children = [
          thread("thr_kid_a"),
          thread("thr_kid_b"),
          thread("thr_kid_c"),
        ];
        const model = heldModel(toolTurn([["no_such_tool", {}]]), [
          textTurn("All three read."),
        ]);

        yield* pi.createConversation(specOf(parent, kit.dir));
        kit.faux.setResponses(model.steps);

        const submitted = yield* Effect.forEach(children, (child) =>
          pi.deliverNote(wakeOf(parent, child, "run_1"))
        );

        model.release();

        const settled = yield* Effect.forEach(submitted, (id) =>
          pi.awaitSubmission(id)
        );

        yield* pi.waitForIdle(parent);

        const entries = yield* pi.readEntries(parent);
        const answered = settled.flatMap((record) =>
          Option.toArray(record).flatMap((found) =>
            found.status === "done" && found.answer !== undefined
              ? [found.answer]
              : []
          )
        );
        const lastRequest = contextText(model.requests.at(-1) ?? []);

        assert.deepStrictEqual(
          {
            requests: model.requests.length,
            answers: answersOf(entries),
            settledAs: settled.map((record) =>
              Option.map(record, (found) => found.status)
            ),
            oneAnswer: new Set(answered).size,
            notes: settlementEntries(entries).map((note) => note.childThreadId),
            seenTogether: children.every((child) =>
              lastRequest.includes(child)
            ),
          },
          {
            requests: 2,
            answers: ["All three read."],
            settledAs: [
              Option.some("done"),
              Option.some("done"),
              Option.some("done"),
            ],
            oneAnswer: 1,
            notes: [children[0], children[2], children[1]],
            seenTogether: true,
          }
        );
      }).pipe(Effect.scoped),
    WAKE_LIMIT
  );

  it.effect(
    "wait for a user's turn to end, then wake the parent once for every note queued behind it",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const parent = thread("thr_batch_user");
        const children = [thread("thr_kid_d"), thread("thr_kid_e")];
        const model = heldModel(textTurn("Hello back."), [
          textTurn("Both read."),
        ]);

        yield* pi.createConversation(specOf(parent, kit.dir));
        kit.faux.setResponses(model.steps);

        const turn = yield* pi.submitTurn({
          threadId: parent,
          requestId: request("req_user_turn"),
          kind: "follow_up",
          inputKind: "user",
          text: Option.some("hello"),
          attachments: [],
        });
        const submitted = yield* Effect.forEach(children, (child) =>
          pi.deliverNote(wakeOf(parent, child, "run_1"))
        );

        model.release();

        if (Option.isSome(turn.submissionId)) {
          yield* pi.awaitSubmission(turn.submissionId.value);
        }

        yield* Effect.forEach(submitted, (id) => pi.awaitSubmission(id));
        yield* pi.waitForIdle(parent);

        const entries = yield* pi.readEntries(parent);
        const userTurn = contextText(model.requests[0] ?? []);
        const woken = contextText(model.requests[1] ?? []);

        assert.deepStrictEqual(
          {
            requests: model.requests.length,
            answers: answersOf(entries),
            userTurnSawNotes: children.some((child) =>
              userTurn.includes(child)
            ),
            wokenSawBoth: children.every((child) => woken.includes(child)),
          },
          {
            requests: 2,
            answers: ["Hello back.", "Both read."],
            userTurnSawNotes: false,
            wokenSawBoth: true,
          }
        );
      }).pipe(Effect.scoped),
    WAKE_LIMIT
  );

  it.effect(
    "is withdrawn once the parent has read the run's result, and its note stays without a wake",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const parent = thread("thr_batch_read");
        const child = thread("thr_kid_f");
        const model = heldModel(textTurn("Hello back."), []);

        yield* pi.createConversation(specOf(parent, kit.dir));
        kit.faux.setResponses(model.steps);

        yield* pi.submitTurn({
          threadId: parent,
          requestId: request("req_user_read"),
          kind: "follow_up",
          inputKind: "user",
          text: Option.some("hello"),
          attachments: [],
        });

        const wake = yield* pi.deliverNote(wakeOf(parent, child, "run_7"));
        const otherRun = yield* pi.withdrawSettlementWake(
          parent,
          child,
          RunId.make("run_6")
        );
        const withdrawn = yield* pi.withdrawSettlementWake(
          parent,
          child,
          RunId.make("run_7")
        );
        const again = yield* pi.withdrawSettlementWake(
          parent,
          child,
          RunId.make("run_7")
        );

        model.release();

        const settled = yield* pi.awaitSubmission(wake);

        yield* pi.waitForIdle(parent);

        const entries = yield* pi.readEntries(parent);
        const notes = settlementEntries(entries);

        assert.deepStrictEqual(
          {
            otherRun,
            withdrawn,
            again,
            wake: Option.map(settled, (record) => record.status),
            requests: model.requests.length,
            answers: answersOf(entries),
            notes: notes.map((note) => note.childThreadId),
            saysRead: notes.every((note) =>
              note.text.includes("read this result with subagent_status")
            ),
            lastKind: Option.map(
              Option.fromUndefinedOr(entries.at(-1)),
              (entry) => entry.kind
            ),
          },
          {
            otherRun: false,
            withdrawn: true,
            again: false,
            wake: Option.some("unanswered"),
            requests: 1,
            answers: ["Hello back."],
            notes: [child],
            saysRead: true,
            lastKind: Option.some(NOTE_ENTRY_KIND),
          }
        );
      }).pipe(Effect.scoped),
    WAKE_LIMIT
  );
});
