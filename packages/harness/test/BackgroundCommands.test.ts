import { spawn } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import type { ThreadId } from "@cairn/domain/Ids";
import { HarnessNote } from "@cairn/domain/Ports";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type {
  AssistantMessage,
  FauxResponseStep,
  Message,
} from "@earendil-works/pi-ai";
import { defineExtension, defineTask } from "@earendil-works/pi-durable";
import type {
  EntryRecord,
  JsonObject,
  Storage,
  TaskId,
} from "@earendil-works/pi-durable";
import { NodeServices } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Option, Predicate, Schema } from "effect";

import type { PiHarness } from "../src/pi/PiHarness.ts";
import {
  BackgroundDoc,
  endStrayCommand,
  MAX_LIVE_COMMANDS,
  processStartTicks,
} from "../src/tools/BackgroundCommands.ts";
import type { BackgroundCommandRecord } from "../src/tools/BackgroundCommands.ts";
import { BASH, READ_FILE } from "../src/tools/CodingTools.ts";
import {
  SUBAGENT_TOOLS_EXTENSION,
  SubagentTools,
} from "../src/tools/SubagentTools.ts";
import { NOTE_ENTRY_KIND } from "../src/transcript/TranscriptProjection.ts";
import {
  crashable,
  freshStorage,
  newFaux,
  openSession,
  permissionsOf,
  recorder,
  request,
  runTurn,
  sandboxResource,
  settle,
  specOf,
  startKit,
  tempDir,
  textTurn,
  thread,
  toolResultTexts,
  toolTurn,
  workflowFixture,
} from "./PiTestKit.ts";
import type { KitOptions } from "./PiTestKit.ts";
import { testLimit } from "./TestKit.ts";

const LIMIT = testLimit(30_000);

const SPARE_TURNS = 4;

type CommandEndedNote = Extract<HarnessNote, { readonly _tag: "CommandEnded" }>;

const decodeNote = Schema.decodeUnknownOption(HarnessNote);

const waitingCommand = (dir: string, gate: string, code: number): string =>
  `while [ ! -e ${JSON.stringify(path.join(dir, gate))} ]; do sleep 0.05; done; echo line-one; echo line-two; exit ${String(code)}`;

const release = (dir: string, gate: string) =>
  Effect.sync(() => {
    writeFileSync(path.join(dir, gate), "");
  });

const background = (command: string) =>
  [BASH, { command, background: true }] as const;

const open = Effect.fnUntraced(function* (
  pi: PiHarness["Service"],
  threadId: ThreadId,
  dir: string
) {
  return yield* pi.createConversation(
    specOf(threadId, dir, permissionsOf("full-access"))
  );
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

const ENDINGS = ["finished: exit code 0", "failed: exit code 1"];

const messagesNaming = (
  messages: ReadonlyArray<Message>,
  marker: string
): number =>
  messages.filter((message) => textOf(message).includes(marker)).length;

const endingsSeen = (
  requests: ReadonlyArray<ReadonlyArray<Message>>
): ReadonlyArray<ReadonlyArray<string>> =>
  requests.map((messages) =>
    ENDINGS.filter((ending) => contextText(messages).includes(ending))
  );

const exitedCount = Effect.fnUntraced(function* (
  pi: PiHarness["Service"],
  threadId: ThreadId,
  count: number
) {
  yield* settle(
    commandsOf(pi, threadId),
    (records) =>
      records.filter((record) => record.status === "exited").length === count
  );
});

interface CommandNote {
  readonly note: CommandEndedNote;
  readonly text: string;
}

const commandNotes = (
  entries: ReadonlyArray<EntryRecord>
): ReadonlyArray<CommandNote> =>
  entries.flatMap((entry) =>
    entry.kind === NOTE_ENTRY_KIND
      ? Option.toArray(decodeNote(entry.data)).flatMap((note) =>
          note._tag === "CommandEnded"
            ? [{ note, text: contextText(entry.model ?? []) }]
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

const commandsOf = Effect.fnUntraced(function* (
  pi: PiHarness["Service"],
  threadId: ThreadId
) {
  const conversationId = yield* pi.conversationOf(threadId);
  const state = yield* Effect.promise(
    async () =>
      await pi.harness.snapshot(
        BackgroundDoc,
        conversationId,
        BACKGROUND_CONTEXT
      )
  );

  return Object.values(state?.commands ?? {});
});

const runningPids = (
  records: ReadonlyArray<BackgroundCommandRecord>
): ReadonlyArray<number> =>
  records.flatMap((record) =>
    record.status === "running" && record.pid !== null ? [record.pid] : []
  );

const groupAlive = (pid: number): boolean => {
  const probe = Effect.runSync(
    Effect.result(
      Effect.try({
        try: () => process.kill(-pid, 0),
        catch: () => "gone",
      })
    )
  );

  return probe._tag === "Success";
};

const startedPids = Effect.fnUntraced(function* (
  pi: PiHarness["Service"],
  threadId: ThreadId,
  count: number
) {
  const records = yield* settle(
    commandsOf(pi, threadId),
    (found) => runningPids(found).length === count
  );

  return runningPids(records);
});

const notesSettled = Effect.fnUntraced(function* (
  pi: PiHarness["Service"],
  threadId: ThreadId,
  done: (notes: ReadonlyArray<CommandNote>) => boolean
) {
  const entries = yield* settle(pi.readEntries(threadId), (found) =>
    done(commandNotes(found))
  );

  return entries;
});

const pause = (millis: number) =>
  Effect.promise(async () => {
    await delay(millis);
  });

const abortOf = async (signal: AbortSignal | undefined): Promise<void> => {
  const aborted = Promise.withResolvers<undefined>();

  signal?.addEventListener("abort", () => {
    aborted.resolve(undefined);
  });

  await aborted.promise;
};

interface HeldModel {
  readonly requests: Array<ReadonlyArray<Message>>;
  readonly release: () => void;
  readonly steps: Array<FauxResponseStep>;
}

const heldModel = (
  before: ReadonlyArray<AssistantMessage>,
  held: AssistantMessage,
  after: ReadonlyArray<AssistantMessage>
): HeldModel => {
  const gate = Promise.withResolvers<undefined>();
  const requests: Array<ReadonlyArray<Message>> = [];
  const record =
    (answer: AssistantMessage, waits: boolean): FauxResponseStep =>
    async (context, options) => {
      requests.push([...context.messages]);

      if (waits) {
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
      ...before.map((answer) => record(answer, false)),
      record(held, true),
      ...[
        ...after,
        ...Array.from({ length: SPARE_TURNS }, () => textTurn("spare")),
      ].map((answer) => record(answer, false)),
    ],
  };
};

type AnchorCheckpoint = { phase: "wait" } | { phase: "woke" };

const HOUR = 60 * 60 * 1000;

const StandInAnchor = defineTask<JsonObject, AnchorCheckpoint, null>({
  name: "test.stand-in-anchor",
  version: 1,
  initial: () => ({ phase: "wait" }),
  phases: {
    wait: async (_task, runtime, context) => {
      await runtime.sleepUntil(
        runtime.now() + HOUR,
        { phase: "woke" },
        context
      );
    },
    woke: async (_task, runtime, context) => {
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

const anchorTools = Layer.succeed(
  SubagentTools,
  SubagentTools.of({
    extension: defineExtension({
      name: SUBAGENT_TOOLS_EXTENSION,
      tools: [],
      tasks: [StandInAnchor],
    }),
  })
);

const killGroupAtEnd = (pid: number) =>
  Effect.addFinalizer(() =>
    Effect.sync(() => {
      if (groupAlive(pid)) {
        process.kill(-pid, "SIGKILL");
      }
    })
  );

const hardCrashBrains = Effect.fnUntraced(function* () {
  const dir = yield* tempDir;
  const sandbox = yield* sandboxResource;
  const faux = newFaux();
  const approvals = yield* recorder;
  const workflow = yield* workflowFixture;
  const memory = freshStorage();
  const options = (storage: Storage): KitOptions => ({
    storage,
    faux,
    requester: approvals.layer,
    workflow: workflow.layer,
    attachmentsDirectory: path.join(dir, ".attachments"),
  });
  const frozen = crashable(memory);
  const before = yield* openSession(options(frozen.storage), sandbox);

  yield* Effect.addFinalizer(() => before.stop);

  const reopen = Effect.gen(function* () {
    const after = yield* openSession(
      options(crashable(memory).storage),
      sandbox
    );

    yield* Effect.addFinalizer(() => after.stop);

    return after;
  });

  return {
    dir,
    faux,
    before,
    crash: Effect.sync(() => {
      frozen.crash();
    }),
    reopen,
  };
});

const leaderGone = (pid: number) =>
  Effect.map(processStartTicks(pid), Option.isNone).pipe(
    Effect.provide(NodeServices.layer)
  );

describe("background commands", () => {
  it.effect(
    "return at once with the command's id while the command keeps running",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = thread("thr_bg_start");

        yield* open(pi, threadId, kit.dir);
        kit.faux.setResponses([
          toolTurn([background(waitingCommand(kit.dir, "gate", 0))]),
          textTurn("Started it."),
        ]);

        const entries = yield* runTurn(pi, threadId, "req_start", "build");
        const [pid] = yield* startedPids(pi, threadId, 1);
        const records = yield* commandsOf(pi, threadId);

        assert.deepStrictEqual(
          {
            result: toolResultTexts(entries)[0]?.startsWith(
              "Started background command "
            ),
            answers: answersOf(entries),
            alive: pid !== undefined && groupAlive(pid),
            statuses: records.map((record) => record.status),
            notes: commandNotes(entries).length,
          },
          {
            result: true,
            answers: ["Started it."],
            alive: true,
            statuses: ["running"],
            notes: 0,
          }
        );

        yield* pi.abortConversation(threadId, false);
      }).pipe(Effect.scoped),
    LIMIT
  );

  it.effect(
    "wake an idle thread once when the command exits, with its exit code and the end of its output",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = thread("thr_bg_exit");

        yield* open(pi, threadId, kit.dir);
        kit.faux.setResponses([
          toolTurn([background(waitingCommand(kit.dir, "gate", 3))]),
          textTurn("Started it."),
          textTurn("It failed with code 3."),
          ...Array.from({ length: SPARE_TURNS }, () => textTurn("spare")),
        ]);

        yield* runTurn(pi, threadId, "req_exit", "run the tests");
        yield* startedPids(pi, threadId, 1);
        yield* release(kit.dir, "gate");
        yield* notesSettled(pi, threadId, (notes) => notes.length > 0);
        yield* settle(pi.readEntries(threadId), (found) =>
          answersOf(found).includes("It failed with code 3.")
        );
        yield* pi.waitForIdle(threadId);
        yield* pause(300);

        const entries = yield* pi.readEntries(threadId);
        const notes = commandNotes(entries);
        const records = yield* commandsOf(pi, threadId);

        assert.deepStrictEqual(
          {
            notes: notes.map(({ note }) => ({
              ending: note.ending,
              exitCode: note.exitCode,
              tail: note.tail,
            })),
            saysFailed: notes.every(({ text }) =>
              text.includes("failed: exit code 3")
            ),
            answers: answersOf(entries),
            records: records.map((record) => ({
              status: record.status,
              exitCode: record.exitCode,
              tail: record.tail,
            })),
          },
          {
            notes: [
              {
                ending: "exited",
                exitCode: Option.some(3),
                tail: "line-one\nline-two",
              },
            ],
            saysFailed: true,
            answers: ["Started it.", "It failed with code 3."],
            records: [
              { status: "exited", exitCode: 3, tail: "line-one\nline-two" },
            ],
          }
        );
      }).pipe(Effect.scoped),
    LIMIT
  );

  it.effect(
    "reach a busy thread after its answer when the command exits during the turn",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = thread("thr_bg_busy");
        const model = heldModel(
          [toolTurn([background("echo early")])],
          textTurn("Turn answered."),
          [textTurn("Read the exit.")]
        );

        yield* open(pi, threadId, kit.dir);
        kit.faux.setResponses(model.steps);

        const turn = yield* pi.submitTurn({
          threadId,
          requestId: request("req_busy"),
          kind: "follow_up",
          inputKind: "user",
          text: Option.some("start it"),
          attachments: [],
        });

        yield* settle(commandsOf(pi, threadId), (records) =>
          records.some((record) => record.status === "exited")
        );
        yield* settle(
          Effect.sync(() => model.requests.length),
          (count) => count >= 2
        );
        model.release();

        if (Option.isSome(turn.submissionId)) {
          yield* pi.awaitSubmission(turn.submissionId.value);
        }

        yield* settle(pi.readEntries(threadId), (found) =>
          answersOf(found).includes("Read the exit.")
        );
        yield* pi.waitForIdle(threadId);

        const entries = yield* pi.readEntries(threadId);

        assert.deepStrictEqual(
          {
            requests: model.requests.length,
            heldTurnSawNote: contextText(model.requests[1] ?? []).includes(
              "Cairn note: background command"
            ),
            wakeSawNote: contextText(model.requests[2] ?? []).includes(
              "finished: exit code 0"
            ),
            answers: answersOf(entries),
            notes: commandNotes(entries).map(({ note }) => note.tail),
          },
          {
            requests: 3,
            heldTurnSawNote: false,
            wakeSawNote: true,
            answers: ["Turn answered.", "Read the exit."],
            notes: ["early"],
          }
        );
      }).pipe(Effect.scoped),
    LIMIT
  );

  it.effect(
    "that end while the thread is busy join one wake, so two exits cost one more run",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = thread("thr_bg_join");
        const model = heldModel(
          [
            toolTurn([
              background(waitingCommand(kit.dir, "gate", 0)),
              background(waitingCommand(kit.dir, "gate", 1)),
            ]),
          ],
          textTurn("Turn answered."),
          [textTurn("Read both.")]
        );

        yield* open(pi, threadId, kit.dir);
        kit.faux.setResponses(model.steps);
        yield* pi.submitTurn({
          threadId,
          requestId: request("req_join"),
          kind: "follow_up",
          inputKind: "user",
          text: Option.some("start both"),
          attachments: [],
        });
        yield* startedPids(pi, threadId, 2);
        yield* settle(
          Effect.sync(() => model.requests.length),
          (count) => count >= 2
        );
        yield* release(kit.dir, "gate");
        yield* settle(commandsOf(pi, threadId), (records) =>
          records.every((record) => record.status === "exited")
        );
        yield* pause(200);
        model.release();
        yield* settle(pi.readEntries(threadId), (found) =>
          answersOf(found).includes("Read both.")
        );
        yield* pi.waitForIdle(threadId);
        yield* pause(300);

        const entries = yield* pi.readEntries(threadId);
        const woken = contextText(model.requests[2] ?? []);

        assert.deepStrictEqual(
          {
            requests: model.requests.length,
            answers: answersOf(entries),
            notes: commandNotes(entries).length,
            sawBoth:
              woken.includes("finished: exit code 0") &&
              woken.includes("failed: exit code 1"),
          },
          {
            requests: 3,
            answers: ["Turn answered.", "Read both."],
            notes: 2,
            sawBoth: true,
          }
        );
      }).pipe(Effect.scoped),
    LIMIT
  );

  it.effect(
    "that end during a user's turn stay out of its every request when it reaches a tool round after they end, and join one wake after it",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = thread("thr_bg_round");
        const model = heldModel(
          [
            toolTurn([
              background(waitingCommand(kit.dir, "gate_a", 0)),
              background(waitingCommand(kit.dir, "gate_b", 1)),
            ]),
          ],
          toolTurn([[READ_FILE, { path: "evidence.txt" }]]),
          [textTurn("Turn answered."), textTurn("Read both.")]
        );

        yield* Effect.sync(() => {
          writeFileSync(path.join(kit.dir, "evidence.txt"), "read-evidence");
        });
        yield* open(pi, threadId, kit.dir);
        kit.faux.setResponses(model.steps);
        yield* pi.submitTurn({
          threadId,
          requestId: request("req_round"),
          kind: "follow_up",
          inputKind: "user",
          text: Option.some("start both"),
          attachments: [],
        });
        yield* startedPids(pi, threadId, 2);
        yield* settle(
          Effect.sync(() => model.requests.length),
          (count) => count >= 2
        );
        yield* release(kit.dir, "gate_a");
        yield* exitedCount(pi, threadId, 1);
        yield* release(kit.dir, "gate_b");
        yield* exitedCount(pi, threadId, 2);
        model.release();
        yield* settle(pi.readEntries(threadId), (found) =>
          answersOf(found).includes("Read both.")
        );
        yield* pi.waitForIdle(threadId);

        const entries = yield* pi.readEntries(threadId);

        assert.deepStrictEqual(
          {
            readResult: toolResultTexts(entries).some((text) =>
              text.includes("read-evidence")
            ),
            continuationRead: contextText(model.requests[2] ?? []).includes(
              "read-evidence"
            ),
            requests: model.requests.length,
            answers: answersOf(entries),
            notes: commandNotes(entries).length,
            endingsSeen: endingsSeen(model.requests),
            wakeCopies: ENDINGS.map((ending) =>
              messagesNaming(model.requests[3] ?? [], ending)
            ),
          },
          {
            readResult: true,
            continuationRead: true,
            requests: 4,
            answers: ["Turn answered.", "Read both."],
            notes: 2,
            endingsSeen: [[], [], [], ENDINGS],
            wakeCopies: [1, 1],
          }
        );
      }).pipe(Effect.scoped),
    LIMIT
  );

  it.effect(
    "that end during a user's turn's tool call stay out of its every request, and join one wake after it",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = thread("thr_bg_tool");
        const started = path.join(kit.dir, "tool-started");
        const model = heldModel(
          [
            toolTurn([
              background(waitingCommand(kit.dir, "gate_a", 0)),
              background(waitingCommand(kit.dir, "gate_b", 1)),
            ]),
            toolTurn([
              [
                BASH,
                {
                  command: `touch ${JSON.stringify(started)}; ${waitingCommand(kit.dir, "gate_t", 0)}`,
                },
              ],
            ]),
            textTurn("Turn answered."),
          ],
          textTurn("Read both."),
          []
        );

        yield* open(pi, threadId, kit.dir);
        kit.faux.setResponses(model.steps);
        model.release();
        yield* pi.submitTurn({
          threadId,
          requestId: request("req_tool"),
          kind: "follow_up",
          inputKind: "user",
          text: Option.some("start both"),
          attachments: [],
        });
        yield* startedPids(pi, threadId, 2);
        yield* settle(
          Effect.sync(() => existsSync(started)),
          (found) => found
        );
        yield* release(kit.dir, "gate_a");
        yield* exitedCount(pi, threadId, 1);
        yield* release(kit.dir, "gate_b");
        yield* exitedCount(pi, threadId, 2);
        yield* release(kit.dir, "gate_t");
        yield* settle(pi.readEntries(threadId), (found) =>
          answersOf(found).includes("Read both.")
        );
        yield* pi.waitForIdle(threadId);

        const entries = yield* pi.readEntries(threadId);

        assert.deepStrictEqual(
          {
            toolRan: toolResultTexts(entries).some((text) =>
              text.includes("line-two")
            ),
            requests: model.requests.length,
            answers: answersOf(entries),
            notes: commandNotes(entries).length,
            endingsSeen: endingsSeen(model.requests),
            wakeCopies: ENDINGS.map((ending) =>
              messagesNaming(model.requests[3] ?? [], ending)
            ),
          },
          {
            toolRan: true,
            requests: 4,
            answers: ["Turn answered.", "Read both."],
            notes: 2,
            endingsSeen: [[], [], [], ENDINGS],
            wakeCopies: [1, 1],
          }
        );
      }).pipe(Effect.scoped),
    LIMIT
  );

  it.effect(
    "end with a Stop that keeps the queue held: the command is killed, its note lands without a run, and another background task survives",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit({ subagentTools: anchorTools });
        const { pi } = yield* kit.current;
        const threadId = thread("thr_bg_stop");
        const model = heldModel(
          [toolTurn([background(waitingCommand(kit.dir, "never", 0))])],
          textTurn("Still working."),
          []
        );

        yield* open(pi, threadId, kit.dir);
        kit.faux.setResponses(model.steps);

        const conversationId = yield* pi.conversationOf(threadId);
        const anchor: TaskId = yield* Effect.promise(
          async () =>
            await pi.harness.commit(
              async (tx) =>
                await tx.createTask(
                  StandInAnchor,
                  {},
                  {
                    ownership: { kind: "conversation" },
                    conversationId,
                    background: true,
                  }
                ),
              BACKGROUND_CONTEXT
            )
        );

        yield* pi.submitTurn({
          threadId,
          requestId: request("req_stop"),
          kind: "follow_up",
          inputKind: "user",
          text: Option.some("start it"),
          attachments: [],
        });

        const [pid] = yield* startedPids(pi, threadId, 1);

        yield* settle(
          Effect.sync(() => model.requests.length),
          (count) => count >= 2
        );
        yield* pi.submitTurn({
          threadId,
          requestId: request("req_queued"),
          kind: "follow_up",
          inputKind: "user",
          text: Option.some("and then this"),
          attachments: [],
        });
        yield* pi.abortConversation(threadId, true);
        model.release();
        yield* pause(300);

        const entries = yield* pi.readEntries(threadId);
        const queued = yield* pi.listQueued(threadId);
        const anchorTask = yield* Effect.promise(
          async () => await pi.harness.getTask(anchor, BACKGROUND_CONTEXT)
        );

        assert.deepStrictEqual(
          {
            alive: pid !== undefined && groupAlive(pid),
            notes: commandNotes(entries).map(({ note, text }) => ({
              ending: note.ending,
              saysNoWake: text.includes("this note did not wake the thread"),
            })),
            requests: model.requests.length,
            queued: queued.length,
            records: (yield* commandsOf(pi, threadId)).map(
              (record) => record.status
            ),
            anchor: anchorTask?.state.status,
          },
          {
            alive: false,
            notes: [{ ending: "stopped", saysNoWake: true }],
            requests: 2,
            queued: 1,
            records: ["stopped"],
            anchor: "sleeping",
          }
        );
      }).pipe(Effect.scoped),
    LIMIT
  );

  it.effect(
    "end when the thread is archived, which drops its queue, without a wake",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = thread("thr_bg_archive");

        yield* open(pi, threadId, kit.dir);
        kit.faux.setResponses([
          toolTurn([background(waitingCommand(kit.dir, "never", 0))]),
          textTurn("Started it."),
          ...Array.from({ length: SPARE_TURNS }, () => textTurn("spare")),
        ]);
        yield* runTurn(pi, threadId, "req_archive", "start it");

        const [pid] = yield* startedPids(pi, threadId, 1);

        yield* pi.abortConversation(threadId, false);
        yield* pause(300);

        const entries = yield* pi.readEntries(threadId);

        assert.deepStrictEqual(
          {
            alive: pid !== undefined && groupAlive(pid),
            notes: commandNotes(entries).map(({ note }) => note.ending),
            answers: answersOf(entries),
          },
          { alive: false, notes: ["stopped"], answers: ["Started it."] }
        );
      }).pipe(Effect.scoped),
    LIMIT
  );

  it.effect(
    "tell the thread once, after the brain restarts, that the restart cut the command off",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = thread("thr_bg_restart");

        yield* open(pi, threadId, kit.dir);
        kit.faux.setResponses([
          toolTurn([background(waitingCommand(kit.dir, "never", 0))]),
          textTurn("Started it."),
          textTurn("It was cut off; I will run it again."),
          ...Array.from({ length: SPARE_TURNS }, () => textTurn("spare")),
        ]);
        yield* runTurn(pi, threadId, "req_restart", "start it");

        const [pid] = yield* startedPids(pi, threadId, 1);
        const reopened = yield* kit.crashAndReopen;

        yield* notesSettled(reopened.pi, threadId, (notes) => notes.length > 0);
        yield* settle(reopened.pi.readEntries(threadId), (found) =>
          answersOf(found).includes("It was cut off; I will run it again.")
        );
        yield* reopened.pi.waitForIdle(threadId);

        const again = yield* kit.crashAndReopen;

        yield* pause(300);

        const entries = yield* again.pi.readEntries(threadId);

        assert.deepStrictEqual(
          {
            alive: pid !== undefined && groupAlive(pid),
            notes: commandNotes(entries).map(({ note, text }) => ({
              ending: note.ending,
              saysRestart: text.includes("cut off when the brain restarted"),
            })),
            answers: answersOf(entries),
            records: (yield* commandsOf(again.pi, threadId)).map(
              (record) => record.status
            ),
          },
          {
            alive: false,
            notes: [{ ending: "cut_off", saysRestart: true }],
            answers: ["Started it.", "It was cut off; I will run it again."],
            records: ["cut_off"],
          }
        );
      }).pipe(Effect.scoped),
    LIMIT
  );

  it.effect(
    "that a restart cuts off during a user's turn stay out of its every request, and join one wake after it",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit({
          settings: { retry: { enabled: true, maxRetries: 3, baseDelayMs: 0 } },
        });
        const { pi } = yield* kit.current;
        const threadId = thread("thr_bg_restart_turn");
        const gate = Promise.withResolvers<undefined>();
        const requests: Array<ReadonlyArray<Message>> = [];
        const step =
          (answer: AssistantMessage, held: boolean): FauxResponseStep =>
          async (context, options) => {
            requests.push([...context.messages]);

            if (held) {
              await Promise.race([gate.promise, abortOf(options?.signal)]);
            }

            return answer;
          };
        const CUT_OFF = "cut off when the brain restarted";

        yield* Effect.sync(() => {
          writeFileSync(path.join(kit.dir, "evidence.txt"), "read-evidence");
        });
        yield* open(pi, threadId, kit.dir);
        kit.faux.setResponses([
          step(
            toolTurn([
              background(waitingCommand(kit.dir, "never_a", 0)),
              background(waitingCommand(kit.dir, "never_b", 0)),
            ]),
            false
          ),
          step(textTurn("Started both."), false),
          step(textTurn("Cut off."), true),
          step(toolTurn([[READ_FILE, { path: "evidence.txt" }]]), true),
          step(textTurn("Checked."), false),
          step(textTurn("Both were cut off."), false),
          ...Array.from({ length: SPARE_TURNS }, () =>
            step(textTurn("spare"), false)
          ),
        ]);
        yield* runTurn(pi, threadId, "req_restart_start", "start both");
        yield* startedPids(pi, threadId, 2);
        yield* pi.submitTurn({
          threadId,
          requestId: request("req_restart_check"),
          kind: "follow_up",
          inputKind: "user",
          text: Option.some("check on them"),
          attachments: [],
        });
        yield* settle(
          Effect.sync(() => requests.length),
          (count) => count >= 3
        );

        const reopened = yield* kit.crashAndReopen;

        yield* settle(
          commandsOf(reopened.pi, threadId),
          (records) =>
            records.filter((record) => record.status === "cut_off").length === 2
        );
        gate.resolve(undefined);
        yield* settle(reopened.pi.readEntries(threadId), (found) =>
          answersOf(found).includes("Both were cut off.")
        );
        yield* reopened.pi.waitForIdle(threadId);

        const entries = yield* reopened.pi.readEntries(threadId);

        assert.deepStrictEqual(
          {
            requests: requests.length,
            answers: answersOf(entries),
            notes: commandNotes(entries).map(({ note }) => note.ending),
            continuationRead: contextText(requests[4] ?? []).includes(
              "read-evidence"
            ),
            cutOffSeen: requests.map((messages) =>
              messagesNaming(messages, CUT_OFF)
            ),
          },
          {
            requests: 6,
            answers: ["Started both.", "Checked.", "Both were cut off."],
            notes: ["cut_off", "cut_off"],
            continuationRead: true,
            cutOffSeen: [0, 0, 0, 0, 0, 2],
          }
        );
      }).pipe(Effect.scoped),
    LIMIT
  );

  it.effect(
    `refuse a ${String(MAX_LIVE_COMMANDS + 1)}th live command in one thread`,
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = thread("thr_bg_cap");

        yield* open(pi, threadId, kit.dir);
        kit.faux.setResponses([
          toolTurn(
            Array.from({ length: MAX_LIVE_COMMANDS + 1 }, () =>
              background(waitingCommand(kit.dir, "never", 0))
            )
          ),
          textTurn("Started them."),
          ...Array.from({ length: SPARE_TURNS }, () => textTurn("spare")),
        ]);

        const results = toolResultTexts(
          yield* runTurn(pi, threadId, "req_cap", "start many")
        );
        const pids = yield* startedPids(pi, threadId, MAX_LIVE_COMMANDS);

        yield* pi.abortConversation(threadId, false);

        assert.deepStrictEqual(
          {
            started: results.filter((text) =>
              text.startsWith("Started background command ")
            ).length,
            refused: results.filter((text) =>
              text.includes(`already runs ${String(MAX_LIVE_COMMANDS)} of`)
            ).length,
            aliveAfterStop: pids.filter(groupAlive).length,
          },
          { started: MAX_LIVE_COMMANDS, refused: 1, aliveAfterStop: 0 }
        );
      }).pipe(Effect.scoped),
    LIMIT
  );

  it.effect(
    "end a process group a crash left running only when its start time still matches",
    () =>
      Effect.gen(function* () {
        const child = spawn("sleep", ["30"], {
          detached: true,
          stdio: "ignore",
        });

        child.unref();

        const pid = child.pid ?? 0;

        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            if (groupAlive(pid)) {
              process.kill(-pid, "SIGKILL");
            }
          })
        );

        const ticks = yield* processStartTicks(pid);
        const wrong = yield* endStrayCommand(pid, "0");
        const aliveAfterWrong = groupAlive(pid);
        const right = yield* endStrayCommand(
          pid,
          Option.getOrElse(ticks, () => "missing")
        );
        const gone = yield* settle(
          Effect.sync(() => !groupAlive(pid)),
          (done) => done
        );

        assert.deepStrictEqual(
          {
            ticks: Option.isSome(ticks),
            wrong,
            aliveAfterWrong,
            right,
            gone,
          },
          {
            ticks: true,
            wrong: false,
            aliveAfterWrong: true,
            right: true,
            gone: true,
          }
        );
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    LIMIT
  );

  it.effect(
    "end a process group a hard crash left running when the resumed command still finds it",
    () =>
      Effect.gen(function* () {
        const brains = yield* hardCrashBrains();
        const threadId = thread("thr_bg_stray");

        yield* open(brains.before.pi, threadId, brains.dir);
        brains.faux.setResponses([
          toolTurn([background(waitingCommand(brains.dir, "never", 0))]),
          textTurn("Started it."),
          textTurn("It was cut off."),
          ...Array.from({ length: SPARE_TURNS }, () => textTurn("spare")),
        ]);
        yield* runTurn(brains.before.pi, threadId, "req_stray", "start it");

        const [pid = 0] = yield* startedPids(brains.before.pi, threadId, 1);

        yield* killGroupAtEnd(pid);
        yield* brains.crash;

        const aliveAfterCrash = groupAlive(pid);
        const after = yield* brains.reopen;

        yield* notesSettled(after.pi, threadId, (notes) => notes.length > 0);

        const gone = yield* settle(
          Effect.sync(() => !groupAlive(pid)),
          (done) => done
        );
        const entries = yield* after.pi.readEntries(threadId);

        assert.deepStrictEqual(
          {
            aliveAfterCrash,
            gone,
            notes: commandNotes(entries).map(({ note }) => note.ending),
          },
          { aliveAfterCrash: true, gone: true, notes: ["cut_off"] }
        );
      }).pipe(Effect.scoped),
    LIMIT
  );

  it.effect(
    "leave a process group alone after a hard crash when its leader is gone and its start time cannot be checked",
    () =>
      Effect.gen(function* () {
        const brains = yield* hardCrashBrains();
        const threadId = thread("thr_bg_unverified");
        const gate = path.join(brains.dir, "gate");

        yield* open(brains.before.pi, threadId, brains.dir);
        brains.faux.setResponses([
          toolTurn([
            background(
              `sleep 30 & while [ ! -e ${JSON.stringify(gate)} ]; do sleep 0.05; done; exit 0`
            ),
          ]),
          textTurn("Started it."),
          textTurn("It was cut off."),
          ...Array.from({ length: SPARE_TURNS }, () => textTurn("spare")),
        ]);
        yield* runTurn(brains.before.pi, threadId, "req_unverified", "start");

        const [pid = 0] = yield* startedPids(brains.before.pi, threadId, 1);

        yield* killGroupAtEnd(pid);
        yield* brains.crash;
        yield* release(brains.dir, "gate");
        yield* settle(leaderGone(pid), (gone) => gone);

        const after = yield* brains.reopen;

        yield* notesSettled(after.pi, threadId, (notes) => notes.length > 0);
        yield* pause(300);

        const entries = yield* after.pi.readEntries(threadId);

        assert.deepStrictEqual(
          {
            leaderGone: yield* leaderGone(pid),
            groupAlive: groupAlive(pid),
            notes: commandNotes(entries).map(({ note }) => note.ending),
          },
          { leaderGone: true, groupAlive: true, notes: ["cut_off"] }
        );
      }).pipe(Effect.scoped),
    LIMIT
  );

  it.effect(
    "refuse to start in a subagent's or a workflow node's thread, which Stop all does not reach once its run settles",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const roles = ["subagent", "workflow_node"] as const;

        const outcomes = yield* Effect.forEach(roles, (role) =>
          Effect.gen(function* () {
            const threadId = thread(`thr_bg_${role}`);

            yield* pi.createConversation({
              ...specOf(threadId, kit.dir, permissionsOf("full-access")),
              role,
            });
            kit.faux.setResponses([
              toolTurn([background(waitingCommand(kit.dir, "never", 0))]),
              textTurn("Could not start it."),
            ]);

            const entries = yield* runTurn(pi, threadId, `req_${role}`, "go");

            return {
              refused: toolResultTexts(entries).map((text) =>
                text.includes("only a project or scratch thread can run one")
              ),
              records: (yield* commandsOf(pi, threadId)).length,
            };
          })
        );

        assert.deepStrictEqual(outcomes, [
          { refused: [true], records: 0 },
          { refused: [true], records: 0 },
        ]);
      }).pipe(Effect.scoped),
    LIMIT
  );
});
