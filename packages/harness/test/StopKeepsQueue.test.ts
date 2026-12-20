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
import { Effect, Option, Predicate } from "effect";

import { durable } from "../src/pi/Durable.ts";
import {
  settleStoppedQueue,
  STOPPED_BEFORE_WAKE_TEXT,
} from "../src/pi/InboxQueue.ts";
import type { PiHarness } from "../src/pi/PiHarness.ts";
import {
  request,
  settle,
  specOf,
  startKit,
  textTurn,
  thread,
} from "./PiTestKit.ts";
import { testLimit } from "./TestKit.ts";

const STOP_LIMIT = testLimit(30_000);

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

const abortOf = async (signal: AbortSignal | undefined): Promise<void> => {
  const aborted = Promise.withResolvers<undefined>();

  signal?.addEventListener("abort", () => {
    aborted.resolve(undefined);
  });

  await aborted.promise;
};

const heldModel = (first: AssistantMessage): HeldModel => {
  const gate = Promise.withResolvers<undefined>();
  const requests: Array<ReadonlyArray<Message>> = [];
  const record =
    (answer: AssistantMessage, held: boolean): FauxResponseStep =>
    async (context, options) => {
      requests.push([...context.messages]);

      if (held) {
        await Promise.race([gate.promise, abortOf(options?.signal)]);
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
      ...Array.from({ length: SPARE_TURNS }, (_, index) =>
        record(textTurn(`answer ${String(index + 2)}`), false)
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

const stop = (
  pi: PiHarness["Service"],
  model: HeldModel,
  threadId: ThreadId,
  keepQueue: boolean
) =>
  Effect.gen(function* () {
    yield* settle(
      Effect.sync(() => model.requests.length),
      (requests) => requests > 0
    );

    yield* pi.abortConversation(threadId, keepQueue);
    model.release();
  });

const inputTexts = (entries: ReadonlyArray<EntryRecord>) =>
  entries.flatMap((entry) =>
    entry.kind === "cairn.user" || entry.kind === "pi.user"
      ? [contextText(entry.model ?? [])]
      : []
  );

const statusOf = (
  pi: PiHarness["Service"],
  id: Parameters<PiHarness["Service"]["awaitSubmission"]>[0]
) =>
  Effect.map(pi.awaitSubmission(id), (record) =>
    Option.map(record, (found) => found.status)
  );

const settlement = (childThreadId: ThreadId, runId: string): HarnessNote => ({
  _tag: "Settlement",
  childThreadId,
  runId: RunId.make(runId),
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

const noteTexts = (entries: ReadonlyArray<EntryRecord>) =>
  entries.flatMap((entry) =>
    entry.kind === "cairn.note" ? [contextText(entry.model ?? [])] : []
  );

describe("a stopped thread's queue", () => {
  it.effect(
    "keeps the user's follow-ups held and withdraws the brain's input",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = thread("thr_stop_keeps");
        const model = heldModel(textTurn("First answer."));

        yield* pi.createConversation(specOf(threadId, kit.dir));
        kit.faux.setResponses(model.steps);
        yield* send(pi, threadId, "req_sk_first", "first");

        const a = yield* send(pi, threadId, "req_sk_a", "follow-up a");
        const brain = yield* send(pi, threadId, "req_sk_x", "brain", "brain");
        const b = yield* send(pi, threadId, "req_sk_b", "follow-up b");

        yield* stop(pi, model, threadId, true);

        const held = yield* pi.listQueued(threadId);
        const brainStatus = yield* statusOf(pi, brain);
        const requestsAfterStop = model.requests.length;

        yield* pi.waitForIdle(threadId);

        assert.deepStrictEqual(
          {
            held: held.map((row) => [row.submissionId, row.text]),
            brainStatus,
            requestsAfterStop,
          },
          {
            held: [
              [a, "follow-up a"],
              [b, "follow-up b"],
            ],
            brainStatus: Option.some("unanswered"),
            requestsAfterStop: 1,
          }
        );
      }).pipe(Effect.scoped),
    STOP_LIMIT
  );

  it.effect(
    "stays held through a scheduled prompt and a note, and the user's next message places it first, in order",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = thread("thr_stop_release");
        const child = thread("thr_stop_child");
        const model = heldModel(textTurn("First answer."));

        yield* pi.createConversation(specOf(threadId, kit.dir));
        kit.faux.setResponses(model.steps);
        yield* send(pi, threadId, "req_sr_first", "first");
        yield* send(pi, threadId, "req_sr_a", "follow-up a");
        yield* send(pi, threadId, "req_sr_b", "follow-up b");
        yield* stop(pi, model, threadId, true);

        const scheduled = yield* send(
          pi,
          threadId,
          "scheduled:task:1",
          "Scheduled task nightly: check the build",
          "scheduled"
        );

        yield* pi.deliverNote({
          threadId,
          requestId: request("settle:child:run_1"),
          note: settlement(child, "run_1"),
          wake: false,
        });
        yield* pi.deliverNote({
          threadId,
          requestId: request("settle:other:run_1"),
          note: settlement(thread("thr_stop_other"), "run_1"),
          wake: true,
        });
        yield* pi.waitForIdle(threadId);

        const whileHeld = {
          requests: model.requests.length,
          queued: (yield* pi.listQueued(threadId)).map((row) => [
            row.from,
            row.from === "note"
              ? row.text.includes("thr_stop_other")
              : row.text,
          ]),
          notes: noteTexts(yield* pi.readEntries(threadId)).length,
        };
        const released = yield* send(pi, threadId, "req_sr_m", "next message");

        yield* pi.awaitSubmission(released);
        yield* pi.waitForIdle(threadId);

        const entries = yield* pi.readEntries(threadId);

        assert.deepStrictEqual(
          {
            whileHeld,
            scheduledStatus: yield* statusOf(pi, scheduled),
            inputs: inputTexts(entries),
            left: yield* pi.listQueued(threadId),
          },
          {
            whileHeld: {
              requests: 1,
              queued: [
                ["user", "follow-up a"],
                ["user", "follow-up b"],
                ["brain", "Scheduled task nightly: check the build"],
                ["note", true],
              ],
              notes: 1,
            },
            scheduledStatus: Option.some("done"),
            inputs: [
              "first",
              "follow-up a",
              "follow-up b",
              "Scheduled task nightly: check the build",
              "next message",
            ],
            left: [],
          }
        );
      }).pipe(Effect.scoped),
    STOP_LIMIT
  );

  it.effect(
    "refuses to promote into a held queue, and is released by the brain's own input, which runs after it",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = thread("thr_stop_brain_release");
        const model = heldModel(textTurn("First answer."));

        yield* pi.createConversation(specOf(threadId, kit.dir));
        kit.faux.setResponses(model.steps);
        yield* send(pi, threadId, "req_sb_first", "first");

        const a = yield* send(pi, threadId, "req_sb_a", "follow-up a");

        yield* send(pi, threadId, "req_sb_b", "follow-up b");
        yield* stop(pi, model, threadId, true);
        yield* pi.waitForIdle(threadId);

        const promoted = yield* pi.promoteQueued(threadId, a);
        const brain = yield* send(
          pi,
          threadId,
          "req_sb_x",
          "the parent says",
          "brain"
        );

        yield* pi.awaitSubmission(brain);
        yield* pi.waitForIdle(threadId);

        assert.deepStrictEqual(
          {
            promoted,
            inputs: inputTexts(yield* pi.readEntries(threadId)),
            left: yield* pi.listQueued(threadId),
          },
          {
            promoted: "idle",
            inputs: ["first", "follow-up a", "follow-up b", "the parent says"],
            left: [],
          }
        );
      }).pipe(Effect.scoped),
    STOP_LIMIT
  );

  it.effect(
    "leaves a stop's notes queued for the boundary of a run that is live again when the queue is settled",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = thread("thr_stop_live_again");
        const model = heldModel(textTurn("First answer."));

        yield* pi.createConversation(specOf(threadId, kit.dir));
        kit.faux.setResponses(model.steps);
        yield* send(pi, threadId, "req_sl_first", "first");
        yield* pi.deliverNote({
          threadId,
          requestId: request("settle:kid_c:run_1"),
          note: settlement(thread("thr_kid_c"), "run_1"),
          wake: true,
        });
        yield* pi.deliverNote({
          threadId,
          requestId: request("settle:kid_d:run_1"),
          note: settlement(thread("thr_kid_d"), "run_1"),
          wake: true,
        });
        yield* settle(
          Effect.sync(() => model.requests.length),
          (requests) => requests > 0
        );

        const conversationId = yield* pi.conversationOf(threadId);
        const settled = yield* durable(
          "settle-stopped-queue",
          async (context) =>
            await pi.harness.commit(
              async (tx) =>
                await settleStoppedQueue(tx, conversationId, true, 0),
              context
            )
        );
        const notesWhileLive = noteTexts(yield* pi.readEntries(threadId));
        const queued = (yield* pi.listQueued(threadId)).map((row) => row.from);

        model.release();
        yield* pi.waitForIdle(threadId);

        assert.deepStrictEqual(
          { settled, notesWhileLive, queued },
          {
            settled: { kept: 2, withdrawn: 0, notes: 0 },
            notesWhileLive: [],
            queued: ["note", "note"],
          }
        );
      }).pipe(Effect.scoped),
    STOP_LIMIT
  );

  it.effect(
    "drops every queued input when the stop does not keep the queue",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = thread("thr_stop_drops");
        const model = heldModel(textTurn("First answer."));

        yield* pi.createConversation(specOf(threadId, kit.dir));
        kit.faux.setResponses(model.steps);
        yield* send(pi, threadId, "req_sd_first", "first");

        const a = yield* send(pi, threadId, "req_sd_a", "follow-up a");
        const b = yield* send(pi, threadId, "req_sd_b", "follow-up b");

        yield* stop(pi, model, threadId, false);

        assert.deepStrictEqual(yield* pi.listQueued(threadId), []);
        assert.deepStrictEqual(
          [yield* statusOf(pi, a), yield* statusOf(pi, b)],
          [Option.some("unanswered"), Option.some("unanswered")]
        );
      }).pipe(Effect.scoped),
    STOP_LIMIT
  );

  it.effect(
    "lands a queued settlement wake and the note riding on it as notes that did not wake the thread",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = thread("thr_stop_wakes");
        const model = heldModel(textTurn("First answer."));

        yield* pi.createConversation(specOf(threadId, kit.dir));
        kit.faux.setResponses(model.steps);
        yield* send(pi, threadId, "req_sw_first", "first");

        const wake = yield* pi.deliverNote({
          threadId,
          requestId: request("settle:kid_a:run_1"),
          note: settlement(thread("thr_kid_a"), "run_1"),
          wake: true,
        });

        yield* pi.deliverNote({
          threadId,
          requestId: request("settle:kid_b:run_1"),
          note: settlement(thread("thr_kid_b"), "run_1"),
          wake: true,
        });
        yield* stop(pi, model, threadId, true);
        yield* pi.waitForIdle(threadId);

        assert.deepStrictEqual(yield* pi.listQueued(threadId), []);

        const notes = noteTexts(yield* pi.readEntries(threadId));

        assert.deepStrictEqual(
          {
            wake: yield* statusOf(pi, wake),
            requests: model.requests.length,
            queued: yield* pi.listQueued(threadId),
            notes: notes.map((text) => ({
              kidA: text.includes("thr_kid_a"),
              kidB: text.includes("thr_kid_b"),
              saysStopped: text.includes(STOPPED_BEFORE_WAKE_TEXT),
            })),
          },
          {
            wake: Option.some("unanswered"),
            requests: 1,
            queued: [],
            notes: [
              { kidA: true, kidB: false, saysStopped: true },
              { kidA: false, kidB: true, saysStopped: false },
            ],
          }
        );
      }).pipe(Effect.scoped),
    STOP_LIMIT
  );

  it.effect(
    "wakes the thread once for two settlements queued behind a held queue, after Resume answers the held follow-up",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = thread("thr_stop_held_wakes");
        const children = [thread("thr_kid_e"), thread("thr_kid_f")];
        const model = heldModel(textTurn("First answer."));

        yield* pi.createConversation(specOf(threadId, kit.dir));
        kit.faux.setResponses(model.steps);
        yield* send(pi, threadId, "req_hw_first", "first");
        yield* send(pi, threadId, "req_hw_a", "follow-up a");
        yield* stop(pi, model, threadId, true);
        yield* Effect.forEach(children, (child) =>
          pi.deliverNote({
            threadId,
            requestId: request(`settle:${child}:run_1`),
            note: settlement(child, "run_1"),
            wake: true,
          })
        );

        const held = (yield* pi.listQueued(threadId)).map((row) => row.from);

        yield* pi.submitTurn({
          threadId,
          requestId: request("req_hw_resume"),
          kind: "follow_up",
          inputKind: "user",
          text: Option.none(),
          attachments: [],
        });
        yield* settle(
          Effect.sync(() => model.requests.length),
          (requests) => requests >= 3
        );
        yield* pi.waitForIdle(threadId);

        const seen = model.requests.map((messages) =>
          children.filter((child) => contextText(messages).includes(child))
        );

        assert.deepStrictEqual(
          {
            held,
            requests: model.requests.length,
            resumedFollowUp: contextText(model.requests[1] ?? []).includes(
              "follow-up a"
            ),
            seen,
            wakeCopies: children.map(
              (child) =>
                (model.requests[2] ?? []).filter((message) =>
                  textOf(message).includes(child)
                ).length
            ),
            queued: yield* pi.listQueued(threadId),
          },
          {
            held: ["user", "note", "note"],
            requests: 3,
            resumedFollowUp: true,
            seen: [[], [], children],
            wakeCopies: [1, 1],
            queued: [],
          }
        );
      }).pipe(Effect.scoped),
    STOP_LIMIT
  );
});
