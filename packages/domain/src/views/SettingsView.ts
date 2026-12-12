import * as Domain from "@alchemy.run/domain";
import { Effect, Option, Schema } from "effect";

import { Device } from "../aggregates/Device.ts";
import { PeerBrain, PeerBrainState } from "../aggregates/PeerBrain.ts";
import {
  ProviderAccount,
  ProviderAccountState,
} from "../aggregates/ProviderAccount.ts";
import {
  DEFAULT_BRIDGE_SLOT_CAP,
  Settings,
  SettingsState,
} from "../aggregates/Settings.ts";
import { AuthMiddleware, Forbidden } from "../Auth.ts";
import {
  AccountId,
  BRAIN_KEY,
  BrainId,
  BrainSingletonKey,
  DeviceId,
} from "../Ids.ts";
import { DevicePlatform, NO_LIMIT_BUDGET, Origin, Title } from "../Types.ts";
import { replaceOrAppend } from "./Lines.ts";
import { readBrainWide } from "./ReadAccess.ts";

export const DeviceSummary = Schema.Union([
  Schema.TaggedStruct("Paired", {
    label: Title,
    platform: DevicePlatform,
    allowedOrigin: Schema.OptionFromNullOr(Origin),
    hasPush: Schema.Boolean,
    pairedAt: Schema.DateTimeUtc,
    lastSeenAt: Schema.OptionFromNullOr(Schema.DateTimeUtc),
    keyBound: Schema.Boolean.pipe(
      Schema.withDecodingDefaultKey(Effect.succeed(false))
    ),
  }),
  Schema.TaggedStruct("Revoked", {
    label: Title,
    platform: DevicePlatform,
    revokedAt: Schema.DateTimeUtc,
  }),
]);

export type DeviceSummary = typeof DeviceSummary.Type;

export const DeviceLine = Schema.Struct({
  deviceId: DeviceId,
  device: DeviceSummary,
});

export type DeviceLine = typeof DeviceLine.Type;

export const ProviderLine = Schema.Struct({
  accountId: AccountId,
  account: ProviderAccountState,
});

export type ProviderLine = typeof ProviderLine.Type;

export const PeerLine = Schema.Struct({
  brainId: BrainId,
  peer: PeerBrainState,
});

export type PeerLine = typeof PeerLine.Type;

export const BrainSettings = Schema.Struct({
  settings: SettingsState,
  providers: Schema.Array(ProviderLine),
  devices: Schema.Array(DeviceLine),
  peers: Schema.Array(PeerLine),
});

export type BrainSettings = typeof BrainSettings.Type;

export const pushableDevices = (
  settings: BrainSettings
): ReadonlyArray<DeviceId> =>
  settings.devices
    .filter((line) => line.device._tag === "Paired" && line.device.hasPush)
    .map((line) => line.deviceId);

const evolveSettings = Settings.definition.evolve;
const evolveProvider = ProviderAccount.definition.evolve;
const evolvePeer = PeerBrain.definition.evolve;

const withProvider = (
  view: BrainSettings,
  accountId: AccountId,
  apply: (account: ProviderAccountState) => ProviderAccountState
): BrainSettings => {
  const current =
    view.providers.find((line) => line.accountId === accountId)?.account ??
    ({ _tag: "Absent" } as const);

  return {
    ...view,
    providers: replaceOrAppend(
      view.providers,
      (line) => line.accountId === accountId,
      { accountId, account: apply(current) }
    ),
  };
};

const withPeer = (
  view: BrainSettings,
  brainId: BrainId,
  apply: (peer: PeerBrainState) => PeerBrainState
): BrainSettings => {
  const current =
    view.peers.find((line) => line.brainId === brainId)?.peer ??
    ({ _tag: "Absent" } as const);

  return {
    ...view,
    peers: replaceOrAppend(view.peers, (line) => line.brainId === brainId, {
      brainId,
      peer: apply(current),
    }),
  };
};

const withPairedDevice = (
  view: BrainSettings,
  deviceId: DeviceId,
  change: (
    device: Extract<DeviceSummary, { readonly _tag: "Paired" }>
  ) => DeviceSummary
): BrainSettings => ({
  ...view,
  devices: view.devices.map((line) =>
    line.deviceId === deviceId && line.device._tag === "Paired"
      ? { deviceId, device: change(line.device) }
      : line
  ),
});

const at = <Id>(envelope: Domain.Aggregate.Envelope, id: Id) => ({
  ...envelope,
  id,
});

export class SettingsView extends Domain.View(
  "SettingsView",
  {
    from: [Settings, ProviderAccount, Device, PeerBrain],
    key: BrainSingletonKey,
    middleware: [AuthMiddleware],
    rejects: [Forbidden],
    state: BrainSettings,
    initial: {
      settings: {
        brainId: Option.none(),
        name: Option.none(),
        titleModel: Option.none(),
        judgeModel: Option.none(),
        defaultBudget: NO_LIMIT_BUDGET,
        bridgeEnabled: false,
        bridgeSlotCap: DEFAULT_BRIDGE_SLOT_CAP,
        lastUsedModel: Option.none(),
        favoriteModels: [],
        executor: Option.none(),
        allowedOrigins: [],
        alwaysAllowedTools: [],
      },
      providers: [],
      devices: [],
      peers: [],
    },
    keyOf: {
      Settings: () => BRAIN_KEY,
      ProviderAccount: () => BRAIN_KEY,
      Device: () => BRAIN_KEY,
      PeerBrain: () => BRAIN_KEY,
    },
    version: 1,
    evolve: {
      SettingsUpdated: (view, event, { envelope, source }) => ({
        ...view,
        settings: evolveSettings.SettingsUpdated(
          view.settings,
          event,
          at(envelope, source.id)
        ),
      }),
      LastUsedModelRecorded: (view, event, { envelope, source }) => ({
        ...view,
        settings: evolveSettings.LastUsedModelRecorded(
          view.settings,
          event,
          at(envelope, source.id)
        ),
      }),
      FavoriteModelAdded: (view, event, { envelope, source }) => ({
        ...view,
        settings: evolveSettings.FavoriteModelAdded(
          view.settings,
          event,
          at(envelope, source.id)
        ),
      }),
      FavoriteModelRemoved: (view, event, { envelope, source }) => ({
        ...view,
        settings: evolveSettings.FavoriteModelRemoved(
          view.settings,
          event,
          at(envelope, source.id)
        ),
      }),
      ExecutorLinked: (view, event, { envelope, source }) => ({
        ...view,
        settings: evolveSettings.ExecutorLinked(
          view.settings,
          event,
          at(envelope, source.id)
        ),
      }),
      ExecutorUnlinked: (view, event, { envelope, source }) => ({
        ...view,
        settings: evolveSettings.ExecutorUnlinked(
          view.settings,
          event,
          at(envelope, source.id)
        ),
      }),
      AllowedOriginsUpdated: (view, event, { envelope, source }) => ({
        ...view,
        settings: evolveSettings.AllowedOriginsUpdated(
          view.settings,
          event,
          at(envelope, source.id)
        ),
      }),
      AlwaysAllowedToolAdded: (view, event, { envelope, source }) => ({
        ...view,
        settings: evolveSettings.AlwaysAllowedToolAdded(
          view.settings,
          event,
          at(envelope, source.id)
        ),
      }),
      AlwaysAllowedToolRemoved: (view, event, { envelope, source }) => ({
        ...view,
        settings: evolveSettings.AlwaysAllowedToolRemoved(
          view.settings,
          event,
          at(envelope, source.id)
        ),
      }),
      ProviderConnected: (view, event, { envelope, source }) =>
        withProvider(view, source.id, (account) =>
          evolveProvider.ProviderConnected(
            account,
            event,
            at(envelope, source.id)
          )
        ),
      ProviderProbed: (view, event, { envelope, source }) =>
        withProvider(view, source.id, (account) =>
          evolveProvider.ProviderProbed(account, event, at(envelope, source.id))
        ),
      ModelsUpdated: (view, event, { envelope, source }) =>
        withProvider(view, source.id, (account) =>
          evolveProvider.ModelsUpdated(account, event, at(envelope, source.id))
        ),
      PlanWindowUpdated: (view, event, { envelope, source }) =>
        withProvider(view, source.id, (account) =>
          evolveProvider.PlanWindowUpdated(
            account,
            event,
            at(envelope, source.id)
          )
        ),
      ProviderDisconnected: (view, event, { envelope, source }) =>
        withProvider(view, source.id, (account) =>
          evolveProvider.ProviderDisconnected(
            account,
            event,
            at(envelope, source.id)
          )
        ),
      DevicePaired: (view, event, { at: pairedAt, source }) => ({
        ...view,
        devices: replaceOrAppend(
          view.devices,
          (line) => line.deviceId === source.id,
          {
            deviceId: source.id,
            device: {
              _tag: "Paired" as const,
              label: event.label,
              platform: event.platform,
              allowedOrigin: event.allowedOrigin,
              hasPush: false,
              pairedAt,
              lastSeenAt: Option.none(),
              keyBound: false,
            },
          }
        ),
      }),
      DeviceRenamed: (view, event, { source }) =>
        withPairedDevice(view, source.id, (device) => ({
          ...device,
          label: event.label,
        })),
      PushUpdated: (view, event, { source }) =>
        withPairedDevice(view, source.id, (device) => ({
          ...device,
          hasPush: Option.isSome(event.push),
        })),
      DeviceTouched: (view, event, { source }) =>
        withPairedDevice(view, source.id, (device) => ({
          ...device,
          lastSeenAt: Option.some(event.at),
        })),
      DeviceKeyBound: (view, _event, { source }) =>
        withPairedDevice(view, source.id, (device) => ({
          ...device,
          keyBound: true,
        })),
      DeviceRevoked: (view, _event, { at: revokedAt, source }) =>
        withPairedDevice(view, source.id, (device) => ({
          _tag: "Revoked" as const,
          label: device.label,
          platform: device.platform,
          revokedAt,
        })),
      PeerBrainLinked: (view, event, { envelope, source }) =>
        withPeer(view, source.id, (peer) =>
          evolvePeer.PeerBrainLinked(peer, event, at(envelope, source.id))
        ),
      PeerStatusRecorded: (view, event, { envelope, source }) =>
        withPeer(view, source.id, (peer) =>
          evolvePeer.PeerStatusRecorded(peer, event, at(envelope, source.id))
        ),
      PeerBrainUnlinked: (view, event, { envelope, source }) =>
        withPeer(view, source.id, (peer) =>
          evolvePeer.PeerBrainUnlinked(peer, event, at(envelope, source.id))
        ),
    },
  },
  {
    description:
      "This brain's settings page: its identity, title and judge models, last used model, favorite models, default budget, bridge cap, Executor link, allowed origins and always allowed tools; its providers with their non-secret metadata and enabled models; its paired and revoked devices; and its linked and unlinked peer brains.",
  }
) {}

export const SettingsViewLive = SettingsView.toLayer(
  Effect.succeed(() => readBrainWide())
);
