import { mkdirSync } from "node:fs";
import path from "node:path";

import { Thread } from "@cairn/domain/aggregates/Thread";
import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import { HarnessNote } from "@cairn/domain/Ports";
import { NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import { BASH } from "@cairn/harness/tools/CodingTools";
import { BackgroundCommandLine } from "@cairn/harness/transcript/TranscriptHub";
import { NOTE_ENTRY_KIND } from "@cairn/harness/transcript/TranscriptProjection";
import type { FauxResponseStep, Message } from "@earendil-works/pi-ai";
import { describe, expect, it } from "@effect/vitest";
import { Duration, Effect, Option, Predicate, Queue, Schema } from "effect";

import {
  bearer,
  bootBrain,
  eventually,
  FAUX_MODEL,
  openSocket,
  pairDevice,
  postJson,
  textTurn,
  toolTurn,
  withApi,
} from "./EndToEndKit.ts";
import type { Brain, OpenSocket } from "./EndToEndKit.ts";
import { tempDir, testLimit } from "./TestKit.ts";

const STOP_LIMIT = testLimit(120_000);

const FRAME_LIMIT = Duration.millis(testLimit(30_000));

const SCRIPT_STEPS = 12;

const START = "Run the long check in the background.";

const COMMAND = "sleep 120; echo done";

const NOTE_HEAD = "Cairn note: background command";

const ids = {
  projectId: ProjectId.make("p-background-stop"),
  threadId: ThreadId.make("t-background-stop"),
};

const Ticket = Schema.Struct({ ticket: Schema.String });

const BackgroundFrame = Schema.fromJsonString(
  Schema.TaggedStruct("Live", {
    delta: Schema.TaggedStruct("Background", {
      commands: Schema.Array(BackgroundCommandLine),
    }),
  })
);

const decodeBackground = Schema.decodeUnknownOption(BackgroundFrame);

const decodeNote = Schema.decodeUnknownOption(HarnessNote);

class MessageRefused extends Schema.TaggedError<MessageRefused>()(
  "MessageRefused",
  { status: Schema.Finite }
) {}

class SocketRefused extends Schema.TaggedError<SocketRefused>()(
  "SocketRefused",
  { code: Schema.Finite }
) {}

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

const lastOf = (messages: ReadonlyArray<Message>): Option.Option<Message> =>
  Option.fromUndefinedOr(
    messages.findLast((message) => message.role !== "system")
  );

const lastUserText = (messages: ReadonlyArray<Message>): string =>
  Option.match(lastOf(messages), {
    onNone: () => "",
    onSome: (message) => (message.role === "user" ? textOf(message) : ""),
  });

const answersBash = (messages: ReadonlyArray<Message>): boolean =>
  Option.exists(
    lastOf(messages),
    (message) => message.role === "toolResult" && message.toolName === BASH
  );

const script = (
  messages: ReadonlyArray<Message>
): ReturnType<typeof textTurn> => {
  if (lastUserText(messages).startsWith(NOTE_HEAD)) {
    return textTurn("Woken by the command.");
  }

  if (answersBash(messages)) {
    return textTurn("Started.");
  }

  return lastUserText(messages).includes(START)
    ? toolTurn([[BASH, { command: COMMAND, background: true }]])
    : textTurn("Nothing was scripted for this request.");
};

const drive = (brain: Brain, requests: Array<ReadonlyArray<Message>>) =>
  Effect.sync(() => {
    Option.map(brain.faux, (handle) => {
      handle.setResponses(
        Array.from(
          { length: SCRIPT_STEPS },
          (): FauxResponseStep => (context) => {
            requests.push([...context.messages]);

            return script(context.messages);
          }
        )
      );
    });
  });

const ask = (brain: Brain, token: string, text: string) =>
  postJson(
    `${brain.server.baseUrl}/api/threads/${ids.threadId}/messages`,
    { text },
    bearer(token)
  ).pipe(
    Effect.flatMap((reply) =>
      reply.status === 202
        ? Effect.void
        : Effect.die(new MessageRefused({ status: reply.status }))
    )
  );

const stopAt = (brain: Brain, token: string, commandId: number) =>
  postJson(
    `${brain.server.baseUrl}/api/threads/${ids.threadId}/background/${String(commandId)}/stop`,
    {},
    bearer(token)
  );

const idle = (brain: Brain) =>
  eventually(
    "the thread to go idle in the harness",
    brain.pi.waitForIdle(ids.threadId).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false)
    ),
    (done) => done
  );

const activityOf = (brain: Brain) =>
  brain.access.run(
    Effect.gen(function* () {
      const threads = yield* Thread;
      const state = yield* threads.get(ids.threadId);

      return state._tag === "Thread"
        ? Option.some<ThreadRecord["run"]["activity"]>(state.run.activity)
        : Option.none<ThreadRecord["run"]["activity"]>();
    })
  );

const backgroundFrame = (
  socket: OpenSocket,
  ready: (commands: ReadonlyArray<BackgroundCommandLine>) => boolean
): Effect.Effect<ReadonlyArray<BackgroundCommandLine>> =>
  Queue.take(socket.messages).pipe(
    Effect.flatMap((raw) =>
      Option.match(
        Option.filter(
          Option.map(decodeBackground(raw), (frame) => frame.delta.commands),
          ready
        ),
        {
          onNone: () => backgroundFrame(socket, ready),
          onSome: Effect.succeed,
        }
      )
    )
  );

const framed = (
  socket: OpenSocket,
  ready: (commands: ReadonlyArray<BackgroundCommandLine>) => boolean
) =>
  backgroundFrame(socket, ready).pipe(
    Effect.timeout(FRAME_LIMIT),
    Effect.orDie
  );

type Entries = Effect.Success<ReturnType<Brain["pi"]["readEntries"]>>;

const commandNotesOf = (entries: Entries) =>
  entries.flatMap((entry) =>
    entry.kind === NOTE_ENTRY_KIND
      ? Option.toArray(decodeNote(entry.data)).flatMap((note) =>
          note._tag === "CommandEnded" ? [note.ending] : []
        )
      : []
  );

const repliesOf = (entries: Entries): ReadonlyArray<string> =>
  entries.flatMap((entry) =>
    (entry.model ?? []).flatMap((message) =>
      message.role === "assistant" && textOf(message) !== ""
        ? [textOf(message)]
        : []
    )
  );

describe("the background command stop route", () => {
  it.live(
    "ends one running command, streams its end to the work panel, and starts no turn",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-background-stop-");
        const root = path.join(dir, "project");

        mkdirSync(root);

        const brain = yield* Effect.acquireRelease(
          bootBrain({ dataDir: path.join(dir, "brain") }),
          (booted) => booted.stop
        );
        const device = yield* pairDevice(brain, "Background laptop");
        const requests: Array<ReadonlyArray<Message>> = [];

        yield* withApi(brain, device.token, (api) =>
          Effect.gen(function* () {
            yield* api.AddProject({
              projectId: ids.projectId,
              title: Title.make("Background stop"),
              root,
              isScratch: false,
            });
            yield* api.LaunchProjectThread(
              {
                threadId: ids.threadId,
                projectId: ids.projectId,
                launch: {
                  title: Option.none(),
                  model: Option.some(FAUX_MODEL),
                  workspace: {
                    _tag: "ProjectCheckout",
                    branch: Option.none(),
                    path: Option.none(),
                  },
                  modeCeiling: "full-access",
                  permissions: { mode: "full-access", allow: [] },
                  budget: NO_LIMIT_BUDGET,
                },
              },
              { consistency: "strong" }
            );
          })
        );
        yield* idle(brain);
        yield* drive(brain, requests);

        const ticketReply = yield* postJson(
          `${brain.server.baseUrl}/api/auth/ws-ticket`,
          {},
          bearer(device.token)
        );
        const { ticket } = yield* Schema.decodeUnknownEffect(Ticket)(
          ticketReply.body
        );
        const socket = yield* openSocket(
          `${brain.server.wsUrl}/api/threads/${ids.threadId}/transcript?ticket=${ticket}`
        ).pipe(
          Effect.flatMap((opened) =>
            opened._tag === "Open"
              ? Effect.succeed(opened.socket)
              : Effect.die(new SocketRefused({ code: opened.code }))
          )
        );
        yield* ask(brain, device.token, START);

        const started = yield* framed(socket, (commands) =>
          commands.some((line) => line.status === "running")
        ).pipe(
          Effect.flatMap((commands) => Effect.fromNullishOr(commands[0])),
          Effect.orDie
        );

        yield* idle(brain);

        const stopped = yield* stopAt(brain, device.token, started.commandId);
        const ended = yield* framed(socket, (commands) =>
          commands.some(
            (line) =>
              line.commandId === started.commandId && line.status === "stopped"
          )
        );
        const entries = yield* eventually(
          "the stopped command's note to land",
          brain.pi.readEntries(ids.threadId),
          (found) => commandNotesOf(found).length > 0
        );

        yield* idle(brain);

        const again = yield* stopAt(brain, device.token, started.commandId);
        const unknown = yield* stopAt(
          brain,
          device.token,
          started.commandId + 1000
        );
        const final = yield* brain.pi.readEntries(ids.threadId);

        expect({
          started: {
            command: started.command,
            ended: started.endedAt,
            exitCode: started.exitCode,
          },
          stop: [stopped.status, stopped.body],
          ended: ended.map((line) => [line.commandId, line.status]),
          notes: commandNotesOf(entries),
          wokenRuns: requests.filter((messages) =>
            lastUserText(messages).startsWith(NOTE_HEAD)
          ).length,
          replies: repliesOf(final),
          activity: yield* activityOf(brain),
          again: again.status,
          unknown: unknown.status,
        }).toStrictEqual({
          started: { command: COMMAND, ended: null, exitCode: null },
          stop: [200, { outcome: "stopped" }],
          ended: [[started.commandId, "stopped"]],
          notes: ["stopped"],
          wokenRuns: 0,
          replies: ["Started."],
          activity: Option.some("idle"),
          again: 409,
          unknown: 404,
        });
      }).pipe(Effect.scoped),
    STOP_LIMIT
  );
});
