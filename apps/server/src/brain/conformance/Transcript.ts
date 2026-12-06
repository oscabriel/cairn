import { ApprovalDecision, RuntimeMode } from "@cairn/protocol/Policy";
import { Result, Schema } from "effect";

const { Json } = Schema;

const PathSegment = Schema.Union([Schema.String, Schema.Int]);

const AnswerLine = Schema.Struct({
  index: Schema.Int,
  picks: Schema.Array(Schema.String),
  custom: Schema.NullOr(Schema.String),
});

const ToolCallLine = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  arguments: Schema.Record(Schema.String, Json),
});

const inputFields = {
  type: Schema.Literal("input"),
  thread: Schema.optionalKey(Schema.String),
  requestId: Schema.optionalKey(Schema.String),
  text: Schema.optionalKey(Schema.String),
  repeat: Schema.optionalKey(Schema.Int),
  image: Schema.optionalKey(Schema.Boolean),
  whenBusy: Schema.optionalKey(
    Schema.Literals(["steer", "followUp", "reject"])
  ),
  decision: Schema.optionalKey(ApprovalDecision),
  runtimeMode: Schema.optionalKey(RuntimeMode),
  reason: Schema.optionalKey(Schema.String),
  answer: Schema.optionalKey(Schema.String),
  picks: Schema.optionalKey(Schema.Array(Schema.String)),
  answers: Schema.optionalKey(Schema.Array(AnswerLine)),
  device: Schema.optionalKey(Schema.String),
  stale: Schema.optionalKey(Schema.Boolean),
  threads: Schema.optionalKey(Schema.Array(Schema.String)),
  mode: Schema.optionalKey(RuntimeMode),
  expect: Schema.optionalKey(
    Schema.Struct({
      error: Schema.optionalKey(Schema.String),
      withdrawn: Schema.optionalKey(Schema.Boolean),
      sameSubmissionAs: Schema.optionalKey(Schema.String),
      sameConversation: Schema.optionalKey(Schema.Boolean),
    })
  ),
};

export const TranscriptLine = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("transcript_start"),
    scenario: Schema.String,
    version: Schema.Literal(1),
  }),
  Schema.Struct({
    type: Schema.Literal("model"),
    label: Schema.String,
    thread: Schema.optionalKey(Schema.String),
    hold: Schema.optionalKey(Schema.Boolean),
    text: Schema.optionalKey(Schema.String),
    toolCalls: Schema.optionalKey(Schema.Array(ToolCallLine)),
    stopReason: Schema.optionalKey(
      Schema.Literals(["stop", "toolUse", "error"])
    ),
    errorMessage: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    ...inputFields,
    step: Schema.Literals([
      "ensure",
      "ensure_race",
      "subscribe",
      "configure",
      "message",
      "steer",
      "follow_up",
      "stop",
      "stop_clear",
      "stop_all",
      "remove",
      "withdraw",
      "respond",
      "respond_race",
      "mode",
      "compact",
      "restart",
      "open_device",
      "look",
    ]),
  }),
  Schema.Struct({ type: Schema.Literal("crash") }),
  Schema.Struct({ type: Schema.Literal("release"), label: Schema.String }),
  Schema.Struct({ type: Schema.Literal("settle"), ms: Schema.Int }),
  Schema.Struct({
    type: Schema.Literal("expect_event"),
    event: Schema.Record(Schema.String, Json),
  }),
  Schema.Struct({
    type: Schema.Literal("expect_event_count"),
    event: Schema.Record(Schema.String, Json),
    count: Schema.Int,
  }),
  Schema.Struct({
    type: Schema.Literal("expect_view"),
    thread: Schema.optionalKey(Schema.String),
    device: Schema.optionalKey(Schema.String),
    path: Schema.Array(PathSegment),
    equals: Json,
    match: Schema.optionalKey(Schema.Literals(["equals", "includes"])),
  }),
  Schema.Struct({
    type: Schema.Literal("expect_request"),
    thread: Schema.optionalKey(Schema.String),
    index: Schema.Int,
    includesTools: Schema.optionalKey(Schema.Array(Schema.String)),
    excludesTools: Schema.optionalKey(Schema.Array(Schema.String)),
    firstInput: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("expect_history"),
    thread: Schema.optionalKey(Schema.String),
    before: Schema.Int,
    limit: Schema.Int,
    entries: Json,
    hasMore: Schema.Boolean,
  }),
  Schema.Struct({
    type: Schema.Literal("expect_entry"),
    thread: Schema.optionalKey(Schema.String),
    at: Schema.Int,
    equals: Json,
    truncated: Schema.Boolean,
  }),
  Schema.Struct({
    type: Schema.Literal("expect_entry_image"),
    thread: Schema.optionalKey(Schema.String),
    at: Schema.Int,
    index: Schema.Int,
    mimeType: Schema.String,
    base64: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("expect_inspect"),
    threads: Json,
  }),
]);

export type TranscriptLine = typeof TranscriptLine.Type;

export type ModelLine = Extract<TranscriptLine, { readonly type: "model" }>;

export type InputLine = Extract<TranscriptLine, { readonly type: "input" }>;

export type HistoryLine = Extract<
  TranscriptLine,
  { readonly type: "expect_history" }
>;

export type EntryLine = Extract<
  TranscriptLine,
  { readonly type: "expect_entry" }
>;

export type EntryImageLine = Extract<
  TranscriptLine,
  { readonly type: "expect_entry_image" }
>;

export interface Scenario {
  readonly name: string;
  readonly lines: ReadonlyArray<TranscriptLine>;
}

export class TranscriptError extends Schema.TaggedError<TranscriptError>()(
  "TranscriptError",
  { message: Schema.String, line: Schema.Int }
) {}

const decodeLine = Schema.decodeUnknownResult(
  Schema.fromJsonString(TranscriptLine)
);

export const parseTranscript = (
  text: string
): Result.Result<Scenario, TranscriptError> => {
  const lines: Array<TranscriptLine> = [];
  const raw = text.split("\n").filter((line) => line.trim() !== "");

  for (const [index, line] of raw.entries()) {
    const decoded = decodeLine(line);

    if (Result.isFailure(decoded)) {
      return Result.fail(
        new TranscriptError({
          message: `Line ${index + 1} is not a transcript line: ${decoded.failure.message}`,
          line: index + 1,
        })
      );
    }

    lines.push(decoded.success);
  }

  const [first] = lines;

  if (first?.type !== "transcript_start") {
    return Result.fail(
      new TranscriptError({
        message: "A transcript starts with a transcript_start line.",
        line: 1,
      })
    );
  }

  return Result.succeed({ name: first.scenario, lines });
};
