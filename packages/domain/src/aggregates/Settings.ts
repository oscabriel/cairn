import * as Domain from "@alchemy.run/domain";
import { Effect, Option, Schema, SchemaTransformation } from "effect";

import { AuthMiddleware, Forbidden } from "../Auth.ts";
import { commandBrainWide } from "../CommandAccess.ts";
import { BRAIN_KEY, BrainId, BrainSingletonKey } from "../Ids.ts";
import {
  Budget,
  BudgetRequest,
  ExecutorGrantStatus,
  HttpUrl,
  isBaseModelSpec,
  isHttpUrl,
  isOrigin,
  isValidBudget,
  isValidModelSpec,
  ModelSpec,
  NO_LIMIT_BUDGET,
  Origin,
  PositiveInt,
  Title,
  ToolName,
} from "../Types.ts";

export const MAX_BRIDGE_SLOT_CAP = 16;

export const DEFAULT_BRIDGE_SLOT_CAP = 4;

export const BridgeSlotCap = PositiveInt.check(
  Schema.isLessThanOrEqualTo(MAX_BRIDGE_SLOT_CAP)
);

export const CoreSettings = Schema.Struct({
  brainId: Schema.OptionFromNullOr(BrainId),
  name: Schema.OptionFromNullOr(Title),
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

export const MAX_FAVORITE_MODELS = 64;

export const FavoriteModels = Schema.Array(ModelSpec).check(
  Schema.isMaxLength(MAX_FAVORITE_MODELS)
);

const CurrentSettingsState = Schema.Struct({
  ...CoreSettings.fields,
  lastUsedModel: Schema.OptionFromNullOr(ModelSpec),
  favoriteModels: FavoriteModels,
  executor: Schema.OptionFromNullOr(ExecutorLink),
  allowedOrigins: Schema.Array(Origin),
  alwaysAllowedTools: Schema.Array(ToolName),
});

export type SettingsState = typeof CurrentSettingsState.Type;

export const DEFAULT_MODEL_SHIM_ENDS = "2027-03-01";

const StoredSettingsState = Schema.Struct({
  ...CoreSettings.fields,
  defaultModel: Schema.optionalKey(Schema.OptionFromNullOr(ModelSpec)),
  lastUsedModel: Schema.optionalKey(Schema.OptionFromNullOr(ModelSpec)),
  favoriteModels: Schema.optionalKey(FavoriteModels),
  executor: Schema.OptionFromNullOr(ExecutorLink),
  allowedOrigins: Schema.Array(Origin),
  alwaysAllowedTools: Schema.optionalKey(Schema.Array(ToolName)),
}).annotate({
  description: `Settings as stored: a row kept before favorites and the last used model has a defaultModel, read as the last used model. This shim goes after ${DEFAULT_MODEL_SHIM_ENDS}. A row kept before standing allows has no alwaysAllowedTools, read as none.`,
});

export const SettingsState = StoredSettingsState.pipe(
  Schema.decodeTo(
    Schema.toType(CurrentSettingsState),
    SchemaTransformation.transform<
      SettingsState,
      typeof StoredSettingsState.Type
    >({
      decode: ({
        defaultModel,
        lastUsedModel,
        favoriteModels,
        alwaysAllowedTools,
        ...settings
      }) => ({
        ...settings,
        lastUsedModel: lastUsedModel ?? defaultModel ?? Option.none(),
        favoriteModels: favoriteModels ?? [],
        alwaysAllowedTools: alwaysAllowedTools ?? [],
      }),
      encode: (settings) => settings,
    })
  )
);

export const SettingsField = Schema.Literals([
  "brainId",
  "name",
  "titleModel",
  "judgeModel",
  "defaultBudget",
  "bridgeSlotCap",
  "executorUrl",
  "allowedOrigins",
  "favoriteModels",
]);

export type SettingsField = typeof SettingsField.Type;

const StoredCoreSettings = Schema.Struct({
  ...CoreSettings.fields,
  defaultModel: Schema.optionalKey(Schema.OptionFromNullOr(ModelSpec)),
}).annotate({
  description: `Settings as an update stored them: an update kept before favorites and the last used model has a defaultModel, read as the last used model. This shim goes after ${DEFAULT_MODEL_SHIM_ENDS}.`,
});

export class SettingsUpdated extends Domain.Event("SettingsUpdated", {
  settings: StoredCoreSettings,
}) {}

export class LastUsedModelRecorded extends Domain.Event(
  "LastUsedModelRecorded",
  { model: ModelSpec }
) {}

export class FavoriteModelAdded extends Domain.Event("FavoriteModelAdded", {
  model: ModelSpec,
}) {}

export class FavoriteModelRemoved extends Domain.Event("FavoriteModelRemoved", {
  model: ModelSpec,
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

export class AlwaysAllowedToolAdded extends Domain.Event(
  "AlwaysAllowedToolAdded",
  { tool: ToolName }
) {}

export class AlwaysAllowedToolRemoved extends Domain.Event(
  "AlwaysAllowedToolRemoved",
  { tool: ToolName }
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
    titleModel: ClearableText,
    judgeModel: ClearableText,
    defaultBudget: Schema.OptionFromOptionalKey(BudgetRequest),
    bridgeEnabled: Schema.OptionFromOptionalKey(Schema.Boolean),
    bridgeSlotCap: Schema.OptionFromOptionalKey(Schema.Int),
  },
  events: [SettingsUpdated],
  rejects: [InvalidSettings, Forbidden],
}) {}

export class RemoveAlwaysAllowedTool extends Domain.Command(
  "RemoveAlwaysAllowedTool",
  {
    middleware: [AuthMiddleware],
    input: { tool: ToolName },
    events: [AlwaysAllowedToolRemoved],
    rejects: [Forbidden],
  },
  {
    description:
      "Remove a standing allow, so threads launched from now on ask for the tool again under their mode. Threads already open keep allowing it.",
  }
) {}

export class RecordLastUsedModel extends Domain.Command("RecordLastUsedModel", {
  input: { model: ModelSpec },
  events: [LastUsedModelRecorded],
  rejects: [],
}) {}

export class SetFavoriteModel extends Domain.Command("SetFavoriteModel", {
  middleware: [AuthMiddleware],
  input: { model: Schema.String, favorite: Schema.Boolean },
  events: [FavoriteModelAdded, FavoriteModelRemoved],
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

const favoriteChange = (
  favorites: ReadonlyArray<ModelSpec>,
  command: SetFavoriteModel
):
  | ReadonlyArray<FavoriteModelAdded | FavoriteModelRemoved>
  | InvalidSettings => {
  const { model } = command;

  if (!isBaseModelSpec(model)) {
    return new InvalidSettings({ field: "favoriteModels" });
  }

  const starred = favorites.includes(model);

  if (!command.favorite) {
    return starred ? [new FavoriteModelRemoved({ model })] : [];
  }

  if (starred) {
    return [];
  }

  return favorites.length < MAX_FAVORITE_MODELS
    ? [new FavoriteModelAdded({ model })]
    : new InvalidSettings({ field: "favoriteModels" });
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
    invariants: {
      BridgeSlotCapInRange: (settings) =>
        settings.bridgeSlotCap >= 1 &&
        settings.bridgeSlotCap <= MAX_BRIDGE_SLOT_CAP,
      FavoriteModelsWithinMax: (settings) =>
        settings.favoriteModels.length <= MAX_FAVORITE_MODELS,
    },
    commands: [
      UpdateSettings,
      RecordLastUsedModel,
      SetFavoriteModel,
      LinkExecutor,
      UnlinkExecutor,
      SetAllowedOrigins,
      RemoveAlwaysAllowedTool,
    ],
    events: [AlwaysAllowedToolAdded],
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
      RecordLastUsedModel: (settings, command) =>
        Option.contains(settings.lastUsedModel, command.model)
          ? []
          : [new LastUsedModelRecorded({ model: command.model })],
      SetFavoriteModel: Effect.fn("Settings.SetFavoriteModel")(
        function* (settings, command) {
          yield* commandBrainWide();

          const change = favoriteChange(settings.favoriteModels, command);

          return change instanceof InvalidSettings ? yield* change : change;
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
      RemoveAlwaysAllowedTool: Effect.fn("Settings.RemoveAlwaysAllowedTool")(
        function* (settings, command) {
          yield* commandBrainWide();

          return settings.alwaysAllowedTools.includes(command.tool)
            ? [new AlwaysAllowedToolRemoved({ tool: command.tool })]
            : [];
        }
      ),
    },
    evolve: {
      SettingsUpdated: (settings, event) => {
        const { defaultModel, ...core } = event.settings;

        return {
          ...settings,
          ...core,
          lastUsedModel: defaultModel ?? settings.lastUsedModel,
        };
      },
      LastUsedModelRecorded: (settings, event) => ({
        ...settings,
        lastUsedModel: Option.some(event.model),
      }),
      FavoriteModelAdded: (settings, event) =>
        settings.favoriteModels.includes(event.model)
          ? settings
          : {
              ...settings,
              favoriteModels: [...settings.favoriteModels, event.model],
            },
      FavoriteModelRemoved: (settings, event) => ({
        ...settings,
        favoriteModels: settings.favoriteModels.filter(
          (model) => model !== event.model
        ),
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
      AlwaysAllowedToolAdded: (settings, event) =>
        settings.alwaysAllowedTools.includes(event.tool)
          ? settings
          : {
              ...settings,
              alwaysAllowedTools: [...settings.alwaysAllowedTools, event.tool],
            },
      AlwaysAllowedToolRemoved: (settings, event) => ({
        ...settings,
        alwaysAllowedTools: settings.alwaysAllowedTools.filter(
          (tool) => tool !== event.tool
        ),
      }),
    },
  },
  {
    description:
      "This brain's identity and shared server settings: the title and judge models, the last used model, favorite models, default budget, bridge cap, Executor link, allowed origins and the tools always allowed in every thread the user starts from now on.",
  }
) {}
