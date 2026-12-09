import { htmlRenderOfDetails } from "@cairn/domain/HtmlRender";
import type { HtmlRenderRef } from "@cairn/domain/HtmlRender";
import { AttachmentRef } from "@cairn/domain/Types";
import { Option, Predicate, Schema } from "effect";

import type { TranscriptItem } from "../../queries/TranscriptWire.ts";

export interface ImageRef {
  readonly entryId: number;
  readonly index: number;
  readonly mimeType: string;
  readonly bytes: number;
}

export interface UsageSummary {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly totalTokens: number;
  readonly costTotal: number;
}

export type AssistantPart =
  | { readonly _tag: "Text"; readonly text: string }
  | { readonly _tag: "Thinking"; readonly text: string }
  | {
      readonly _tag: "ToolCall";
      readonly callId: string;
      readonly name: string;
      readonly args: Schema.Json;
      readonly argsText: string;
    };

export type ParsedEntry =
  | {
      readonly _tag: "User";
      readonly key: string;
      readonly entryId: number;
      readonly text: string;
      readonly images: ReadonlyArray<ImageRef>;
      readonly attachments: ReadonlyArray<AttachmentRef>;
      readonly timestampMs: Option.Option<number>;
    }
  | {
      readonly _tag: "BrainInput";
      readonly key: string;
      readonly entryId: number;
      readonly text: string;
      readonly timestampMs: Option.Option<number>;
    }
  | {
      readonly _tag: "Assistant";
      readonly key: string;
      readonly entryId: number;
      readonly parts: ReadonlyArray<AssistantPart>;
      readonly timestampMs: Option.Option<number>;
      readonly durationMs: Option.Option<number>;
      readonly model: Option.Option<string>;
      readonly usage: Option.Option<UsageSummary>;
      readonly stopReason: Option.Option<string>;
      readonly errorMessage: Option.Option<string>;
      readonly truncated: boolean;
    }
  | {
      readonly _tag: "ToolResult";
      readonly key: string;
      readonly entryId: number;
      readonly callId: string;
      readonly toolName: string;
      readonly text: string;
      readonly isError: boolean;
      readonly durationMs: Option.Option<number>;
      readonly timestampMs: Option.Option<number>;
      readonly images: ReadonlyArray<ImageRef>;
      readonly htmlRender: Option.Option<HtmlRenderRef>;
      readonly nestedCalls: number;
      readonly truncated: boolean;
    }
  | {
      readonly _tag: "Notice";
      readonly key: string;
      readonly entryId: number;
      readonly text: string;
      readonly timestampMs: Option.Option<number>;
    }
  | {
      readonly _tag: "Note";
      readonly key: string;
      readonly entryId: number;
      readonly text: string;
      readonly timestampMs: Option.Option<number>;
    }
  | {
      readonly _tag: "Divider";
      readonly key: string;
      readonly entryId: number;
      readonly kind: "compaction" | "reset";
      readonly text: string;
    }
  | {
      readonly _tag: "Other";
      readonly key: string;
      readonly entryId: number;
      readonly text: string;
    };

const ImageRefSchema = Schema.TaggedStruct("ImageRef", {
  entryId: Schema.Finite,
  index: Schema.Finite,
  mimeType: Schema.String,
  bytes: Schema.Finite,
});

const TextBlock = Schema.Struct({
  type: Schema.Literal("text"),
  text: Schema.String,
});

const ThinkingBlock = Schema.Struct({
  type: Schema.Literal("thinking"),
  thinking: Schema.String,
});

const ToolCallBlock = Schema.Struct({
  type: Schema.Literal("toolCall"),
  id: Schema.optionalKey(Schema.String),
  name: Schema.String,
  arguments: Schema.optionalKey(Schema.Json),
});

const Block = Schema.Union([
  TextBlock,
  ThinkingBlock,
  ToolCallBlock,
  ImageRefSchema,
]);

const Usage = Schema.Struct({
  input: Schema.optionalKey(Schema.Finite),
  output: Schema.optionalKey(Schema.Finite),
  cacheRead: Schema.optionalKey(Schema.Finite),
  cacheWrite: Schema.optionalKey(Schema.Finite),
  totalTokens: Schema.optionalKey(Schema.Finite),
  cost: Schema.optionalKey(
    Schema.Struct({ total: Schema.optionalKey(Schema.Finite) })
  ),
});

const PiMessage = Schema.Struct({
  role: Schema.optionalKey(Schema.String),
  content: Schema.optionalKey(
    Schema.Union([Schema.String, Schema.Array(Schema.Unknown)])
  ),
  timestamp: Schema.optionalKey(Schema.Finite),
  durationMs: Schema.optionalKey(Schema.Finite),
  model: Schema.optionalKey(Schema.String),
  usage: Schema.optionalKey(Usage),
  stopReason: Schema.optionalKey(Schema.String),
  errorMessage: Schema.optionalKey(Schema.String),
  toolCallId: Schema.optionalKey(Schema.String),
  toolName: Schema.optionalKey(Schema.String),
  isError: Schema.optionalKey(Schema.Boolean),
  nestedCalls: Schema.optionalKey(Schema.Unknown),
  details: Schema.optionalKey(Schema.Unknown),
});

type PiMessage = typeof PiMessage.Type;

const NestedCalls = Schema.Struct({
  calls: Schema.Array(Schema.Unknown),
});

const TextData = Schema.Struct({ text: Schema.String });

const TypedData = Schema.Struct({ typed: Schema.String });

const AttachedData = Schema.Struct({
  attachments: Schema.Array(Schema.Unknown),
});

const decodeAttachedData = Schema.decodeUnknownOption(AttachedData);

const decodeAttachmentRef = Schema.decodeUnknownOption(AttachmentRef);

export const attachmentsOfData = (
  data: unknown
): ReadonlyArray<AttachmentRef> =>
  Option.match(decodeAttachedData(data), {
    onNone: () => [],
    onSome: (attached) =>
      attached.attachments.flatMap((raw) =>
        Option.toArray(decodeAttachmentRef(raw))
      ),
  });

const decodeBlock = Schema.decodeUnknownOption(Block);

const decodeMessage = Schema.decodeUnknownOption(PiMessage);

const decodeNested = Schema.decodeUnknownOption(NestedCalls);

const decodeTextData = Schema.decodeUnknownOption(TextData);

const decodeTypedData = Schema.decodeUnknownOption(TypedData);

const messagesOf = (content: Schema.Json): ReadonlyArray<PiMessage> => {
  if (Predicate.isString(content)) {
    return content === "" ? [] : [{ content }];
  }

  if (!Array.isArray(content)) {
    return Option.toArray(decodeMessage(content));
  }

  return content.flatMap((message): ReadonlyArray<PiMessage> => {
    if (Predicate.isString(message)) {
      return message === "" ? [] : [{ content: message }];
    }

    return Option.toArray(decodeMessage(message));
  });
};

const argsTextOf = (args: Schema.Json): string =>
  Predicate.isString(args) ? args : JSON.stringify(args, null, 2);

const partsOfMessage = (
  message: PiMessage,
  entryId: number,
  messageIndex: number
): ReadonlyArray<AssistantPart> => {
  const { content } = message;

  if (content === undefined) {
    return [];
  }

  if (Predicate.isString(content)) {
    return content === "" ? [] : [{ _tag: "Text", text: content }];
  }

  return content.flatMap((raw, blockIndex): ReadonlyArray<AssistantPart> => {
    if (Predicate.isString(raw)) {
      return raw === "" ? [] : [{ _tag: "Text", text: raw }];
    }

    return Option.match(decodeBlock(raw), {
      onNone: () => [],
      onSome: (block): ReadonlyArray<AssistantPart> => {
        if ("_tag" in block) {
          return [];
        }

        if (block.type === "text") {
          return block.text === "" ? [] : [{ _tag: "Text", text: block.text }];
        }

        if (block.type === "thinking") {
          return block.thinking.trim() === ""
            ? []
            : [{ _tag: "Thinking", text: block.thinking }];
        }

        const args = block.arguments ?? {};

        return [
          {
            _tag: "ToolCall",
            callId:
              block.id ??
              `${String(entryId)}:${String(messageIndex)}:${String(blockIndex)}`,
            name: block.name,
            args,
            argsText: argsTextOf(args),
          },
        ];
      },
    });
  });
};

const imagesOfMessage = (message: PiMessage): ReadonlyArray<ImageRef> => {
  const { content } = message;

  if (content === undefined || Predicate.isString(content)) {
    return [];
  }

  return content.flatMap((raw): ReadonlyArray<ImageRef> =>
    Option.match(decodeBlock(raw), {
      onNone: () => [],
      onSome: (block): ReadonlyArray<ImageRef> =>
        "_tag" in block
          ? [
              {
                entryId: block.entryId,
                index: block.index,
                mimeType: block.mimeType,
                bytes: block.bytes,
              },
            ]
          : [],
    })
  );
};

const textOfMessages = (messages: ReadonlyArray<PiMessage>): string =>
  messages
    .flatMap((message, index) => partsOfMessage(message, 0, index))
    .flatMap((part) => (part._tag === "Text" ? [part.text] : []))
    .join("\n");

const dataText = (data: Schema.Json): string =>
  Option.match(decodeTextData(data), {
    onNone: () => "",
    onSome: ({ text }) => text,
  });

const firstDefined = <A>(
  messages: ReadonlyArray<PiMessage>,
  pick: (message: PiMessage) => A | undefined
): Option.Option<A> => {
  for (const message of messages) {
    const value = pick(message);

    if (value !== undefined) {
      return Option.some(value);
    }
  }

  return Option.none();
};

const usageOf = (message: PiMessage): Option.Option<UsageSummary> =>
  Option.map(Option.fromUndefinedOr(message.usage), (usage) => ({
    input: usage.input ?? 0,
    output: usage.output ?? 0,
    cacheRead: usage.cacheRead ?? 0,
    cacheWrite: usage.cacheWrite ?? 0,
    totalTokens:
      usage.totalTokens ??
      (usage.input ?? 0) +
        (usage.output ?? 0) +
        (usage.cacheRead ?? 0) +
        (usage.cacheWrite ?? 0),
    costTotal: usage.cost?.total ?? 0,
  }));

const keyOfItem = (item: TranscriptItem): string =>
  `entry:${String(item.entryId)}`;

export const parseTranscriptItem = (item: TranscriptItem): ParsedEntry => {
  const messages = messagesOf(item.content);
  const timestampMs = firstDefined(messages, (message) => message.timestamp);
  const key = keyOfItem(item);
  const contentText = textOfMessages(messages);
  const text = contentText === "" ? dataText(item.data) : contentText;

  if (item.role === "user") {
    const typed = decodeTypedData(item.data);

    return {
      _tag: "User",
      key,
      entryId: item.entryId,
      text: Option.match(typed, {
        onNone: () => text,
        onSome: (shown) => shown.typed,
      }),
      images: messages.flatMap(imagesOfMessage),
      attachments: attachmentsOfData(item.data),
      timestampMs,
    };
  }
  if (item.role === "brain_input") {
    return {
      _tag: "BrainInput",
      key,
      entryId: item.entryId,
      text,
      timestampMs,
    };
  }
  if (item.role === "assistant") {
    const last = messages.at(-1);

    return {
      _tag: "Assistant",
      key,
      entryId: item.entryId,
      parts: messages.flatMap((message, index) =>
        partsOfMessage(message, item.entryId, index)
      ),
      timestampMs,
      durationMs: firstDefined(messages, (message) => message.durationMs),
      model: firstDefined(messages, (message) => message.model),
      usage: last === undefined ? Option.none() : usageOf(last),
      stopReason: firstDefined(messages, (message) => message.stopReason),
      errorMessage: firstDefined(messages, (message) => message.errorMessage),
      truncated: item.truncated,
    };
  }
  if (item.role === "tool_result") {
    return {
      _tag: "ToolResult",
      key,
      entryId: item.entryId,
      callId: Option.getOrElse(
        firstDefined(messages, (message) => message.toolCallId),
        () => ""
      ),
      toolName: Option.getOrElse(
        firstDefined(messages, (message) => message.toolName),
        () => "tool"
      ),
      text,
      isError: Option.getOrElse(
        firstDefined(messages, (message) => message.isError),
        () => false
      ),
      durationMs: firstDefined(messages, (message) => message.durationMs),
      timestampMs,
      images: messages.flatMap(imagesOfMessage),
      htmlRender: Option.firstSomeOf(
        messages.map((message) => htmlRenderOfDetails(message.details))
      ),
      nestedCalls: Option.match(
        Option.flatMap(
          firstDefined(messages, (message) => message.nestedCalls),
          decodeNested
        ),
        {
          onNone: () => 0,
          onSome: ({ calls }) => calls.length,
        }
      ),
      truncated: item.truncated,
    };
  }
  if (item.role === "notice") {
    return { _tag: "Notice", key, entryId: item.entryId, text, timestampMs };
  }
  if (item.role === "note") {
    return { _tag: "Note", key, entryId: item.entryId, text, timestampMs };
  }
  if (item.role === "compaction" || item.role === "reset") {
    return {
      _tag: "Divider",
      key,
      entryId: item.entryId,
      kind: item.role,
      text,
    };
  }
  return { _tag: "Other", key, entryId: item.entryId, text };
};

export const parseTranscriptItems = (
  items: ReadonlyArray<TranscriptItem>
): ReadonlyArray<ParsedEntry> => items.map(parseTranscriptItem);

export const searchTextOfEntry = (entry: ParsedEntry): string =>
  entry._tag === "Assistant"
    ? entry.parts
        .map((part) => (part._tag === "ToolCall" ? part.argsText : part.text))
        .join("\n")
    : entry.text;
