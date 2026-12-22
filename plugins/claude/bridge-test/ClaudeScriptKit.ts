import type { Api, Model } from "@earendil-works/pi-ai";
import { ANTHROPIC_MODELS } from "@earendil-works/pi-ai/providers/anthropic.models";
import type { Schema } from "effect";

import type { ClaudeEvent, SdkUsage } from "../bridge/ClaudeEvents.ts";
import { MCP_SERVER_NAME, MCP_TOOL_PREFIX } from "../bridge/ClaudeMcp.ts";

export const TEST_CATALOG: ReadonlyArray<Model<Api>> =
  Object.values<Model<Api>>(ANTHROPIC_MODELS);

export const SCRIPT_SESSION = "11111111-2222-4333-8444-555555555555";

export const SCRIPT_USAGE: SdkUsage = {
  input_tokens: 3,
  cache_read_input_tokens: 100,
  cache_creation_input_tokens: 7,
};

export const initEvent = (
  sessionId: string,
  tools: ReadonlyArray<string> = []
): ClaudeEvent => ({
  type: "system",
  subtype: "init",
  session_id: sessionId,
  apiKeySource: "none",
  tools: tools.map((tool) => `${MCP_TOOL_PREFIX}${tool}`),
  mcp_servers:
    tools.length > 0 ? [{ name: MCP_SERVER_NAME, status: "connected" }] : [],
  model: "claude-scripted",
  cwd: "/",
});

export const textTurn = (
  messageId: string,
  uuid: string,
  text: string
): ReadonlyArray<ClaudeEvent> => [
  {
    type: "stream_event",
    event: {
      type: "message_start",
      message: { id: messageId, usage: SCRIPT_USAGE },
    },
  },
  {
    type: "stream_event",
    event: {
      type: "content_block_start",
      index: 0,
      content_block: { type: "text" },
    },
  },
  {
    type: "stream_event",
    event: {
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text },
    },
  },
  { type: "stream_event", event: { type: "content_block_stop", index: 0 } },
  {
    type: "stream_event",
    event: {
      type: "message_delta",
      delta: { stop_reason: "end_turn" },
      usage: { output_tokens: 2 },
    },
  },
  { type: "stream_event", event: { type: "message_stop" } },
  {
    type: "assistant",
    uuid,
    message: { id: messageId, content: [{ type: "text", text }] },
  },
  { type: "result", subtype: "success", is_error: false, result: text },
];

export const toolTurn = (
  messageId: string,
  uuid: string,
  toolUseId: string,
  tool: string,
  args: Schema.JsonObject = {}
): ReadonlyArray<ClaudeEvent> => [
  {
    type: "stream_event",
    event: {
      type: "message_start",
      message: { id: messageId, usage: SCRIPT_USAGE },
    },
  },
  {
    type: "stream_event",
    event: {
      type: "content_block_start",
      index: 0,
      content_block: {
        type: "tool_use",
        id: toolUseId,
        name: `${MCP_TOOL_PREFIX}${tool}`,
        input: {},
      },
    },
  },
  {
    type: "stream_event",
    event: {
      type: "content_block_delta",
      index: 0,
      delta: { type: "input_json_delta", partial_json: JSON.stringify(args) },
    },
  },
  { type: "stream_event", event: { type: "content_block_stop", index: 0 } },
  {
    type: "stream_event",
    event: {
      type: "message_delta",
      delta: { stop_reason: "tool_use" },
      usage: { output_tokens: 5 },
    },
  },
  { type: "stream_event", event: { type: "message_stop" } },
  {
    type: "assistant",
    uuid,
    message: {
      id: messageId,
      content: [
        {
          type: "tool_use",
          id: toolUseId,
          name: `${MCP_TOOL_PREFIX}${tool}`,
          input: args,
        },
      ],
    },
  },
];

export const failedTurn = (text: string): ReadonlyArray<ClaudeEvent> => [
  { type: "result", subtype: "success", is_error: true, result: text },
];

export interface ToolBlock {
  readonly toolUseId: string;
  readonly tool: string;
  readonly args?: Schema.JsonObject;
  readonly uuid: string;
}

const servedBlock = (block: ToolBlock) => ({
  type: "tool_use" as const,
  id: block.toolUseId,
  name: `${MCP_TOOL_PREFIX}${block.tool}`,
  input: block.args ?? {},
});

export const messageStart = (messageId: string): ClaudeEvent => ({
  type: "stream_event",
  event: {
    type: "message_start",
    message: { id: messageId, usage: SCRIPT_USAGE },
  },
});

export const toolBlockOpening = (
  index: number,
  block: ToolBlock,
  cut = 0
): ReadonlyArray<ClaudeEvent> => {
  const start: ClaudeEvent = {
    type: "stream_event",
    event: {
      type: "content_block_start",
      index,
      content_block: { ...servedBlock(block), input: {} },
    },
  };

  if (cut > 0) {
    return [
      start,
      {
        type: "stream_event",
        event: {
          type: "content_block_delta",
          index,
          delta: {
            type: "input_json_delta",
            partial_json: JSON.stringify(block.args ?? {}).slice(0, cut),
          },
        },
      },
    ];
  }

  return [start];
};

export const toolBlockClosing = (
  messageId: string,
  index: number,
  block: ToolBlock,
  cut = 0
): ReadonlyArray<ClaudeEvent> => [
  {
    type: "stream_event",
    event: {
      type: "content_block_delta",
      index,
      delta: {
        type: "input_json_delta",
        partial_json: JSON.stringify(block.args ?? {}).slice(cut),
      },
    },
  },
  { type: "stream_event", event: { type: "content_block_stop", index } },
  {
    type: "assistant",
    uuid: block.uuid,
    message: { id: messageId, content: [servedBlock(block)] },
  },
];

export const toolBlock = (
  messageId: string,
  index: number,
  block: ToolBlock
): ReadonlyArray<ClaudeEvent> => [
  ...toolBlockOpening(index, block),
  ...toolBlockClosing(messageId, index, block),
];

export const toolMessageStop: ReadonlyArray<ClaudeEvent> = [
  {
    type: "stream_event",
    event: {
      type: "message_delta",
      delta: { stop_reason: "tool_use" },
      usage: { output_tokens: 9 },
    },
  },
  { type: "stream_event", event: { type: "message_stop" } },
];

export const fallbackToolBlocks = (
  messageId: string,
  blocks: ReadonlyArray<ToolBlock>
): ReadonlyArray<ClaudeEvent> =>
  blocks.map((block) => ({
    type: "assistant",
    uuid: block.uuid,
    message: { id: messageId, content: [servedBlock(block)] },
  }));
