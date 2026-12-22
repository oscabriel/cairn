import type {
  ImageContent,
  TextContent,
  ToolCall,
  ToolResultMessage,
} from "@earendil-works/pi-ai";
import { Effect, Option, Predicate, Schema } from "effect";

import type { ClaudeToolResult } from "./ClaudeToolResults.ts";
import { toolResultText } from "./ClaudeToolResults.ts";
import type { ConversationMessage } from "./ClaudeTranscript.ts";

export type PromptImageType =
  | "image/jpeg"
  | "image/png"
  | "image/gif"
  | "image/webp";

export type PromptBlock =
  | { readonly type: "text"; readonly text: string }
  | {
      readonly type: "image";
      readonly mediaType: PromptImageType;
      readonly data: string;
    };

export type PromptPriority = "now" | "next" | "later";

export interface PromptMessage {
  readonly blocks: ReadonlyArray<PromptBlock>;
  readonly priority: Option.Option<PromptPriority>;
}

export const CONTINUE_AFTER_RESUME_PROMPT =
  "[Your session was interrupted and resumed. What precedes this ends with the tool result you were waiting for. Continue the task from there.]";

const promptImageType = (mimeType: string): Option.Option<PromptImageType> => {
  switch (mimeType) {
    case "image/jpeg":
    case "image/png":
    case "image/gif":
    case "image/webp": {
      return Option.some(mimeType);
    }

    default: {
      return Option.none();
    }
  }
};

export const contentBlocks = (
  content: string | ReadonlyArray<TextContent | ImageContent>
): ReadonlyArray<PromptBlock> => {
  if (Predicate.isString(content)) {
    return content.length > 0 ? [{ type: "text", text: content }] : [];
  }

  return content.flatMap((block): ReadonlyArray<PromptBlock> => {
    if (block.type === "text") {
      return block.text.length > 0 ? [{ type: "text", text: block.text }] : [];
    }

    return Option.match(promptImageType(block.mimeType), {
      onNone: () => [
        {
          type: "text",
          text: `[An image of type ${block.mimeType} was left out.]`,
        },
      ],
      onSome: (mediaType) =>
        block.data.length > 0
          ? [{ type: "image", mediaType, data: block.data }]
          : [],
    });
  });
};

export const turnStart = (
  messages: ReadonlyArray<ConversationMessage>
): number => {
  let index = messages.length;

  while (index > 0 && messages[index - 1]?.role === "user") {
    index -= 1;
  }

  return index;
};

export const userTurnBlocks = (
  messages: ReadonlyArray<ConversationMessage>
): ReadonlyArray<PromptBlock> =>
  messages
    .slice(turnStart(messages))
    .flatMap((message) =>
      message.role === "user" ? contentBlocks(message.content) : []
    );

export const toolResultsPrompt = (
  results: ReadonlyArray<ClaudeToolResult>
): ReadonlyArray<PromptBlock> =>
  results.length === 0
    ? []
    : [
        {
          type: "text",
          text: [
            "[Your session was interrupted while these tool calls ran. Their results follow; continue the task from them.]",
            ...results.map(
              (result) =>
                `<tool-result id="${result.toolCallId}"${result.isError ? ' error="true"' : ""}>\n${toolResultText(result)}\n</tool-result>`
            ),
          ].join("\n\n"),
        },
      ];

const SEED_OPENING =
  "This session continues an earlier conversation that ran elsewhere. Its history follows in order, as a transcript; treat it as what was said and done so far. The newest request follows the transcript.";

const toolCallLine = (block: ToolCall): string =>
  `[tool call ${block.name} id=${block.id}] ${JSON.stringify(block.arguments)}`;

const toolResultHeader = (message: ToolResultMessage): string =>
  `[tool result ${message.toolName} id=${message.toolCallId}${message.isError ? " error" : ""}]`;

const renderHistoryMessage = (
  message: ConversationMessage
): ReadonlyArray<PromptBlock> => {
  switch (message.role) {
    case "user": {
      return [
        { type: "text", text: "[user]" },
        ...contentBlocks(message.content),
      ];
    }

    case "assistant": {
      const parts = message.content.flatMap((block) => {
        if (block.type === "text") {
          return block.text.length > 0 ? [block.text] : [];
        }

        if (block.type === "toolCall") {
          return [toolCallLine(block)];
        }

        return [];
      });

      return parts.length > 0
        ? [{ type: "text", text: `[assistant]\n${parts.join("\n")}` }]
        : [];
    }

    case "toolResult": {
      return [
        {
          type: "text",
          text: toolResultHeader(message),
        },
        ...contentBlocks(message.content),
      ];
    }

    default: {
      return [];
    }
  }
};

export const seedPrompt = (
  messages: ReadonlyArray<ConversationMessage>,
  current: ReadonlyArray<PromptBlock>
): ReadonlyArray<PromptBlock> => {
  const history = messages.slice(0, turnStart(messages));

  if (history.length === 0) {
    return current;
  }

  return [
    { type: "text", text: `<conversation-history>\n${SEED_OPENING}` },
    ...history.flatMap(renderHistoryMessage),
    { type: "text", text: "</conversation-history>" },
    ...current,
  ];
};

export interface SeedBudget {
  readonly historyTokens: number;
  readonly turnLimitTokens: number;
}

export const SEED_BUDGET: SeedBudget = {
  historyTokens: 16_000,
  turnLimitTokens: 100_000,
};

export const SEED_CHARS_PER_TOKEN = 4;

const SEED_IMAGE_TOKENS = 1600;

const HISTORY_OPENING = `<conversation-history>\n${SEED_OPENING}`;

const HISTORY_CLOSING = "</conversation-history>";

const REASONING_LEFT_OUT = "[Reasoning left out.]";

const ATTACHMENT_OPENING = /^<attachment (?<attributes>[^>\n]*)>\n/u;

const ATTACHMENT_CLOSING = "\n</attachment>";

export class SeedOverBudget extends Schema.TaggedError<SeedOverBudget>()(
  "SeedOverBudget",
  {
    message: Schema.String,
    turnTokens: Schema.Int,
    turnLimitTokens: Schema.Int,
  }
) {}

type SeedKind = "user" | "assistant" | "tool result";

const SEED_KINDS: ReadonlyArray<SeedKind> = [
  "user",
  "assistant",
  "tool result",
];

interface SeedItem {
  readonly position: number;
  readonly kind: SeedKind;
  readonly text: string;
}

const seedText = (text: string): string =>
  Option.match(
    Option.filter(Option.fromNullishOr(ATTACHMENT_OPENING.exec(text)), () =>
      text.endsWith(ATTACHMENT_CLOSING)
    ),
    {
      onNone: () => text,
      onSome: (opening) =>
        `[An attachment was left out: ${opening.groups?.attributes ?? ""}. Read it from its path.]`,
    }
  );

const seedContent = (
  content: string | ReadonlyArray<TextContent | ImageContent>,
  shown: (text: string) => string
): ReadonlyArray<string> => {
  if (Predicate.isString(content)) {
    return content.length > 0 ? [shown(content)] : [];
  }

  return content.flatMap((block) => {
    if (block.type === "text") {
      return block.text.length > 0 ? [shown(block.text)] : [];
    }

    return [`[An image of type ${block.mimeType} was left out.]`];
  });
};

const seedItem = (
  message: ConversationMessage,
  position: number
): Option.Option<SeedItem> => {
  switch (message.role) {
    case "user": {
      return Option.some({
        position,
        kind: "user",
        text: ["[user]", ...seedContent(message.content, seedText)].join("\n"),
      });
    }

    case "assistant": {
      const parts = message.content.flatMap((block) => {
        if (block.type === "text") {
          return block.text.length > 0 ? [block.text] : [];
        }

        if (block.type === "toolCall") {
          return [toolCallLine(block)];
        }

        return [REASONING_LEFT_OUT];
      });

      return parts.length > 0
        ? Option.some({
            position,
            kind: "assistant",
            text: `[assistant]\n${parts.join("\n")}`,
          })
        : Option.none();
    }

    case "toolResult": {
      return Option.some({
        position,
        kind: "tool result",
        text: [
          toolResultHeader(message),
          ...seedContent(message.content, (text) => text),
        ].join("\n"),
      });
    }

    default: {
      return Option.none();
    }
  }
};

const seedPriority = (
  items: ReadonlyArray<SeedItem>
): ReadonlyArray<SeedItem> => {
  const first = Option.fromNullishOr(
    items.find((item) => item.kind === "user")
  );

  const answered = items.findLastIndex((item) => item.kind === "assistant");

  const waiting = items.filter(
    (item, at) => at > answered && item.kind === "tool result"
  );

  const newest = items
    .toReversed()
    .filter(
      (item) =>
        !Option.exists(first, (head) => head === item) &&
        !waiting.includes(item)
    );

  return [
    ...Option.toArray(first),
    ...waiting,
    ...newest.filter((item) => item.kind !== "tool result"),
    ...newest.filter((item) => item.kind === "tool result"),
  ];
};

const blockUnits = (block: PromptBlock): number =>
  block.type === "text"
    ? block.text.length + 1
    : SEED_IMAGE_TOKENS * SEED_CHARS_PER_TOKEN + 1;

const unitsOf = (blocks: ReadonlyArray<PromptBlock>): number =>
  blocks.reduce((sum, block) => sum + blockUnits(block), 0);

const tokensOf = (units: number): number =>
  Math.ceil(units / SEED_CHARS_PER_TOKEN);

const omittedRun = (run: ReadonlyArray<SeedItem>): string => {
  const [first] = run;
  const last = run.at(-1);

  if (first === undefined || last === undefined) {
    return "";
  }

  if (run.length === 1) {
    return `message ${first.position} (${first.kind})`;
  }

  const counts = SEED_KINDS.flatMap((kind) => {
    const count = run.filter((item) => item.kind === kind).length;

    return count > 0 ? [`${count} ${kind}`] : [];
  });

  return `messages ${first.position} to ${last.position} (${counts.join(", ")})`;
};

const omissionLine = (
  items: ReadonlyArray<SeedItem>,
  kept: ReadonlySet<SeedItem>
): Option.Option<string> => {
  const runs: Array<Array<SeedItem>> = [];
  let open = false;

  for (const item of items) {
    if (kept.has(item)) {
      open = false;
    } else if (open) {
      runs.at(-1)?.push(item);
    } else {
      runs.push([item]);
      open = true;
    }
  }

  return runs.length > 0
    ? Option.some(
        `[Left out to fit the handoff budget, counting this history's messages from 1: ${runs.map(omittedRun).join("; ")}.]`
      )
    : Option.none();
};

const lineUnits = (line: Option.Option<string>): number =>
  Option.match(line, {
    onNone: () => 0,
    onSome: (text) => text.length + 1,
  });

const SEED_REFUSED =
  "Claude bridge did not start a fresh Claude Code session: this message is larger than a new session takes as one turn beside the session's history. Send a shorter message or fewer attachments, or split it over several messages.";

const currentStart = (
  messages: ReadonlyArray<ConversationMessage>,
  turnLimitTokens: number
): number => {
  const start = turnStart(messages);
  const newest = messages.length - 1;

  return start < newest &&
    tokensOf(unitsOf(userTurnBlocks(messages))) > turnLimitTokens
    ? newest
    : start;
};

export const budgetedSeed = Effect.fnUntraced(function* (
  messages: ReadonlyArray<ConversationMessage>,
  budget: SeedBudget
): Effect.fn.Return<ReadonlyArray<PromptBlock>, SeedOverBudget> {
  const start = currentStart(messages, budget.turnLimitTokens);
  const current = userTurnBlocks(messages.slice(start));
  const history = messages.slice(0, start);

  if (history.length === 0) {
    return current;
  }

  const turnTokens = tokensOf(unitsOf(current));

  if (turnTokens > budget.turnLimitTokens) {
    return yield* new SeedOverBudget({
      message: SEED_REFUSED,
      turnTokens,
      turnLimitTokens: budget.turnLimitTokens,
    });
  }

  const items = history.flatMap((message, at) =>
    Option.toArray(seedItem(message, at + 1))
  );

  const room =
    budget.historyTokens * SEED_CHARS_PER_TOKEN -
    HISTORY_OPENING.length -
    HISTORY_CLOSING.length -
    2;

  const chosen: Array<SeedItem> = [];
  let used = 0;

  for (const item of seedPriority(items)) {
    const cost = item.text.length + 1;

    if (used + cost <= room) {
      chosen.push(item);
      used += cost;
    }
  }

  while (
    chosen.length > 0 &&
    used + lineUnits(omissionLine(items, new Set(chosen))) > room
  ) {
    const dropped = chosen.pop();
    used -= dropped === undefined ? 0 : dropped.text.length + 1;
  }

  const kept = new Set(chosen);

  return [
    { type: "text", text: HISTORY_OPENING },
    ...items.flatMap((item): ReadonlyArray<PromptBlock> =>
      kept.has(item) ? [{ type: "text", text: item.text }] : []
    ),
    ...Option.toArray(omissionLine(items, kept)).map((text): PromptBlock => ({
      type: "text",
      text,
    })),
    { type: "text", text: HISTORY_CLOSING },
    ...current,
  ];
});

export const blocksText = (blocks: ReadonlyArray<PromptBlock>): string =>
  blocks
    .map((block) =>
      block.type === "text" ? block.text : `[${block.mediaType} image]`
    )
    .join("\n");
