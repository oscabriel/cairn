import * as Domain from "@alchemy.run/domain";
import { Effect, Option, Schema } from "effect";

import { AuthMiddleware, Forbidden } from "../Auth.ts";
import { commandBrainWide } from "../CommandAccess.ts";
import { AccountId } from "../Ids.ts";
import {
  CredentialSource,
  HttpUrl,
  isValidModelSpec,
  KeyPrefix,
  ModelSpec,
  PlanWindow,
  ProviderAuthKind,
  ProviderHealth,
  ProviderKind,
  Title,
  UsageReading,
} from "../Types.ts";

export const ConnectedProvider = Schema.TaggedStruct("Connected", {
  provider: ProviderKind,
  label: Title,
  authKind: ProviderAuthKind,
  source: CredentialSource,
  keyPrefix: Schema.OptionFromNullOr(KeyPrefix),
  baseUrl: Schema.OptionFromNullOr(HttpUrl),
  health: ProviderHealth,
  availableModels: Schema.Array(ModelSpec),
  enabledModels: Schema.Array(ModelSpec),
  usageReading: UsageReading,
  planWindows: Schema.Array(PlanWindow),
  connectedAt: Schema.DateTimeUtc,
  probedAt: Schema.OptionFromNullOr(Schema.DateTimeUtc),
});

export type ConnectedProvider = typeof ConnectedProvider.Type;

export const ProviderAccountState = Schema.Union([
  Schema.TaggedStruct("Absent", {}),
  ConnectedProvider,
  Schema.TaggedStruct("Disconnected", {
    provider: ProviderKind,
    label: Title,
    disconnectedAt: Schema.DateTimeUtc,
  }),
]);

export type ProviderAccountState = typeof ProviderAccountState.Type;

export class ProviderConnected extends Domain.Event("ProviderConnected", {
  provider: ProviderKind,
  label: Title,
  authKind: ProviderAuthKind,
  source: CredentialSource,
  keyPrefix: Schema.OptionFromNullOr(KeyPrefix),
  baseUrl: Schema.OptionFromNullOr(HttpUrl),
}) {}

export class ProviderProbed extends Domain.Event("ProviderProbed", {
  health: ProviderHealth,
  availableModels: Schema.Array(ModelSpec),
}) {}

export class ModelsUpdated extends Domain.Event("ModelsUpdated", {
  enabledModels: Schema.Array(ModelSpec),
}) {}

export class PlanWindowUpdated extends Domain.Event("PlanWindowUpdated", {
  usageReading: UsageReading,
  planWindows: Schema.Array(PlanWindow),
}) {}

export class ProviderDisconnected extends Domain.Event(
  "ProviderDisconnected",
  {}
) {}

export class ProviderExists extends Domain.Rejection(
  "ProviderExists",
  { accountId: AccountId },
  { httpApiStatus: 409 }
) {}

export class ProviderNotFound extends Domain.Rejection(
  "ProviderNotFound",
  { accountId: AccountId },
  { httpApiStatus: 404 }
) {}

export class ProviderDisabled extends Domain.Rejection(
  "ProviderDisabled",
  { accountId: AccountId },
  { httpApiStatus: 409 }
) {}

export class InvalidModelSpec extends Domain.Rejection(
  "InvalidModelSpec",
  { specs: Schema.Array(Schema.String) },
  { httpApiStatus: 400 }
) {}

export class ConnectProvider extends Domain.Command("ConnectProvider", {
  input: {
    accountId: AccountId,
    provider: ProviderKind,
    label: Title,
    authKind: ProviderAuthKind,
    source: CredentialSource,
    keyPrefix: Schema.OptionFromNullOr(KeyPrefix),
    baseUrl: Schema.OptionFromNullOr(HttpUrl),
  },
  events: [ProviderConnected],
  rejects: [ProviderExists],
}) {}

export class RecordProbe extends Domain.Command("RecordProbe", {
  input: {
    accountId: AccountId,
    health: ProviderHealth,
    availableModels: Schema.Array(ModelSpec),
  },
  events: [ProviderProbed],
  rejects: [ProviderNotFound, ProviderDisabled],
}) {}

export class SetEnabledModels extends Domain.Command("SetEnabledModels", {
  middleware: [AuthMiddleware],
  input: {
    accountId: AccountId,
    models: Schema.Array(Schema.String).check(Schema.isMaxLength(512)),
  },
  events: [ModelsUpdated],
  rejects: [ProviderNotFound, ProviderDisabled, InvalidModelSpec, Forbidden],
}) {}

export class RecordPlanWindow extends Domain.Command("RecordPlanWindow", {
  input: {
    accountId: AccountId,
    usageReading: UsageReading,
    planWindows: Schema.Array(PlanWindow),
  },
  events: [PlanWindowUpdated],
  rejects: [ProviderNotFound, ProviderDisabled],
}) {}

export class DisconnectProvider extends Domain.Command("DisconnectProvider", {
  middleware: [AuthMiddleware],
  input: { accountId: AccountId },
  events: [ProviderDisconnected],
  rejects: [ProviderNotFound, Forbidden],
}) {}

const connectedProvider = (
  state: ProviderAccountState,
  accountId: AccountId
): ConnectedProvider | ProviderNotFound | ProviderDisabled => {
  if (state._tag === "Absent") {
    return new ProviderNotFound({ accountId });
  }

  return state._tag === "Disconnected"
    ? new ProviderDisabled({ accountId })
    : state;
};

const uniqueSpecs = (
  specs: ReadonlyArray<ModelSpec>
): ReadonlyArray<ModelSpec> =>
  specs.filter((spec, index) => specs.indexOf(spec) === index);

export class ProviderAccount extends Domain.Aggregate(
  "ProviderAccount",
  {
    id: AccountId,
    state: ProviderAccountState,
    initial: { _tag: "Absent" },
    invariants: {
      EnabledModelsAreSpecs: (account) =>
        account._tag !== "Connected" ||
        account.enabledModels.every(isValidModelSpec),
    },
    commands: [
      ConnectProvider,
      RecordProbe,
      SetEnabledModels,
      RecordPlanWindow,
      DisconnectProvider,
    ],
    keyOf: (command) => command.accountId,
    decide: {
      ConnectProvider: (account, command) =>
        account._tag === "Connected"
          ? new ProviderExists({ accountId: command.accountId })
          : [
              new ProviderConnected({
                provider: command.provider,
                label: command.label,
                authKind: command.authKind,
                source: command.source,
                keyPrefix: command.keyPrefix,
                baseUrl: command.baseUrl,
              }),
            ],
      RecordProbe: (account, command) => {
        const connected = connectedProvider(account, command.accountId);

        return connected._tag === "Connected"
          ? [
              new ProviderProbed({
                health: command.health,
                availableModels: uniqueSpecs(command.availableModels),
              }),
            ]
          : connected;
      },
      SetEnabledModels: Effect.fn("ProviderAccount.SetEnabledModels")(
        function* (account, command) {
          yield* commandBrainWide();

          const connected = connectedProvider(account, command.accountId);

          if (connected._tag !== "Connected") {
            return yield* connected;
          }

          const { models } = command;

          return models.every(isValidModelSpec)
            ? [new ModelsUpdated({ enabledModels: uniqueSpecs(models) })]
            : yield* new InvalidModelSpec({
                specs: models.filter((spec) => !isValidModelSpec(spec)),
              });
        }
      ),
      RecordPlanWindow: (account, command) => {
        const connected = connectedProvider(account, command.accountId);

        return connected._tag === "Connected"
          ? [
              new PlanWindowUpdated({
                usageReading: command.usageReading,
                planWindows: command.planWindows,
              }),
            ]
          : connected;
      },
      DisconnectProvider: Effect.fn("ProviderAccount.DisconnectProvider")(
        function* (account, command) {
          yield* commandBrainWide();

          if (account._tag === "Absent") {
            return yield* new ProviderNotFound({
              accountId: command.accountId,
            });
          }

          return account._tag === "Connected"
            ? [new ProviderDisconnected({})]
            : [];
        }
      ),
    },
    evolve: {
      ProviderConnected: (_, event, envelope) => ({
        _tag: "Connected" as const,
        provider: event.provider,
        label: event.label,
        authKind: event.authKind,
        source: event.source,
        keyPrefix: event.keyPrefix,
        baseUrl: event.baseUrl,
        health: "unknown" as const,
        availableModels: [],
        enabledModels: [],
        usageReading: "unsupported" as const,
        planWindows: [],
        connectedAt: envelope.at,
        probedAt: Option.none(),
      }),
      ProviderProbed: (account, event, envelope) =>
        account._tag === "Connected"
          ? {
              ...account,
              health: event.health,
              availableModels: event.availableModels,
              probedAt: Option.some(envelope.at),
            }
          : account,
      ModelsUpdated: (account, event) =>
        account._tag === "Connected"
          ? { ...account, enabledModels: event.enabledModels }
          : account,
      PlanWindowUpdated: (account, event) =>
        account._tag === "Connected"
          ? {
              ...account,
              usageReading: event.usageReading,
              planWindows: event.planWindows,
            }
          : account,
      ProviderDisconnected: (account, _, envelope) =>
        account._tag === "Connected"
          ? {
              _tag: "Disconnected" as const,
              provider: account.provider,
              label: account.label,
              disconnectedAt: envelope.at,
            }
          : account,
    },
  },
  {
    description:
      "Non-secret metadata of one configured model provider: its kind, key prefix, health, plan windows and enabled models. Its secrets live in the credential vault.",
  }
) {}
