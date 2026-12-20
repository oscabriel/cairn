import { execFileSync } from "node:child_process";
import {
  closeSync,
  constants,
  existsSync,
  openSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import path from "node:path";

import { RunId } from "@cairn/domain/Ids";
import type { ThreadId } from "@cairn/domain/Ids";
import { HarnessNote } from "@cairn/domain/Ports";
import type { NoteDelivery } from "@cairn/domain/Ports";
import { SUBAGENT_STATUS_TOOL } from "@cairn/domain/SubagentTools";
import { DEFAULT_PERMISSIONS } from "@cairn/domain/Types";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import type {
  AssistantMessage,
  FauxResponseStep,
  Message,
} from "@earendil-works/pi-ai";
import {
  defineExtension,
  defineTask,
  GenerationTask,
  hook,
  hookTask,
} from "@earendil-works/pi-durable";
import type { EntryRecord, JsonObject } from "@earendil-works/pi-durable";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Latch, Layer, Option, Predicate, Schema } from "effect";

import type { PiHarness } from "../src/pi/PiHarness.ts";
import { piSubmissionId } from "../src/pi/PiIds.ts";
import { READ_BEFORE_WAKE_TEXT } from "../src/pi/WakeBatching.ts";
import { BASH, READ_FILE } from "../src/tools/CodingTools.ts";
import {
  listText,
  SUBAGENT_TOOLS_EXTENSION,
  SubagentTools,
} from "../src/tools/SubagentTools.ts";
import { NOTE_ENTRY_KIND } from "../src/transcript/TranscriptProjection.ts";
import {
  listingSubagents,
  permissionsOf,
  request,
  settle,
  specOf,
  startKit,
  textTurn,
  thread,
  toolResultTexts,
  toolTurn,
} from "./PiTestKit.ts";
import { testLimit } from "./TestKit.ts";

const WAKE_LIMIT = testLimit(30_000);

const SPARE_TURNS = 4;

const NO_SUBAGENTS_TEXT = listText([]);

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

const messagesNaming = (
  messages: ReadonlyArray<Message>,
  marker: string
): number =>
  messages.filter((message) => textOf(message).includes(marker)).length;

const seenIn = (
  requests: ReadonlyArray<ReadonlyArray<Message>>,
  markers: ReadonlyArray<string>
): ReadonlyArray<ReadonlyArray<string>> =>
  requests.map((messages) =>
    markers.filter((marker) => contextText(messages).includes(marker))
  );

const EVIDENCE = "read-evidence";

const writeEvidence = (dir: string) =>
  Effect.sync(() => {
    writeFileSync(path.join(dir, "evidence.txt"), EVIDENCE);
  });

const PIPE = "pipe.txt";

const pipeIn = (dir: string) =>
  Effect.sync(() => {
    const fifo = path.join(dir, PIPE);

    execFileSync("mkfifo", [fifo]);

    return fifo;
  });

class NoReaderYet extends Schema.TaggedError<NoReaderYet>()(
  "NoReaderYet",
  {}
) {}

const WRITE_WITHOUT_WAITING = constants.O_WRONLY + constants.O_NONBLOCK;

const writerOf = (fifo: string) =>
  Effect.option(
    Effect.try({
      try: () => openSync(fifo, WRITE_WITHOUT_WAITING),
      catch: () => new NoReaderYet(),
    })
  );

const writeAndClose = (descriptor: number, text: string) =>
  Effect.sync(() => {
    writeSync(descriptor, text);
    closeSync(descriptor);
  });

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

const heldModel = (
  first: AssistantMessage,
  rest: ReadonlyArray<AssistantMessage>
): HeldModel => {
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

const submitUserTurn = (
  pi: PiHarness["Service"],
  threadId: ThreadId,
  requestId: string,
  text: string
) =>
  pi.submitTurn({
    threadId,
    requestId: request(requestId),
    kind: "follow_up",
    inputKind: "user",
    text: Option.some(text),
    attachments: [],
  });

const requestCount = (model: HeldModel, count: number) =>
  settle(
    Effect.sync(() => model.requests.length),
    (requests) => requests >= count
  );

const failedTurn = fauxAssistantMessage("", {
  stopReason: "error",
  errorMessage: "the provider refused",
});

const NO_RETRY = {
  retry: { enabled: false, maxRetries: 0, baseDelayMs: 0 },
};

const IMMEDIATE_RETRY = {
  retry: { enabled: true, maxRetries: 3, baseDelayMs: 0 },
};

const holdingAnswers = () => {
  const gate = Promise.withResolvers<undefined>();
  const holding = { started: false };
  const HoldAnswer = defineTask<JsonObject, { phase: "hold" }, null>({
    name: "test.hold-answer",
    version: 1,
    initial: () => ({ phase: "hold" }),
    phases: {
      hold: async (_task, runtime, context) => {
        holding.started = true;
        await gate.promise;
        await runtime.commit(
          () => ({
            status: "terminal",
            outcome: { status: "completed", result: null },
          }),
          context
        );
      },
    },
    abort: async (_task, runtime, context) => {
      await runtime.commit(
        () => ({ status: "terminal", outcome: { status: "aborted" } }),
        context
      );
    },
  });

  return {
    holding,
    release: () => {
      gate.resolve(undefined);
    },
    layer: Layer.succeed(
      SubagentTools,
      SubagentTools.of({
        extension: defineExtension({
          name: SUBAGENT_TOOLS_EXTENSION,
          tasks: [HoldAnswer],
          hooks: [
            hook(GenerationTask, {
              onYield: () => ({
                kind: "tasks" as const,
                tasks: [hookTask(HoldAnswer, {})],
              }),
            }),
          ],
        }),
      })
    ),
  };
};

const continuingAfter = (answerText: string, continuation: string) =>
  Layer.succeed(
    SubagentTools,
    SubagentTools.of({
      extension: defineExtension({
        name: SUBAGENT_TOOLS_EXTENSION,
        hooks: [
          hook(GenerationTask, {
            onYield: (answer) =>
              textOf(answer) === answerText
                ? { kind: "continue" as const, continue: continuation }
                : undefined,
          }),
        ],
      }),
    })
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
    "stay out of every request of a user's turn that reaches a tool round after they arrive, then wake the parent once with each",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const parent = thread("thr_batch_round");
        const children = [thread("thr_kid_g"), thread("thr_kid_h")];
        const model = heldModel(
          toolTurn([[READ_FILE, { path: "evidence.txt" }]]),
          [textTurn("Hello back."), textTurn("Both read.")]
        );

        yield* writeEvidence(kit.dir);
        yield* pi.createConversation(
          specOf(parent, kit.dir, DEFAULT_PERMISSIONS, "scratch")
        );
        kit.faux.setResponses(model.steps);

        const turn = yield* pi.submitTurn({
          threadId: parent,
          requestId: request("req_user_round"),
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

        assert.deepStrictEqual(
          {
            readResult: toolResultTexts(entries).some((text) =>
              text.includes(EVIDENCE)
            ),
            continuationRead: contextText(model.requests[1] ?? []).includes(
              EVIDENCE
            ),
            requests: model.requests.length,
            answers: answersOf(entries),
            notesSeen: seenIn(model.requests, children),
            wakeCopies: children.map((child) =>
              messagesNaming(model.requests[2] ?? [], child)
            ),
          },
          {
            readResult: true,
            continuationRead: true,
            requests: 3,
            answers: ["Hello back.", "Both read."],
            notesSeen: [[], [], children],
            wakeCopies: [1, 1],
          }
        );
      }).pipe(Effect.scoped),
    WAKE_LIMIT
  );

  it.effect(
    "stay out of every request of a user's turn when they arrive during its tool call, then wake the parent once with each",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const parent = thread("thr_batch_tool");
        const children = [thread("thr_kid_i"), thread("thr_kid_j")];
        const started = path.join(kit.dir, "tool-started");
        const gate = path.join(kit.dir, "tool-gate");
        const model = heldModel(
          toolTurn([
            [
              BASH,
              {
                command: `touch ${JSON.stringify(started)}; while [ ! -e ${JSON.stringify(gate)} ]; do sleep 0.05; done; echo tool-done`,
              },
            ],
          ]),
          [textTurn("Hello back."), textTurn("Both read.")]
        );

        yield* pi.createConversation(
          specOf(parent, kit.dir, permissionsOf("full-access"), "scratch")
        );
        kit.faux.setResponses(model.steps);
        model.release();

        const turn = yield* pi.submitTurn({
          threadId: parent,
          requestId: request("req_user_tool"),
          kind: "follow_up",
          inputKind: "user",
          text: Option.some("hello"),
          attachments: [],
        });

        yield* settle(
          Effect.sync(() => existsSync(started)),
          (found) => found
        );

        const submitted = yield* Effect.forEach(children, (child) =>
          pi.deliverNote(wakeOf(parent, child, "run_1"))
        );

        yield* Effect.sync(() => {
          writeFileSync(gate, "");
        });

        if (Option.isSome(turn.submissionId)) {
          yield* pi.awaitSubmission(turn.submissionId.value);
        }

        yield* Effect.forEach(submitted, (id) => pi.awaitSubmission(id));
        yield* pi.waitForIdle(parent);

        const entries = yield* pi.readEntries(parent);

        assert.deepStrictEqual(
          {
            toolRan: toolResultTexts(entries).some((text) =>
              text.includes("tool-done")
            ),
            requests: model.requests.length,
            answers: answersOf(entries),
            notesSeen: seenIn(model.requests, children),
            wakeCopies: children.map((child) =>
              messagesNaming(model.requests[2] ?? [], child)
            ),
          },
          {
            toolRan: true,
            requests: 3,
            answers: ["Hello back.", "Both read."],
            notesSeen: [[], [], children],
            wakeCopies: [1, 1],
          }
        );
      }).pipe(Effect.scoped),
    WAKE_LIMIT
  );

  it.effect(
    "stay out of every request of a read-only thread's turn, before its read and during it, then wake it once with each investigation's settlement",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const parent = thread("thr_batch_read_only");
        const before = thread("thr_look_before");
        const during = thread("thr_look_during");
        const fifo = yield* pipeIn(kit.dir);
        const model = heldModel(toolTurn([[READ_FILE, { path: PIPE }]]), [
          textTurn("Hello back."),
          textTurn("Both read."),
        ]);

        yield* pi.createConversation(
          specOf(parent, kit.dir, permissionsOf("read-only"), "scratch")
        );
        kit.faux.setResponses(model.steps);

        const turn = yield* submitUserTurn(
          pi,
          parent,
          "req_user_read_only",
          "hello"
        );

        yield* requestCount(model, 1);

        const early = yield* pi.deliverNote(wakeOf(parent, before, "run_1"));

        model.release();

        const writer = yield* settle(writerOf(fifo), Option.isSome);
        const late = yield* pi.deliverNote(wakeOf(parent, during, "run_1"));

        yield* writeAndClose(Option.getOrThrow(writer), EVIDENCE);
        yield* pi.awaitSubmission(Option.getOrThrow(turn.submissionId));
        yield* Effect.forEach([early, late], (id) => pi.awaitSubmission(id));
        yield* pi.waitForIdle(parent);

        const entries = yield* pi.readEntries(parent);

        assert.deepStrictEqual(
          {
            readResult: toolResultTexts(entries).some((text) =>
              text.includes(EVIDENCE)
            ),
            requests: model.requests.length,
            answers: answersOf(entries),
            notesSeen: seenIn(model.requests, [before, during]),
            wakeCopies: [before, during].map((child) =>
              messagesNaming(model.requests[2] ?? [], child)
            ),
          },
          {
            readResult: true,
            requests: 3,
            answers: ["Hello back.", "Both read."],
            notesSeen: [[], [], [before, during]],
            wakeCopies: [1, 1],
          }
        );
      }).pipe(Effect.scoped),
    WAKE_LIMIT
  );

  it.effect(
    "stay out of every request of a project thread's turn that reaches a tool round after they arrive, then wake it once with each",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit({
          subagents: listingSubagents(Effect.succeed([])),
        });
        const { pi } = yield* kit.current;
        const parent = thread("thr_batch_round_project");
        const children = [thread("thr_kid_gp"), thread("thr_kid_hp")];
        const model = heldModel(toolTurn([[SUBAGENT_STATUS_TOOL, {}]]), [
          textTurn("Hello back."),
          textTurn("Both read."),
        ]);

        yield* pi.createConversation(specOf(parent, kit.dir));
        kit.faux.setResponses(model.steps);

        const turn = yield* submitUserTurn(
          pi,
          parent,
          "req_user_round_project",
          "hello"
        );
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

        assert.deepStrictEqual(
          {
            statusRead: toolResultTexts(entries).some((text) =>
              text.includes(NO_SUBAGENTS_TEXT)
            ),
            requests: model.requests.length,
            answers: answersOf(entries),
            notesSeen: seenIn(model.requests, children),
            wakeCopies: children.map((child) =>
              messagesNaming(model.requests[2] ?? [], child)
            ),
          },
          {
            statusRead: true,
            requests: 3,
            answers: ["Hello back.", "Both read."],
            notesSeen: [[], [], children],
            wakeCopies: [1, 1],
          }
        );
      }).pipe(Effect.scoped),
    WAKE_LIMIT
  );

  it.effect(
    "stay out of every request of a project thread's turn when they arrive during its tool call, then wake it once with each",
    () =>
      Effect.gen(function* () {
        const started = yield* Latch.make(false);
        const gate = yield* Latch.make(false);
        const kit = yield* startKit({
          subagents: listingSubagents(
            started.open.pipe(Effect.andThen(gate.await), Effect.as([]))
          ),
        });
        const { pi } = yield* kit.current;
        const parent = thread("thr_batch_tool_project");
        const children = [thread("thr_kid_ip"), thread("thr_kid_jp")];
        const model = heldModel(toolTurn([[SUBAGENT_STATUS_TOOL, {}]]), [
          textTurn("Hello back."),
          textTurn("Both read."),
        ]);

        yield* pi.createConversation(specOf(parent, kit.dir));
        kit.faux.setResponses(model.steps);
        model.release();

        const turn = yield* submitUserTurn(
          pi,
          parent,
          "req_user_tool_project",
          "hello"
        );

        yield* started.await;

        const submitted = yield* Effect.forEach(children, (child) =>
          pi.deliverNote(wakeOf(parent, child, "run_1"))
        );

        yield* gate.open;

        if (Option.isSome(turn.submissionId)) {
          yield* pi.awaitSubmission(turn.submissionId.value);
        }

        yield* Effect.forEach(submitted, (id) => pi.awaitSubmission(id));
        yield* pi.waitForIdle(parent);

        const entries = yield* pi.readEntries(parent);

        assert.deepStrictEqual(
          {
            statusRead: toolResultTexts(entries).some((text) =>
              text.includes(NO_SUBAGENTS_TEXT)
            ),
            requests: model.requests.length,
            answers: answersOf(entries),
            notesSeen: seenIn(model.requests, children),
            wakeCopies: children.map((child) =>
              messagesNaming(model.requests[2] ?? [], child)
            ),
          },
          {
            statusRead: true,
            requests: 3,
            answers: ["Hello back.", "Both read."],
            notesSeen: [[], [], children],
            wakeCopies: [1, 1],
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

  it.effect(
    "let a user's follow-up queued before them run first without them, then wake the parent once with each",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const parent = thread("thr_batch_after_user");
        const children = [thread("thr_kid_m"), thread("thr_kid_n")];
        const model = heldModel(textTurn("Hello back."), [
          textTurn("Follow-up answered."),
          textTurn("Both read."),
        ]);

        yield* pi.createConversation(specOf(parent, kit.dir));
        kit.faux.setResponses(model.steps);
        yield* submitUserTurn(pi, parent, "req_first", "hello");
        yield* requestCount(model, 1);
        yield* submitUserTurn(pi, parent, "req_follow", "and one more thing");

        const submitted = yield* Effect.forEach(children, (child) =>
          pi.deliverNote(wakeOf(parent, child, "run_1"))
        );

        model.release();
        yield* Effect.forEach(submitted, (id) => pi.awaitSubmission(id));
        yield* pi.waitForIdle(parent);

        const entries = yield* pi.readEntries(parent);

        assert.deepStrictEqual(
          {
            requests: model.requests.length,
            answers: answersOf(entries),
            followUpRequest: contextText(model.requests[1] ?? []).includes(
              "and one more thing"
            ),
            notesSeen: seenIn(model.requests, children),
            wakeCopies: children.map((child) =>
              messagesNaming(model.requests[2] ?? [], child)
            ),
          },
          {
            requests: 3,
            answers: ["Hello back.", "Follow-up answered.", "Both read."],
            followUpRequest: true,
            notesSeen: [[], [], children],
            wakeCopies: [1, 1],
          }
        );
      }).pipe(Effect.scoped),
    WAKE_LIMIT
  );

  it.effect(
    "let a result the parent reads with subagent_status enter the user's turn, while an unread one waits for one wake after it",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const parent = thread("thr_batch_read_one");
        const [read, unread] = [thread("thr_kid_o"), thread("thr_kid_p")];
        const model = heldModel(
          toolTurn([[READ_FILE, { path: "evidence.txt" }]]),
          [textTurn("Hello back."), textTurn("Other read.")]
        );

        yield* writeEvidence(kit.dir);
        yield* pi.createConversation(specOf(parent, kit.dir));
        kit.faux.setResponses(model.steps);
        yield* submitUserTurn(pi, parent, "req_user_read_one", "hello");

        const submitted = yield* Effect.forEach([read, unread], (child) =>
          pi.deliverNote(wakeOf(parent, child, "run_1"))
        );
        const withdrawn = yield* pi.withdrawSettlementWake(
          parent,
          read,
          RunId.make("run_1")
        );

        model.release();
        yield* Effect.forEach(submitted, (id) => pi.awaitSubmission(id));
        yield* pi.waitForIdle(parent);

        const entries = yield* pi.readEntries(parent);

        assert.deepStrictEqual(
          {
            withdrawn,
            requests: model.requests.length,
            answers: answersOf(entries),
            notesSeen: seenIn(model.requests, [read, unread]),
            wakeCopies: [read, unread].map((child) =>
              messagesNaming(model.requests[2] ?? [], child)
            ),
            readSaysRead: settlementEntries(entries).some(
              (note) =>
                note.childThreadId === read &&
                note.text.includes(READ_BEFORE_WAKE_TEXT)
            ),
          },
          {
            withdrawn: true,
            requests: 3,
            answers: ["Hello back.", "Other read."],
            notesSeen: [[], [read], [read, unread]],
            wakeCopies: [1, 1],
            readSaysRead: true,
          }
        );
      }).pipe(Effect.scoped),
    WAKE_LIMIT
  );

  it.effect(
    "stay out of a user's turn that a brain restart cuts into, then wake the parent once with each",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit({ settings: IMMEDIATE_RETRY });
        const { pi } = yield* kit.current;
        const parent = thread("thr_batch_restart");
        const children = [thread("thr_kid_q"), thread("thr_kid_r")];
        const model = heldModel(textTurn("Cut off."), [
          toolTurn([[READ_FILE, { path: "evidence.txt" }]]),
          textTurn("Hello back."),
          textTurn("Both read."),
        ]);

        yield* writeEvidence(kit.dir);
        yield* pi.createConversation(
          specOf(parent, kit.dir, DEFAULT_PERMISSIONS, "scratch")
        );
        kit.faux.setResponses(model.steps);
        yield* submitUserTurn(pi, parent, "req_user_restart", "hello");
        yield* requestCount(model, 1);
        yield* Effect.forEach(children, (child) =>
          pi.deliverNote(wakeOf(parent, child, "run_1"))
        );

        const reopened = yield* kit.crashAndReopen;

        yield* settle(reopened.pi.readEntries(parent), (found) =>
          answersOf(found).includes("Both read.")
        );
        yield* reopened.pi.waitForIdle(parent);

        const entries = yield* reopened.pi.readEntries(parent);

        assert.deepStrictEqual(
          {
            requests: model.requests.length,
            answers: answersOf(entries),
            notes: settlementEntries(entries).map((note) => note.childThreadId),
            continuationRead: contextText(model.requests[2] ?? []).includes(
              EVIDENCE
            ),
            notesSeen: seenIn(model.requests, children),
            wakeCopies: children.map((child) =>
              messagesNaming(model.requests[3] ?? [], child)
            ),
          },
          {
            requests: 4,
            answers: ["Hello back.", "Both read."],
            notes: [children[1], children[0]],
            continuationRead: true,
            notesSeen: [[], [], [], children],
            wakeCopies: [1, 1],
          }
        );
      }).pipe(Effect.scoped),
    WAKE_LIMIT
  );

  it.effect(
    "stay queued when a user's turn fails, then wake the parent once with each when the user's next message releases them",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit({ settings: NO_RETRY });
        const { pi } = yield* kit.current;
        const parent = thread("thr_batch_failed");
        const children = [thread("thr_kid_s"), thread("thr_kid_t")];
        const model = heldModel(failedTurn, [
          textTurn("Both read."),
          textTurn("Here again."),
        ]);

        yield* pi.createConversation(specOf(parent, kit.dir));
        kit.faux.setResponses(model.steps);

        const turn = yield* submitUserTurn(
          pi,
          parent,
          "req_user_fails",
          "hello"
        );

        yield* Effect.forEach(children, (child) =>
          pi.deliverNote(wakeOf(parent, child, "run_1"))
        );
        model.release();

        const failed = yield* pi.awaitSubmission(
          Option.getOrThrow(turn.submissionId)
        );

        yield* pi.waitForIdle(parent);

        const heldAfterFailure = (yield* pi.listQueued(parent)).map(
          (row) => row.from
        );
        const requestsAfterFailure = model.requests.length;

        yield* submitUserTurn(pi, parent, "req_user_again", "are you there?");
        yield* settle(pi.readEntries(parent), (found) =>
          answersOf(found).includes("Here again.")
        );
        yield* pi.waitForIdle(parent);

        const entries = yield* pi.readEntries(parent);
        const seenAfterFailure: ReadonlyArray<ReadonlyArray<string>> = [
          [],
          children,
          children,
        ];

        assert.deepStrictEqual(
          {
            failed: Option.map(failed, (record) => record.status),
            heldAfterFailure,
            requestsAfterFailure,
            requests: model.requests.length,
            answers: answersOf(entries),
            notesSeen: seenIn(model.requests, children),
            wakeCopies: children.map((child) =>
              messagesNaming(model.requests[1] ?? [], child)
            ),
            wakeSawMessage: contextText(model.requests[1] ?? []).includes(
              "are you there?"
            ),
          },
          {
            failed: Option.some("unanswered"),
            heldAfterFailure: ["note", "note"],
            requestsAfterFailure: 1,
            requests: 3,
            answers: ["Both read.", "Here again."],
            notesSeen: seenAfterFailure,
            wakeCopies: [1, 1],
            wakeSawMessage: false,
          }
        );
      }).pipe(Effect.scoped),
    WAKE_LIMIT
  );

  it.effect(
    "that arrive after a user's turn answered, while its run still ends, ride on one wake",
    () =>
      Effect.gen(function* () {
        const held = holdingAnswers();
        const kit = yield* startKit({ subagentTools: held.layer });
        const { pi } = yield* kit.current;
        const parent = thread("thr_batch_late");
        const children = [thread("thr_kid_u"), thread("thr_kid_v")];
        const model = heldModel(textTurn("Hello back."), [
          textTurn("Both read."),
        ]);

        yield* pi.createConversation(specOf(parent, kit.dir));
        kit.faux.setResponses(model.steps);
        model.release();

        const turn = yield* submitUserTurn(
          pi,
          parent,
          "req_user_late",
          "hello"
        );

        yield* settle(
          Effect.sync(() => held.holding.started),
          (started) => started
        );

        const submitted = yield* Effect.forEach(children, (child) =>
          pi.deliverNote(wakeOf(parent, child, "run_1"))
        );

        held.release();
        yield* pi.awaitSubmission(Option.getOrThrow(turn.submissionId));
        yield* Effect.forEach(submitted, (id) => pi.awaitSubmission(id));
        yield* pi.waitForIdle(parent);

        const entries = yield* pi.readEntries(parent);

        assert.deepStrictEqual(
          {
            requests: model.requests.length,
            answers: answersOf(entries),
            notesSeen: seenIn(model.requests, children),
            wakeCopies: children.map((child) =>
              messagesNaming(model.requests[1] ?? [], child)
            ),
          },
          {
            requests: 2,
            answers: ["Hello back.", "Both read."],
            notesSeen: [[], children],
            wakeCopies: [1, 1],
          }
        );
      }).pipe(Effect.scoped),
    WAKE_LIMIT
  );

  it.effect(
    "that arrive after a user's turn answered, while a user's follow-up leads the queue, stay out of that follow-up's turn and then wake the parent once with each",
    () =>
      Effect.gen(function* () {
        const held = holdingAnswers();
        const kit = yield* startKit({ subagentTools: held.layer });
        const { pi } = yield* kit.current;
        const parent = thread("thr_batch_late_behind_user");
        const [early, late] = [thread("thr_kid_af"), thread("thr_kid_ag")];
        const followUp = "and one more thing";
        const model = heldModel(textTurn("Hello back."), [
          textTurn("Follow-up answered."),
          textTurn("Both read."),
        ]);

        yield* pi.createConversation(specOf(parent, kit.dir));
        kit.faux.setResponses(model.steps);
        yield* submitUserTurn(pi, parent, "req_first_behind", "hello");
        yield* requestCount(model, 1);

        const queued = yield* submitUserTurn(
          pi,
          parent,
          "req_follow_behind",
          followUp
        );
        const earlyWake = yield* pi.deliverNote(wakeOf(parent, early, "run_1"));

        model.release();
        yield* settle(
          Effect.sync(() => held.holding.started),
          (started) => started
        );

        const lateWake = yield* pi.deliverNote(wakeOf(parent, late, "run_1"));

        held.release();
        yield* pi.awaitSubmission(Option.getOrThrow(queued.submissionId));
        yield* Effect.forEach([earlyWake, lateWake], (id) =>
          pi.awaitSubmission(id)
        );
        yield* pi.waitForIdle(parent);

        const entries = yield* pi.readEntries(parent);

        assert.deepStrictEqual(
          {
            requests: model.requests.length,
            answers: answersOf(entries),
            seen: seenIn(model.requests, [early, late, followUp]),
            wakeCopies: [early, late].map((child) =>
              messagesNaming(model.requests[2] ?? [], child)
            ),
          },
          {
            requests: 3,
            answers: ["Hello back.", "Follow-up answered.", "Both read."],
            seen: [[], [followUp], [early, late, followUp]],
            wakeCopies: [1, 1],
          }
        );
      }).pipe(Effect.scoped),
    WAKE_LIMIT
  );

  it.effect(
    "stay withdrawable inputs when a Continue is refused while a user's turn ends",
    () =>
      Effect.gen(function* () {
        const held = holdingAnswers();
        const kit = yield* startKit({ subagentTools: held.layer });
        const { pi } = yield* kit.current;
        const parent = thread("thr_batch_busy_continue");
        const [early, late] = [thread("thr_kid_ah"), thread("thr_kid_ai")];
        const model = heldModel(textTurn("Hello back."), [
          textTurn("Early read."),
        ]);

        yield* pi.createConversation(specOf(parent, kit.dir));
        kit.faux.setResponses(model.steps);
        yield* submitUserTurn(pi, parent, "req_first_busy", "hello");
        yield* requestCount(model, 1);

        const queued = yield* submitUserTurn(
          pi,
          parent,
          "req_follow_busy",
          "and one more thing"
        );
        const earlyWake = yield* pi.deliverNote(wakeOf(parent, early, "run_1"));
        const lateWake = yield* pi.deliverNote(wakeOf(parent, late, "run_1"));

        model.release();
        yield* settle(
          Effect.sync(() => held.holding.started),
          (started) => started
        );

        const followUpWithdrawn = yield* pi.withdrawQueued(
          parent,
          Option.getOrThrow(queued.submissionId)
        );
        const continued = yield* pi.submitTurn({
          threadId: parent,
          requestId: request("req_continue_busy"),
          kind: "follow_up",
          inputKind: "user",
          text: Option.none(),
          attachments: [],
        });
        const lateWithdrawn = yield* pi.withdrawQueued(parent, lateWake);

        held.release();
        yield* pi.awaitSubmission(earlyWake);
        yield* pi.waitForIdle(parent);

        assert.deepStrictEqual(
          {
            followUpWithdrawn,
            continued: Option.isNone(continued.submissionId),
            lateWithdrawn,
            requests: model.requests.length,
            answers: answersOf(yield* pi.readEntries(parent)),
            seen: seenIn(model.requests, [early, late]),
          },
          {
            followUpWithdrawn: "aborted",
            continued: true,
            lateWithdrawn: "aborted",
            requests: 2,
            answers: ["Hello back.", "Early read."],
            seen: [[], [early, late]],
          }
        );
      }).pipe(Effect.scoped),
    WAKE_LIMIT
  );

  it.effect(
    "leave a note that does not wake to enter a user's turn at its next tool round",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const parent = thread("thr_passive_round");
        const child = thread("thr_kid_w");
        const model = heldModel(
          toolTurn([[READ_FILE, { path: "evidence.txt" }]]),
          [textTurn("Hello back.")]
        );

        yield* writeEvidence(kit.dir);
        yield* pi.createConversation(specOf(parent, kit.dir));
        kit.faux.setResponses(model.steps);
        yield* submitUserTurn(pi, parent, "req_user_passive", "hello");
        yield* pi.deliverNote({
          ...wakeOf(parent, child, "run_1"),
          wake: false,
        });
        model.release();
        yield* pi.waitForIdle(parent);

        assert.deepStrictEqual(
          {
            requests: model.requests.length,
            answers: answersOf(yield* pi.readEntries(parent)),
            notesSeen: seenIn(model.requests, [child]),
          },
          {
            requests: 2,
            answers: ["Hello back."],
            notesSeen: [[], [child]],
          }
        );
      }).pipe(Effect.scoped),
    WAKE_LIMIT
  );

  it.effect(
    "stay out of a user's turn that the user steers after they arrive, while the steer joins it at once, then wake the parent once with each",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const parent = thread("thr_batch_steer");
        const children = [thread("thr_kid_x"), thread("thr_kid_y")];
        const steerText = "look at the parser instead";
        const model = heldModel(
          toolTurn([[READ_FILE, { path: "evidence.txt" }]]),
          [textTurn("Parser looked at."), textTurn("Both read.")]
        );

        yield* writeEvidence(kit.dir);
        yield* pi.createConversation(specOf(parent, kit.dir));
        kit.faux.setResponses(model.steps);
        yield* submitUserTurn(pi, parent, "req_user_steered", "hello");
        yield* requestCount(model, 1);

        const submitted = yield* Effect.forEach(children, (child) =>
          pi.deliverNote(wakeOf(parent, child, "run_1"))
        );
        const steered = yield* pi.steer({
          threadId: parent,
          requestId: request("req_user_steer"),
          text: steerText,
          attachments: [],
        });

        model.release();
        yield* pi.awaitSubmission(steered);
        yield* Effect.forEach(submitted, (id) => pi.awaitSubmission(id));
        yield* pi.waitForIdle(parent);

        const entries = yield* pi.readEntries(parent);

        assert.deepStrictEqual(
          {
            requests: model.requests.length,
            answers: answersOf(entries),
            seen: seenIn(model.requests, [...children, steerText]),
            wakeCopies: children.map((child) =>
              messagesNaming(model.requests[2] ?? [], child)
            ),
          },
          {
            requests: 3,
            answers: ["Parser looked at.", "Both read."],
            seen: [[], [steerText], [...children, steerText]],
            wakeCopies: [1, 1],
          }
        );
      }).pipe(Effect.scoped),
    WAKE_LIMIT
  );

  it.effect(
    "stay out of a user's turn when the user queues a follow-up after they arrive, then wake the parent once with each before that follow-up runs",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const parent = thread("thr_batch_before_user");
        const children = [thread("thr_kid_z"), thread("thr_kid_aa")];
        const followUp = "and one more thing";
        const model = heldModel(textTurn("Hello back."), [
          textTurn("Both read."),
          textTurn("Follow-up answered."),
        ]);

        yield* pi.createConversation(specOf(parent, kit.dir));
        kit.faux.setResponses(model.steps);
        yield* submitUserTurn(pi, parent, "req_first_late", "hello");
        yield* requestCount(model, 1);

        const submitted = yield* Effect.forEach(children, (child) =>
          pi.deliverNote(wakeOf(parent, child, "run_1"))
        );
        const queued = yield* submitUserTurn(
          pi,
          parent,
          "req_follow_late",
          followUp
        );

        model.release();
        yield* pi.awaitSubmission(Option.getOrThrow(queued.submissionId));
        yield* Effect.forEach(submitted, (id) => pi.awaitSubmission(id));
        yield* pi.waitForIdle(parent);

        const entries = yield* pi.readEntries(parent);

        assert.deepStrictEqual(
          {
            requests: model.requests.length,
            answers: answersOf(entries),
            seen: seenIn(model.requests, [...children, followUp]),
            wakeCopies: children.map((child) =>
              messagesNaming(model.requests[1] ?? [], child)
            ),
          },
          {
            requests: 3,
            answers: ["Hello back.", "Both read.", "Follow-up answered."],
            seen: [[], children, [...children, followUp]],
            wakeCopies: [1, 1],
          }
        );
      }).pipe(Effect.scoped),
    WAKE_LIMIT
  );

  it.effect(
    "ride on one wake after a user's turn even when another extension answers its yield with a continuation",
    () =>
      Effect.gen(function* () {
        const nudge = "keep going on the plan";
        const kit = yield* startKit({
          subagentTools: continuingAfter("Hello back.", nudge),
        });
        const { pi } = yield* kit.current;
        const parent = thread("thr_batch_nudged");
        const children = [thread("thr_kid_ab"), thread("thr_kid_ac")];
        const model = heldModel(textTurn("Hello back."), [
          textTurn("Both read."),
        ]);

        yield* pi.createConversation(specOf(parent, kit.dir));
        kit.faux.setResponses(model.steps);
        yield* submitUserTurn(pi, parent, "req_user_nudged", "hello");
        yield* requestCount(model, 1);

        const submitted = yield* Effect.forEach(children, (child) =>
          pi.deliverNote(wakeOf(parent, child, "run_1"))
        );

        model.release();
        yield* Effect.forEach(submitted, (id) => pi.awaitSubmission(id));
        yield* pi.waitForIdle(parent);

        const entries = yield* pi.readEntries(parent);

        assert.deepStrictEqual(
          {
            requests: model.requests.length,
            answers: answersOf(entries),
            seen: seenIn(model.requests, [...children, nudge]),
            wakeCopies: children.map((child) =>
              messagesNaming(model.requests[1] ?? [], child)
            ),
          },
          {
            requests: 2,
            answers: ["Hello back.", "Both read."],
            seen: [[], children],
            wakeCopies: [1, 1],
          }
        );
      }).pipe(Effect.scoped),
    WAKE_LIMIT
  );

  it.effect(
    "wake a thread whose turn failed before the parent's message that releases them, which then runs behind that wake",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit({ settings: NO_RETRY });
        const { pi } = yield* kit.current;
        const child = thread("thr_batch_brain_message");
        const kids = [thread("thr_kid_af"), thread("thr_kid_ag")];
        const message = "the parent asks again";
        const model = heldModel(failedTurn, [
          textTurn("Both read."),
          textTurn("Asked again."),
        ]);

        yield* pi.createConversation(specOf(child, kit.dir));
        kit.faux.setResponses(model.steps);

        const turn = yield* submitUserTurn(pi, child, "req_fails", "hello");

        yield* Effect.forEach(kids, (kid) =>
          pi.deliverNote(wakeOf(child, kid, "run_1"))
        );
        model.release();
        yield* pi.awaitSubmission(Option.getOrThrow(turn.submissionId));
        yield* pi.waitForIdle(child);

        const admitted = yield* pi.submitAsBrain({
          threadId: child,
          requestId: request("req_brain_message"),
          text: message,
          outputSchema: Option.none(),
          whenBusy: "queue",
        });

        yield* pi.waitForIdle(child);

        const seen: ReadonlyArray<ReadonlyArray<string>> = [
          kids,
          [...kids, message],
        ];

        assert.deepStrictEqual(
          {
            startsRun: Option.map(admitted, (found) => found.startsRun),
            answers: answersOf(yield* pi.readEntries(child)),
            seen: seenIn(model.requests.slice(1), [...kids, message]),
          },
          {
            startsRun: Option.some(true),
            answers: ["Both read.", "Asked again."],
            seen,
          }
        );
      }).pipe(Effect.scoped),
    WAKE_LIMIT
  );

  it.effect(
    "stay inputs of a failed turn's held queue when the brain's steer is refused, so withdrawing one leaves the other to wake the parent before the user's next message",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit({ settings: NO_RETRY });
        const { pi } = yield* kit.current;
        const parent = thread("thr_batch_refused");
        const [withdrawnKid, keptKid] = [
          thread("thr_kid_ad"),
          thread("thr_kid_ae"),
        ];
        const message = "are you there?";
        const model = heldModel(failedTurn, [
          textTurn("Other read."),
          textTurn("Here again."),
        ]);

        yield* pi.createConversation(specOf(parent, kit.dir));
        kit.faux.setResponses(model.steps);

        const turn = yield* submitUserTurn(
          pi,
          parent,
          "req_user_refused",
          "hello"
        );

        yield* Effect.forEach([withdrawnKid, keptKid], (child) =>
          pi.deliverNote(wakeOf(parent, child, "run_1"))
        );
        model.release();
        yield* pi.awaitSubmission(Option.getOrThrow(turn.submissionId));
        yield* pi.waitForIdle(parent);

        const refused = yield* pi.steerAsBrain({
          threadId: parent,
          requestId: request("req_brain_refused"),
          text: "the brain steers an idle thread",
        });
        const held = yield* pi.listQueued(parent);
        const withdrawn = yield* pi.withdrawQueued(
          parent,
          Option.getOrThrow(
            Option.flatMap(Option.fromUndefinedOr(held[0]), (row) =>
              piSubmissionId(row.submissionId)
            )
          )
        );
        const left = (yield* pi.listQueued(parent)).map((row) => row.from);

        yield* submitUserTurn(pi, parent, "req_user_after_refusal", message);
        yield* settle(pi.readEntries(parent), (found) =>
          answersOf(found).includes("Here again.")
        );
        yield* pi.waitForIdle(parent);

        assert.deepStrictEqual(
          {
            refused: Option.isNone(refused),
            held: held.map((row) => row.from),
            withdrawn,
            left,
            answers: answersOf(yield* pi.readEntries(parent)),
            seen: seenIn(model.requests.slice(1), [keptKid, message]),
          },
          {
            refused: true,
            held: ["note", "note"],
            withdrawn: "aborted",
            left: ["note"],
            answers: ["Other read.", "Here again."],
            seen: [[keptKid], [keptKid, message]],
          }
        );
      }).pipe(Effect.scoped),
    WAKE_LIMIT
  );
});
