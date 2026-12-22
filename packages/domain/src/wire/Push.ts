import { Schema } from "effect";

export const VapidKey = Schema.Struct({ publicKey: Schema.String });

export type VapidKey = typeof VapidKey.Type;

export const PushSubscription = Schema.Struct({
  endpoint: Schema.String.check(Schema.isMaxLength(2048)),
  keys: Schema.Struct({
    auth: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
    p256dh: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  }),
});

export type PushSubscription = typeof PushSubscription.Type;

export const PushSubscribed = Schema.Struct({ subscribed: Schema.Boolean });

export type PushSubscribed = typeof PushSubscribed.Type;
