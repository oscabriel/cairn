// Tests for this device's settings and the settings page. The settings component (`Settings.ts`)
// is tested as a Story and through its pure update; the page's update as a pure function of the
// root's context, and its view through `HtmlScene` over the settings component's shared Model.
// The client settings' decoding: defaults for what is missing, and a corrupt saved value that
// leaves the page on its defaults instead of failing.

import { skillsPromptTokens } from "@cairn/client-logic/SkillsPrompt";
import type { ExecutorStatus } from "@cairn/protocol/Executor";
import { ProjectId } from "@cairn/protocol/Ids";
import type { ModelCatalog, ProviderStatus } from "@cairn/protocol/Models";
import type { ServerSettings } from "@cairn/protocol/Settings";
import type { SkillList } from "@cairn/protocol/Skills";
import { DEFAULT_BUDGET } from "@cairn/protocol/Spend";
import type { UsageSnapshot } from "@cairn/protocol/Usage";
import { assert, describe, it } from "@effect/vitest";
import { DateTime, Effect, Option, Predicate } from "effect";
import { KeyValueStore } from "effect/persistence";
import { Command } from "effect/ui";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator, Story } from "effect/ui/testing";

import * as AsyncData from "../AsyncData.ts";
import { PushStatus } from "../push/Model.ts";
import { PushComponent } from "../push/Push.ts";
import {
  CLIENT_SETTINGS_STORAGE_KEY,
  DEFAULT_CLIENT_SETTINGS,
  loadClientSettings,
  parseClientSettings,
} from "./ClientSettings.ts";
import {
  ApplyClientSettings,
  FetchCatalog,
  FetchExecutorStatus,
  FetchProviders,
  FetchServerSettings,
  FetchSkills,
  LoadClientSettings,
  SaveClientSettings,
  UpdateServerSettings,
} from "./Command.ts";
import { Message, OwnerMessage } from "./Message.ts";
import { initial, initialOwner } from "./Model.ts";
import type { Model, OwnerModel, SettingsContext } from "./Model.ts";
import { SettingsPageNoDeps } from "./Page.ts";
import { SettingsComponent } from "./Settings.ts";
import { inform, update, updateOwner } from "./Update.ts";
import type { UpdateReturn } from "./Update.ts";

const projectId = ProjectId.make("prj_cairn");

const server: ServerSettings = {
  autoSettleDays: 7,
  titleModel: Option.none(),
  bridgeEnabled: true,
  bridgeGenerationCap: 4,
  defaultBudget: DEFAULT_BUDGET,
};

const resetAt = DateTime.makeUnsafe("2026-10-22T15:00:00Z");

const catalog: ModelCatalog = {
  models: [
    {
      provider: "claude-bridge",
      modelId: "claude-haiku-5-5",
      name: "Claude Haiku 5.5",
      thinkingLevels: ["off", "high"],
      acceptsImages: true,
      contextWindow: Option.some(200_000),
      available: true,
    },
  ],
  defaults: {
    model: { provider: "claude-bridge", modelId: "claude-haiku-5-5" },
    thinkingLevel: "medium",
  },
};

const providers: ReadonlyArray<ProviderStatus> = [
  {
    provider: "claude-bridge",
    name: "Claude",
    credential: "subscription",
    state: "ready",
    detail: Option.none(),
  },
  {
    provider: "openai-codex",
    name: "OpenAI Codex",
    credential: "none",
    state: "missing",
    detail: Option.some("No credential in pi's auth.json."),
  },
];

const executor: ExecutorStatus = {
  state: "needs-sign-in",
  detail: Option.some("Executor asked Cairn to sign in again."),
  checkedAt: Option.none(),
};

const skills: SkillList = {
  skills: [
    {
      name: "tdd",
      description: "Test-driven development.",
      source: "user",
      modelInvocable: true,
    },
    {
      name: "deploy",
      description: "Deploys the app.",
      source: "project",
      modelInvocable: false,
    },
  ],
};

const usage: UsageSnapshot = {
  providers: [
    {
      provider: "claude-bridge",
      reading: "read",
      windows: [
        {
          id: "five_hour",
          label: "Session",
          used: Option.some(0.42),
          resetsAt: Option.some(resetAt),
          exhausted: false,
        },
        {
          id: "seven_day",
          label: "Weekly",
          used: Option.none(),
          resetsAt: Option.none(),
          exhausted: false,
        },
      ],
      checkedAt: Option.none(),
    },
  ],
};

/** The root's context: epoch 3, a live client, one project. */
const context: SettingsContext = {
  epoch: 3,
  hasClient: true,
  projects: [{ id: projectId, title: "cairn" }],
  isMac: false,
};

/** The settings component after storage was read and the plan windows arrived. */
const owner: OwnerModel = {
  clientLoaded: true,
  client: DEFAULT_CLIENT_SETTINGS,
  usage: Option.some(usage),
  notice: Option.none(),
};

/** A page on epoch 3 whose sections all answered its first read. */
const loaded: Model = {
  ...initial,
  loadedEpoch: Option.some(3),
  serverAsked: 1,
  serverShown: 1,
  server: AsyncData.succeed(server),
  catalog: AsyncData.succeed(catalog),
  providers: AsyncData.succeed(providers),
  executor: AsyncData.succeed(executor),
  skillsProject: Option.some(projectId),
  skills: AsyncData.succeed(skills),
};

/** The names of a step's Commands, sorted. */
const names = (step: UpdateReturn): ReadonlyArray<string> =>
  step.commands.map((command) => command.name).toSorted();

type PageCommand = UpdateReturn["commands"][number];

/** Runs messages through the page's update over `on`, keeping every step's Commands. */
const runOn = (
  on: SettingsContext,
  model: Model,
  messages: ReadonlyArray<Message>
) => {
  let current = model;
  const commands: Array<PageCommand> = [];

  for (const message of messages) {
    const next = update(current, on, message);

    current = next.model;
    commands.push(...next.commands);
  }

  return { model: current, commands };
};

/** Runs messages through the page's update over `context`. */
const run = (model: Model, ...messages: ReadonlyArray<Message>) =>
  runOn(context, model, messages);

/** A Command's `request` number, when it has one. */
const requestOf = (command: PageCommand): Option.Option<number> =>
  Predicate.hasProperty(command, "args") &&
  Predicate.hasProperty(command.args, "request") &&
  Predicate.isNumber(command.args.request)
    ? Option.some(command.args.request)
    : Option.none();

/** A Command's `projectId`, when it has one. */
const projectOf = (command: PageCommand): Option.Option<string> =>
  Predicate.hasProperty(command, "args") &&
  Predicate.hasProperty(command.args, "projectId") &&
  Predicate.isString(command.args.projectId)
    ? Option.some(command.args.projectId)
    : Option.none();

/** The `request` numbers of the Commands named `name` among `commands`. */
const requestsOf = (
  commands: ReadonlyArray<PageCommand>,
  name: string
): ReadonlyArray<number> =>
  commands
    .filter((command) => command.name === name)
    .flatMap((command) => Option.toArray(requestOf(command)));

/** A keyboard row of the settings page. */
const keyRow = (id: string) => Locator.attr("data-settings-row", id);

/** Mounts the page on `context` over `owner`, and answers its first read of every section. */
const loadedPage = (shared: OwnerModel = owner) =>
  Effect.map(HtmlScene.make(SettingsPageNoDeps, context), (s) =>
    s
      .shared(SettingsComponent, shared)
      .shared(PushComponent, {
        support: Option.some("supported" as const),
        permission: "granted",
        status: PushStatus.Off(),
      })
      .resolve(
        FetchServerSettings,
        Message.ReceivedServerSettings({
          epoch: 3,
          request: 1,
          settings: server,
        })
      )
      .resolve(FetchCatalog, Message.ReceivedCatalog({ epoch: 3, catalog }))
      .resolve(
        FetchProviders,
        Message.ReceivedProviders({ epoch: 3, providers })
      )
      .resolve(
        FetchExecutorStatus,
        Message.ReceivedExecutorStatus({ epoch: 3, status: executor })
      )
      .resolve(
        FetchSkills,
        Message.ReceivedSkills({ epoch: 3, projectId, skills })
      )
  );

const containing = (text: string): RegExp =>
  new RegExp(text.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "u");

describe("client settings", () => {
  it("decode missing keys to their defaults", () => {
    const settings = parseClientSettings('{"theme":"light"}');

    assert.strictEqual(settings.theme, "light");
    assert.deepStrictEqual(
      { ...settings, theme: DEFAULT_CLIENT_SETTINGS.theme },
      DEFAULT_CLIENT_SETTINGS
    );
    assert.strictEqual(DEFAULT_CLIENT_SETTINGS.sendShortcut, "enter");
    assert.strictEqual(DEFAULT_CLIENT_SETTINGS.fontSizeInterface, 16);
    assert.strictEqual(DEFAULT_CLIENT_SETTINGS.confirmThreadDelete, true);
  });

  it("keep the rest of a value saved before the cutover, with its retired `ui` key", () => {
    assert.strictEqual(
      parseClientSettings('{"ui":"classic","theme":"light"}').theme,
      "light"
    );
    assert.notProperty(parseClientSettings('{"ui":"next"}'), "ui");
  });

  it("survive a corrupt saved value", () => {
    assert.deepStrictEqual(
      parseClientSettings("{not json"),
      DEFAULT_CLIENT_SETTINGS
    );
    assert.deepStrictEqual(
      parseClientSettings('"a string"'),
      DEFAULT_CLIENT_SETTINGS
    );
    assert.deepStrictEqual(
      parseClientSettings('{"fontSizeInterface":99,"theme":"sepia"}'),
      DEFAULT_CLIENT_SETTINGS
    );
  });

  it.effect("load as defaults when localStorage holds garbage", () =>
    Effect.gen(function* () {
      const store = yield* KeyValueStore.KeyValueStore;

      yield* store.set(CLIENT_SETTINGS_STORAGE_KEY, "\u0000garbage");

      const settings = yield* loadClientSettings;

      assert.deepStrictEqual(settings, DEFAULT_CLIENT_SETTINGS);
    }).pipe(Effect.provide(KeyValueStore.layerMemory))
  );
});

describe("the settings component", () => {
  it.effect("reads this device's settings on mount and applies them", () =>
    Effect.gen(function* () {
      const chosen = {
        ...DEFAULT_CLIENT_SETTINGS,
        sendShortcut: "mod-enter" as const,
        followUpBehavior: "steer" as const,
      };

      const s = yield* Story.make(SettingsComponent, {
        epoch: 0,
        hasClient: false,
      });

      s.expectExact(LoadClientSettings)
        .resolve(
          LoadClientSettings,
          OwnerMessage.LoadedClientSettings({ settings: chosen })
        )
        .expectExact(ApplyClientSettings)
        .resolve(ApplyClientSettings, OwnerMessage.AppliedClientSettings());

      assert.isTrue(s.model.clientLoaded);
      assert.deepStrictEqual(s.model.client, chosen);
    })
  );

  // The composer reads the Send shortcut and Follow-up behaviour from the component's shared Model.
  it("applies and saves a setting chosen on the page, keeping the others", () => {
    const withChoice = updateOwner(
      { ...initialOwner, clientLoaded: true },
      OwnerMessage.LoadedClientSettings({
        settings: {
          ...DEFAULT_CLIENT_SETTINGS,
          sendShortcut: "mod-enter",
          followUpBehavior: "steer",
        },
      })
    ).model;

    const chosen = updateOwner(
      withChoice,
      OwnerMessage.SelectedClientSetting({
        key: "followUpBehavior",
        value: "queue",
      })
    );

    assert.strictEqual(chosen.model.client.followUpBehavior, "queue");
    assert.strictEqual(chosen.model.client.sendShortcut, "mod-enter");
    assert.deepStrictEqual(
      chosen.commands.map((command) => command.name),
      [Command.nameOf(ApplyClientSettings), Command.nameOf(SaveClientSettings)]
    );

    // The same choice again changes nothing.
    assert.lengthOf(
      updateOwner(
        chosen.model,
        OwnerMessage.SelectedClientSetting({
          key: "followUpBehavior",
          value: "queue",
        })
      ).commands,
      0
    );
  });

  it("keeps the plan windows' newest frame and says when a setting was not kept", () => {
    const framed = updateOwner(
      initialOwner,
      OwnerMessage.ReceivedUsage({ usage })
    ).model;

    assert.deepStrictEqual(framed.usage, Option.some(usage));

    const unsaved = updateOwner(
      framed,
      OwnerMessage.SavedClientSettings({ saved: false })
    ).model;

    assert.isTrue(Option.isSome(unsaved.notice));
    assert.isTrue(
      Option.isNone(
        updateOwner(unsaved, OwnerMessage.DismissedNotice()).model.notice
      )
    );
  });
});

describe("the settings page", () => {
  it("asks the brain for every section when it mounts on a client", () => {
    const result = inform(initial, context);

    assert.deepStrictEqual(
      names(result),
      [
        Command.nameOf(FetchCatalog),
        Command.nameOf(FetchExecutorStatus),
        Command.nameOf(FetchProviders),
        Command.nameOf(FetchServerSettings),
        Command.nameOf(FetchSkills),
      ].toSorted()
    );
    assert.isTrue(Option.contains(result.model.loadedEpoch, 3));
    assert.isTrue(Option.contains(result.model.skillsProject, projectId));
  });

  it("asks nothing again for the same context, and everything again on a new epoch", () => {
    assert.lengthOf(inform(loaded, context).commands, 0);
    assert.lengthOf(
      inform(initial, { ...context, hasClient: false }).commands,
      0
    );
    assert.lengthOf(inform(loaded, { ...context, epoch: 4 }).commands, 5);
  });

  it("drops an answer from another epoch", () => {
    const result = update(
      { ...loaded, server: AsyncData.Loading() },
      context,
      Message.ReceivedServerSettings({ epoch: 2, request: 1, settings: server })
    );

    assert.isTrue(AsyncData.isLoading(result.model.server));
  });

  it.effect(
    "draws no Views row, since the app has one set of views (plan 7A)",
    () =>
      Effect.gen(function* () {
        const s = yield* loadedPage();

        s.expect(Locator.attr("id", "settings-ui"))
          .toHaveCount(0)
          .expect(
            HtmlLocator.role("switch", {
              name: "Collapse the composer on scroll",
            })
          )
          .toExist()
          .expect(Locator.attr("id", "settings-theme"))
          .toExist()
          .expectNone();
      })
  );

  it.effect("sends a theme the user picks to the settings component", () =>
    Effect.gen(function* () {
      const s = yield* loadedPage();

      s.expect(Locator.attr("id", "settings-theme"))
        .toHaveValue("system")
        .change(Locator.attr("id", "settings-theme"), "light")
        .sent(
          SettingsComponent,
          OwnerMessage.SelectedClientSetting({ key: "theme", value: "light" })
        )
        .shared(SettingsComponent, {
          ...owner,
          client: { ...DEFAULT_CLIENT_SETTINGS, theme: "light" },
        })
        .expect(Locator.attr("id", "settings-theme"))
        .toHaveValue("light")
        .expectNone();
    })
  );

  it.effect(
    "shows the settings component's notice and dismisses it there too",
    () =>
      Effect.gen(function* () {
        const s = yield* loadedPage({
          ...owner,
          notice: Option.some("This device would not keep the setting."),
        });

        s.expect(Locator.testId("settings-notice"))
          .toHaveText(containing("would not keep"))
          .click(HtmlLocator.role("button", { name: "Dismiss" }))
          .sent(SettingsComponent, OwnerMessage.DismissedNotice());
      })
  );

  // U-10 and ADR 0050: no view deletes a thread, draws the settled shelf or opens a diff, so their
  // settings are not offered; their stored values stay.
  it.effect(
    "hides the settings whose feature has no surface, keeping their stored values",
    () =>
      Effect.gen(function* () {
        const s = yield* loadedPage();

        s.expect(Locator.attr("data-settings-row", "confirm-delete"))
          .toBeAbsent()
          .expect(Locator.attr("data-settings-row", "auto-settle"))
          .toBeAbsent()
          .expect(Locator.attr("data-settings-row", "diff-layout"))
          .toBeAbsent()
          .expect(Locator.attr("id", "settings-auto-settle"))
          .toBeAbsent()
          .expect(Locator.attr("id", "settings-theme"))
          .toExist()
          .expectNone();

        assert.isTrue(owner.client.confirmThreadDelete);
        assert.strictEqual(owner.client.diffLayout, "stacked");
      })
  );

  // U-11: every key the shell answers is listed (`Keys.test.ts` holds that they are the only ones).
  it.effect("lists the keys the shell answers in its Keyboard section", () =>
    Effect.gen(function* () {
      const s = yield* loadedPage();

      s.expect(Locator.testId("settings-section-keyboard"))
        .toExist()
        .expect(keyRow("key-new-thread"))
        .toHaveText(containing("Ctrl+N"))
        .expect(keyRow("key-previous-thread"))
        .toHaveText(containing("Ctrl+Shift+["))
        .expect(keyRow("key-next-thread"))
        .toHaveText(containing("Ctrl+Shift+]"))
        .expect(keyRow("key-scratch"))
        .toHaveText(containing("Ctrl+J"))
        .expect(keyRow("key-close"))
        .toHaveText(containing("Esc"))
        .expectNone();
    })
  );

  it.effect(
    "shows providers, plan windows, skills, Executor and the notifications section",
    () =>
      Effect.gen(function* () {
        const s = yield* loadedPage();

        s.expect(Locator.testId("provider-state-claude-bridge"))
          .toHaveText("Ready")
          .expect(Locator.testId("provider-state-openai-codex"))
          .toHaveText("No credential")
          .expect(Locator.testId("plan-window-five_hour"))
          .toHaveText(containing("42% used"))
          .expect(Locator.testId("plan-window-seven_day"))
          .toHaveText(containing("unknown used"))
          .expect(Locator.attr("data-settings-row", "skills-count"))
          .toHaveText(containing("2 skills, 1 in the model's prompt"))
          .expect(Locator.testId("executor-state"))
          .toHaveText("Needs sign-in")
          .expect(Locator.testId("settings-model-list"))
          .toHaveText(containing("claude-bridge/claude-haiku-5-5"))
          .expect(Locator.testId("settings-section-notifications"))
          .toExist()
          .expectNone();
      })
  );

  it.effect(
    "turns the Claude bridge off through settings.update and shows the answer",
    () =>
      Effect.gen(function* () {
        const off = { ...server, bridgeEnabled: false };

        const bridge = HtmlLocator.role("switch", {
          name: "Claude through the subscription",
        });

        const s = yield* loadedPage();

        s.click(bridge)
          .expectExact(UpdateServerSettings)
          .resolve(
            UpdateServerSettings,
            Message.SucceededServerUpdate({ request: 2, settings: off })
          )
          .expect(bridge)
          .toHaveAttribute("aria-checked", "false")
          .expect(Locator.attr("id", "settings-bridge-cap"))
          .toBeDisabled()
          .expectNone();
      })
  );

  it("estimates the skills' prompt from the invocable ones only", () => {
    assert.strictEqual(skillsPromptTokens([]), 0);
    assert.isAbove(
      skillsPromptTokens([
        { name: "a", description: "b", source: "user", modelInvocable: true },
      ]),
      100
    );
  });
});

const skillsOf = (name: string) => ({
  skills: [
    {
      name,
      description: `${name}'s skill.`,
      source: "project" as const,
      modelInvocable: true,
    },
  ],
});

describe("the settings page's stale answers", () => {
  const otherId = ProjectId.make("prj_myr");

  it("keeps the selected project's skills when a slower answer for the previous one lands last", () => {
    const twoProjects: SettingsContext = {
      ...context,
      projects: [...context.projects, { id: otherId, title: "myr" }],
    };

    const reloaded = update(loaded, twoProjects, Message.ClickedReloadSkills());

    const selected = update(
      reloaded.model,
      twoProjects,
      Message.SelectedSkillsProject({ value: otherId })
    );

    assert.deepStrictEqual(
      [...reloaded.commands, ...selected.commands].flatMap((command) =>
        Option.toArray(projectOf(command))
      ),
      [projectId, otherId]
    );

    const answered = runOn(twoProjects, selected.model, [
      Message.ReceivedSkills({
        epoch: 3,
        projectId: otherId,
        skills: skillsOf("myr-only"),
      }),
      Message.ReceivedSkills({
        epoch: 3,
        projectId,
        skills: skillsOf("cairn-only"),
      }),
      Message.FailedSkills({
        epoch: 3,
        projectId,
        message: "The skills could not be read.",
      }),
    ]).model;

    assert.deepStrictEqual(
      Option.map(AsyncData.getData(answered.skills), (list) =>
        list.skills.map((skill) => skill.name)
      ),
      Option.some(["myr-only"]),
      "the previous project's skills replaced the selected one's"
    );
  });

  it("shows the settings of the newest change when an older change's answer lands last", () => {
    const changed = run(
      loaded,
      Message.SelectedAutoSettleDays({ value: "14" }),
      Message.ToggledBridge({ isChecked: false })
    );

    const requests = requestsOf(
      changed.commands,
      Command.nameOf(UpdateServerSettings)
    );

    assert.lengthOf(requests, 2);

    const [first = 0, second = 0] = requests;
    const both = { ...server, autoSettleDays: 14, bridgeEnabled: false };
    const firstOnly = { ...server, autoSettleDays: 14 };

    const answered = run(
      changed.model,
      Message.SucceededServerUpdate({ request: second, settings: both }),
      Message.SucceededServerUpdate({ request: first, settings: firstOnly })
    ).model;

    assert.deepStrictEqual(
      AsyncData.getData(answered.server),
      Option.some(both),
      "the older change's answer replaced the newer one's"
    );
  });

  it("keeps a change's answer when the page's first read of the settings lands after it", () => {
    const opened = inform(initial, context);

    const [read = 0] = requestsOf(
      opened.commands,
      Command.nameOf(FetchServerSettings)
    );

    const off = { ...server, bridgeEnabled: false };

    const changed = run(
      opened.model,
      Message.ToggledBridge({ isChecked: false })
    );

    const [request = 0] = requestsOf(
      changed.commands,
      Command.nameOf(UpdateServerSettings)
    );

    const answered = run(
      changed.model,
      Message.SucceededServerUpdate({ request, settings: off }),
      Message.ReceivedServerSettings({
        epoch: 3,
        request: read,
        settings: server,
      })
    ).model;

    assert.deepStrictEqual(
      AsyncData.getData(answered.server),
      Option.some(off)
    );
  });

  it("keeps a change's answer when a read asked after it, on a new epoch, lands first", () => {
    const opened = inform(initial, context);

    const shown = run(
      opened.model,
      Message.ReceivedServerSettings({ epoch: 3, request: 1, settings: server })
    ).model;

    const off = { ...server, bridgeEnabled: false };

    const changed = run(shown, Message.ToggledBridge({ isChecked: false }));

    const [request = 0] = requestsOf(
      changed.commands,
      Command.nameOf(UpdateServerSettings)
    );

    // The socket comes back while the change is in flight, which asks a new read.
    const next = { ...context, epoch: 4 };
    const back = inform(changed.model, next);

    const [read = 0] = requestsOf(
      back.commands,
      Command.nameOf(FetchServerSettings)
    );

    assert.isAbove(read, request);

    // The read was answered before the brain applied the change, and lands first.
    const answered = runOn(next, back.model, [
      Message.ReceivedServerSettings({
        epoch: 4,
        request: read,
        settings: server,
      }),
      Message.SucceededServerUpdate({ request, settings: off }),
    ]).model;

    assert.deepStrictEqual(
      AsyncData.getData(answered.server),
      Option.some(off)
    );
  });
});
