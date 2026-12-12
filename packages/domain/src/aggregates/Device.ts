import * as Domain from "@alchemy.run/domain";
import { DateTime, Effect, Option, Schema } from "effect";

import { AuthMiddleware, Forbidden } from "../Auth.ts";
import { commandBrainWide } from "../CommandAccess.ts";
import { DeviceId } from "../Ids.ts";
import { DevicePlatform, Origin, PushMetadata, Title } from "../Types.ts";

export const TOUCH_INTERVAL_MILLIS = 60_000;

export const PairedDevice = Schema.TaggedStruct("Paired", {
  label: Title,
  platform: DevicePlatform,
  allowedOrigin: Schema.OptionFromNullOr(Origin),
  push: Schema.OptionFromNullOr(PushMetadata),
  pairedAt: Schema.DateTimeUtc,
  lastSeenAt: Schema.OptionFromNullOr(Schema.DateTimeUtc),
  keyBound: Schema.Boolean.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(false))
  ),
});

export type PairedDevice = typeof PairedDevice.Type;

export const DeviceState = Schema.Union([
  Schema.TaggedStruct("Absent", {}),
  PairedDevice,
  Schema.TaggedStruct("Revoked", {
    label: Title,
    platform: DevicePlatform,
    revokedAt: Schema.DateTimeUtc,
  }),
]);

export type DeviceState = typeof DeviceState.Type;

export class DevicePaired extends Domain.Event("DevicePaired", {
  label: Title,
  platform: DevicePlatform,
  allowedOrigin: Schema.OptionFromNullOr(Origin),
}) {}

export class DeviceRenamed extends Domain.Event("DeviceRenamed", {
  label: Title,
}) {}

export class PushUpdated extends Domain.Event("PushUpdated", {
  push: Schema.OptionFromNullOr(PushMetadata),
}) {}

export class DeviceTouched extends Domain.Event("DeviceTouched", {
  at: Schema.DateTimeUtc,
}) {}

export class DeviceKeyBound extends Domain.Event("DeviceKeyBound", {
  thumbprint: Schema.String,
}) {}

export class DeviceRevoked extends Domain.Event("DeviceRevoked", {}) {}

export class DeviceExists extends Domain.Rejection(
  "DeviceExists",
  { deviceId: DeviceId },
  { httpApiStatus: 409 }
) {}

export class DeviceNotFound extends Domain.Rejection(
  "DeviceNotFound",
  { deviceId: DeviceId },
  { httpApiStatus: 404 }
) {}

export class DeviceAlreadyRevoked extends Domain.Rejection(
  "DeviceAlreadyRevoked",
  { deviceId: DeviceId },
  { httpApiStatus: 409 }
) {}

export class PairDevice extends Domain.Command("PairDevice", {
  input: {
    deviceId: DeviceId,
    label: Title,
    platform: DevicePlatform,
    allowedOrigin: Schema.OptionFromNullOr(Origin),
  },
  events: [DevicePaired],
  rejects: [DeviceExists, DeviceAlreadyRevoked],
}) {}

export class RenameDevice extends Domain.Command("RenameDevice", {
  middleware: [AuthMiddleware],
  input: { deviceId: DeviceId, label: Title },
  events: [DeviceRenamed],
  rejects: [DeviceNotFound, DeviceAlreadyRevoked, Forbidden],
}) {}

export class UpdatePush extends Domain.Command("UpdatePush", {
  middleware: [AuthMiddleware],
  input: {
    deviceId: DeviceId,
    push: Schema.OptionFromNullOr(PushMetadata),
  },
  events: [PushUpdated],
  rejects: [DeviceNotFound, DeviceAlreadyRevoked, Forbidden],
}) {}

export class TouchDevice extends Domain.Command("TouchDevice", {
  input: { deviceId: DeviceId },
  events: [DeviceTouched],
  rejects: [DeviceNotFound, DeviceAlreadyRevoked],
}) {}

export class BindDeviceKey extends Domain.Command("BindDeviceKey", {
  input: { deviceId: DeviceId, thumbprint: Schema.String },
  events: [DeviceKeyBound],
  rejects: [DeviceNotFound, DeviceAlreadyRevoked],
}) {}

export class RevokeDevice extends Domain.Command("RevokeDevice", {
  middleware: [AuthMiddleware],
  input: { deviceId: DeviceId },
  events: [DeviceRevoked],
  rejects: [DeviceNotFound, DeviceAlreadyRevoked, Forbidden],
}) {}

export const pairedDevice = (
  state: DeviceState,
  deviceId: DeviceId
): PairedDevice | DeviceNotFound | DeviceAlreadyRevoked => {
  if (state._tag === "Absent") {
    return new DeviceNotFound({ deviceId });
  }

  return state._tag === "Revoked"
    ? new DeviceAlreadyRevoked({ deviceId })
    : state;
};

const seenRecently = (device: PairedDevice, now: DateTime.Utc): boolean =>
  Option.isSome(device.lastSeenAt) &&
  DateTime.toEpochMillis(now) -
    DateTime.toEpochMillis(device.lastSeenAt.value) <
    TOUCH_INTERVAL_MILLIS;

const samePush = (
  left: Option.Option<PushMetadata>,
  right: Option.Option<PushMetadata>
): boolean =>
  Option.isNone(left)
    ? Option.isNone(right)
    : Option.isSome(right) &&
      left.value.endpointHost === right.value.endpointHost;

export class Device extends Domain.Aggregate(
  "Device",
  {
    id: DeviceId,
    state: DeviceState,
    initial: { _tag: "Absent" },
    commands: [
      PairDevice,
      RenameDevice,
      UpdatePush,
      TouchDevice,
      BindDeviceKey,
      RevokeDevice,
    ],
    keyOf: (command) => command.deviceId,
    decide: {
      PairDevice: (device, command) => {
        if (device._tag === "Paired") {
          return new DeviceExists({ deviceId: command.deviceId });
        }

        return device._tag === "Revoked"
          ? new DeviceAlreadyRevoked({ deviceId: command.deviceId })
          : [
              new DevicePaired({
                label: command.label,
                platform: command.platform,
                allowedOrigin: command.allowedOrigin,
              }),
            ];
      },
      RenameDevice: Effect.fn("Device.RenameDevice")(
        function* (device, command) {
          yield* commandBrainWide();

          const paired = pairedDevice(device, command.deviceId);

          if (paired._tag !== "Paired") {
            return yield* paired;
          }

          return paired.label === command.label
            ? []
            : [new DeviceRenamed({ label: command.label })];
        }
      ),
      UpdatePush: Effect.fn("Device.UpdatePush")(function* (device, command) {
        yield* commandBrainWide();

        const paired = pairedDevice(device, command.deviceId);

        if (paired._tag !== "Paired") {
          return yield* paired;
        }

        return samePush(paired.push, command.push)
          ? []
          : [new PushUpdated({ push: command.push })];
      }),
      TouchDevice: (device, command, context) => {
        const paired = pairedDevice(device, command.deviceId);

        if (paired._tag !== "Paired") {
          return paired;
        }

        return seenRecently(paired, context.now)
          ? []
          : [new DeviceTouched({ at: context.now })];
      },
      BindDeviceKey: (device, command) => {
        const paired = pairedDevice(device, command.deviceId);

        if (paired._tag !== "Paired") {
          return paired;
        }

        return paired.keyBound
          ? []
          : [new DeviceKeyBound({ thumbprint: command.thumbprint })];
      },
      RevokeDevice: Effect.fn("Device.RevokeDevice")(
        function* (device, command) {
          yield* commandBrainWide();

          const paired = pairedDevice(device, command.deviceId);

          return paired._tag === "Paired"
            ? [new DeviceRevoked({})]
            : yield* paired;
        }
      ),
    },
    evolve: {
      DevicePaired: (device, event, envelope) =>
        device._tag === "Absent"
          ? {
              _tag: "Paired" as const,
              label: event.label,
              platform: event.platform,
              allowedOrigin: event.allowedOrigin,
              push: Option.none(),
              pairedAt: envelope.at,
              lastSeenAt: Option.none(),
              keyBound: false,
            }
          : device,
      DeviceRenamed: (device, event) =>
        device._tag === "Paired" ? { ...device, label: event.label } : device,
      PushUpdated: (device, event) =>
        device._tag === "Paired" ? { ...device, push: event.push } : device,
      DeviceTouched: (device, event) =>
        device._tag === "Paired"
          ? { ...device, lastSeenAt: Option.some(event.at) }
          : device,
      DeviceKeyBound: (device) =>
        device._tag === "Paired" ? { ...device, keyBound: true } : device,
      DeviceRevoked: (device, _, envelope) =>
        device._tag === "Paired"
          ? {
              _tag: "Revoked" as const,
              label: device.label,
              platform: device.platform,
              revokedAt: envelope.at,
            }
          : device,
    },
  },
  {
    description:
      "A paired client: its label, platform, allowed origin, push registration host, last sighting, whether its credential is bound to a key it holds, and whether it was revoked.",
  }
) {}
