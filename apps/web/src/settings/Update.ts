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

export interface OwnerReturn {
  readonly model: OwnerModel;
  readonly commands: ReadonlyArray<
    Command.Command<OwnerMessage, LoadClientSettings | SaveClientSettings>
  >;
}

export const initOwner = (): OwnerReturn => ({
  model: initialOwner,
  commands: [LoadClientSettings.make()],
});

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

export interface UpdateReturn {
  readonly model: Model;
  readonly commands: ReadonlyArray<Command.Command<Message, PageCommands>>;
  readonly send: Option.Option<OwnerSend>;
}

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

const reloading = <A>(
  data: AsyncData.AsyncData<A, string>
): AsyncData.AsyncData<A, string> =>
  Option.getOrElse(AsyncData.revalidateOrLoad(data), () => data);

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

export const modelValue = (model: ModelRef): string =>
  `${model.provider}/${model.modelId}`;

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

const answer = (
  model: Model,
  context: SettingsContext,
  epoch: number,
  write: (model: Model) => Model
): UpdateReturn => stay(epoch === context.epoch ? write(model) : model);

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

export const update = (
  model: Model,
  context: SettingsContext,
  message: Message
): UpdateReturn =>
  Message.match(message, {
    ChangedContext: () => inform(model, context),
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

    DismissedNotice: () => ({
      model: UiStruct.evolve(model, { notice: Option.none() }),
      commands: [],
      send: Option.some(OwnerMessage.DismissedNotice()),
    }),
  });
