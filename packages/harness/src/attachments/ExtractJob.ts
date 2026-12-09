import { Schema } from "effect";

export const ExtractJob = Schema.Struct({
  kind: Schema.Literals(["pdf", "docx"]),
  bytes: Schema.Uint8Array,
  maxPages: Schema.Int,
  maxChars: Schema.Int,
  maxDocxBytes: Schema.Int,
});

export type ExtractJob = typeof ExtractJob.Type;

export const Extracted = Schema.TaggedStruct("Extracted", {
  text: Schema.String,
  pages: Schema.OptionFromNullOr(Schema.Int),
  truncated: Schema.Boolean,
});

export type Extracted = typeof Extracted.Type;

export const ExtractRefused = Schema.TaggedStruct("ExtractRefused", {
  reason: Schema.Literals(["too_large", "unreadable"]),
  message: Schema.String,
});

export const ExtractAnswer = Schema.Union([Extracted, ExtractRefused]);

export type ExtractAnswer = typeof ExtractAnswer.Type;
