import { Schema } from "effect";

const Count = Schema.optional(Schema.NullOr(Schema.Finite));

export const SdkUsage = Schema.Struct({
  input_tokens: Count,
  output_tokens: Count,
  cache_read_input_tokens: Count,
  cache_creation_input_tokens: Count,
  cache_creation: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        ephemeral_1h_input_tokens: Count,
        ephemeral_5m_input_tokens: Count,
      })
    )
  ),
  output_tokens_details: Schema.optional(
    Schema.NullOr(Schema.Struct({ thinking_tokens: Count }))
  ),
});

export type SdkUsage = typeof SdkUsage.Type;

export const InitEvent = Schema.Struct({
  type: Schema.Literal("system"),
  subtype: Schema.Literal("init"),
  session_id: Schema.String,
  apiKeySource: Schema.String,
  tools: Schema.Array(Schema.String),
  mcp_servers: Schema.Array(
    Schema.Struct({ name: Schema.String, status: Schema.String })
  ),
  model: Schema.String,
  cwd: Schema.String,
  claude_code_version: Schema.optional(Schema.String),
});

export const ApiRetryEvent = Schema.Struct({
  type: Schema.Literal("system"),
  subtype: Schema.Literal("api_retry"),
  attempt: Schema.Finite,
  retry_delay_ms: Schema.Finite,
});

const TextBlockStart = Schema.Struct({ type: Schema.Literal("text") });

const ThinkingBlockStart = Schema.Struct({
  type: Schema.Literal("thinking"),
  thinking: Schema.optional(Schema.String),
  signature: Schema.optional(Schema.String),
});

const ToolUseBlock = Schema.Struct({
  type: Schema.Literal("tool_use"),
  id: Schema.String,
  name: Schema.String,
  input: Schema.optional(Schema.Json),
});

const OtherBlock = Schema.Struct({ type: Schema.String });

const StreamMessageStart = Schema.Struct({
  type: Schema.Literal("message_start"),
  message: Schema.Struct({
    id: Schema.optional(Schema.String),
    usage: Schema.optional(SdkUsage),
  }),
});

const StreamBlockStart = Schema.Struct({
  type: Schema.Literal("content_block_start"),
  index: Schema.Finite,
  content_block: Schema.Union([
    TextBlockStart,
    ThinkingBlockStart,
    ToolUseBlock,
    OtherBlock,
  ]),
});

const StreamBlockDelta = Schema.Struct({
  type: Schema.Literal("content_block_delta"),
  index: Schema.Finite,
  delta: Schema.Union([
    Schema.Struct({ type: Schema.Literal("text_delta"), text: Schema.String }),
    Schema.Struct({
      type: Schema.Literal("thinking_delta"),
      thinking: Schema.String,
    }),
    Schema.Struct({
      type: Schema.Literal("input_json_delta"),
      partial_json: Schema.String,
    }),
    Schema.Struct({
      type: Schema.Literal("signature_delta"),
      signature: Schema.String,
    }),
    Schema.Struct({ type: Schema.String }),
  ]),
});

const StreamBlockStop = Schema.Struct({
  type: Schema.Literal("content_block_stop"),
  index: Schema.Finite,
});

const StreamMessageDelta = Schema.Struct({
  type: Schema.Literal("message_delta"),
  delta: Schema.Struct({
    stop_reason: Schema.optional(Schema.NullOr(Schema.String)),
  }),
  usage: Schema.optional(Schema.NullOr(SdkUsage)),
});

const StreamMessageStop = Schema.Struct({
  type: Schema.Literal("message_stop"),
});

export const StreamEvent = Schema.Union([
  StreamMessageStart,
  StreamBlockStart,
  StreamBlockDelta,
  StreamBlockStop,
  StreamMessageDelta,
  StreamMessageStop,
  Schema.Struct({ type: Schema.String }),
]);

export type StreamEvent = typeof StreamEvent.Type;

export const PartialEvent = Schema.Struct({
  type: Schema.Literal("stream_event"),
  event: StreamEvent,
  parent_tool_use_id: Schema.optional(Schema.NullOr(Schema.String)),
});

export const AssistantBlock = Schema.Union([
  Schema.Struct({ type: Schema.Literal("text"), text: Schema.String }),
  Schema.Struct({
    type: Schema.Literal("thinking"),
    thinking: Schema.optional(Schema.String),
    signature: Schema.optional(Schema.String),
  }),
  ToolUseBlock,
  OtherBlock,
]);

export type AssistantBlock = typeof AssistantBlock.Type;

export const AssistantEvent = Schema.Struct({
  type: Schema.Literal("assistant"),
  uuid: Schema.String,
  parent_tool_use_id: Schema.optional(Schema.NullOr(Schema.String)),
  message: Schema.Struct({
    id: Schema.optional(Schema.String),
    model: Schema.optional(Schema.String),
    content: Schema.Array(AssistantBlock),
    usage: Schema.optional(Schema.NullOr(SdkUsage)),
  }),
});

export const UserEvent = Schema.Struct({
  type: Schema.Literal("user"),
  uuid: Schema.optional(Schema.String),
});

export const ResultEvent = Schema.Struct({
  type: Schema.Literal("result"),
  subtype: Schema.String,
  is_error: Schema.optional(Schema.Boolean),
  result: Schema.optional(Schema.String),
  errors: Schema.optional(Schema.Array(Schema.String)),
  usage: Schema.optional(Schema.NullOr(SdkUsage)),
  modelUsage: Schema.optional(
    Schema.Record(
      Schema.String,
      Schema.Struct({ contextWindow: Schema.optional(Schema.Finite) })
    )
  ),
});

export const RateLimitInfo = Schema.Struct({
  status: Schema.String,
  resetsAt: Schema.optional(Schema.Finite),
  rateLimitType: Schema.optional(Schema.String),
  utilization: Schema.optional(Schema.Finite),
  isUsingOverage: Schema.optional(Schema.Boolean),
  overageInUse: Schema.optional(Schema.Boolean),
});

export type RateLimitInfo = typeof RateLimitInfo.Type;

export const RateLimitEvent = Schema.Struct({
  type: Schema.Literal("rate_limit_event"),
  rate_limit_info: RateLimitInfo,
});

export const ClaudeEvent = Schema.Union([
  InitEvent,
  ApiRetryEvent,
  PartialEvent,
  AssistantEvent,
  UserEvent,
  ResultEvent,
  RateLimitEvent,
]);

export type ClaudeEvent = typeof ClaudeEvent.Type;

export const decodeClaudeEvent = Schema.decodeUnknownOption(ClaudeEvent);
