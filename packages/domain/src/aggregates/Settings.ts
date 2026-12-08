import * as Domain from "@alchemy.run/domain";
import { Effect, Option, Schema } from "effect";

import { AuthMiddleware, Forbidden } from "../Auth.ts";
import { commandBrainWide } from "../CommandAccess.ts";
import { BRAIN_KEY, BrainId, BrainSingletonKey } from "../Ids.ts";
import {
  Budget,
  BudgetRequest,
  ExecutorGrantStatus,
  HttpUrl,
  isHttpUrl,
  isOrigin,
  isValidBudget,
  isValidModelSpec,
  ModelSpec,
  NO_LIMIT_BUDGET,
  Origin,
  PositiveInt,
  Title,
} from "../Types.ts";

export const MAX_BRIDGE_SLOT_CAP = 16;

export const DEFAULT_BRIDGE_SLOT_CAP = 4;

export const BridgeSlotCap = PositiveInt.check(
  Schema.isLessThanOrEqualTo(MAX_BRIDGE_SLOT_CAP)
);

export const CoreSettings = Schema.Struct({
  brainId: Schema.OptionFromNullOr(BrainId),
  name: Schema.OptionFromNullOr(Title),
  defaultModel: Schema.OptionFromNullOr(ModelSpec),
  titleModel: Schema.OptionFromNullOr(ModelSpec),
  judgeModel: Schema.OptionFromNullOr(ModelSpec),
  defaultBudget: Budget,
  bridgeEnabled: Schema.Boolean,
  bridgeSlotCap: BridgeSlotCap,
});

export type CoreSettings = typeof CoreSettings.Type;

export const ExecutorLink = Schema.Struct({
  url: HttpUrl,
  grant: ExecutorGrantStatus,
});

export type ExecutorLink = typeof ExecutorLink.Type;

export const SettingsState = Schema.Struct({
  ...CoreSettings.fields,
  executor: Schema.OptionFromNullOr(ExecutorLink),
  allowedOrigins: Schema.Array(Origin),
});

export type SettingsState = typeof SettingsState.Type;

export const SettingsField = Schema.Literals([
  "brainId",
  "name",
  "defaultModel",
  "titleModel",
  "judgeModel",
  "defaultBudget",
  "bridgeSlotCap",
  "executorUrl",
  "allowedOrigins",
]);

export type SettingsField = typeof SettingsField.Type;

export class SettingsUpdated extends Domain.Event("SettingsUpdated", {
  settings: CoreSettings,
}) {}

export class ExecutorLinked extends Domain.Event("ExecutorLinked", {
  url: HttpUrl,
  grant: ExecutorGrantStatus,
}) {}

export class ExecutorUnlinked extends Domain.Event("ExecutorUnlinked", {}) {}

export class AllowedOriginsUpdated extends Domain.Event(
  "AllowedOriginsUpdated",
  { origins: Schema.Array(Origin) }
) {}

export class InvalidSettings extends Domain.Rejection(
  "InvalidSettings",
  { field: SettingsField },
  { httpApiStatus: 400 }
) {}

const ClearableText = Schema.OptionFromOptionalKey(
  Schema.OptionFromNullOr(Schema.String)
);

export class UpdateSettings extends Domain.Command("UpdateSettings", {
  middleware: [AuthMiddleware],
  input: {
    brainId: Schema.OptionFromOptionalKey(BrainId),
    name: ClearableText,
    defaultModel: ClearableText,
    titleModel: ClearableText,
    judgeModel: ClearableText,
    defaultBudget: Schema.OptionFromOptionalKey(BudgetRequest),
    bridgeEnabled: Schema.OptionFromOptionalKey(Schema.Boolean),
    bridgeSlotCap: Schema.OptionFromOptionalKey(Schema.Int),
  },
  events: [SettingsUpdated],
  rejects: [InvalidSettings, Forbidden],
}) {}

export class LinkExecutor extends Domain.Command("LinkExecutor", {
  input: { url: Schema.String, grant: ExecutorGrantStatus },
  events: [ExecutorLinked],
  rejects: [InvalidSettings],
}) {}

export class UnlinkExecutor extends Domain.Command("UnlinkExecutor", {
  middleware: [AuthMiddleware],
  input: {},
  events: [ExecutorUnlinked],
  rejects: [Forbidden],
}) {}

export class SetAllowedOrigins extends Domain.Command("SetAllowedOrigins", {
  middleware: [AuthMiddleware],
  input: {
    origins: Schema.Array(Schema.String).check(Schema.isMaxLength(64)),
  },
  events: [AllowedOriginsUpdated],
  rejects: [InvalidSettings, Forbidden],
}) {}

const isTitle = Schema.is(Title);

const isBridgeSlotCap = Schema.is(BridgeSlotCap);

const nextClearable = <A extends string>(
  patch: Option.Option<Option.Option<string>>,
  current: Option.Option<A>,
  isValid: (text: string) => text is A
): Option.Option<Option.Option<A>> => {
  if (Option.isNone(patch)) {
    return Option.some(current);
  }

  const requested = patch.value;

  if (Option.isNone(requested)) {
    return Option.some(Option.none());
  }

  return isValid(requested.value)
    ? Option.some(Option.some(requested.value))
    : Option.none();
};

const nextSettings = (
  settings: SettingsState,
  command: UpdateSettings
): CoreSettings | InvalidSettings => {
  if (
    Option.isSome(command.brainId) &&
    Option.isSome(settings.brainId) &&
    command.brainId.value !== settings.brainId.value
  ) {
    return new InvalidSettings({ field: "brainId" });
  }

  const name = nextClearable(command.name, settings.name, isTitle);

  if (Option.isNone(name)) {
    return new InvalidSettings({ field: "name" });
  }

  const defaultModel = nextClearable(
    command.defaultModel,
    settings.defaultModel,
    isValidModelSpec
  );

  if (Option.isNone(defaultModel)) {
    return new InvalidSettings({ field: "defaultModel" });
  }

  const titleModel = nextClearable(
    command.titleModel,
    settings.titleModel,
    isValidModelSpec
  );

  if (Option.isNone(titleModel)) {
    return new InvalidSettings({ field: "titleModel" });
  }

  const judgeModel = nextClearable(
    command.judgeModel,
    settings.judgeModel,
    isValidModelSpec
  );

  if (Option.isNone(judgeModel)) {
    return new InvalidSettings({ field: "judgeModel" });
  }

  const defaultBudget = Option.getOrElse(
    command.defaultBudget,
    () => settings.defaultBudget
  );

  if (!isValidBudget(defaultBudget)) {
    return new InvalidSettings({ field: "defaultBudget" });
  }

  const bridgeSlotCap = Option.getOrElse(
    command.bridgeSlotCap,
    () => settings.bridgeSlotCap
  );

  if (!isBridgeSlotCap(bridgeSlotCap)) {
    return new InvalidSettings({ field: "bridgeSlotCap" });
  }

  return {
    brainId: Option.orElse(command.brainId, () => settings.brainId),
    name: name.value,
    defaultModel: defaultModel.value,
    titleModel: titleModel.value,
    judgeModel: judgeModel.value,
    defaultBudget,
    bridgeEnabled: Option.getOrElse(
      command.bridgeEnabled,
      () => settings.bridgeEnabled
    ),
    bridgeSlotCap,
  };
};

const uniqueOrigins = (origins: ReadonlyArray<Origin>): ReadonlyArray<Origin> =>
  origins.filter((origin, index) => origins.indexOf(origin) === index);

export class Settings extends Domain.Aggregate(
  "Settings",
  {
    id: BrainSingletonKey,
    state: SettingsState,
    initial: {
      brainId: Option.none(),
      name: Option.none(),
      defaultModel: Option.none(),
      titleModel: Option.none(),
      judgeModel: Option.none(),
      defaultBudget: NO_LIMIT_BUDGET,
      bridgeEnabled: false,
      bridgeSlotCap: DEFAULT_BRIDGE_SLOT_CAP,
      executor: Option.none(),
      allowedOrigins: [],
    },
    invariants: {
      BridgeSlotCapInRange: (settings) =>
        settings.bridgeSlotCap >= 1 &&
        settings.bridgeSlotCap <= MAX_BRIDGE_SLOT_CAP,
    },
    commands: [UpdateSettings, LinkExecutor, UnlinkExecutor, SetAllowedOrigins],
    keyOf: () => BRAIN_KEY,
    decide: {
      UpdateSettings: Effect.fn("Settings.UpdateSettings")(
        function* (settings, command) {
          yield* commandBrainWide();

          const next = nextSettings(settings, command);

          return next instanceof InvalidSettings
            ? yield* next
            : [new SettingsUpdated({ settings: next })];
        }
      ),
      LinkExecutor: (settings, command) => {
        const { url } = command;

        if (!isHttpUrl(url)) {
          return new InvalidSettings({ field: "executorUrl" });
        }

        return Option.isSome(settings.executor) &&
          settings.executor.value.url === url &&
          settings.executor.value.grant === command.grant
          ? []
          : [new ExecutorLinked({ url, grant: command.grant })];
      },
      UnlinkExecutor: Effect.fn("Settings.UnlinkExecutor")(
        function* (settings) {
          yield* commandBrainWide();

          return Option.isSome(settings.executor)
            ? [new ExecutorUnlinked({})]
            : [];
        }
      ),
      SetAllowedOrigins: Effect.fn("Settings.SetAllowedOrigins")(
        function* (_, command) {
          yield* commandBrainWide();

          const { origins } = command;

          return origins.every(isOrigin)
            ? [new AllowedOriginsUpdated({ origins: uniqueOrigins(origins) })]
            : yield* new InvalidSettings({ field: "allowedOrigins" });
        }
      ),
    },
    evolve: {
      SettingsUpdated: (settings, event) => ({
        ...settings,
        ...event.settings,
      }),
      ExecutorLinked: (settings, event) => ({
        ...settings,
        executor: Option.some({ url: event.url, grant: event.grant }),
      }),
      ExecutorUnlinked: (settings) => ({
        ...settings,
        executor: Option.none(),
      }),
      AllowedOriginsUpdated: (settings, event) => ({
        ...settings,
        allowedOrigins: event.origins,
      }),
    },
  },
  {
    description:
      "This brain's identity and shared server settings: models, default budget, bridge cap, Executor link and allowed origins.",
  }
) {}
