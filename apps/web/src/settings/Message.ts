import { ExecutorStatus } from "@cairn/protocol/Executor";
import { ProjectId } from "@cairn/protocol/Ids";
import { ModelCatalog, ProviderStatus } from "@cairn/protocol/Models";
import { ServerSettings } from "@cairn/protocol/Settings";
import { SkillList } from "@cairn/protocol/Skills";
import { UsageSnapshot } from "@cairn/protocol/Usage";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";

import {
  BooleanSettingKey,
  ChoiceSettingKey,
  ClientSettings,
} from "./ClientSettings.ts";

export const OwnerMessage = UiSchema.TaggedEnum({
  LoadedClientSettings: { settings: ClientSettings },
  AppliedClientSettings: {},
  SavedClientSettings: { saved: Schema.Boolean },
  ChangedColorScheme: {},
  ReceivedUsage: { usage: UsageSnapshot },
  ToggledClientSetting: { key: BooleanSettingKey, isChecked: Schema.Boolean },
  SelectedClientSetting: { key: ChoiceSettingKey, value: Schema.String },
  DismissedNotice: {},
});

export type OwnerMessage = typeof OwnerMessage.Type;

export const Message = UiSchema.TaggedEnum({
  ChangedContext: {},
  ToggledClientSetting: { key: BooleanSettingKey, isChecked: Schema.Boolean },
  SelectedClientSetting: { key: ChoiceSettingKey, value: Schema.String },

  ReceivedServerSettings: {
    epoch: Schema.Int,
    request: Schema.Int,
    settings: ServerSettings,
  },
  ReceivedCatalog: { epoch: Schema.Int, catalog: ModelCatalog },
  ReceivedProviders: {
    epoch: Schema.Int,
    providers: Schema.Array(ProviderStatus),
  },
  ReceivedExecutorStatus: { epoch: Schema.Int, status: ExecutorStatus },
  ReceivedSkills: {
    epoch: Schema.Int,
    projectId: ProjectId,
    skills: SkillList,
  },
  FailedLoad: {
    epoch: Schema.Int,
    section: Schema.Literals(["server", "catalog", "providers", "executor"]),
    message: Schema.String,
  },
  FailedSkills: {
    epoch: Schema.Int,
    projectId: ProjectId,
    message: Schema.String,
  },

  SelectedAutoSettleDays: { value: Schema.String },
  SelectedTitleModel: { value: Schema.String },
  ToggledBridge: { isChecked: Schema.Boolean },
  SelectedGenerationCap: { value: Schema.String },
  SucceededServerUpdate: { request: Schema.Int, settings: ServerSettings },
  FailedServerUpdate: { message: Schema.String },

  SelectedSkillsProject: { value: Schema.String },
  ClickedReloadSkills: {},

  ClickedSignIn: {},
  OpenedSignIn: {},
  FailedSignIn: { message: Schema.String },

  DismissedNotice: {},
});

export type Message = typeof Message.Type;
