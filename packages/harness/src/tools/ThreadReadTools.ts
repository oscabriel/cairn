import { ThreadId } from "@cairn/domain/Ids";
import type { ProjectId } from "@cairn/domain/Ids";
import { NonNegativeInt, PositiveInt } from "@cairn/domain/Types";
import type {
  ModelSpec,
  RunActivity,
  ThreadRole,
  Title,
} from "@cairn/domain/Types";
import type { Context as ChordContext } from "@earendil-works/chord/context";
import type {
  Extension,
  ToolExecutionResult,
  ToolRegistration,
} from "@earendil-works/pi-durable";
import { defineExtension } from "@earendil-works/pi-durable";
import {
  Cause,
  Context,
  DateTime,
  Effect,
  Exit,
  Layer,
  Option,
  Result,
  Schema,
  SchemaTransformation,
} from "effect";

import { durableRunner } from "../pi/Durable.ts";
import type { DurableRunner } from "../pi/Durable.ts";
import { readThreadBinding } from "../pi/ThreadDoc.ts";
import type { ThreadBinding } from "../pi/ThreadDoc.ts";
import {
  FROM_THE_START,
  THREAD_READ_BUDGET,
  THREAD_READ_DEFAULT_ITEM_CHARS,
  THREAD_READ_DEFAULT_LIMIT,
  THREAD_READ_MAX_ITEM_CHARS,
  THREAD_READ_MAX_LIMIT,
  ThreadReadView,
} from "../transcript/ThreadPages.ts";
import type {
  PageItem,
  PageRequest,
  ThreadPage,
  ToolResultText,
} from "../transcript/ThreadPages.ts";
import { STOPPED_TEXT } from "./Attempt.ts";
import { errorResult } from "./CodingTools.ts";
import { threadLinkOf } from "./ModelsListing.ts";
import {
  toJsonValue,
  toolArgumentsDecoder,
  toolParameters,
} from "./SchemaParams.ts";
import { NO_ROLE_TEXT, UNBOUND_TEXT } from "./SubagentTools.ts";

export const THREAD_READ_TOOLS_EXTENSION = "cairn.thread-read-tools";

export const THREAD_LIST_TOOL = "thread_list";

export const THREAD_READ_TOOL = "thread_read";

export const THREAD_SEARCH_TOOL = "thread_search";

export const THREAD_READ_TOOLS: ReadonlyArray<string> = [
  THREAD_LIST_TOOL,
  THREAD_READ_TOOL,
  THREAD_SEARCH_TOOL,
];

export const THREAD_LIST_DEFAULT_LIMIT = 10;

export const THREAD_LIST_MAX_LIMIT = 100;

export const THREAD_SEARCH_DEFAULT_LIMIT = 10;

export const THREAD_SEARCH_MAX_LIMIT = 50;

export const THREAD_SEARCH_QUERY_MIN = 2;

export const THREAD_SEARCH_QUERY_MAX = 200;

export const ThreadPlace = Schema.Literals([
  "project_thread",
  "earlier_project_thread",
  "top_level",
  "subagent",
  "workflow_node",
  "judge",
]);

export type ThreadPlace = typeof ThreadPlace.Type;

export interface ListedThread {
  readonly threadId: ThreadId;
  readonly title: Option.Option<Title>;
  readonly place: ThreadPlace;
  readonly parentThreadId: Option.Option<ThreadId>;
  readonly activity: RunActivity;
  readonly archived: boolean;
  readonly model: Option.Option<ModelSpec>;
  readonly lastActivityAt: DateTime.Utc;
  readonly isCaller: boolean;
}

export interface ThreadListRequest {
  readonly callerThreadId: ThreadId;
  readonly titleContains: Option.Option<string>;
  readonly includeSubagents: boolean;
  readonly cursor: number;
  readonly limit: number;
}

export interface ThreadListing {
  readonly projectId: ProjectId;
  readonly projectTitle: Option.Option<Title>;
  readonly threads: ReadonlyArray<ListedThread>;
  readonly cursor: number;
  readonly total: number;
}

export interface ThreadReadRequest {
  readonly callerThreadId: ThreadId;
  readonly threadId: ThreadId;
  readonly page: PageRequest;
}

export interface ThreadReading {
  readonly thread: ListedThread;
  readonly page: ThreadPage;
}

export interface ThreadSearchRequest {
  readonly callerThreadId: ThreadId;
  readonly query: string;
  readonly limit: number;
}

export const FoundSource = Schema.Literals(["user", "assistant", "notice"]);

export type FoundSource = typeof FoundSource.Type;

export interface FoundMessage {
  readonly position: number;
  readonly source: FoundSource;
  readonly snippet: string;
  readonly matchingMessages: number;
}

export interface FoundThread {
  readonly threadId: ThreadId;
  readonly title: Option.Option<Title>;
  readonly titleMatch: boolean;
  readonly message: Option.Option<FoundMessage>;
}

export interface ThreadsFound {
  readonly hits: ReadonlyArray<FoundThread>;
  readonly more: boolean;
  readonly partial: boolean;
}

export const ThreadReadRefusal = Schema.Literals([
  "caller_unknown",
  "not_found",
  "other_project",
]);

export type ThreadReadRefusal = typeof ThreadReadRefusal.Type;

export class ThreadReadRefused extends Schema.TaggedError<ThreadReadRefused>()(
  "ThreadReadRefused",
  {
    threadId: ThreadId,
    reason: ThreadReadRefusal,
  }
) {}

export const ThreadReadOperation = Schema.Literals(["list", "read", "search"]);

export type ThreadReadOperation = typeof ThreadReadOperation.Type;

export class ThreadReadsUnavailable extends Schema.TaggedError<ThreadReadsUnavailable>()(
  "ThreadReadsUnavailable",
  {
    operation: ThreadReadOperation,
    retryable: Schema.Boolean,
    cause: Schema.Defect(),
  }
) {}

export type ThreadReadError = ThreadReadRefused | ThreadReadsUnavailable;

export class ThreadReader extends Context.Service<
  ThreadReader,
  {
    list(
      request: ThreadListRequest
    ): Effect.Effect<ThreadListing, ThreadReadError>;
    read(
      request: ThreadReadRequest
    ): Effect.Effect<ThreadReading, ThreadReadError>;
    search(
      request: ThreadSearchRequest
    ): Effect.Effect<ThreadsFound, ThreadReadError>;
  }
>()("cairn/harness/tools/ThreadReadTools/ThreadReader") {}

const trimmed = <A>(schema: Schema.Codec<A, string>, description: string) =>
  Schema.String.annotate({ description }).pipe(
    Schema.decodeTo(schema, SchemaTransformation.trim())
  );

const TitleFilter = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(256)
);

export const ThreadListArgs = Schema.Struct({
  title_contains: Schema.optionalKey(
    trimmed(
      TitleFilter,
      "Optional. Only threads whose title holds this text, ignoring case."
    )
  ),
  include_subagents: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "Optional, default true. false lists only top-level threads, leaving out subagents and workflow nodes.",
    })
  ),
  cursor: Schema.optionalKey(
    NonNegativeInt.annotate({
      description:
        "Optional, default 0. Where the page starts, as the last page's next cursor gave it.",
    })
  ),
  limit: Schema.optionalKey(
    PositiveInt.annotate({
      description: `Optional, default ${String(THREAD_LIST_DEFAULT_LIMIT)}, at most ${String(THREAD_LIST_MAX_LIMIT)}. How many threads to list.`,
    })
  ),
});

export type ThreadListArgs = typeof ThreadListArgs.Type;

const THREAD_ID_TEXT =
  "The thread's id, as thread_list, thread_search, a subagent tool or a cairn-thread:// link gave it.";

export const ThreadReadArgs = Schema.Struct({
  thread_id: trimmed(ThreadId, THREAD_ID_TEXT),
  view: Schema.optionalKey(
    ThreadReadView.annotate({
      description:
        "Optional, default messages: the user's messages, the brain inputs it was sent (a subagent's brief, notes, scheduled prompts) and the assistant's replies. activity shows every item: tool calls (one line each), tool results (one line each when a project thread reads), notices and compactions too.",
    })
  ),
  before_position: Schema.optionalKey(
    NonNegativeInt.annotate({
      description:
        "Optional. Read the newest items before this position, for older items: pass the earlier position a page gave.",
    })
  ),
  after_position: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(FROM_THE_START)).annotate({
      description:
        "Optional. Read forward from after this position: -1 reads from the start, then pass the later position a page gave.",
    })
  ),
  item_position: Schema.optionalKey(
    NonNegativeInt.annotate({
      description:
        "Optional. Read one item whose text was cut, from text_offset on.",
    })
  ),
  text_offset: Schema.optionalKey(
    NonNegativeInt.annotate({
      description:
        "Optional, default 0, with item_position: where in the item's text to start.",
    })
  ),
  limit: Schema.optionalKey(
    PositiveInt.annotate({
      description: `Optional, default ${String(THREAD_READ_DEFAULT_LIMIT)}, at most ${String(THREAD_READ_MAX_LIMIT)}. How many items to read.`,
    })
  ),
  max_chars_per_item: Schema.optionalKey(
    PositiveInt.annotate({
      description: `Optional, default ${String(THREAD_READ_DEFAULT_ITEM_CHARS)}, at most ${String(THREAD_READ_MAX_ITEM_CHARS)}. Each item's text is cut after this many characters.`,
    })
  ),
});

export type ThreadReadArgs = typeof ThreadReadArgs.Type;

const SearchQuery = Schema.String.check(
  Schema.isMinLength(THREAD_SEARCH_QUERY_MIN),
  Schema.isMaxLength(THREAD_SEARCH_QUERY_MAX)
);

export const ThreadSearchArgs = Schema.Struct({
  query: trimmed(
    SearchQuery,
    `What to find, ${String(THREAD_SEARCH_QUERY_MIN)} to ${String(THREAD_SEARCH_QUERY_MAX)} characters, matched as written, ignoring case, in titles and in the user's and the assistant's messages.`
  ),
  limit: Schema.optionalKey(
    PositiveInt.annotate({
      description: `Optional, default ${String(THREAD_SEARCH_DEFAULT_LIMIT)}, at most ${String(THREAD_SEARCH_MAX_LIMIT)}. How many threads to return.`,
    })
  ),
});

export type ThreadSearchArgs = typeof ThreadSearchArgs.Type;

export const ThreadReadDetails = Schema.Struct({
  threadIds: Schema.Array(ThreadId),
});

export const THREAD_LIST_DESCRIPTION =
  "List this project's threads, newest activity first: its project thread, the earlier project threads a refresh replaced, its other top-level threads and the subagents and workflow nodes they manage, each with its link, place, state and model. Page with cursor. To see what an earlier or sibling thread did, read it with thread_read. When you name a thread in your reply, write its link as given.";

export const THREAD_READ_DESCRIPTION = `Read any thread of this project by id, a page at a time. view messages (the default) or activity (every item, tool calls one line each). A project thread reads each tool result as a one-line summary: what a tool returned in full stays with the thread that called it, so ask that subagent, or start one. Newest items first; for older ones pass before_position as the page's earlier position; from the start pass after_position -1, then the page's later position. Text past max_chars_per_item is cut: read the rest with item_position and text_offset. A page holds at most ${String(THREAD_READ_BUDGET)} characters. When you name the thread in your reply, write its link as given.`;

export const THREAD_SEARCH_DESCRIPTION =
  "Search this project's threads by title and by message text (the user's typed text, the assistant's text and notices, ignoring case), titles first, then newest first. Each hit names the newest matching message's position, for thread_read. It searches the most recently active threads for a short time and says when it searched fewer. When you name a thread in your reply, write its link as given.";

export const THREAD_READ_REFUSED_TEXT = (tool: string) =>
  `${tool} is not available to a judge, so it did nothing.`;

const encodeDetails = toJsonValue(ThreadReadDetails);

const json = JSON.stringify;

const plural = (count: number, word: string): string =>
  `${String(count)} ${word}${count === 1 ? "" : "s"}`;

export const refusesRole = (role: ThreadRole): boolean => role === "judge";

interface Caller {
  readonly threadId: ThreadId;
  readonly role: ThreadRole;
}

const callerOf = (
  tool: string,
  binding: ThreadBinding
): Result.Result<Caller, string> => {
  if (Option.isNone(binding.threadId)) {
    return Result.fail(UNBOUND_TEXT(tool));
  }

  if (Option.isNone(binding.role)) {
    return Result.fail(NO_ROLE_TEXT(tool));
  }

  return refusesRole(binding.role.value)
    ? Result.fail(THREAD_READ_REFUSED_TEXT(tool))
    : Result.succeed({
        threadId: binding.threadId.value,
        role: binding.role.value,
      });
};

export const toolResultsFor = (reader: ThreadRole): ToolResultText =>
  reader === "project" ? "summary" : "whole";

const PLACE_WORDS: Readonly<Record<ThreadPlace, string>> = {
  project_thread: "project thread",
  earlier_project_thread: "earlier project thread",
  top_level: "top-level thread",
  subagent: "subagent",
  workflow_node: "workflow node",
  judge: "judge",
};

const stateWord = (thread: ListedThread): string =>
  thread.archived ? `archived, ${thread.activity}` : thread.activity;

const linkOf = (thread: {
  readonly threadId: ThreadId;
  readonly title: Option.Option<Title>;
}): string => threadLinkOf(thread.threadId, thread.title);

export const threadLine = (thread: ListedThread): string => {
  const parent = Option.match(thread.parentThreadId, {
    onNone: () => "",
    onSome: (parentId) => ` of ${parentId}`,
  });
  const model = Option.match(thread.model, {
    onNone: () => "",
    onSome: (spec) => `; model ${spec}`,
  });
  const caller = thread.isCaller ? " (this thread)" : "";

  return `- ${linkOf(thread)}${caller}: ${PLACE_WORDS[thread.place]}${parent}, ${stateWord(thread)}; id ${thread.threadId}${model}; last active ${DateTime.formatIso(thread.lastActivityAt)}.`;
};

export const listText = (listing: ThreadListing): string => {
  const project = Option.match(listing.projectTitle, {
    onNone: () => `project ${listing.projectId}`,
    onSome: (title) => `project ${json(title)} (${listing.projectId})`,
  });

  if (listing.threads.length === 0) {
    return listing.total === 0
      ? `No threads of ${project} match.`
      : `No threads past cursor ${String(listing.cursor)}; ${project} has ${plural(listing.total, "matching thread")}.`;
  }

  const shownEnd = listing.cursor + listing.threads.length;
  const next =
    shownEnd < listing.total
      ? `More threads: call ${THREAD_LIST_TOOL} with cursor ${String(shownEnd)}.`
      : "That is every matching thread.";

  return [
    `Threads ${String(listing.cursor + 1)} to ${String(shownEnd)} of ${String(listing.total)} in ${project}, newest activity first:`,
    ...listing.threads.map(threadLine),
    next,
  ].join("\n");
};

const itemHeader = (item: PageItem): string =>
  `[#${String(item.position)} ${item.label}]`;

const readOn = (threadId: ThreadId, page: ThreadPage): string =>
  page.view === "messages"
    ? `thread_id ${threadId}`
    : `thread_id ${threadId}, view ${page.view}`;

const itemCutNote = (
  threadId: ThreadId,
  page: ThreadPage,
  item: PageItem
): Option.Option<string> =>
  item.end < item.length
    ? Option.some(
        `[cut at ${String(item.end)} of ${String(item.length)} characters: read on with ${readOn(threadId, page)}, item_position ${String(item.position)}, text_offset ${String(item.end)}]`
      )
    : Option.none();

const itemText = (
  threadId: ThreadId,
  page: ThreadPage,
  item: PageItem
): string =>
  [
    itemHeader(item),
    ...(item.start > 0 ? [`[from character ${String(item.start)}]`] : []),
    item.text === "" ? "(no text)" : item.text,
    ...Option.toArray(itemCutNote(threadId, page, item)),
  ].join("\n");

const threadHeading = (thread: ListedThread): string => {
  const parent = Option.match(thread.parentThreadId, {
    onNone: () => "",
    onSome: (parentId) => ` of ${parentId}`,
  });

  return `Thread ${linkOf(thread)}: ${PLACE_WORDS[thread.place]}${parent}, ${stateWord(thread)}; id ${thread.threadId}.`;
};

const pageSpan = (page: ThreadPage): string => {
  const [first] = page.items;
  const last = page.items.at(-1);

  if (first === undefined || last === undefined) {
    return `None of its ${plural(page.total, "item")} in the ${page.view} view fall in that range.`;
  }

  if (page.oneItem) {
    return `The item at position ${String(first.position)}, one of ${plural(page.total, "item")} in the ${page.view} view.`;
  }

  return `Items at positions ${String(first.position)} to ${String(last.position)}, oldest first, ${plural(page.items.length, "item")} of ${String(page.total)} in the ${page.view} view.`;
};

const pageMoves = (
  threadId: ThreadId,
  page: ThreadPage
): ReadonlyArray<string> => [
  Option.match(page.earlier, {
    onNone: () => "Nothing comes before this page.",
    onSome: (position) =>
      `Earlier items: ${readOn(threadId, page)}, before_position ${String(position)}.`,
  }),
  Option.match(page.later, {
    onNone: () => "Nothing comes after this page.",
    onSome: (position) =>
      `Later items: ${readOn(threadId, page)}, after_position ${String(position)}.`,
  }),
];

export const readingText = (reading: ThreadReading): string => {
  const { page, thread } = reading;

  if (Option.isSome(page.missingItem)) {
    return [
      threadHeading(thread),
      `It has no item at position ${String(page.missingItem.value)} in the ${page.view} view. Read a page without item_position to see its positions.`,
    ].join("\n");
  }

  if (page.total === 0) {
    return [
      threadHeading(thread),
      `It has nothing to read in the ${page.view} view yet.`,
    ].join("\n");
  }

  return [
    threadHeading(thread),
    pageSpan(page),
    "",
    ...page.items.map((item) => itemText(thread.threadId, page, item)),
    ...(page.oneItem ? [] : ["", ...pageMoves(thread.threadId, page)]),
  ].join("\n");
};

const hitLine = (hit: FoundThread): ReadonlyArray<string> => [
  `- ${linkOf(hit)}: id ${hit.threadId}${hit.titleMatch ? "; title matches" : ""}${Option.match(
    hit.message,
    {
      onNone: () => ".",
      onSome: (message) =>
        `; ${plural(message.matchingMessages, "matching message")}, newest at position ${String(message.position)} (${message.source}).`,
    }
  )}`,
  ...Option.toArray(
    Option.map(hit.message, (message) => `  ${message.snippet}`)
  ),
];

export const foundText = (query: string, found: ThreadsFound): string => {
  const partial = found.partial
    ? [
        "The search read only the most recently active threads, or ran out of time, so older threads may match too.",
      ]
    : [];

  if (found.hits.length === 0) {
    return [
      `No thread of this project matches ${json(query)}.`,
      ...partial,
    ].join("\n");
  }

  return [
    `${plural(found.hits.length, "thread")} of this project match ${json(query)}:`,
    ...found.hits.flatMap(hitLine),
    ...(found.more ? ["More threads match: raise limit to see them."] : []),
    ...partial,
  ].join("\n");
};

const refusedText = (error: ThreadReadRefused): string => {
  switch (error.reason) {
    case "caller_unknown": {
      return "Cairn has no record of this thread, so it cannot read threads.";
    }
    case "not_found": {
      return `No thread ${error.threadId} exists. Call ${THREAD_LIST_TOOL} for this project's thread ids.`;
    }
    case "other_project": {
      return `Thread ${error.threadId} belongs to another project, so it was not read. A thread reads only its own project's threads.`;
    }
    default: {
      return error.reason satisfies never;
    }
  }
};

const OPERATION_WORDS: Readonly<Record<ThreadReadOperation, string>> = {
  list: "list this project's threads",
  read: "read the thread",
  search: "search this project's threads",
};

export const unavailableText = (error: ThreadReadsUnavailable): string =>
  `Cairn could not ${OPERATION_WORDS[error.operation]} just now. ${error.retryable ? "Try once more; if it fails again, tell the user." : "Tell the user."}`;

const said = (
  text: string,
  threadIds: ReadonlyArray<ThreadId>
): ToolExecutionResult => ({
  output: [{ type: "text", text }],
  details: encodeDetails({ threadIds }),
});

const run = async (
  runner: DurableRunner,
  effect: Effect.Effect<ToolExecutionResult, ThreadReadError>,
  context: ChordContext
): Promise<ToolExecutionResult> =>
  Exit.match(
    await runner.exit(
      effect.pipe(
        Effect.catchTags({
          ThreadReadRefused: (error) =>
            Effect.succeed(errorResult(refusedText(error))),
          ThreadReadsUnavailable: (error) =>
            Effect.succeed(errorResult(unavailableText(error))),
        })
      ),
      context
    ),
    {
      onSuccess: (result) => result,
      onFailure: (cause) =>
        errorResult(
          Cause.hasInterruptsOnly(cause) ? STOPPED_TEXT : Cause.pretty(cause)
        ),
    }
  );

export const pageRequestOf = (
  args: ThreadReadArgs,
  reader: ThreadRole
): PageRequest => ({
  view: args.view ?? "messages",
  toolResults: toolResultsFor(reader),
  before: Option.fromUndefinedOr(args.before_position),
  after: Option.fromUndefinedOr(args.after_position),
  item: Option.fromUndefinedOr(args.item_position),
  textOffset: args.text_offset ?? 0,
  limit: Math.min(
    args.limit ?? THREAD_READ_DEFAULT_LIMIT,
    THREAD_READ_MAX_LIMIT
  ),
  maxCharsPerItem: Math.min(
    args.max_chars_per_item ?? THREAD_READ_DEFAULT_ITEM_CHARS,
    THREAD_READ_MAX_ITEM_CHARS
  ),
  budget: THREAD_READ_BUDGET,
});

interface ToolSpec<A> {
  readonly name: string;
  readonly description: string;
  readonly parameters: Schema.Codec<A, unknown>;
  run(
    args: A,
    caller: Caller,
    context: ChordContext
  ): Promise<ToolExecutionResult>;
}

const registrationOf = <A>(spec: ToolSpec<A>): ToolRegistration => {
  const decode = toolArgumentsDecoder(spec.name, spec.parameters);

  return {
    name: spec.name,
    description: spec.description,
    parameters: toolParameters(spec.parameters),
    replay: "safe",
    execute: async (args: unknown, api, context) => {
      const binding = await readThreadBinding(api, api.conversationId, context);
      const caller = callerOf(spec.name, binding);

      if (Result.isFailure(caller)) {
        return errorResult(caller.failure);
      }

      const decoded = decode(args);

      if (Result.isFailure(decoded)) {
        return errorResult(decoded.failure.message);
      }

      return await spec.run(decoded.success, caller.success, context);
    },
  };
};

export class ThreadReadTools extends Context.Service<
  ThreadReadTools,
  { readonly extension: Extension }
>()("cairn/harness/tools/ThreadReadTools") {
  static readonly layerNoDeps = Layer.effect(
    ThreadReadTools,
    Effect.gen(function* () {
      const reader = yield* ThreadReader;
      const runner = yield* durableRunner;

      const list = registrationOf({
        name: THREAD_LIST_TOOL,
        description: THREAD_LIST_DESCRIPTION,
        parameters: ThreadListArgs,
        run: async (args, caller, context) =>
          await run(
            runner,
            reader
              .list({
                callerThreadId: caller.threadId,
                titleContains: Option.fromUndefinedOr(args.title_contains),
                includeSubagents: args.include_subagents ?? true,
                cursor: args.cursor ?? 0,
                limit: Math.min(
                  args.limit ?? THREAD_LIST_DEFAULT_LIMIT,
                  THREAD_LIST_MAX_LIMIT
                ),
              })
              .pipe(
                Effect.map((listing) =>
                  said(
                    listText(listing),
                    listing.threads.map((thread) => thread.threadId)
                  )
                )
              ),
            context
          ),
      });

      const read = registrationOf({
        name: THREAD_READ_TOOL,
        description: THREAD_READ_DESCRIPTION,
        parameters: ThreadReadArgs,
        run: async (args, caller, context) =>
          await run(
            runner,
            reader
              .read({
                callerThreadId: caller.threadId,
                threadId: args.thread_id,
                page: pageRequestOf(args, caller.role),
              })
              .pipe(
                Effect.map((reading) =>
                  said(readingText(reading), [reading.thread.threadId])
                )
              ),
            context
          ),
      });

      const search = registrationOf({
        name: THREAD_SEARCH_TOOL,
        description: THREAD_SEARCH_DESCRIPTION,
        parameters: ThreadSearchArgs,
        run: async (args, caller, context) =>
          await run(
            runner,
            reader
              .search({
                callerThreadId: caller.threadId,
                query: args.query,
                limit: Math.min(
                  args.limit ?? THREAD_SEARCH_DEFAULT_LIMIT,
                  THREAD_SEARCH_MAX_LIMIT
                ),
              })
              .pipe(
                Effect.map((found) =>
                  said(
                    foundText(args.query, found),
                    found.hits.map((hit) => hit.threadId)
                  )
                )
              ),
            context
          ),
      });

      return ThreadReadTools.of({
        extension: defineExtension({
          name: THREAD_READ_TOOLS_EXTENSION,
          tools: [list, read, search],
        }),
      });
    })
  );
}
