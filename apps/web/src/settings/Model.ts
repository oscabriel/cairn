import { ExecutorStatus } from "@cairn/protocol/Executor";
import { ProjectId } from "@cairn/protocol/Ids";
import { ModelCatalog, ProviderStatus } from "@cairn/protocol/Models";
import { ServerSettings } from "@cairn/protocol/Settings";
import { SkillList } from "@cairn/protocol/Skills";
import { UsageSnapshot } from "@cairn/protocol/Usage";
import { Option, Schema } from "effect";

import * as AsyncData from "../AsyncData.ts";
import { ClientSettings, DEFAULT_CLIENT_SETTINGS } from "./ClientSettings.ts";

export const SettingsProject = Schema.Struct({
  id: ProjectId,
  title: Schema.String,
});

export type SettingsProject = typeof SettingsProject.Type;

export const SettingsContext = Schema.Struct({
  epoch: Schema.Int,
  hasClient: Schema.Boolean,
  projects: Schema.Array(SettingsProject),
  isMac: Schema.Boolean,
});

export type SettingsContext = typeof SettingsContext.Type;

export const OwnerContext = Schema.Struct({
  epoch: Schema.Int,
  hasClient: Schema.Boolean,
});

export type OwnerContext = typeof OwnerContext.Type;

export const OwnerModel = Schema.Struct({
  clientLoaded: Schema.Boolean,
  client: ClientSettings,
  usage: Schema.Option(UsageSnapshot),
  notice: Schema.Option(Schema.String),
});

export type OwnerModel = typeof OwnerModel.Type;

export const initialOwner: OwnerModel = {
  clientLoaded: false,
  client: DEFAULT_CLIENT_SETTINGS,
  usage: Option.none(),
  notice: Option.none(),
};

const remote = <A extends Schema.Top>(schema: A) =>
  AsyncData.schema(schema, Schema.String);

export const Model = Schema.Struct({
  loadedEpoch: Schema.Option(Schema.Int),
  server: remote(ServerSettings),
  serverAsked: Schema.Int,
  serverShown: Schema.Int,
  serverChangeShown: Schema.Int,
  catalog: remote(ModelCatalog),
  providers: remote(Schema.Array(ProviderStatus)),
  executor: remote(ExecutorStatus),
  skillsProject: Schema.Option(ProjectId),
  skills: remote(SkillList),
  notice: Schema.Option(Schema.String),
});

export type Model = typeof Model.Type;

export const initial: Model = {
  loadedEpoch: Option.none(),
  server: AsyncData.Idle(),
  serverAsked: 0,
  serverShown: 0,
  serverChangeShown: 0,
  catalog: AsyncData.Idle(),
  providers: AsyncData.Idle(),
  executor: AsyncData.Idle(),
  skillsProject: Option.none(),
  skills: AsyncData.Idle(),
  notice: Option.none(),
};
