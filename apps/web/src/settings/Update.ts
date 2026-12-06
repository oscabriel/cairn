// The settings updates. The settings component's: this device's settings are read once per load,
// applied to the document and saved on every change, and the plan windows' frames are kept. The
// settings page's: the brain is asked for each section when the page mounts on a client, and again
// on a new epoch; answers from another epoch are dropped. Server settings change through
// `settings.update`, and the page shows what the brain answered rather than what was asked. Each is
// a pure function of the Model and the root's context (the component's props).

import { ProjectId } from "@cairn/protocol/Ids";
import type { ModelRef } from "@cairn/protocol/Models";
import { ServerSettings } from "@cairn/protocol/Settings";
import type { SettingsPatch } from "@cairn/protocol/Settings";
import { Array, Equal, Match, Option, Schema } from "effect";
import type { Command } from "effect/ui";
import { UiStruct } from "effect/ui";

import * as AsyncData from "../AsyncData.ts";
import { chooseSetting, toggleSetting } from "./ClientSettings.ts";
import type { ClientSettings } from "./ClientSettings.ts";
import {
  ApplyClientSettings,
  FetchCatalog,
  FetchExecutorStatus,
  FetchProviders,
  FetchServerSettings,
  FetchSkills,
  LoadClientSettings,
  SaveClientSettings,
  SignInExecutor,
  UpdateServerSettings,
} from "./Command.ts";
import type { PageCommands } from "./Command.ts";
import { Message, OwnerMessage } from "./Message.ts";
import { initialOwner } from "./Model.ts";
import type { Model, OwnerModel, SettingsContext } from "./Model.ts";

// ---------------------------------------------------------------------------------------------
// The settings component

/** A step of the settings component: the next Model and the Commands to run. */
export interface OwnerReturn {
  readonly model: OwnerModel;
  readonly commands: ReadonlyArray<
    Command.Command<OwnerMessage, LoadClientSettings | SaveClientSettings>
  >;
}

/** The settings component at load: it reads this device's settings, which then apply. */
export const initOwner = (): OwnerReturn => ({
  model: initialOwner,
  commands: [LoadClientSettings.make()],
});

/** Applies and saves `settings` when they differ from what the component holds. */
const changeClient = (
  model: OwnerModel,
  settings: ClientSettings
): OwnerReturn =>
  Equal.equals(settings, model.client)
    ? { model, commands: [] }
    : {
        model: UiStruct.evolve(model, { client: settings }),
        commands: [
          ApplyClientSettings.make({ settings }),
          SaveClientSettings.make({ settings }),
        ],
      };

/** The settings component's update. */
export const updateOwner = (
  model: OwnerModel,
  message: OwnerMessage
): OwnerReturn =>
  OwnerMessage.match(message, {
    LoadedClientSettings: ({ settings }) => ({
      model: UiStruct.evolve(model, { client: settings, clientLoaded: true }),
      commands: [ApplyClientSettings.make({ settings })],
    }),
    AppliedClientSettings: () => ({ model, commands: [] }),
    SavedClientSettings: ({ saved }) => ({
      model: saved
        ? model
        : UiStruct.evolve(model, {
            notice: Option.some(
              "This device would not keep the setting, so it lasts until the page reloads."
            ),
          }),
      commands: [],
    }),
    ToggledClientSetting: ({ isChecked, key }) =>
      changeClient(model, toggleSetting(model.client, key, isChecked)),
    SelectedClientSetting: ({ key, value }) =>
      Option.match(chooseSetting(model.client, key, value), {
        onNone: () => ({ model, commands: [] }),
        onSome: (settings) => changeClient(model, settings),
      }),
    ChangedColorScheme: () => ({
      model,
      commands:
        model.client.theme === "system"
          ? [ApplyClientSettings.make({ settings: model.client })]
          : [],
    }),
    ReceivedUsage: ({ usage }) => ({
      model: UiStruct.evolve(model, { usage: Option.some(usage) }),
      commands: [],
    }),
    DismissedNotice: () => ({
      model: UiStruct.evolve(model, { notice: Option.none() }),
      commands: [],
    }),
  });

// ---------------------------------------------------------------------------------------------
// The settings page

/**
 * A step of the settings page: the next Model, the Commands to run, and the Message it sends on
 * to the settings component above it.
 */
export interface UpdateReturn {
  readonly model: Model;
  readonly commands: ReadonlyArray<Command.Command<Message, PageCommands>>;
  readonly send: Option.Option<OwnerSend>;
}

/** The settings component's Messages the page sends it. */
export type OwnerSend =
  | ReturnType<typeof OwnerMessage.ToggledClientSetting>
  | ReturnType<typeof OwnerMessage.SelectedClientSetting>
  | ReturnType<typeof OwnerMessage.DismissedNotice>;

const stay = (model: Model): UpdateReturn => ({
  model,
  commands: [],
  send: Option.none(),
});

const running = (
  model: Model,
  commands: ReadonlyArray<Command.Command<Message, PageCommands>>
): UpdateReturn => ({ model, commands, send: Option.none() });

/** The section state to show while asking again: kept data stays on screen. */
const reloading = <A>(
  data: AsyncData.AsyncData<A, string>
): AsyncData.AsyncData<A, string> =>
  Option.getOrElse(AsyncData.revalidateOrLoad(data), () => data);

/** The skills project: the user's pick while it still exists, else the first project. */
const pickSkillsProject = (
  current: Option.Option<ProjectId>,
  context: SettingsContext
): Option.Option<ProjectId> =>
  Option.orElse(
    Option.filter(current, (id) =>
      context.projects.some((project) => project.id === id)
    ),
    () => Option.map(Array.head(context.projects), (project) => project.id)
  );

const skillsCommands = (
  model: Model,
  context: SettingsContext,
  reload: boolean
): ReadonlyArray<Command.Command<Message, PageCommands>> =>
  Option.match(model.skillsProject, {
    onNone: () => [],
    onSome: (projectId) => [
      FetchSkills.make({ epoch: context.epoch, projectId, reload }),
    ],
  });

/** Asks the brain for every section of the page; the server settings' read is numbered. */
const loadSections = (model: Model, context: SettingsContext): UpdateReturn =>
  running(
    UiStruct.evolve(model, {
      loadedEpoch: Option.some(context.epoch),
      serverAsked: (asked) => asked + 1,
      server: reloading,
      catalog: reloading,
      providers: reloading,
      executor: reloading,
      skills: (skills) =>
        Option.isSome(model.skillsProject) ? reloading(skills) : skills,
    }),
    [
      FetchServerSettings.make({
        epoch: context.epoch,
        request: model.serverAsked + 1,
      }),
      FetchCatalog.make({ epoch: context.epoch }),
      FetchProviders.make({ epoch: context.epoch }),
      FetchExecutorStatus.make({ epoch: context.epoch }),
      ...skillsCommands(model, context, false),
    ]
  );

/**
 * Takes the root's context (the page's props): the first context on a client, a new epoch or a new
 * skills project asks the brain. The same context again asks nothing.
 */
export const inform = (
  model: Model,
  context: SettingsContext
): UpdateReturn => {
  const skillsProject = pickSkillsProject(model.skillsProject, context);

  const next = UiStruct.evolve(model, { skillsProject });

  if (!context.hasClient) {
    return stay(next);
  }

  if (!Option.contains(next.loadedEpoch, context.epoch)) {
    return loadSections(next, context);
  }

  if (!Equal.equals(skillsProject, model.skillsProject)) {
    return running(
      UiStruct.evolve(next, { skills: reloading }),
      skillsCommands(next, context, false)
    );
  }

  return stay(next);
};

const NO_CHANGE: SettingsPatch = {
  autoSettleDays: Option.none(),
  titleModel: Option.none(),
  bridgeEnabled: Option.none(),
  bridgeGenerationCap: Option.none(),
  defaultBudget: Option.none(),
};

/** Sends one change, numbered so its answer is only shown while no newer call's answer is. */
const sendPatch = (model: Model, patch: SettingsPatch): UpdateReturn => {
  const request = model.serverAsked + 1;

  return running(
    UiStruct.evolve(model, {
      notice: Option.none(),
      serverAsked: request,
    }),
    [UpdateServerSettings.make({ request, patch })]
  );
};

const decodeAutoSettleDays = Schema.decodeUnknownOption(
  Schema.FiniteFromString.pipe(
    Schema.decodeTo(ServerSettings.fields.autoSettleDays)
  )
);

const decodeGenerationCap = Schema.decodeUnknownOption(
  Schema.FiniteFromString.pipe(
    Schema.decodeTo(ServerSettings.fields.bridgeGenerationCap)
  )
);

const decodeProjectId = Schema.decodeUnknownOption(ProjectId);

/** The select value that names a model; the same text the view writes. */
export const modelValue = (model: ModelRef): string =>
  `${model.provider}/${model.modelId}`;

/** The model a title-model select value names, among the listed models. */
const titleModelOf = (model: Model, value: string): Option.Option<ModelRef> =>
  Option.flatMap(AsyncData.getData(model.catalog), (catalog) =>
    Option.map(
      Array.findFirst(
        catalog.models,
        (listing) => modelValue(listing) === value
      ),
      (listing): ModelRef => ({
        provider: listing.provider,
        modelId: listing.modelId,
      })
    )
  );

/** The answer for `epoch`, written when it is still the page's epoch. */
const answer = (
  model: Model,
  context: SettingsContext,
  epoch: number,
  write: (model: Model) => Model
): UpdateReturn => stay(epoch === context.epoch ? write(model) : model);

/**
 * The Skills section's answer for `projectId`, written when it is still the page's epoch and the
 * section still shows that project: a slower answer for a project the user left is dropped.
 */
const skillsAnswer = (
  model: Model,
  context: SettingsContext,
  epoch: number,
  projectId: ProjectId,
  skills: Model["skills"]
): UpdateReturn =>
  Option.contains(model.skillsProject, projectId)
    ? answer(model, context, epoch, (current) =>
        UiStruct.evolve(current, { skills })
      )
    : stay(model);

/** The settings page's update, over the root's current context. */
export const update = (
  model: Model,
  context: SettingsContext,
  message: Message
): UpdateReturn =>
  Message.match(message, {
    ChangedContext: () => inform(model, context),
    // This device's settings belong to the settings component above the page.
    ToggledClientSetting: (fields) => ({
      model,
      commands: [],
      send: Option.some(OwnerMessage.ToggledClientSetting(fields)),
    }),
    SelectedClientSetting: (fields) => ({
      model,
      commands: [],
      send: Option.some(OwnerMessage.SelectedClientSetting(fields)),
    }),

    ReceivedServerSettings: ({ epoch, request, settings }) =>
      answer(model, context, epoch, (current) =>
        request > current.serverShown
          ? UiStruct.evolve(current, {
              server: AsyncData.succeed(settings),
              serverShown: request,
            })
          : current
      ),
    ReceivedCatalog: ({ catalog, epoch }) =>
      answer(model, context, epoch, (current) =>
        UiStruct.evolve(current, { catalog: AsyncData.succeed(catalog) })
      ),
    ReceivedProviders: ({ epoch, providers }) =>
      answer(model, context, epoch, (current) =>
        UiStruct.evolve(current, { providers: AsyncData.succeed(providers) })
      ),
    ReceivedExecutorStatus: ({ epoch, status }) =>
      answer(model, context, epoch, (current) =>
        UiStruct.evolve(current, { executor: AsyncData.succeed(status) })
      ),
    ReceivedSkills: ({ epoch, projectId, skills }) =>
      skillsAnswer(model, context, epoch, projectId, AsyncData.succeed(skills)),
    FailedSkills: ({ epoch, message: text, projectId }) =>
      skillsAnswer(model, context, epoch, projectId, AsyncData.fail(text)),
    FailedLoad: ({ epoch, message: text, section }) =>
      answer(model, context, epoch, (current) => {
        const failed = AsyncData.fail(text);

        return Match.value(section).pipe(
          Match.when("server", () =>
            UiStruct.evolve(current, { server: failed })
          ),
          Match.when("catalog", () =>
            UiStruct.evolve(current, { catalog: failed })
          ),
          Match.when("providers", () =>
            UiStruct.evolve(current, { providers: failed })
          ),
          Match.when("executor", () =>
            UiStruct.evolve(current, { executor: failed })
          ),
          Match.exhaustive
        );
      }),

    SelectedAutoSettleDays: ({ value }) =>
      Option.match(decodeAutoSettleDays(value), {
        onNone: () => stay(model),
        onSome: (days) =>
          sendPatch(model, {
            ...NO_CHANGE,
            autoSettleDays: Option.some(days),
          }),
      }),
    SelectedTitleModel: ({ value }) =>
      value === ""
        ? sendPatch(model, {
            ...NO_CHANGE,
            titleModel: Option.some(Option.none()),
          })
        : Option.match(titleModelOf(model, value), {
            onNone: () => stay(model),
            onSome: (ref) =>
              sendPatch(model, {
                ...NO_CHANGE,
                titleModel: Option.some(Option.some(ref)),
              }),
          }),
    ToggledBridge: ({ isChecked }) =>
      sendPatch(model, { ...NO_CHANGE, bridgeEnabled: Option.some(isChecked) }),
    SelectedGenerationCap: ({ value }) =>
      Option.match(decodeGenerationCap(value), {
        onNone: () => stay(model),
        onSome: (cap) =>
          sendPatch(model, {
            ...NO_CHANGE,
            bridgeGenerationCap: Option.some(cap),
          }),
      }),
    SucceededServerUpdate: ({ request, settings }) =>
      stay(
        request > model.serverChangeShown
          ? UiStruct.evolve(model, {
              server: AsyncData.succeed(settings),
              serverShown: (shown) => Math.max(shown, request),
              serverChangeShown: request,
            })
          : model
      ),
    FailedServerUpdate: ({ message: text }) =>
      stay(UiStruct.evolve(model, { notice: Option.some(text) })),

    SelectedSkillsProject: ({ value }) =>
      Option.match(
        Option.filter(decodeProjectId(value), (id) =>
          context.projects.some((project) => project.id === id)
        ),
        {
          onNone: () => stay(model),
          onSome: (projectId) => {
            const next = UiStruct.evolve(model, {
              skillsProject: Option.some(projectId),
              skills: reloading,
            });

            return running(
              next,
              context.hasClient ? skillsCommands(next, context, false) : []
            );
          },
        }
      ),
    ClickedReloadSkills: () =>
      running(
        UiStruct.evolve(model, { skills: reloading }),
        context.hasClient ? skillsCommands(model, context, true) : []
      ),

    ClickedSignIn: () =>
      running(UiStruct.evolve(model, { notice: Option.none() }), [
        SignInExecutor.make(),
      ]),
    OpenedSignIn: () => stay(model),
    FailedSignIn: ({ message: text }) =>
      stay(UiStruct.evolve(model, { notice: Option.some(text) })),

    // The notice shown is the page's or, after it, the settings component's: dismiss both.
    DismissedNotice: () => ({
      model: UiStruct.evolve(model, { notice: Option.none() }),
      commands: [],
      send: Option.some(OwnerMessage.DismissedNotice()),
    }),
  });
