import type { ConnectedProvider } from "@cairn/domain/aggregates/ProviderAccount";
import type { SettingsState } from "@cairn/domain/aggregates/Settings";
import { AccountId, BrainId, DeviceId, ThreadId } from "@cairn/domain/Ids";
import { ModelSpec, Title } from "@cairn/domain/Types";
import type { BrainSettings } from "@cairn/domain/views/SettingsView";
import type { UsagePage } from "@cairn/domain/views/UsagePageView";
import type { ExecutorStatus } from "@cairn/domain/wire/Executor";
import type { ProviderMethods } from "@cairn/domain/wire/Providers";
import { assert, describe, it, layer } from "@effect/vitest";
import { DateTime, Effect, Layer, Option } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { formatPairingUri } from "../src/domain/BrainCatalog.ts";
import {
  ClientSettings,
  DARK_CLASS,
  DEFAULT_SETTINGS,
} from "../src/domain/ClientSettings.ts";
import { NO_SETTINGS_CHANGE } from "../src/features/Describe.ts";
import {
  ProviderConnectEvents,
  ProviderConnectFormNoDeps,
} from "../src/features/providers/ProviderConnectForm.ts";
import { SettingsPageNoDeps } from "../src/pages/SettingsPage.ts";
import { UsagePageNoDeps } from "../src/pages/UsagePage.ts";
import {
  ConnectProvider,
  IssuePairingCode,
  LinkExecutor,
  LinkPeer,
  RefreshProvider,
} from "../src/queries/BrainCommands.ts";
import { CairnUi } from "../src/queries/CairnUi.ts";
import { SaveClientSettings } from "../src/queries/ClientCommands.ts";
import {
  AT,
  BRAIN_A,
  NO_BUDGET,
  PROJECT,
  RECEIPT,
  viewOf,
} from "./Fixtures.ts";

const button = (name: string) => HtmlLocator.role("button", { name });
const textbox = (name: string) => HtmlLocator.role("textbox", { name });
const slot = (name: string) => Locator.attr("data-slot", name);
const star = (model: string, favorite: boolean) =>
  button(
    favorite ? `Remove ${model} from favorites` : `Add ${model} to favorites`
  );

const BEDS = ThreadId.make("thread-beds");

const usagePage: UsagePage = {
  ledger: [
    {
      basis: "metered",
      tokens: 42_000,
      listMicros: 1_250_000,
      unpricedTokens: 0,
    },
    { basis: "unpriced", tokens: 9000, listMicros: 0, unpricedTokens: 9000 },
  ],
  threads: [
    {
      threadId: BEDS,
      projectId: PROJECT,
      title: Option.some("Raised beds"),
      budget: NO_BUDGET,
      spent: { tokens: 42_000, listMicros: 1_250_000, unpricedTokens: 0 },
    },
  ],
  workflows: [],
  providers: [
    {
      accountId: AccountId.make("account-plan"),
      provider: "anthropic",
      label: "Plan account",
      connected: true,
      usageReading: "read",
      planWindows: [
        {
          id: "five-hour",
          label: "Five hours",
          used: Option.some(0.42),
          resetsAt: Option.none(),
          exhausted: false,
        },
        {
          id: "weekly",
          label: "This week",
          used: Option.none(),
          resetsAt: Option.none(),
          exhausted: false,
        },
      ],
    },
    {
      accountId: AccountId.make("account-go"),
      provider: "opencode-go",
      label: "OpenCode Go",
      connected: true,
      usageReading: "unreadable",
      planWindows: [],
    },
  ],
  defaultBudget: NO_BUDGET,
};

describe("the usage page", () => {
  it.effect(
    "shows the ledger and plan windows, unknown where nothing was read",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(UsagePageNoDeps, {});

        s.loaded("usage", viewOf(usagePage))
          .expect(Locator.attr("data-basis", "metered"))
          .toHaveText("Metered42.0k tokens$1.250 tokens")
          .expect(Locator.attr("data-window", "five-hour"))
          .toHaveAttributes({ "data-known": "true" })
          .expect(Locator.attr("data-window", "five-hour"))
          .toHaveText("Five hours42%")
          .expect(Locator.attr("data-window", "weekly"))
          .toHaveAttributes({ "data-known": "false" })
          .expect(Locator.attr("data-window", "weekly"))
          .toHaveText("This weekUnknown")
          .expect(
            Locator.text("Plan usage could not be read. Share used: Unknown.")
          )
          .toExist();
      })
  );

  it.effect("sets a thread's budget", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(UsagePageNoDeps, {});

      s.loaded("usage", viewOf(usagePage))
        .click(button("Set budget for Raised beds"))
        .type(textbox("Budget ($)"), "20")
        .click(button("Save budget"))
        .expectExact(CairnUi.SetBudget);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        input: {
          threadId: BEDS,
          budget: {
            maxListMicros: Option.some(20_000_000),
            maxTokens: Option.none(),
            warnPercent: 80,
          },
        },
      });

      s.resolve(CairnUi.SetBudget, RECEIPT)
        .expect(HtmlLocator.role("status"))
        .toHaveText("Budget saved.");
    })
  );

  it.effect("saves the default budget for new threads", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(UsagePageNoDeps, {});

      s.loaded("usage", viewOf(usagePage))
        .type(textbox("Default budget ($)"), "7.5")
        .click(button("Save default"))
        .expectExact(CairnUi.UpdateSettings);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        input: {
          ...NO_SETTINGS_CHANGE,
          defaultBudget: Option.some({
            maxListMicros: Option.some(7_500_000),
            maxTokens: Option.none(),
            warnPercent: 80,
          }),
        },
      });

      s.resolve(CairnUi.UpdateSettings, RECEIPT);
    })
  );
});

const PEER = BrainId.make("brain-cellar");
const PHONE = DeviceId.make("device-phone");

const settingsState = (fields: Partial<SettingsState> = {}): SettingsState => ({
  brainId: Option.some(BRAIN_A),
  name: Option.some("Attic"),
  titleModel: Option.none(),
  judgeModel: Option.none(),
  defaultBudget: NO_BUDGET,
  bridgeEnabled: true,
  bridgeSlotCap: 4,
  lastUsedModel: Option.none(),
  favoriteModels: [],
  executor: Option.none(),
  allowedOrigins: [],
  alwaysAllowedTools: [],
  ...fields,
});

const brainSettings = (fields: Partial<BrainSettings> = {}) =>
  viewOf<BrainSettings>({
    settings: settingsState(),
    providers: [],
    devices: [
      {
        deviceId: PHONE,
        device: {
          _tag: "Paired",
          label: "Phone",
          platform: "iphone",
          allowedOrigin: Option.none(),
          hasPush: false,
          pairedAt: AT,
          keyBound: true,
        },
      },
    ],
    peers: [
      {
        brainId: PEER,
        peer: {
          _tag: "Linked",
          name: "Cellar",
          baseUrl: "https://cellar.example",
          capabilities: {
            protocolVersion: 1,
            delegation: true,
            handoff: false,
          },
          health: "ok",
          linkedAt: AT,
          checkedAt: Option.none(),
        },
      },
    ],
    ...fields,
  });

const ENDPOINT_ACCOUNT = AccountId.make("account-shed");

const SHED_SMALL = ModelSpec.make("openai-compatible/shed-small");

const UNANSWERED =
  "The endpoint at http://127.0.0.1:8080/v1 did not answer. Check the address and that it is running.";

const endpointSettings = (
  fields: Partial<
    Pick<ConnectedProvider, "provider" | "baseUrl" | "enabledModels">
  > = {}
) =>
  brainSettings({
    providers: [
      {
        accountId: ENDPOINT_ACCOUNT,
        account: {
          _tag: "Connected",
          provider: "openai-compatible",
          label: Title.make("Garden shed"),
          authKind: "custom",
          source: "custom",
          keyPrefix: Option.none(),
          baseUrl: Option.some("http://127.0.0.1:8080/v1"),
          health: "ok",
          availableModels: [SHED_SMALL],
          enabledModels: [],
          usageReading: "unsupported",
          planWindows: [],
          connectedAt: AT,
          probedAt: Option.none(),
          ...fields,
        },
      },
    ],
  });

const NOT_LINKED: ExecutorStatus = {
  status: "unlinked",
  toolCount: Option.none(),
  baseUrl: Option.none(),
};

const settingsProps = {
  brainId: BRAIN_A,
  brainUrl: "https://attic.example",
  brainName: "Attic",
  clientSettings: DEFAULT_SETTINGS,
};

const openSettings = (settings = brainSettings(), executor = NOT_LINKED) =>
  Effect.map(HtmlScene.make(SettingsPageNoDeps, settingsProps), (s) =>
    s.loaded("settings", settings).loaded("executor", executor)
  );

const section = (name: string) => HtmlLocator.role("region", { name });

describe("settings on a fresh brain", () => {
  it.effect("renders every section when the brain holds no settings yet", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SettingsPageNoDeps, settingsProps);

      s.loaded("executor", NOT_LINKED)
        .expect(section("Providers"))
        .toHaveText(/Loading/u)
        .expect(section("Brain settings"))
        .toBeAbsent()
        .loaded("settings", { state: Option.none(), cursor: 1 })
        .expect(section("Providers"))
        .toHaveText(/No providers yet/u)
        .expect(section("Brain settings"))
        .toExist()
        .expect(textbox("Allowed origins"))
        .toHaveValue("")
        .expect(section("Devices"))
        .toExist()
        .expect(section("Peer brains"))
        .toHaveText(/No peers linked/u)
        .expect(button("Save brain settings"))
        .toExist();
    })
  );
});

describe("settings: providers", () => {
  it.effect("opens the provider dialog and closes it once connected", () =>
    Effect.gen(function* () {
      const s = yield* openSettings();
      const dialog = HtmlLocator.role("dialog", { name: "Connect a provider" });

      s.expect(dialog)
        .toBeAbsent()
        .click(button("Connect a provider"))
        .expect(dialog)
        .toExist()
        .childEmit(
          ProviderConnectFormNoDeps,
          `connect:${BRAIN_A}`,
          ProviderConnectEvents.Connected({
            accountId: AccountId.make("account-go"),
            problem: Option.none(),
          })
        )
        .expect(dialog)
        .toBeAbsent()
        .expect(HtmlLocator.role("status"))
        .toHaveText("Provider connected.");
    })
  );

  it.effect("says why a connected endpoint has no models yet", () =>
    Effect.gen(function* () {
      const s = yield* openSettings();

      s.click(button("Connect a provider"))
        .childEmit(
          ProviderConnectFormNoDeps,
          `connect:${BRAIN_A}`,
          ProviderConnectEvents.Connected({
            accountId: ENDPOINT_ACCOUNT,
            problem: Option.some(UNANSWERED),
          })
        )
        .expect(HtmlLocator.role("dialog", { name: "Connect a provider" }))
        .toBeAbsent()
        .expect(HtmlLocator.role("alert"))
        .toHaveText(UNANSWERED);
    })
  );

  it.effect("connects a provider with a pasted key", () =>
    Effect.gen(function* () {
      const methods: ProviderMethods = {
        providers: [
          {
            kind: "opencode-go",
            label: "OpenCode Go",
            piProviderId: "opencode-go",
            credential: "required",
            envVars: [],
            defaultBaseUrl: Option.none(),
            servesTitles: false,
            methods: [
              {
                id: "api-key",
                kind: "api",
                label: "API key",
                flow: "paste",
                piProviderId: "opencode-go",
                prompts: [
                  {
                    key: "apiKey",
                    label: "API key",
                    kind: "text",
                    optional: false,
                    placeholder: Option.none(),
                  },
                ],
              },
            ],
          },
        ],
      };
      const s = yield* HtmlScene.make(ProviderConnectFormNoDeps, {
        brainId: BRAIN_A,
      });

      s.loaded("methods", methods)
        .change(
          HtmlLocator.role("combobox", { name: "Provider" }),
          "opencode-go"
        )
        .click(button("Connect OpenCode Go"))
        .expect(HtmlLocator.role("alert"))
        .toHaveText("Fill in API key.")
        .type(textbox("API key"), "ocg-test-key")
        .click(button("Connect OpenCode Go"))
        .expectExact(ConnectProvider);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        brainId: BRAIN_A,
        request: {
          provider: "opencode-go",
          apiKey: "ocg-test-key",
          probe: true,
        },
      });

      s.resolve(ConnectProvider, {
        accountId: AccountId.make("account-go"),
        health: "ok",
        models: ["opencode-go/glm-5", "opencode-go/kimi-k3"],
        problem: Option.none(),
        message: Option.none(),
      })
        .emitted(
          ProviderConnectEvents.Connected({
            accountId: AccountId.make("account-go"),
            problem: Option.none(),
          })
        )
        .expect(HtmlLocator.role("status"))
        .toHaveText("Connected. 2 models are ready to enable.");
    })
  );

  it.effect("leaves a disconnected provider out of the list", () =>
    Effect.gen(function* () {
      const s = yield* openSettings(
        brainSettings({
          providers: [
            {
              accountId: AccountId.make("account-gone"),
              account: {
                _tag: "Disconnected",
                provider: "opencode-go",
                label: "OpenCode Go",
                disconnectedAt: AT,
              },
            },
          ],
        })
      );

      s.expect(section("Providers")).toHaveText(/No providers yet/u);
    })
  );

  it.effect(
    "stars and unstars any model in a provider's full list as a favorite",
    () =>
      Effect.gen(function* () {
        const account = AccountId.make("account-go");
        const GLM = ModelSpec.make("opencode-go/glm-5");
        const KIMI = ModelSpec.make("opencode-go/kimi-k3");
        const TUNED = ModelSpec.make("opencode-go/glm-5-tuned");
        const providers = [
          {
            accountId: account,
            account: {
              _tag: "Connected" as const,
              provider: "opencode-go" as const,
              label: Title.make("OpenCode Go"),
              authKind: "api" as const,
              source: "vault" as const,
              keyPrefix: Option.none(),
              baseUrl: Option.none(),
              health: "ok" as const,
              availableModels: [GLM, KIMI],
              enabledModels: [GLM, TUNED],
              usageReading: "unsupported" as const,
              planWindows: [],
              connectedAt: AT,
              probedAt: Option.none(),
            },
          },
        ];
        const withFavorites = (favoriteModels: ReadonlyArray<ModelSpec>) =>
          brainSettings({
            settings: settingsState({ favoriteModels }),
            providers,
          });

        const s = yield* openSettings(withFavorites([GLM]));

        s.expect(slot("provider-model"))
          .toHaveCount(3)
          .expect(star(GLM, true))
          .toHaveAttribute("aria-pressed", "true")
          .expect(star(KIMI, false))
          .toHaveAttribute("aria-pressed", "false")
          .expect(star(TUNED, false))
          .toExist()
          .click(star(KIMI, false))
          .expectExact(CairnUi.SetFavoriteModel);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          input: { model: KIMI, favorite: true },
        });

        s.resolve(CairnUi.SetFavoriteModel, RECEIPT)
          .loaded("settings", withFavorites([GLM, KIMI]))
          .expect(star(KIMI, true))
          .toHaveAttribute("aria-pressed", "true")
          .click(star(GLM, true))
          .expectExact(CairnUi.SetFavoriteModel);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          input: { model: GLM, favorite: false },
        });

        s.resolve(CairnUi.SetFavoriteModel, RECEIPT);
      })
  );

  it.effect(
    "keeps the title and judge models and offers no default model",
    () =>
      Effect.gen(function* () {
        const s = yield* openSettings();

        s.expect(Locator.text("Title model"))
          .toExist()
          .expect(Locator.text("Judge model"))
          .toExist()
          .expect(Locator.text("Default model"))
          .toBeAbsent()
          .expect(Locator.text("default model"))
          .toBeAbsent();
      })
  );

  it.effect("asks an endpoint for its models again", () =>
    Effect.gen(function* () {
      const s = yield* openSettings(endpointSettings());

      s.expect(slot("provider-address"))
        .toHaveText("http://127.0.0.1:8080/v1")
        .click(button("Refresh Garden shed models"))
        .expectExact(RefreshProvider);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        brainId: BRAIN_A,
        request: { accountId: ENDPOINT_ACCOUNT },
      });

      s.resolve(RefreshProvider, {
        accountId: ENDPOINT_ACCOUNT,
        health: "ok",
        models: [SHED_SMALL, "openai-compatible/shed-large"],
        problem: Option.none(),
        message: Option.none(),
      })
        .expect(HtmlLocator.role("status"))
        .toHaveText("2 models listed.")
        .click(button("Refresh Garden shed models"))
        .resolve(RefreshProvider, {
          accountId: ENDPOINT_ACCOUNT,
          health: "failing",
          models: [SHED_SMALL],
          problem: Option.none(),
          message: Option.some(UNANSWERED),
        })
        .expect(HtmlLocator.role("alert"))
        .toHaveText(UNANSWERED);
    })
  );

  it.effect("adds a model an endpoint does not list, by its id", () =>
    Effect.gen(function* () {
      const s = yield* openSettings(endpointSettings());

      s.click(button("Add model"))
        .expect(HtmlLocator.role("alert"))
        .toHaveText("Enter a model id.")
        .type(textbox("Model id"), "shed-small")
        .click(button("Add model"))
        .expect(HtmlLocator.role("alert"))
        .toHaveText("That model is already listed.")
        .type(textbox("Model id"), "team/shed-tuned:8b")
        .click(button("Add model"))
        .expectExact(CairnUi.SetEnabledModels);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        input: {
          accountId: ENDPOINT_ACCOUNT,
          models: ["openai-compatible/team/shed-tuned:8b"],
        },
      });

      s.resolve(CairnUi.SetEnabledModels, RECEIPT)
        .expect(textbox("Model id"))
        .toHaveValue("");
    })
  );

  it.effect("offers no model list controls on a catalog provider", () =>
    Effect.gen(function* () {
      const s = yield* openSettings(
        endpointSettings({ provider: "opencode-go", baseUrl: Option.none() })
      );

      s.expect(button("Refresh Garden shed models"))
        .toBeAbsent()
        .expect(button("Add model"))
        .toBeAbsent();
    })
  );
});

describe("settings: Executor", () => {
  it.effect("links Executor from its address, token and client id", () =>
    Effect.gen(function* () {
      const s = yield* openSettings();

      s.click(button("Link Executor"))
        .expect(HtmlLocator.role("alert"))
        .toHaveText(
          "Fill in Executor's address, its access token and the client id."
        )
        .type(textbox("Executor address"), "https://executor.example")
        .type(HtmlLocator.label("Access token"), "exe-token")
        .type(textbox("Client id"), "cairn")
        .click(button("Link Executor"))
        .expectExact(LinkExecutor);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        brainId: BRAIN_A,
        request: {
          baseUrl: "https://executor.example",
          accessToken: "exe-token",
          clientId: "cairn",
        },
      });

      s.resolve(LinkExecutor, {
        status: "connected",
        toolCount: Option.some(12),
      })
        .expect(HtmlLocator.role("status"))
        .toHaveText("Executor linked.");
    })
  );

  it.effect("shows a linked Executor and unlinks it", () =>
    Effect.gen(function* () {
      const s = yield* openSettings(
        brainSettings({
          settings: settingsState({
            executor: Option.some({
              url: "https://executor.example",
              grant: "connected",
            }),
          }),
        }),
        {
          status: "connected",
          toolCount: Option.some(12),
          baseUrl: Option.some("https://executor.example"),
        }
      );

      s.expect(slot("executor-link"))
        .toExist()
        .expect(slot("executor-health"))
        .toHaveText("connected, 12 tools")
        .expect(button("Link Executor"))
        .toBeAbsent()
        .click(button("Unlink Executor"))
        .expectExact(CairnUi.UnlinkExecutor);

      assert.deepStrictEqual(s.pending[0]?.command.args, { input: {} });

      s.resolve(CairnUi.UnlinkExecutor, RECEIPT)
        .expect(HtmlLocator.role("status"))
        .toHaveText("Executor unlinked.");
    })
  );
});

describe("settings: devices", () => {
  it.effect("issues a pairing code with its link", () =>
    Effect.gen(function* () {
      const s = yield* openSettings();

      s.type(textbox("New device name"), "Tablet")
        .click(button("Pair new device"))
        .expectExact(IssuePairingCode);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        brainId: BRAIN_A,
        label: "Tablet",
      });

      s.resolve(IssuePairingCode, {
        code: "QX7-41B",
        expiresAt: DateTime.makeUnsafe("2026-12-01T10:10:00Z"),
        access: "full",
      })
        .expect(Locator.inside(slot("pairing-code"), slot("code")))
        .toHaveText("QX7-41B")
        .expect(slot("pairing-uri"))
        .toHaveText(
          formatPairingUri({
            url: "https://attic.example",
            code: "QX7-41B",
            brainId: Option.some(BRAIN_A),
            name: Option.some("Attic"),
          })
        )
        .expect(Locator.inside(slot("pairing-code"), slot("pairing-access")))
        .toHaveText(
          "Whoever redeems this code gets full access to this brain: every thread and file, terminals, and pairing or revoking devices. Share it only with a device you own."
        );
    })
  );

  it.effect(
    "names each paired device's access and whether a key binds it",
    () =>
      Effect.gen(function* () {
        const s = yield* openSettings();

        s.expect(slot("device-access")).toHaveText(
          "iphone · Full access · Key-bound"
        );
      })
  );

  it.effect("revokes a device only after a second press", () =>
    Effect.gen(function* () {
      const s = yield* openSettings();
      const confirm = HtmlLocator.role("group", { name: "Revoke Phone?" });

      s.click(button("Revoke Phone"))
        .expect(confirm)
        .toExist()
        .click(button("Keep"))
        .expect(confirm)
        .toBeAbsent();

      assert.deepStrictEqual(s.pending, []);

      s.click(button("Revoke Phone"))
        .click(button("Revoke now"))
        .expectExact(CairnUi.RevokeDevice);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        input: { deviceId: PHONE },
      });

      s.resolve(CairnUi.RevokeDevice, RECEIPT)
        .expect(HtmlLocator.role("status"))
        .toHaveText("Device revoked.");
    })
  );
});

describe("settings: peers", () => {
  it.effect("links a peer brain by address and code", () =>
    Effect.gen(function* () {
      const s = yield* openSettings();

      s.type(textbox("Peer address"), "not an address")
        .click(button("Link peer"))
        .expect(HtmlLocator.role("alert"))
        .toHaveText(
          "Enter the peer brain's address, such as https://peer.example."
        )
        .type(textbox("Peer address"), "https://shed.example")
        .type(textbox("Peer pairing code"), "PEER-22")
        .click(button("Link peer"))
        .expectExact(LinkPeer);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        brainId: BRAIN_A,
        request: { baseUrl: "https://shed.example", pairingCode: "PEER-22" },
      });

      s.resolve(LinkPeer, { brainId: BrainId.make("brain-shed"), name: "Shed" })
        .expect(HtmlLocator.role("status"))
        .toHaveText("Peer brain linked.");
    })
  );

  it.effect("unlinks a peer brain", () =>
    Effect.gen(function* () {
      const s = yield* openSettings();

      s.expect(slot("peer"))
        .toHaveText("Cellarhttps://cellar.exampleHealthyUnlink")
        .click(button("Unlink Cellar"))
        .expect(button("Unlink now"))
        .toExist()
        .click(button("Unlink now"))
        .expectExact(CairnUi.UnlinkPeerBrain);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        input: { brainId: PEER },
      });

      s.resolve(CairnUi.UnlinkPeerBrain, RECEIPT)
        .expect(HtmlLocator.role("status"))
        .toHaveText("Peer brain unlinked.");
    })
  );
});

describe("settings: this browser", () => {
  it.effect("switches the theme and tells the app", () =>
    Effect.gen(function* () {
      const s = yield* openSettings();
      const light = { ...DEFAULT_SETTINGS, theme: "light" } as const;

      s.expect(HtmlLocator.role("button", { name: "Dark" }))
        .toHaveAttributes({ "aria-pressed": "true" })
        .click(button("Light"))
        .expectExact(SaveClientSettings);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        patch: { theme: "light" },
      });

      s.resolve(SaveClientSettings, light);
    })
  );
});

layer(
  SaveClientSettings.layer.pipe(Layer.provideMerge(ClientSettings.layerTest)),
  {
    buildPerTest: true,
  }
)("saving the theme", (scoped) => {
  scoped.effect("sets the theme on the document and keeps it", () =>
    Effect.gen(function* () {
      const root = globalThis.document.documentElement;
      const saved = yield* SaveClientSettings.make({
        patch: { theme: "light" },
      }).effect;

      assert.strictEqual(saved.theme, "light");
      assert.strictEqual(root.dataset.theme, "light");
      assert.isFalse(root.classList.contains(DARK_CLASS));
      assert.strictEqual((yield* (yield* ClientSettings).get).theme, "light");

      yield* SaveClientSettings.make({ patch: { theme: "dark" } }).effect;

      assert.strictEqual(root.dataset.theme, "dark");
      assert.isTrue(root.classList.contains(DARK_CLASS));
    })
  );
});
