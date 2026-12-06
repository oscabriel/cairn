import { ThreadId } from "@cairn/protocol/Ids";
import { Option, Schema } from "effect";
import { UiSchema } from "effect/ui";

import { PushPermission, PushSupport } from "./PushDevice.ts";

export const PushContext = Schema.Struct({
  epoch: Schema.Int,
  hasClient: Schema.Boolean,
  vapidKey: Schema.Option(Schema.String),
  threadId: Schema.Option(ThreadId),
  badge: Schema.Int,
});

export type PushContext = typeof PushContext.Type;

export const PushStatus = UiSchema.TaggedEnum({
  Unknown: {},
  Off: {},
  On: {},
  Working: {},
  Failed: { message: Schema.String },
});

export type PushStatus = typeof PushStatus.Type;

export const Model = Schema.Struct({
  support: Schema.Option(PushSupport),
  permission: PushPermission,
  status: PushStatus,
  synced: Schema.Boolean,
  deviceId: Schema.Option(Schema.String),
  shownBadge: Schema.Int,
});

export type Model = typeof Model.Type;

export const emptyContext: PushContext = {
  epoch: 0,
  hasClient: false,
  vapidKey: Option.none(),
  threadId: Option.none(),
  badge: 0,
};

export const initial: Model = {
  support: Option.none(),
  permission: "default",
  status: PushStatus.Unknown(),
  synced: false,
  deviceId: Option.none(),
  shownBadge: -1,
};
