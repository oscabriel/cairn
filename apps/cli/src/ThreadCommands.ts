import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import { BRAIN_KEY, ProjectId, ThreadId } from "@cairn/domain/Ids";
import { NonNegativeInt, Title } from "@cairn/domain/Types";
import { ThreadRow } from "@cairn/domain/views/ShellSidebarView";
import type { ShellSidebar } from "@cairn/domain/views/ShellSidebarView";
import { ThreadDetail } from "@cairn/domain/views/ThreadDetailView";
import { Effect, Option, Predicate, Schema, Stdio, Stream } from "effect";

import {
  hasSwitch,
  optionOf,
  parseArgs,
  positionalAt,
  requirePositional,
  UsageError,
} from "./Args.ts";
import type { ArgSpec, ParsedArgs } from "./Args.ts";
import { BrainRequestFailed, getJson, postJson } from "./BrainClient.ts";
import type { BrainTarget } from "./BrainClient.ts";
import { CliOutput } from "./CliOutput.ts";
import { configDirOf } from "./CliPaths.ts";
import { printableJson, readDomain } from "./DomainClient.ts";
import { HostsStore } from "./HostsStore.ts";
import { resolveTarget, TARGET_OPTIONS } from "./Targets.ts";

export const THREAD_SPEC: ArgSpec = {
  command: "thread",
  options: [...TARGET_OPTIONS, "messages"],
  switches: ["json"],
};

export const DEFAULT_SHOWN_MESSAGES = 10;

export const HISTORY_PAGE_LIMIT = 200;

export const HISTORY_PAGES_READ = 50;

export const STDIN_MESSAGE = "-";

export class MessageUnreadable extends Schema.TaggedError<MessageUnreadable>()(
  "MessageUnreadable",
  {
    message: Schema.String,
    operation: Schema.String,
  }
) {}

export const ThreadPlace = Schema.Literals(["project", "managed", "top_level"]);

export type ThreadPlace = typeof ThreadPlace.Type;

export const ListedThread = Schema.Struct({
  projectId: ProjectId,
  project: Title,
  place: ThreadPlace,
  thread: ThreadRow,
});

export type ListedThread = typeof ListedThread.Type;

const ListedThreads = Schema.Array(ListedThread);

export const MessageRole = Schema.Literals(["user", "assistant"]);

export type MessageRole = typeof MessageRole.Type;

export const ShownMessage = Schema.Struct({
  offset: NonNegativeInt,
  role: MessageRole,
  text: Schema.String,
});

export type ShownMessage = typeof ShownMessage.Type;

export const ShownThread = Schema.Struct({
  threadId: ThreadId,
  detail: ThreadDetail,
  messages: Schema.Array(ShownMessage),
});

export type ShownThread = typeof ShownThread.Type;

export const HistoryItem = Schema.Struct({
  offset: NonNegativeInt,
  role: Schema.String,
  content: Schema.Json,
});

export const HistoryWindow = Schema.Struct({
  entriesOffset: NonNegativeInt,
  activeEntries: NonNegativeInt,
  items: Schema.Array(HistoryItem),
});

export type HistoryWindow = typeof HistoryWindow.Type;

export const SentMessage = Schema.Struct({
  accepted: Schema.Boolean,
  requestId: Schema.String,
});

const SentReport = Schema.Struct({
  threadId: ThreadId,
  requestId: Schema.String,
});

const TextBlock = Schema.Struct({
  type: Schema.Literal("text"),
  text: Schema.String,
});

const decodeTextBlock = Schema.decodeUnknownOption(TextBlock);

const decodeThreadId = Schema.decodeOption(ThreadId);

const isMessageRole = Schema.is(MessageRole);

const NO_TITLE = "(untitled)";

export const listedThreadsOf = (
  sidebar: ShellSidebar
): ReadonlyArray<ListedThread> =>
  sidebar.rows.flatMap((row) => {
    const listed = (place: ThreadPlace) => (thread: ThreadRow) => ({
      projectId: row.projectId,
      project: row.title,
      place,
      thread,
    });

    return [
      ...Option.toArray(row.projectThread).map(listed("project")),
      ...row.managed.map(listed("managed")),
      ...row.topLevel.map(listed("top_level")),
    ];
  });

export const threadStatusOf = (thread: ThreadRow): string =>
  thread.pendingRequests > 0 ? "needs you" : thread.run.activity;

export const listedLine = (listed: ListedThread): string =>
  [
    listed.thread.threadId,
    threadStatusOf(listed.thread).padEnd(9),
    `${listed.project} / ${Option.getOrElse(listed.thread.title, () => NO_TITLE)}`,
  ].join("  ");

export const listedLines = (
  listed: ReadonlyArray<ListedThread>
): ReadonlyArray<string> =>
  listed.length === 0 ? ["no threads on this brain"] : listed.map(listedLine);

export const contentText = (content: Schema.Json): string => {
  if (Predicate.isString(content)) {
    return content;
  }

  return Array.isArray(content)
    ? content
        .flatMap((block) => Option.toArray(decodeTextBlock(block)))
        .map((block) => block.text)
        .join("\n")
    : "";
};

export const messagesOf = (
  items: HistoryWindow["items"]
): ReadonlyArray<ShownMessage> =>
  items.flatMap((item) => {
    const text = contentText(item.content).trim();

    return isMessageRole(item.role) && text.length > 0
      ? [{ offset: item.offset, role: item.role, text }]
      : [];
  });

export const shownLines = (
  threadId: ThreadId,
  thread: ThreadRecord,
  waitingAnswers: number,
  messages: ReadonlyArray<ShownMessage>
): ReadonlyArray<string> => [
  Option.getOrElse(thread.title, () => NO_TITLE),
  [
    threadId,
    thread.archived ? "archived" : thread.run.activity,
    Option.getOrElse(thread.model, () => "default model"),
  ].join("  "),
  ...(waitingAnswers > 0
    ? [`waiting for ${String(waitingAnswers)} answer(s)`]
    : []),
  ...(thread.run.activity === "failed"
    ? [
        `error: ${Option.getOrElse(thread.run.errorDetail, () => "the last run failed")}`,
      ]
    : []),
  ...messages.map((message) => `\n[${message.role}]\n${message.text}`),
];

const threadIdOf = Effect.fn("ThreadCommands.threadIdOf")(function* (
  parsed: ParsedArgs
) {
  const raw = yield* requirePositional(parsed, 1, "a thread id");
  const threadId = decodeThreadId(raw.trim());

  if (Option.isNone(threadId)) {
    return yield* new UsageError({
      message: `cairn thread ${raw} is not a thread id. Run cairn thread list for the ids.`,
      command: parsed.command,
    });
  }

  return threadId.value;
});

const shownCountOf = Effect.fn("ThreadCommands.shownCountOf")(function* (
  parsed: ParsedArgs
) {
  const raw = optionOf(parsed, "messages");

  if (Option.isNone(raw)) {
    return DEFAULT_SHOWN_MESSAGES;
  }

  const count = Number(raw.value);

  if (!Number.isInteger(count) || count < 0) {
    return yield* new UsageError({
      message: `cairn thread refused --messages ${raw.value}: it must be a whole number of 0 or more.`,
      command: parsed.command,
    });
  }

  return count;
});

const readStdin = Effect.fn("ThreadCommands.readStdin")(function* () {
  const stdio = yield* Stdio.Stdio;

  return yield* stdio.stdin.pipe(
    Stream.decodeText(),
    Stream.mkString,
    Effect.mapError(
      (cause) =>
        new MessageUnreadable({
          message: `cairn thread send could not read the message from standard input: ${cause.message}.`,
          operation: "reading standard input",
        })
    )
  );
});

const messageOf = Effect.fn("ThreadCommands.messageOf")(function* (
  parsed: ParsedArgs
) {
  const words = parsed.positionals.slice(2);

  if (words.length === 0) {
    return yield* new UsageError({
      message: `cairn thread send needs a message, or ${STDIN_MESSAGE} to read it from standard input.`,
      command: parsed.command,
    });
  }

  const text =
    words.length === 1 && words[0] === STDIN_MESSAGE
      ? yield* readStdin()
      : words.join(" ");

  if (text.trim().length === 0) {
    return yield* new UsageError({
      message: "cairn thread send refused an empty message.",
      command: parsed.command,
    });
  }

  return text;
});

const historyPath = (threadId: ThreadId, beforeOffset: Option.Option<number>) =>
  Option.match(beforeOffset, {
    onNone: () => `/api/threads/${encodeURIComponent(threadId)}/history`,
    onSome: (offset) =>
      `/api/threads/${encodeURIComponent(threadId)}/history?beforeOffset=${String(offset)}&limit=${String(HISTORY_PAGE_LIMIT)}`,
  });

const latestMessages = Effect.fn("ThreadCommands.latestMessages")(function* (
  target: BrainTarget,
  threadId: ThreadId,
  count: number
) {
  const operation = `reading thread ${threadId}'s messages`;
  let window = yield* getJson(
    target,
    historyPath(threadId, Option.none()),
    operation,
    HistoryWindow
  );
  const pages: Array<ReadonlyArray<ShownMessage>> = [messagesOf(window.items)];
  let found = pages[0]?.length ?? 0;

  while (
    found < count &&
    window.entriesOffset > 0 &&
    pages.length < HISTORY_PAGES_READ
  ) {
    window = yield* getJson(
      target,
      historyPath(threadId, Option.some(window.entriesOffset)),
      operation,
      HistoryWindow
    );

    const page = messagesOf(window.items);

    pages.unshift(page);
    found += page.length;
  }

  return count === 0 ? [] : pages.flat().slice(-count);
});

const listThreads = Effect.fn("ThreadCommands.listThreads")(function* (
  parsed: ParsedArgs,
  target: BrainTarget
) {
  const output = yield* CliOutput;
  const sidebar = yield* readDomain(target, "listing threads", (api) =>
    api.ShellSidebarView.get(BRAIN_KEY)
  );
  const listed = Option.match(Option.fromNullishOr(sidebar), {
    onNone: () => [],
    onSome: listedThreadsOf,
  });

  const lines = hasSwitch(parsed, "json")
    ? [yield* printableJson(ListedThreads, listed)]
    : listedLines(listed);

  return yield* Effect.forEach(lines, (line) => output.out(line), {
    discard: true,
  });
});

const showThread = Effect.fn("ThreadCommands.showThread")(function* (
  parsed: ParsedArgs,
  target: BrainTarget
) {
  const output = yield* CliOutput;
  const threadId = yield* threadIdOf(parsed);
  const count = yield* shownCountOf(parsed);
  const detail = yield* readDomain(
    target,
    `reading thread ${threadId}`,
    (api) => api.ThreadDetailView.get(threadId)
  );

  if (detail === null || detail.thread._tag === "Absent") {
    return yield* new BrainRequestFailed({
      message: `The brain has no thread ${threadId}. Run cairn thread list for the ids.`,
      operation: `reading thread ${threadId}`,
      reason: "refused",
      retryable: false,
    });
  }

  const messages = yield* latestMessages(target, threadId, count);
  const lines = hasSwitch(parsed, "json")
    ? [yield* printableJson(ShownThread, { threadId, detail, messages })]
    : shownLines(
        threadId,
        detail.thread,
        detail.approvals.filter((line) => line.approval.status === "pending")
          .length,
        messages
      );

  return yield* Effect.forEach(lines, (line) => output.out(line), {
    discard: true,
  });
});

const sendMessage = Effect.fn("ThreadCommands.sendMessage")(function* (
  parsed: ParsedArgs,
  target: BrainTarget
) {
  const output = yield* CliOutput;
  const threadId = yield* threadIdOf(parsed);
  const text = yield* messageOf(parsed);
  const sent = yield* postJson(
    target,
    `/api/threads/${encodeURIComponent(threadId)}/messages`,
    { text },
    `sending a message to thread ${threadId}`,
    SentMessage
  );

  return yield* output.out(
    hasSwitch(parsed, "json")
      ? yield* printableJson(SentReport, {
          threadId,
          requestId: sent.requestId,
        })
      : `sent to ${threadId} as request ${sent.requestId}`
  );
});

export const runThread = Effect.fn("ThreadCommands.runThread")(function* (
  argv: ReadonlyArray<string>
) {
  const parsed = yield* parseArgs(argv, THREAD_SPEC);
  const configDir = yield* configDirOf(
    "thread",
    optionOf(parsed, "config-dir")
  );
  const action = Option.getOrElse(positionalAt(parsed, 0), () => "list");

  return yield* Effect.gen(function* () {
    const resolved = yield* resolveTarget(parsed);

    switch (action) {
      case "list": {
        return yield* listThreads(parsed, resolved.target);
      }
      case "show": {
        return yield* showThread(parsed, resolved.target);
      }
      case "send": {
        return yield* sendMessage(parsed, resolved.target);
      }
      default: {
        return yield* new UsageError({
          message: `cairn thread has no ${action} action. Use list, show or send.`,
          command: "thread",
        });
      }
    }
  }).pipe(Effect.provide(HostsStore.layerFile({ configDir })));
});
