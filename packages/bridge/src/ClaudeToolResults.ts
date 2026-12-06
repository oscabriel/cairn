import type { ImageContent, Message, TextContent } from "@earendil-works/pi-ai";

export type ToolResultBlock =
  | { readonly type: "text"; readonly text: string }
  | {
      readonly type: "image";
      readonly data: string;
      readonly mimeType: string;
    };

export interface ClaudeToolResult {
  readonly toolCallId: string;
  readonly content: ReadonlyArray<ToolResultBlock>;
  readonly isError: boolean;
}

export const toolResultBlocks = (
  content: ReadonlyArray<TextContent | ImageContent>
): ReadonlyArray<ToolResultBlock> => {
  const blocks = content.flatMap((block): ReadonlyArray<ToolResultBlock> => {
    if (block.type === "text") {
      return block.text.length > 0 ? [{ type: "text", text: block.text }] : [];
    }

    return block.data.length > 0 && block.mimeType.length > 0
      ? [{ type: "image", data: block.data, mimeType: block.mimeType }]
      : [];
  });

  return blocks.length > 0 ? blocks : [{ type: "text", text: "" }];
};

export const extractToolResults = (
  messages: ReadonlyArray<Message>
): ReadonlyArray<ClaudeToolResult> => {
  const results: Array<ClaudeToolResult> = [];

  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];

    if (message === undefined || message.role === "assistant") {
      break;
    }

    if (message.role === "toolResult") {
      results.unshift({
        toolCallId: message.toolCallId,
        content: toolResultBlocks(message.content),
        isError: message.isError,
      });
    }
  }

  return results;
};

export const toolResultText = (result: ClaudeToolResult): string =>
  result.content
    .map((block) =>
      block.type === "text" ? block.text : `[${block.mimeType} image]`
    )
    .join("\n");
