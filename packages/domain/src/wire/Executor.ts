import { Schema } from "effect";

export const ExecutorLinkRequest = Schema.Struct({
  baseUrl: Schema.String.check(Schema.isMaxLength(2048)),
  accessToken: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(8192)
  ),
  refreshToken: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(8192))
  ),
  expiresAt: Schema.optionalKey(Schema.Int),
  clientId: Schema.String.check(Schema.isMaxLength(512)),
  connection: Schema.optionalKey(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256))
  ),
});

export type ExecutorLinkRequest = typeof ExecutorLinkRequest.Type;

export const ExecutorLinked = Schema.Struct({
  status: Schema.String,
  toolCount: Schema.OptionFromNullOr(Schema.Int),
});

export type ExecutorLinked = typeof ExecutorLinked.Type;

export const ExecutorStatus = Schema.Struct({
  status: Schema.String,
  toolCount: Schema.OptionFromNullOr(Schema.Int),
  baseUrl: Schema.OptionFromOptionalKey(Schema.String),
});

export type ExecutorStatus = typeof ExecutorStatus.Type;
