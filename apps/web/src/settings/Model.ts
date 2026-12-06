// The settings state, in two owners. The settings component (`Settings.ts`) lives as long as the
// page does: this device's settings (client settings, applied to the document on every page) and
// the plan windows, which arrive on their own stream whenever a client exists because the
// composer's meter reads them on every page. The settings page component (`Page.ts`) holds what
// the brain answered for each section while the page is open. What the root tells each arrives as
// its props.

import { ExecutorStatus } from "@cairn/protocol/Executor";
import { ProjectId } from "@cairn/protocol/Ids";
import { ModelCatalog, ProviderStatus } from "@cairn/protocol/Models";
import { ServerSettings } from "@cairn/protocol/Settings";
import { SkillList } from "@cairn/protocol/Skills";
import { UsageSnapshot } from "@cairn/protocol/Usage";
import { Option, Schema } from "effect";

import * as AsyncData from "../AsyncData.ts";
import { ClientSettings, DEFAULT_CLIENT_SETTINGS } from "./ClientSettings.ts";

/** A project the Skills section can be pointed at. */
export const SettingsProject = Schema.Struct({
  id: ProjectId,
  title: Schema.String,
});

export type SettingsProject = typeof SettingsProject.Type;

/** What the root tells the settings page on every change: the page component's props. */
export const SettingsContext = Schema.Struct({
  epoch: Schema.Int,
  hasClient: Schema.Boolean,
  projects: Schema.Array(SettingsProject),
  /** Whether the keys read as an Apple platform's. */
  isMac: Schema.Boolean,
});

export type SettingsContext = typeof SettingsContext.Type;

/** What the root tells the settings component: the epoch and whether its client exists. */
export const OwnerContext = Schema.Struct({
  epoch: Schema.Int,
  hasClient: Schema.Boolean,
});

export type OwnerContext = typeof OwnerContext.Type;

/** The settings component's Model, which it shares with its readers whole. */
export const OwnerModel = Schema.Struct({
  /** False until this device's settings were read from storage. */
  clientLoaded: Schema.Boolean,
  client: ClientSettings,
  /** The newest plan windows; none until the stream's first frame. */
  usage: Schema.Option(UsageSnapshot),
  /** A sentence for the user about a device setting that was not kept. */
  notice: Schema.Option(Schema.String),
});

export type OwnerModel = typeof OwnerModel.Type;

/** The settings component before storage was read. */
export const initialOwner: OwnerModel = {
  clientLoaded: false,
  client: DEFAULT_CLIENT_SETTINGS,
  usage: Option.none(),
  notice: Option.none(),
};

const remote = <A extends Schema.Top>(schema: A) =>
  AsyncData.schema(schema, Schema.String);

/** The settings page's Model. */
export const Model = Schema.Struct({
  /** The epoch whose answers the sections hold; a new epoch asks again. */
  loadedEpoch: Schema.Option(Schema.Int),
  server: remote(ServerSettings),
  /** `settings.get` and `settings.update` calls asked so far, numbered in one sequence. */
  serverAsked: Schema.Int,
  /**
   * The newest numbered read or change whose answer `server` holds (0 for none). A read's answer
   * shows only when it is newer than every answer shown, so it never hides a change made after
   * the read was asked.
   */
  serverShown: Schema.Int,
  /**
   * The newest numbered change whose answer `server` holds (0 for none). A change's answer shows
   * unless a newer change's already did: a read asked after a change can be answered before the
   * brain applies it, so a read never hides a change's answer.
   */
  serverChangeShown: Schema.Int,
  catalog: remote(ModelCatalog),
  providers: remote(Schema.Array(ProviderStatus)),
  executor: remote(ExecutorStatus),
  /** The project the Skills section shows; the first project until the user picks one. */
  skillsProject: Schema.Option(ProjectId),
  skills: remote(SkillList),
  /** A sentence for the user about a change that did not take. */
  notice: Schema.Option(Schema.String),
});

export type Model = typeof Model.Type;

/** The page before anything was asked. */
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
