// The settings Messages: the settings component's (this device's settings and the plan windows'
// stream), and the settings page's (what the user changed and what the brain answered).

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

/** Everything the settings component reacts to; the page sends it the last three. */
export const OwnerMessage = UiSchema.TaggedEnum({
  /** This device's settings were read from storage. */
  LoadedClientSettings: { settings: ClientSettings },
  /** The appearance settings were written onto the document. */
  AppliedClientSettings: {},
  /** Saving this device's settings finished; false when storage refused them. */
  SavedClientSettings: { saved: Schema.Boolean },
  /** The device switched between light and dark while the theme follows it. */
  ChangedColorScheme: {},
  /** A frame of plan windows. */
  ReceivedUsage: { usage: UsageSnapshot },
  ToggledClientSetting: { key: BooleanSettingKey, isChecked: Schema.Boolean },
  SelectedClientSetting: { key: ChoiceSettingKey, value: Schema.String },
  DismissedNotice: {},
});

/** A settings component Message. */
export type OwnerMessage = typeof OwnerMessage.Type;

/** Everything the settings page reacts to. */
export const Message = UiSchema.TaggedEnum({
  /** The root's context changed (a new epoch, the client, the projects). */
  ChangedContext: {},
  /** Sent on to the settings component. */
  ToggledClientSetting: { key: BooleanSettingKey, isChecked: Schema.Boolean },
  /** Sent on to the settings component. */
  SelectedClientSetting: { key: ChoiceSettingKey, value: Schema.String },

  /** One section's answer for `epoch`. */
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
  /** `projectId`'s skills, taken only while the Skills section still shows that project. */
  ReceivedSkills: {
    epoch: Schema.Int,
    projectId: ProjectId,
    skills: SkillList,
  },
  /** A section's question failed; `section` names which. */
  FailedLoad: {
    epoch: Schema.Int,
    section: Schema.Literals(["server", "catalog", "providers", "executor"]),
    message: Schema.String,
  },
  /** `projectId`'s skills could not be read. */
  FailedSkills: {
    epoch: Schema.Int,
    projectId: ProjectId,
    message: Schema.String,
  },

  SelectedAutoSettleDays: { value: Schema.String },
  SelectedTitleModel: { value: Schema.String },
  ToggledBridge: { isChecked: Schema.Boolean },
  SelectedGenerationCap: { value: Schema.String },
  /** `settings.update` number `request` answered with the settings as they now are. */
  SucceededServerUpdate: { request: Schema.Int, settings: ServerSettings },
  FailedServerUpdate: { message: Schema.String },

  SelectedSkillsProject: { value: Schema.String },
  ClickedReloadSkills: {},

  ClickedSignIn: {},
  /** The browser left for Executor's sign-in page. */
  OpenedSignIn: {},
  FailedSignIn: { message: Schema.String },

  DismissedNotice: {},
});

/** A settings page Message. */
export type Message = typeof Message.Type;
