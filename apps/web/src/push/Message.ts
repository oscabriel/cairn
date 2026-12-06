import { Schema } from "effect";
import { UiSchema } from "effect/ui";

import { PushPermission, PushSupport } from "./PushDevice.ts";

export const Message = UiSchema.TaggedEnum({
  CheckedDevice: {
    support: PushSupport,
    permission: PushPermission,
    deviceId: Schema.String,
    wanted: Schema.Boolean,
  },
  SyncedSubscription: { subscribed: Schema.Boolean },
  ToggledNotifications: { isChecked: Schema.Boolean },
  SucceededEnable: {},
  SucceededDisable: {},
  FailedPush: { message: Schema.String, permission: PushPermission },
  ReportedPresence: {},
  ShowedBadge: { count: Schema.Int },
  ChangedBadge: {},
  ReceivedOpenRequest: { path: Schema.String },
});

export type Message = typeof Message.Type;

export const Events = UiSchema.TaggedEnum({
  RequestedNavigate: { path: Schema.String },
});

export type Events = typeof Events.Type;
