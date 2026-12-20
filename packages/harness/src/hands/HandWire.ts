import {
  NonNegativeInt,
  OptionFromAbsentOrNull,
  RunFailureClass,
} from "@cairn/domain/Types";
import { Schema } from "effect";

export const HAND_PROTOCOL = 1;

export const AgentPolicy = Schema.Literals(["untrusted", "on-request"]);

export type AgentPolicy = typeof AgentPolicy.Type;

const FileChange = Schema.Struct({
  path: Schema.String,
  kind: Schema.String,
  diff: Schema.String,
  to: Schema.OptionFromNullOr(Schema.String),
});

export type FileChange = typeof FileChange.Type;

const Concern = Schema.Struct({
  path: Schema.String,
  at: Schema.OptionFromNullOr(Schema.String),
  why: Schema.Literals(["outside", "git", "codex", "unclear"]),
});

export type Concern = typeof Concern.Type;

const CommandAsk = Schema.Struct({
  type: Schema.Literal("ask"),
  ask: Schema.String,
  kind: Schema.Literal("command"),
  item: OptionFromAbsentOrNull(Schema.String),
  command: Schema.String,
  whole: Schema.Boolean,
  cwd: Schema.OptionFromNullOr(Schema.String),
  reason: Schema.OptionFromNullOr(Schema.String),
  host: Schema.OptionFromNullOr(Schema.String),
  input: Schema.Boolean,
});

const EditAsk = Schema.Struct({
  type: Schema.Literal("ask"),
  ask: Schema.String,
  kind: Schema.Literal("edit"),
  item: OptionFromAbsentOrNull(Schema.String),
  changes: Schema.Array(FileChange),
  concerns: Schema.Array(Concern),
  replaces: Schema.Array(Schema.String),
  whole: Schema.Boolean,
  reason: Schema.OptionFromNullOr(Schema.String),
  root: Schema.OptionFromNullOr(Schema.String),
});

export type EditAsk = typeof EditAsk.Type;

export type CommandAsk = typeof CommandAsk.Type;

export const HandAsk = Schema.Union([CommandAsk, EditAsk]);

export type HandAsk = typeof HandAsk.Type;

const TokenCounts = Schema.Struct({
  input: NonNegativeInt,
  cached: NonNegativeInt,
  output: NonNegativeInt,
  total: NonNegativeInt,
});

export type TokenCounts = typeof TokenCounts.Type;

const Changes = Schema.Union([
  Schema.Struct({ known: Schema.Literal(false), reason: Schema.String }),
  Schema.Struct({
    known: Schema.Literal(true),
    files: NonNegativeInt,
    listed: Schema.Array(Schema.String),
    diff: Schema.String,
    truncated: Schema.Boolean,
  }),
]);

const HandEnded = Schema.Struct({
  type: Schema.Literal("ended"),
  outcome: Schema.Literals(["completed", "failed", "stopped", "unknown"]),
  failure: Schema.OptionFromNullOr(RunFailureClass),
  detail: Schema.String,
  holder: OptionFromAbsentOrNull(Schema.String),
  began: Schema.Boolean,
  processes: Schema.Struct({ ended: NonNegativeInt, left: NonNegativeInt }),
  changes: Changes,
});

export type HandEnded = typeof HandEnded.Type;

export const HandEvent = Schema.Union([
  Schema.Struct({ type: Schema.Literal("began"), folder: Schema.String }),
  Schema.Struct({
    type: Schema.Literal("session"),
    session: Schema.String,
    model: Schema.OptionFromNullOr(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("message"),
    id: Schema.String,
    text: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("command"),
    id: Schema.String,
    command: Schema.String,
    cwd: Schema.OptionFromNullOr(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("output"),
    id: Schema.String,
    text: Schema.String,
    exitCode: Schema.OptionFromNullOr(Schema.Int),
    status: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("change"),
    id: Schema.String,
    changes: Schema.Array(FileChange),
  }),
  Schema.Struct({
    type: Schema.Literal("edit"),
    id: Schema.String,
    changes: Schema.Array(FileChange),
    concerns: Schema.Array(Concern),
    status: Schema.String,
  }),
  HandAsk,
  Schema.Struct({
    type: Schema.Literal("answered"),
    ask: Schema.String,
    accepted: Schema.Boolean,
  }),
  Schema.Struct({ type: Schema.Literal("withdrawn"), ask: Schema.String }),
  Schema.Struct({ type: Schema.Literal("notice"), text: Schema.String }),
  Schema.Struct({ type: Schema.Literal("usage"), session: TokenCounts }),
  Schema.Struct({ type: Schema.Literal("stopping") }),
  HandEnded,
]);

export type HandEvent = typeof HandEvent.Type;

export const JournalLine = Schema.Struct({
  seq: NonNegativeInt,
  event: HandEvent,
});

export type JournalLine = typeof JournalLine.Type;

export const HandLine = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("hello"),
    protocol: Schema.Int,
    platform: Schema.String,
  }),
  Schema.Struct({ type: Schema.Literal("event"), ...JournalLine.fields }),
  Schema.Struct({ type: Schema.Literal("alive") }),
  Schema.Struct({ type: Schema.Literal("absent"), clear: Schema.Boolean }),
  Schema.Struct({ type: Schema.Literal("over") }),
  Schema.Struct({ type: Schema.Literal("broken"), message: Schema.String }),
]);

export type HandLine = typeof HandLine.Type;

export const HandOrder = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("start"),
    thread: Schema.String,
    run: Schema.String,
    agent: Schema.String,
    folder: Schema.String,
    text: Schema.String,
    session: Schema.OptionFromNullOr(Schema.String),
    policy: AgentPolicy,
  }),
  Schema.Struct({
    type: Schema.Literal("attach"),
    thread: Schema.String,
    run: Schema.String,
    cursor: NonNegativeInt,
  }),
  Schema.Struct({
    type: Schema.Literal("answer"),
    ask: Schema.String,
    accept: Schema.Boolean,
  }),
  Schema.Struct({ type: Schema.Literal("stop") }),
]);

export type HandOrder = typeof HandOrder.Type;

export const readHandLine = Schema.decodeEffect(
  Schema.fromJsonString(HandLine)
);

export const writeHandOrder = Schema.encodeEffect(
  Schema.fromJsonString(HandOrder)
);
