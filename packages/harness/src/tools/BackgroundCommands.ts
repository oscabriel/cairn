import { ThreadId } from "@cairn/domain/Ids";
import { HarnessNote } from "@cairn/domain/Ports";
import type { CommandEnding } from "@cairn/domain/Ports";
import type { ThreadRole } from "@cairn/domain/Types";
import type { Context as ChordContext } from "@earendil-works/chord/context";
import { withAbortSignal } from "@earendil-works/chord/context";
import { defineDoc, defineTask } from "@earendil-works/pi-durable";
import type {
  AnyTask,
  CommitChange,
  ConversationId,
  Harness,
  HarnessInspection,
  JsonObject,
  RunningTask,
  TaskId,
  TaskRuntime,
  ToolExecutionApi,
  ToolExecutionResult,
  ToolPark,
  ToolRegistration,
  Tx,
} from "@earendil-works/pi-durable";
import {
  Duration,
  Effect,
  FileSystem,
  Function,
  Option,
  Result,
  Schema,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { durable, durableRunner } from "../pi/Durable.ts";
import type { DurableRunner } from "../pi/Durable.ts";
import { admitNote } from "../pi/WakeBatching.ts";
import type { NotePlacement } from "../pi/WakeBatching.ts";
import { BackgroundCommandStatus } from "../transcript/TranscriptHub.ts";
import type {
  BackgroundCommandLine,
  LiveDelta,
} from "../transcript/TranscriptHub.ts";
import { toJsonValue, toolArgumentsDecoder } from "./SchemaParams.ts";
import { bashEnvironment, toolScopeOf } from "./ToolScope.ts";

export const BACKGROUND_COMMAND_TASK = "cairn.background-command";

export const BACKGROUND_DOC_KIND = "cairn.background";

export const MAX_LIVE_COMMANDS = 8;

export const COMMAND_TIME_LIMIT = Duration.hours(6);

export const NOTE_TAIL_CHARS = 4000;

const COMMAND_LINE_LIMIT = 400;

const TAIL_BUFFER_BYTES = 32 * 1024;

const KEPT_ENDED_COMMANDS = 16;

const FORCE_KILL_AFTER = Duration.seconds(5);

const PROC_START_TICKS_FIELD = 19;

export type BackgroundCommandRecord = JsonObject & {
  command: string;
  startedAt: number;
  pid: number | null;
  status: "running" | CommandEnding;
  exitCode: number | null;
  signal: string | null;
  endedAt: number | null;
  tail: string;
};

export type BackgroundState = JsonObject & {
  commands: Record<string, BackgroundCommandRecord>;
};

export const BackgroundDoc = defineDoc<BackgroundState>({
  kind: BACKGROUND_DOC_KIND,
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ commands: {} }),
  checkpointWhen: (_value, _ops, { deltasSinceBase }) => deltasSinceBase >= 32,
});

export class BackgroundCommandFailed extends Schema.TaggedError<BackgroundCommandFailed>()(
  "BackgroundCommandFailed",
  {
    operation: Schema.Literals(["record_pid", "end_stray"]),
    pid: Schema.Int,
    message: Schema.String,
    cause: Schema.Defect(),
  }
) {}

type CommandEndedNote = Extract<HarnessNote, { readonly _tag: "CommandEnded" }>;

type CommandInput = JsonObject & {
  command: string;
  cwd: string;
  threadId: string | null;
};

type CommandCheckpoint =
  | { phase: "launch" }
  | { phase: "running"; pid: number | null; startTicks: string | null };

interface CommandTail {
  readonly text: string;
  readonly truncated: boolean;
}

interface CommandFinish {
  readonly ending: CommandEnding;
  readonly exitCode: Option.Option<number>;
  readonly signal: Option.Option<string>;
  readonly tail: CommandTail;
}

interface TailBuffer {
  push(chunk: Uint8Array): void;
  read(): CommandTail;
}

interface LiveCommand {
  readonly tail: TailBuffer;
  finished: Option.Option<CommandFinish>;
}

export interface BackgroundCommands {
  readonly task: AnyTask;
  withBackground(bash: ToolRegistration): ToolRegistration;
}

const LOW_SURROGATE = /^[\uDC00-\uDFFF]/u;

const NO_TAIL: CommandTail = { text: "", truncated: false };

const decodeThreadId = Schema.decodeUnknownOption(ThreadId);

const encodeNote = toJsonValue(HarnessNote);

const startedText = (taskId: TaskId): string =>
  `Started background command ${String(taskId)}. It runs on its own, for at most ${String(Duration.toHours(COMMAND_TIME_LIMIT))} hours; when it ends, its exit code and the end of its output reach this thread as a note that wakes it. End your turn rather than wait for it, or keep working. Stopping the thread ends it.`;

const fullText = (live: number): string =>
  `bash refused to start a background command: this thread already runs ${String(live)} of at most ${String(MAX_LIVE_COMMANDS)}. Wait for one to end, or run this one in the foreground.`;

const withoutCwdText =
  "bash has no working directory for this thread, so it cannot start a background command.";

const BACKGROUND_ROLES: ReadonlySet<ThreadRole> = new Set([
  "project",
  "scratch",
]);

const outsideRoleText =
  "bash refused to start a background command: only a project or scratch thread can run one. Run it in the foreground with timeoutSeconds, or hand it back to the thread that started you.";

export const cutCommandLine = (command: string): string =>
  command.length <= COMMAND_LINE_LIMIT
    ? command
    : `${command.slice(0, COMMAND_LINE_LIMIT)}...`;

export const tailOf = (bytes: Uint8Array, dropped: number): CommandTail => {
  const text = new TextDecoder().decode(bytes).replace(/\n+$/u, "");

  if (text.length <= NOTE_TAIL_CHARS) {
    return { text, truncated: dropped > 0 };
  }

  const cut = text.slice(-NOTE_TAIL_CHARS).replace(LOW_SURROGATE, "");
  const lineStart = cut.indexOf("\n");

  return {
    text: lineStart === -1 ? cut : cut.slice(lineStart + 1),
    truncated: true,
  };
};

const makeTailBuffer = (): TailBuffer => {
  const chunks: Array<Uint8Array> = [];
  let kept = 0;
  let dropped = 0;

  return {
    push: (chunk) => {
      chunks.push(chunk);
      kept += chunk.length;

      let [first] = chunks;

      while (first !== undefined && kept - first.length >= TAIL_BUFFER_BYTES) {
        chunks.shift();
        kept -= first.length;
        dropped += first.length;
        [first] = chunks;
      }
    },
    read: () => {
      const joined = new Uint8Array(kept);
      let offset = 0;

      for (const chunk of chunks) {
        joined.set(chunk, offset);
        offset += chunk.length;
      }

      return tailOf(joined, dropped);
    },
  };
};

const ENDING_WORDS: Readonly<Record<CommandEnding, string>> = {
  exited: "exited",
  killed: "was killed",
  timed_out: `ran for ${String(Duration.toHours(COMMAND_TIME_LIMIT))} hours, its limit, so Cairn stopped it`,
  stopped: "was stopped before it finished; this note did not wake the thread",
  cut_off:
    "was cut off when the brain restarted, so it did not finish; run it again if it is still needed",
  not_started: "could not start",
};

const endingLine = (note: CommandEndedNote): string => {
  const head = `Cairn note: background command ${String(note.commandId)}`;

  if (note.ending === "exited") {
    return Option.match(note.exitCode, {
      onNone: () => `${head} exited.`,
      onSome: (code) =>
        code === 0
          ? `${head} finished: exit code 0.`
          : `${head} failed: exit code ${String(code)}.`,
    });
  }

  if (note.ending === "killed") {
    return Option.match(note.signal, {
      onNone: () => `${head} was killed.`,
      onSome: (signal) => `${head} was killed by ${signal}.`,
    });
  }

  return `${head} ${ENDING_WORDS[note.ending]}.`;
};

const outputLines = (note: CommandEndedNote): ReadonlyArray<string> => {
  if (note.ending === "not_started") {
    return [`Error: ${note.tail}`];
  }

  if (note.tail === "") {
    return ["It printed nothing."];
  }

  return [
    note.truncated
      ? `The end of its output, cut to the last ${String(NOTE_TAIL_CHARS)} characters or fewer:`
      : "Its output:",
    note.tail,
  ];
};

export const commandEndedText = (note: CommandEndedNote): string =>
  [
    [endingLine(note), `Command: ${note.command}`].join("\n"),
    outputLines(note).join("\n"),
  ].join("\n\n");

const noteOf = (
  taskId: TaskId,
  input: CommandInput,
  finish: CommandFinish
): CommandEndedNote => ({
  _tag: "CommandEnded",
  commandId: taskId,
  command: cutCommandLine(input.command),
  ending: finish.ending,
  exitCode: finish.exitCode,
  signal: finish.signal,
  tail: finish.tail.text,
  truncated: finish.tail.truncated,
});

const finishWith = (
  ending: CommandEnding,
  tail: CommandTail
): CommandFinish => ({
  ending,
  exitCode: Option.none(),
  signal: Option.none(),
  tail,
});

const LIVE_STATUSES = [
  "pending",
  "running",
  "waiting",
  "sleeping",
  "completing",
] as const;

const liveCommandCount = async (
  tx: Tx,
  conversationId: ConversationId
): Promise<number> => {
  const pages = await Promise.all(
    LIVE_STATUSES.map(
      async (status) =>
        await tx.scanTasks(
          { conversationId, kind: BACKGROUND_COMMAND_TASK, status },
          MAX_LIVE_COMMANDS + 1
        )
    )
  );

  return pages.reduce((total, page) => total + page.items.length, 0);
};

const recordStart = (
  state: BackgroundState,
  taskId: TaskId,
  command: string,
  now: number
): void => {
  state.commands[String(taskId)] = {
    command: cutCommandLine(command),
    startedAt: now,
    pid: null,
    status: "running",
    exitCode: null,
    signal: null,
    endedAt: null,
    tail: "",
  };
};

const pruneEnded = (state: BackgroundState): void => {
  const ended = Object.entries(state.commands)
    .filter(([, record]) => record.endedAt !== null)
    .toSorted(
      ([, left], [, right]) => (right.endedAt ?? 0) - (left.endedAt ?? 0)
    );

  if (ended.length <= KEPT_ENDED_COMMANDS) {
    return;
  }

  const dropped = new Set(ended.slice(KEPT_ENDED_COMMANDS).map(([key]) => key));

  state.commands = Object.fromEntries(
    Object.entries(state.commands).filter(([key]) => !dropped.has(key))
  );
};

const recordEnd = (
  state: BackgroundState,
  taskId: TaskId,
  finish: CommandFinish,
  now: number
): void => {
  const record = state.commands[String(taskId)];

  if (record !== undefined) {
    record.status = finish.ending;
    record.exitCode = Option.getOrNull(finish.exitCode);
    record.signal = Option.getOrNull(finish.signal);
    record.endedAt = now;
    record.tail = finish.tail.text;
  }

  pruneEnded(state);
};

export const backgroundCommandsOf = (
  inspection: HarnessInspection,
  conversationId: ConversationId
): ReadonlyArray<TaskId> =>
  inspection.tasks
    .map((task) => task.record)
    .filter(
      (record) =>
        record.kind === BACKGROUND_COMMAND_TASK &&
        record.conversationId === conversationId
    )
    .map((record) => record.id);

export const endBackgroundCommands = Effect.fn(
  "BackgroundCommands.endBackgroundCommands"
)(function* (harness: Harness, conversationId: ConversationId) {
  const inspection = yield* durable(
    "inspect",
    async (context) => await harness.inspect(context)
  );
  const commands = backgroundCommandsOf(inspection, conversationId);

  yield* Effect.forEach(
    commands,
    (taskId) =>
      durable("end-background-command", async (context) => {
        await harness.abortTask(taskId, context);
        await harness.waitForTask(taskId, context);
      }),
    { concurrency: "unbounded", discard: true }
  );

  return commands;
});

export type BackgroundStopOutcome = "stopped" | "ended" | "not_found";

export const stopBackgroundCommand = Effect.fn(
  "BackgroundCommands.stopBackgroundCommand"
)(function* (harness: Harness, conversationId: ConversationId, taskId: TaskId) {
  const record = yield* durable(
    "get-background-command",
    async (context) => await harness.getTask(taskId, context)
  );

  if (
    record === undefined ||
    record.kind !== BACKGROUND_COMMAND_TASK ||
    record.conversationId !== conversationId
  ) {
    return "not_found" satisfies BackgroundStopOutcome;
  }

  if (record.state.status === "terminal") {
    return "ended" satisfies BackgroundStopOutcome;
  }

  const marked = yield* durable(
    "stop-background-command",
    async (context) => await harness.abortTask(taskId, context)
  );

  if (marked === "terminal") {
    return "ended" satisfies BackgroundStopOutcome;
  }

  yield* durable("wait-background-command", async (context) => {
    await harness.waitForTask(taskId, context);
  });

  return "stopped" satisfies BackgroundStopOutcome;
});

const BackgroundDocShape = Schema.Struct({
  commands: Schema.Record(
    Schema.String,
    Schema.Struct({
      command: Schema.String,
      startedAt: Schema.Finite,
      status: BackgroundCommandStatus,
      exitCode: Schema.NullOr(Schema.Int),
      signal: Schema.NullOr(Schema.String),
      endedAt: Schema.NullOr(Schema.Finite),
    })
  ),
});

const decodeBackgroundDoc = Schema.decodeUnknownOption(BackgroundDocShape);

export const backgroundLinesOf = (
  value: unknown
): ReadonlyArray<BackgroundCommandLine> =>
  Option.match(decodeBackgroundDoc(value), {
    onNone: () => [],
    onSome: (state) =>
      Object.entries(state.commands)
        .flatMap(([key, record]): ReadonlyArray<BackgroundCommandLine> => {
          const commandId = Number(key);

          return Number.isSafeInteger(commandId)
            ? [
                {
                  commandId,
                  command: record.command,
                  status: record.status,
                  startedAt: record.startedAt,
                  endedAt: record.endedAt,
                  exitCode: record.exitCode,
                  signal: record.signal,
                },
              ]
            : [];
        })
        .toSorted((left, right) => left.commandId - right.commandId),
  });

interface BackgroundFeed {
  lines: ReadonlyArray<BackgroundCommandLine>;
  heard: boolean;
  joined: boolean;
  sent: string;
}

const backgroundChangeOf = (
  change: CommitChange,
  conversationId: ConversationId
): Option.Option<ReadonlyArray<BackgroundCommandLine>> => {
  if (
    change.type !== "document" ||
    change.record.kind !== BACKGROUND_DOC_KIND ||
    change.conversationId !== conversationId
  ) {
    return Option.none();
  }

  return Option.some(
    change.kind === "change" ? backgroundLinesOf(change.value) : []
  );
};

export const observeBackground = Effect.fnUntraced(function* (
  harness: Harness,
  conversationId: ConversationId,
  offer: (delta: LiveDelta) => void
) {
  const feed: BackgroundFeed = {
    lines: [],
    heard: false,
    joined: false,
    sent: "[]",
  };

  const emit = () => {
    if (!feed.joined) {
      return;
    }

    const signature = JSON.stringify(feed.lines);

    if (signature !== feed.sent) {
      feed.sent = signature;
      offer({ _tag: "Background", commands: feed.lines });
    }
  };

  yield* Effect.acquireRelease(
    Effect.sync(() =>
      harness.observeCommits({
        advance: (publication) => {
          for (const change of publication.changes) {
            const lines = backgroundChangeOf(change, conversationId);

            if (Option.isSome(lines)) {
              feed.lines = lines.value;
              feed.heard = true;
              emit();
            }
          }
        },
        end: Function.constVoid,
      })
    ),
    (observation) =>
      Effect.sync(() => {
        observation.detach();
      })
  );

  const current = yield* durable(
    "snapshot-background",
    async (context) =>
      await harness.snapshot(BackgroundDoc, conversationId, context)
  );

  if (!feed.heard) {
    feed.lines = backgroundLinesOf(current ?? { commands: {} });
  }

  feed.joined = true;
  emit();
});

export const processStartTicks = Effect.fnUntraced(function* (pid: number) {
  const fs = yield* FileSystem.FileSystem;
  const stat = yield* fs
    .readFileString(`/proc/${String(pid)}/stat`)
    .pipe(Effect.option);

  return Option.flatMap(stat, (text) =>
    Option.fromUndefinedOr(
      text
        .slice(text.lastIndexOf(")") + 2)
        .split(" ")
        .at(PROC_START_TICKS_FIELD)
    )
  );
});

export const endStrayCommand = Effect.fn("BackgroundCommands.endStrayCommand")(
  function* (pid: number, startTicks: string) {
    const current = yield* processStartTicks(pid);

    if (!Option.contains(current, startTicks)) {
      return false;
    }

    return yield* Effect.try({
      try: () => process.kill(-pid, "SIGKILL"),
      catch: (cause) =>
        new BackgroundCommandFailed({
          operation: "end_stray",
          pid,
          message: `BackgroundCommands could not stop the process group of pid ${String(pid)} that a restart left running. Inspect it and stop it by hand.`,
          cause,
        }),
    }).pipe(
      Effect.catchTag("BackgroundCommandFailed", (failure) =>
        Effect.logWarning(failure.message, failure.cause).pipe(Effect.as(false))
      )
    );
  }
);

const BackgroundBashArgs = Schema.Struct({
  command: Schema.String.check(Schema.isMinLength(1)),
  background: Schema.Literal(true),
});

const decodeBackgroundArgs = toolArgumentsDecoder("bash", BackgroundBashArgs);

const errorText = (text: string): ToolExecutionResult => ({
  output: [{ type: "text", text }],
  isError: true,
});

const commandLine = (
  message: string,
  event: string,
  taskId: TaskId,
  conversationId: ConversationId,
  fields: Readonly<Record<string, unknown>> = {}
) =>
  Effect.logInfo(message).pipe(
    Effect.annotateLogs({
      event,
      taskId,
      conversationId,
      ...fields,
    })
  );

export const backgroundCommands: Effect.Effect<
  BackgroundCommands,
  never,
  ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem
> = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fs = yield* FileSystem.FileSystem;
  const runner: DurableRunner = yield* durableRunner;
  const live = new Map<TaskId, LiveCommand>();

  const withFs = <A, E>(
    effect: Effect.Effect<A, E, FileSystem.FileSystem>
  ): Effect.Effect<A, E> =>
    Effect.provideService(effect, FileSystem.FileSystem, fs);

  const recordPid = Effect.fnUntraced(function* (
    runtime: TaskRuntime<CommandInput, CommandCheckpoint, null, object>,
    pid: number,
    context: ChordContext
  ) {
    const startTicks = Option.getOrNull(yield* withFs(processStartTicks(pid)));

    yield* Effect.tryPromise({
      try: async () => {
        await runtime.commit(async (tx) => {
          const state = await tx.doc(BackgroundDoc, runtime.conversationId);
          const record = state.commands[String(runtime.taskId)];

          if (record !== undefined) {
            record.pid = pid;
          }

          return {
            status: "running",
            checkpoint: { phase: "running", pid, startTicks },
          };
        }, context);
      },
      catch: (cause) =>
        new BackgroundCommandFailed({
          operation: "record_pid",
          pid,
          message: `BackgroundCommands could not record pid ${String(pid)} of background command ${String(runtime.taskId)}, so it stopped the command.`,
          cause,
        }),
    });
    yield* commandLine(
      "background command started",
      "background_command.started",
      runtime.taskId,
      runtime.conversationId,
      { pid }
    );
  });

  const runCommand = Effect.fnUntraced(function* (
    input: CommandInput,
    tail: TailBuffer,
    onStarted: (pid: number) => Effect.Effect<void, BackgroundCommandFailed>
  ) {
    const env = yield* bashEnvironment(decodeThreadId(input.threadId));
    const spawned = yield* spawner
      .spawn(
        ChildProcess.make("bash", ["-c", input.command], {
          cwd: input.cwd,
          env,
          extendEnv: false,
          detached: true,
          stdin: "ignore",
          forceKillAfter: FORCE_KILL_AFTER,
        })
      )
      .pipe(Effect.result);

    if (Result.isFailure(spawned)) {
      return finishWith("not_started", {
        text: spawned.failure.message.slice(0, NOTE_TAIL_CHARS),
        truncated: false,
      });
    }

    const handle = spawned.success;

    yield* onStarted(handle.pid);

    const status = yield* handle.all.pipe(
      Stream.runForEach((chunk) =>
        Effect.sync(() => {
          tail.push(chunk);
        })
      ),
      Effect.ignore,
      Effect.andThen(handle.exitStatus),
      Effect.option,
      Effect.timeoutOption(COMMAND_TIME_LIMIT)
    );

    if (Option.isNone(status)) {
      return finishWith("timed_out", tail.read());
    }

    return Option.match(status.value, {
      onNone: () => finishWith("exited", tail.read()),
      onSome: (found): CommandFinish =>
        found._tag === "Exited"
          ? {
              ...finishWith("exited", tail.read()),
              exitCode: Option.some(Number(found.code)),
            }
          : {
              ...finishWith("killed", tail.read()),
              signal: Option.some(found.signal),
            },
    });
  }, Effect.scoped);

  const settle = async (
    task: RunningTask<CommandInput, CommandCheckpoint, null>,
    runtime: TaskRuntime<CommandInput, CommandCheckpoint, null, object>,
    finish: CommandFinish,
    wake: boolean,
    context: ChordContext
  ): Promise<void> => {
    const note = noteOf(task.id, task.input, finish);
    const handle = await runtime.conversation(runtime.conversationId, context);
    const now = runtime.now();
    const placement: { value: NotePlacement | "no_conversation" } = {
      value: "no_conversation",
    };

    await runtime.commit(async (tx) => {
      if (handle !== undefined) {
        const admitted = await admitNote(handle, tx, {
          requestId: `command-ended:${String(task.id)}`,
          note,
          text: commandEndedText(note),
          data: encodeNote(note),
          wake,
          now,
        });

        placement.value = admitted.placement;
      }

      recordEnd(
        await tx.doc(BackgroundDoc, runtime.conversationId),
        task.id,
        finish,
        now
      );

      return {
        status: "terminal",
        outcome:
          finish.ending === "stopped"
            ? { status: "aborted" }
            : { status: "completed", result: null },
      };
    }, context);

    live.delete(task.id);

    await runner.run(
      commandLine(
        "background command ended",
        "background_command.ended",
        task.id,
        runtime.conversationId,
        {
          ending: finish.ending,
          exitCode: Option.getOrNull(finish.exitCode),
          placement: placement.value,
        }
      ),
      context
    );
  };

  const endStray = async (
    checkpoint: CommandCheckpoint,
    context: ChordContext
  ): Promise<void> => {
    if (
      checkpoint.phase === "running" &&
      checkpoint.pid !== null &&
      checkpoint.startTicks !== null
    ) {
      await runner.run(
        withFs(endStrayCommand(checkpoint.pid, checkpoint.startTicks)),
        context
      );
    }
  };

  const task = defineTask<CommandInput, CommandCheckpoint, null>({
    name: BACKGROUND_COMMAND_TASK,
    version: 1,
    initial: () => ({ phase: "launch" }),
    phases: {
      launch: async (current, runtime, context) => {
        await runtime.commit(
          () => ({
            status: "running",
            checkpoint: { phase: "running", pid: null, startTicks: null },
          }),
          context
        );

        const command: LiveCommand = {
          tail: makeTailBuffer(),
          finished: Option.none(),
        };
        const signalled = withAbortSignal(runtime.signal, context);

        live.set(current.id, command);

        const finish = await runner.run(
          runCommand(current.input, command.tail, (pid) =>
            recordPid(runtime, pid, signalled)
          ),
          signalled
        );

        command.finished = Option.some(finish);

        await settle(current, runtime, finish, true, context);
      },
      running: async (current, runtime, context) => {
        await endStray(current.state.checkpoint, context);
        await settle(
          current,
          runtime,
          finishWith("cut_off", NO_TAIL),
          true,
          context
        );
      },
    },
    abort: async (current, runtime, context) => {
      await endStray(current.state.checkpoint, context);

      const known = Option.fromUndefinedOr(live.get(current.id));
      const finish = Option.match(known, {
        onNone: () => finishWith("stopped", NO_TAIL),
        onSome: (command) =>
          Option.getOrElse(command.finished, () =>
            finishWith("stopped", command.tail.read())
          ),
      });

      await settle(
        current,
        runtime,
        { ...finish, ending: "stopped" },
        false,
        context
      );
    },
  });

  const start = async (
    command: string,
    api: ToolExecutionApi,
    context: ChordContext
  ): Promise<ToolExecutionResult> => {
    const found = await toolScopeOf(api, context);

    if (Option.isNone(found)) {
      return errorText(withoutCwdText);
    }

    const scope = found.value;

    if (!Option.exists(scope.role, (role) => BACKGROUND_ROLES.has(role))) {
      await runner.run(
        commandLine(
          "background command refused",
          "background_command.refused",
          api.taskId,
          api.conversationId,
          { reason: "role" }
        ),
        context
      );

      return errorText(outsideRoleText);
    }

    const now = api.now();
    const started = await api.commit(async (tx) => {
      const count = await liveCommandCount(tx, api.conversationId);

      if (count >= MAX_LIVE_COMMANDS) {
        return { _tag: "Full" as const, count };
      }

      const taskId = await tx.createTask(
        task,
        {
          command,
          cwd: scope.cwd,
          threadId: Option.getOrNull(scope.threadId),
        },
        {
          ownership: { kind: "conversation" },
          conversationId: api.conversationId,
          background: true,
        }
      );

      recordStart(
        await tx.doc(BackgroundDoc, api.conversationId),
        taskId,
        command,
        now
      );

      return { _tag: "Started" as const, taskId };
    }, context);

    if (started._tag === "Full") {
      await runner.run(
        commandLine(
          "background command refused",
          "background_command.refused",
          api.taskId,
          api.conversationId,
          { reason: "full", live: started.count }
        ),
        context
      );

      return errorText(fullText(started.count));
    }

    return { output: [{ type: "text", text: startedText(started.taskId) }] };
  };

  const withBackground = (bash: ToolRegistration): ToolRegistration => ({
    ...bash,
    execute: async (
      args: unknown,
      api: ToolExecutionApi,
      context: ChordContext
    ): Promise<ToolExecutionResult | ToolPark> => {
      const decoded = decodeBackgroundArgs(args);

      return Result.isSuccess(decoded)
        ? await start(decoded.success.command, api, context)
        : await bash.execute(args, api, context);
    },
  });

  return { task, withBackground };
});
