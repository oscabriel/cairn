import type {
  AssistantMessage,
  Message,
  TextContent,
  ThinkingContent,
  ToolCall,
  ToolResultMessage,
} from "@earendil-works/pi-ai";
import { Option, Schema } from "effect";

const T3Item = Schema.Struct({
  type: Schema.String,
  startedAtMs: Schema.Finite,
  completedAtMs: Schema.OptionFromNullOr(Schema.Finite),
  text: Schema.OptionFromNullOr(Schema.String),
  toolName: Schema.OptionFromNullOr(Schema.String),
  title: Schema.OptionFromNullOr(Schema.String),
  input: Schema.OptionFromNullOr(Schema.String),
  arguments: Schema.OptionFromNullOr(Schema.Record(Schema.String, Schema.Json)),
  output: Schema.OptionFromNullOr(Schema.String),
  path: Schema.OptionFromNullOr(Schema.String),
  created: Schema.Boolean,
  isError: Schema.Boolean,
});

export type T3Item = typeof T3Item.Type;

const T3Run = Schema.Struct({
  ordinal: Schema.Int,
  requestedAtMs: Schema.Finite,
  completedAtMs: Schema.OptionFromNullOr(Schema.Finite),
  items: Schema.Array(T3Item),
});

export type T3Run = typeof T3Run.Type;

export const T3ThreadExport = Schema.Struct({
  threadId: Schema.String,
  title: Schema.String,
  projectTitle: Schema.String,
  model: Schema.String,
  runs: Schema.Array(T3Run),
});

export type T3ThreadExport = typeof T3ThreadExport.Type;

const decodeExport = Schema.decodeEffect(Schema.fromJsonString(T3ThreadExport));

export const parseT3ThreadExport = (text: string) => decodeExport(text);

const encodeExport = Schema.encodeSync(Schema.fromJsonString(T3ThreadExport));

export const formatT3ThreadExport = (thread: T3ThreadExport): string =>
  encodeExport(thread);

export interface ImportedEntry {
  readonly kind: "pi.user" | "pi.assistant" | "pi.tool-result";
  readonly model: ReadonlyArray<Message>;
}

export interface ImportedThread {
  readonly entries: ReadonlyArray<ImportedEntry>;
  readonly skipped: Readonly<Record<string, number>>;
}

const ZERO_USAGE = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

const TOOL_ITEMS = new Set([
  "command_execution",
  "file_change",
  "dynamic_tool",
  "web_search",
]);

const TEXT_ITEMS = new Set(["reasoning", "assistant_message"]);

const toolCallOf = (item: T3Item, id: string): ToolCall => {
  if (item.type === "command_execution") {
    return {
      type: "toolCall",
      id,
      name: "bash",
      arguments: {
        command: Option.getOrElse(item.input, () => ""),
      },
    };
  }

  if (item.type === "file_change") {
    return {
      type: "toolCall",
      id,
      name: item.created ? "write" : "edit",
      arguments: { path: Option.getOrElse(item.path, () => "") },
    };
  }

  if (item.type === "web_search") {
    return {
      type: "toolCall",
      id,
      name: "web_search",
      arguments: { query: Option.getOrElse(item.title, () => "") },
    };
  }

  return {
    type: "toolCall",
    id,
    name: Option.getOrElse(item.toolName, () => "tool").toLowerCase(),
    arguments: Option.getOrElse(item.arguments, () => ({})),
  };
};

const endOf = (item: T3Item) =>
  Option.getOrElse(item.completedAtMs, () => item.startedAtMs);

const importRun = (
  run: T3Run,
  model: string,
  skipped: Map<string, number>
): ReadonlyArray<ImportedEntry> => {
  const entries: Array<ImportedEntry> = [];

  let content: Array<TextContent | ThinkingContent | ToolCall> = [];
  let calls: Array<{ readonly call: ToolCall; readonly item: T3Item }> = [];
  let startedAt = run.requestedAtMs;
  let endedAt = run.requestedAtMs;

  const close = (stopReason: "toolUse" | "stop", end: number) => {
    if (content.length === 0) {
      return;
    }

    const [firstCall] = calls;

    const messageEnd =
      firstCall === undefined ? end : Math.min(end, firstCall.item.startedAtMs);

    const message: AssistantMessage = {
      role: "assistant",
      content,
      api: "anthropic-messages",
      provider: "anthropic",
      model,
      usage: ZERO_USAGE,
      stopReason,
      timestamp: startedAt,
      durationMs: Math.max(0, messageEnd - startedAt),
    };

    entries.push({ kind: "pi.assistant", model: [message] });

    for (const { call, item } of calls) {
      const result: ToolResultMessage = {
        role: "toolResult",
        toolCallId: call.id,
        toolName: call.name,
        content: [
          { type: "text", text: Option.getOrElse(item.output, () => "") },
        ],
        isError: item.isError,
        timestamp: endOf(item),
      };

      entries.push({ kind: "pi.tool-result", model: [result] });
    }

    content = [];
    calls = [];
  };

  for (const [index, item] of run.items.entries()) {
    if (item.type === "user_message") {
      close("toolUse", endedAt);
      entries.push({
        kind: "pi.user",
        model: [
          {
            role: "user",
            content: [
              { type: "text", text: Option.getOrElse(item.text, () => "") },
            ],
            timestamp: item.startedAtMs,
          },
        ],
      });
      startedAt = endOf(item);
      endedAt = startedAt;

      continue;
    }

    const isTool = TOOL_ITEMS.has(item.type);
    const isText = TEXT_ITEMS.has(item.type);

    if (!isTool && !isText) {
      skipped.set(item.type, (skipped.get(item.type) ?? 0) + 1);

      continue;
    }

    if (isText && calls.length > 0) {
      close("toolUse", item.startedAtMs);
      startedAt = item.startedAtMs;
    }

    if (content.length === 0) {
      startedAt = item.startedAtMs;
    }

    if (item.type === "reasoning") {
      content.push({
        type: "thinking",
        thinking: Option.getOrElse(item.text, () => ""),
      });
    } else if (item.type === "assistant_message") {
      content.push({
        type: "text",
        text: Option.getOrElse(item.text, () => ""),
      });
    } else {
      const call = toolCallOf(item, `t3-${run.ordinal}-${index}`);

      content.push(call);
      calls.push({ call, item });
    }

    endedAt = endOf(item);
  }

  const runEnd = Option.getOrElse(run.completedAtMs, () => endedAt);

  close(calls.length > 0 ? "toolUse" : "stop", runEnd);

  return entries;
};

export const importT3Thread = (thread: T3ThreadExport): ImportedThread => {
  const skipped = new Map<string, number>();

  const entries = thread.runs.flatMap((run) =>
    importRun(run, thread.model, skipped)
  );

  return { entries, skipped: Object.fromEntries(skipped) };
};
