import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import { Option, Predicate } from "effect";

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
          return [
            `[tool call ${block.name} id=${block.id}] ${JSON.stringify(block.arguments)}`,
          ];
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
          text: `[tool result ${message.toolName} id=${message.toolCallId}${message.isError ? " error" : ""}]`,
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

export const blocksText = (blocks: ReadonlyArray<PromptBlock>): string =>
  blocks
    .map((block) =>
      block.type === "text" ? block.text : `[${block.mediaType} image]`
    )
    .join("\n");
