import { Schema } from "effect";

export const Refusal = Schema.Struct({
  code: Schema.String,
  message: Schema.optionalKey(Schema.String),
});

export type Refusal = typeof Refusal.Type;
