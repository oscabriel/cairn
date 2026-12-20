import { htmlRenderOfDetails } from "@cairn/domain/HtmlRender";
import type { HtmlRenderRef } from "@cairn/domain/HtmlRender";
import { HarnessNote } from "@cairn/domain/Ports";
import { isDeclinedResult, isUnansweredResult } from "@cairn/domain/RunOnHand";
import {
  ASK_PARENT_TOOL,
  ASK_USER_TOOL,
  askParentOfDetails,
  askUserOfDetails,
  locationsOfDetails,
  MODELS_TOOL,
  modelsOfDetails,
  replyOfDetails,
  REPORT_TOOL,
  reportOfDetails,
  sendOfDetails,
  spawnOfDetails,
  statusOfDetails,
  stopOfDetails,
  SUBAGENT_LOCATIONS_TOOL,
  SUBAGENT_REPLY_TOOL,
  SUBAGENT_SEND_TOOL,
  SUBAGENT_SPAWN_TOOL,
  SUBAGENT_STATUS_TOOL,
  SUBAGENT_STOP_TOOL,
} from "@cairn/domain/SubagentTools";
import type {
  AskParentDetails,
  AskUserDetails,
  ModelsDetails,
  ReportDetails,
  SubagentLocationsDetails,
  SubagentReplyDetails,
  SubagentSendDetails,
  SubagentSpawnDetails,
  SubagentStatusDetails,
  SubagentStopDetails,
} from "@cairn/domain/SubagentTools";
import {
  AttachmentRef,
  HAND_COMMAND_TOOL,
  HAND_EDIT_TOOL,
  ThinkingLevel,
} from "@cairn/domain/Types";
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

export interface CompactionTokens {
  readonly before: number;
  readonly after: number;
}

export type DividerKind = "compaction" | "reset" | "model";

export type DelegationDetails =
  | { readonly _tag: "Models"; readonly details: ModelsDetails }
  | { readonly _tag: "Locations"; readonly details: SubagentLocationsDetails }
  | { readonly _tag: "Spawn"; readonly details: SubagentSpawnDetails }
  | { readonly _tag: "Send"; readonly details: SubagentSendDetails }
  | { readonly _tag: "Status"; readonly details: SubagentStatusDetails }
  | { readonly _tag: "Stop"; readonly details: SubagentStopDetails }
  | { readonly _tag: "Reply"; readonly details: SubagentReplyDetails }
  | { readonly _tag: "AskParent"; readonly details: AskParentDetails }
  | { readonly _tag: "AskUser"; readonly details: AskUserDetails }
  | { readonly _tag: "Report"; readonly details: ReportDetails };

const DECLINED_BEFORE_DETAILS: Readonly<Record<string, string>> = {
  [HAND_COMMAND_TOOL]: "Declined, so it did not run.",
  [HAND_EDIT_TOOL]: "Declined, so nothing was changed.",
};

interface OldResult {
  readonly toolName: string;
  readonly text: string;
  readonly isError: boolean;
  readonly truncated: boolean;
  readonly details: ReadonlyArray<unknown>;
}

const declinedBeforeDetails = ({
  details,
  isError,
  text,
  toolName,
  truncated,
}: OldResult): boolean =>
  isError &&
  !truncated &&
  text.trim() === DECLINED_BEFORE_DETAILS[toolName] &&
  details.every(Predicate.isNullish);

const DELEGATION_PARSERS: Readonly<
  Record<string, (details: unknown) => Option.Option<DelegationDetails>>
> = {
  [MODELS_TOOL]: (details) =>
    Option.map(modelsOfDetails(details), (parsed) => ({
      _tag: "Models",
      details: parsed,
    })),
  [SUBAGENT_LOCATIONS_TOOL]: (details) =>
    Option.map(locationsOfDetails(details), (parsed) => ({
      _tag: "Locations",
      details: parsed,
    })),
  [SUBAGENT_SPAWN_TOOL]: (details) =>
    Option.map(spawnOfDetails(details), (parsed) => ({
      _tag: "Spawn",
      details: parsed,
    })),
  [SUBAGENT_SEND_TOOL]: (details) =>
    Option.map(sendOfDetails(details), (parsed) => ({
      _tag: "Send",
      details: parsed,
    })),
  [SUBAGENT_STATUS_TOOL]: (details) =>
    Option.map(statusOfDetails(details), (parsed) => ({
      _tag: "Status",
      details: parsed,
    })),
  [SUBAGENT_STOP_TOOL]: (details) =>
    Option.map(stopOfDetails(details), (parsed) => ({
      _tag: "Stop",
      details: parsed,
    })),
  [SUBAGENT_REPLY_TOOL]: (details) =>
    Option.map(replyOfDetails(details), (parsed) => ({
      _tag: "Reply",
      details: parsed,
    })),
  [ASK_PARENT_TOOL]: (details) =>
    Option.map(askParentOfDetails(details), (parsed) => ({
      _tag: "AskParent",
      details: parsed,
    })),
  [ASK_USER_TOOL]: (details) =>
    Option.map(askUserOfDetails(details), (parsed) => ({
      _tag: "AskUser",
      details: parsed,
    })),
  [REPORT_TOOL]: (details) =>
    Option.map(reportOfDetails(details), (parsed) => ({
      _tag: "Report",
      details: parsed,
    })),
};

const delegationOf = (
  toolName: string,
  details: unknown
): Option.Option<DelegationDetails> => {
  const parse = DELEGATION_PARSERS[toolName];

  return parse === undefined || details === undefined
    ? Option.none()
    : parse(details);
};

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
      readonly requestId: Option.Option<string>;
      readonly steered: boolean;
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
      readonly provider: Option.Option<string>;
      readonly model: Option.Option<string>;
      readonly thinkingLevel: Option.Option<ThinkingLevel>;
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
      readonly declined: boolean;
      readonly unanswered: boolean;
      readonly durationMs: Option.Option<number>;
      readonly timestampMs: Option.Option<number>;
      readonly images: ReadonlyArray<ImageRef>;
      readonly htmlRender: Option.Option<HtmlRenderRef>;
      readonly delegation: Option.Option<DelegationDetails>;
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
      readonly note: Option.Option<HarnessNote>;
      readonly timestampMs: Option.Option<number>;
    }
  | {
      readonly _tag: "Divider";
      readonly key: string;
      readonly entryId: number;
      readonly kind: DividerKind;
      readonly text: string;
      readonly tokens: Option.Option<CompactionTokens>;
      readonly failure: Option.Option<string>;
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
  provider: Schema.optionalKey(Schema.String),
  model: Schema.optionalKey(Schema.String),
  thinkingLevel: Schema.optionalKey(Schema.String),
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

const RequestData = Schema.Struct({ requestId: Schema.String });

const SteeredData = Schema.Struct({ steered: Schema.Literal(true) });

const FailureData = Schema.Struct({ error: Schema.String });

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

const decodeRequestData = Schema.decodeUnknownOption(RequestData);

const decodeHarnessNote = Schema.decodeUnknownOption(
  Schema.toCodecJson(HarnessNote)
);

const decodeSteeredData = Schema.decodeUnknownOption(SteeredData);

const decodeFailureData = Schema.decodeUnknownOption(FailureData);

const decodeThinkingLevel = Schema.decodeUnknownOption(ThinkingLevel);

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
      requestId: Option.map(
        decodeRequestData(item.data),
        (data) => data.requestId
      ),
      steered: Option.isSome(decodeSteeredData(item.data)),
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
      provider: firstDefined(messages, (message) => message.provider),
      model: firstDefined(messages, (message) => message.model),
      thinkingLevel: Option.flatMap(
        firstDefined(messages, (message) => message.thinkingLevel),
        decodeThinkingLevel
      ),
      usage: last === undefined ? Option.none() : usageOf(last),
      stopReason: firstDefined(messages, (message) => message.stopReason),
      errorMessage: firstDefined(messages, (message) => message.errorMessage),
      truncated: item.truncated,
    };
  }
  if (item.role === "tool_result") {
    const toolName = Option.getOrElse(
      firstDefined(messages, (message) => message.toolName),
      () => "tool"
    );

    return {
      _tag: "ToolResult",
      key,
      entryId: item.entryId,
      callId: Option.getOrElse(
        firstDefined(messages, (message) => message.toolCallId),
        () => ""
      ),
      toolName,
      text,
      isError: Option.getOrElse(
        firstDefined(messages, (message) => message.isError),
        () => false
      ),
      declined:
        messages.some((message) => isDeclinedResult(message.details)) ||
        declinedBeforeDetails({
          toolName,
          text,
          isError: Option.getOrElse(
            firstDefined(messages, (message) => message.isError),
            () => false
          ),
          truncated: item.truncated,
          details: messages.map((message) => message.details),
        }),
      unanswered: messages.some((message) =>
        isUnansweredResult(message.details)
      ),
      durationMs: firstDefined(messages, (message) => message.durationMs),
      timestampMs,
      images: messages.flatMap(imagesOfMessage),
      htmlRender: Option.firstSomeOf(
        messages.map((message) => htmlRenderOfDetails(message.details))
      ),
      delegation: Option.firstSomeOf(
        messages.map((message) =>
          delegationOf(toolName.toLowerCase(), message.details)
        )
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
    return {
      _tag: "Note",
      key,
      entryId: item.entryId,
      text,
      note: decodeHarnessNote(item.data),
      timestampMs,
    };
  }
  if (item.role === "compaction" || item.role === "reset") {
    return {
      _tag: "Divider",
      key,
      entryId: item.entryId,
      kind: item.role,
      text,
      tokens: Option.none(),
      failure:
        item.role === "compaction"
          ? Option.map(decodeFailureData(item.data), (data) => data.error)
          : Option.none(),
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
