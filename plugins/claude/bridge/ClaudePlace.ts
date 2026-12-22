import type { Option } from "effect";
import { Schema } from "effect";

const PlaceQuestion = Schema.Struct({
  kind: Schema.Literal("cairn.claude.place"),
  sessionId: Schema.String,
});

const PlaceAnswer = Schema.Struct({
  kind: Schema.Literal("cairn.claude.place"),
  cwd: Schema.NullOr(Schema.String),
});

export type PlaceQuestion = typeof PlaceQuestion.Type;

export type PlaceAnswer = typeof PlaceAnswer.Type;

export const placeQuestion = (sessionId: string): PlaceQuestion => ({
  kind: "cairn.claude.place",
  sessionId,
});

export const placeAnswer = (cwd: string | null): PlaceAnswer => ({
  kind: "cairn.claude.place",
  cwd,
});

export const readQuestion = Schema.decodeUnknownOption(PlaceQuestion);

export const readPlace: (answer: unknown) => Option.Option<PlaceAnswer> =
  Schema.decodeUnknownOption(PlaceAnswer);
