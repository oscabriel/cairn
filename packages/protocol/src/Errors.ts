import { Effect, Schema } from "effect";

import { DisplayText, TrimmedNonEmptyString } from "./Ids.ts";

const code = <const C extends string>(value: C) =>
  Schema.Literal(value).pipe(
    Schema.withConstructorDefault(Effect.succeed(value))
  );

const retryable = (value: boolean) =>
  Schema.Boolean.pipe(Schema.withConstructorDefault(Effect.succeed(value)));

const requestId = Schema.OptionFromNullOr(TrimmedNonEmptyString).pipe(
  Schema.withConstructorDefault(Effect.succeedNone)
);

export class Unauthorized extends Schema.TaggedError<Unauthorized>()(
  "Unauthorized",
  {
    code: code("unauthorized"),
    message: DisplayText,
    requestId,
    retryable: retryable(false),
  }
) {}

export class Unavailable extends Schema.TaggedError<Unavailable>()(
  "Unavailable",
  {
    code: code("unavailable"),
    message: DisplayText,
    requestId,
    retryable: retryable(true),
  }
) {}

export class NotFound extends Schema.TaggedError<NotFound>()("NotFound", {
  code: code("not_found"),
  message: DisplayText,
  resource: Schema.Literals([
    "project",
    "thread",
    "entry",
    "attachment",
    "approval",
    "submission",
    "folder",
    "checkpoint",
    "workflow",
    "node",
    "recipe",
    "artifact",
    "portal",
  ]),
  id: DisplayText,
  requestId,
  retryable: retryable(false),
}) {}

export class InvalidInput extends Schema.TaggedError<InvalidInput>()(
  "InvalidInput",
  {
    code: code("invalid_input"),
    message: DisplayText,
    field: Schema.OptionFromNullOr(TrimmedNonEmptyString).pipe(
      Schema.withConstructorDefault(Effect.succeedNone)
    ),
    requestId,
    retryable: retryable(false),
  }
) {}

export class Conflict extends Schema.TaggedError<Conflict>()("Conflict", {
  code: code("conflict"),
  message: DisplayText,
  reason: Schema.Literals([
    "workspace_in_use",
    "thread_busy",
    "stale_state",
    "mode_too_wide",
    "limit_reached",
  ]),
  requestId,
  retryable: retryable(false),
}) {}

export class AttachmentRejected extends Schema.TaggedError<AttachmentRejected>()(
  "AttachmentRejected",
  {
    code: code("attachment_rejected"),
    message: DisplayText,
    reason: Schema.Literals([
      "too_large",
      "unsupported_type",
      "expired",
      "too_many",
      "not_ready",
    ]),
    requestId,
    retryable: retryable(false),
  }
) {}

export class LiveStreamOverflow extends Schema.TaggedError<LiveStreamOverflow>()(
  "LiveStreamOverflow",
  {
    code: code("live_stream_overflow"),
    message: DisplayText,
    requestId,
    retryable: retryable(true),
  }
) {}

export class Internal extends Schema.TaggedError<Internal>()("Internal", {
  code: code("internal"),
  message: DisplayText,
  requestId,
  retryable: retryable(false),
}) {}
