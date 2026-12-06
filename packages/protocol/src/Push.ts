import { Schema } from "effect";

import { ThreadId } from "./Ids.ts";

export const VapidKey = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_-]{40,128}$/u)
);

export type VapidKey = typeof VapidKey.Type;

export const PushSubscriptionInput = Schema.Struct({
  endpoint: Schema.String.check(
    Schema.isPattern(/^https:\/\//u),
    Schema.isMaxLength(2048)
  ),
  keys: Schema.Struct({
    p256dh: Schema.String.check(Schema.isMaxLength(256)),
    auth: Schema.String.check(Schema.isMaxLength(64)),
  }),
});

export type PushSubscriptionInput = typeof PushSubscriptionInput.Type;

export const PushUnsubscribeInput = Schema.Struct({
  endpoint: Schema.String.check(Schema.isMaxLength(2048)),
});

export type PushUnsubscribeInput = typeof PushUnsubscribeInput.Type;

export const PresenceReport = Schema.Struct({
  deviceId: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{8,64}$/u)),
  visible: Schema.Boolean,
  threadId: Schema.OptionFromNullOr(ThreadId),
});

export type PresenceReport = typeof PresenceReport.Type;
